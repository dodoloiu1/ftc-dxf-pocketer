import DxfParser from 'dxf-parser';
import type { Loop, ParsedPart, PartRegion, Pt, UnitOverride } from '../types';
import {
  absArea,
  circleLoop,
  computeBBox,
  dedupeLoop,
  ensureCCW,
  ensureCW,
  pointInPolygon,
  tessellateBulge,
} from './math';

interface RawEntity {
  type: string;
  vertices?: Array<{ x: number; y: number; z?: number; bulge?: number }>;
  shape?: boolean;
  center?: { x: number; y: number; z?: number };
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  majorAxisEndPoint?: { x: number; y: number; z?: number };
  axisRatio?: number;
  controlPoints?: Array<{ x: number; y: number; z?: number }>;
  degreeOfSplineCurve?: number;
  knotValues?: number[];
  fitPoints?: Array<{ x: number; y: number; z?: number }>;
  layer?: string;
}

interface PolyChain {
  pts: Pt[];
}

function detectUnits(header: Record<string, unknown> | undefined): 'mm' | 'in' | 'unknown' {
  if (!header) return 'unknown';
  const insunits = header.$INSUNITS;
  if (insunits === 1) return 'in';
  if (insunits === 4) return 'mm';
  // Sometimes dxf-parser nests header values or uses string
  if (typeof insunits === 'string') {
    const n = Number(insunits);
    if (n === 1) return 'in';
    if (n === 4) return 'mm';
  }
  return 'unknown';
}

function sampleArc(cx: number, cy: number, r: number, startRad: number, endRad: number): Pt[] {
  let sweep = endRad - startRad;
  while (sweep <= 0) sweep += Math.PI * 2;
  if (sweep > Math.PI * 2 - 1e-6) sweep = Math.PI * 2;
  const steps = Math.max(10, Math.ceil((sweep / (Math.PI * 0.5)) * 20));
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const a = startRad + (sweep * i) / steps;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

function sampleEllipse(ent: RawEntity): Pt[] {
  const c = ent.center ?? { x: 0, y: 0 };
  const maj = ent.majorAxisEndPoint ?? { x: 1, y: 0 };
  const ratio = ent.axisRatio ?? 1;
  const a = Math.hypot(maj.x, maj.y);
  const b = a * ratio;
  const rot = Math.atan2(maj.y, maj.x);
  const start = ent.startAngle ?? 0;
  let end = ent.endAngle ?? Math.PI * 2;
  if (end <= start) end += Math.PI * 2;
  const sweep = end - start;
  const steps = Math.max(12, Math.ceil((sweep / (Math.PI * 0.5)) * 12));
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const pts: Pt[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = start + (sweep * i) / steps;
    const lx = a * Math.cos(t);
    const ly = b * Math.sin(t);
    pts.push({
      x: c.x + lx * cosR - ly * sinR,
      y: c.y + lx * sinR + ly * cosR,
    });
  }
  return pts;
}

/** Simple Catmull-Rom / De Boor approximation for DXF SPLINE entities */
function sampleSpline(ent: RawEntity): Pt[] {
  const ctrl = ent.controlPoints;
  if (ctrl && ctrl.length >= 2) {
    const degree = Math.min(ent.degreeOfSplineCurve ?? 3, ctrl.length - 1);
    const knots = ent.knotValues;
    if (knots && knots.length >= ctrl.length + degree + 1) {
      const tMin = knots[degree];
      const tMax = knots[ctrl.length];
      const steps = Math.max(24, ctrl.length * 8);
      const pts: Pt[] = [];
      for (let s = 0; s <= steps; s++) {
        const u = s === steps ? tMax - 1e-9 : tMin + ((tMax - tMin) * s) / steps;
        pts.push(evalBSpline(u, degree, ctrl, knots));
      }
      return pts;
    }
    // Fallback polyline over control points
    return ctrl.map((p) => ({ x: p.x, y: p.y }));
  }
  if (ent.fitPoints && ent.fitPoints.length >= 2) {
    return ent.fitPoints.map((p) => ({ x: p.x, y: p.y }));
  }
  return [];
}

function evalBSpline(
  u: number,
  p: number,
  ctrl: Array<{ x: number; y: number }>,
  knots: number[]
): Pt {
  const n = ctrl.length - 1;
  let k = p;
  for (let i = p; i <= n; i++) {
    if (u >= knots[i] && u < knots[i + 1]) {
      k = i;
      break;
    }
  }
  const d: Pt[] = [];
  for (let j = 0; j <= p; j++) {
    const cp = ctrl[Math.max(0, Math.min(n, k - p + j))];
    d.push({ x: cp.x, y: cp.y });
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const denom = knots[j + 1 + k - r] - knots[j + k - p];
      const alpha = denom > 1e-12 ? (u - knots[j + k - p]) / denom : 0;
      d[j] = {
        x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
        y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
      };
    }
  }
  return d[p];
}

function ptDist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Chain open polylines/segments into closed loops with snap tolerance */
function chainOpenSegments(chains: PolyChain[], tol: number): Loop[] {
  const remaining = chains
    .filter((c) => c.pts.length >= 2)
    .map((c) => ({ pts: [...c.pts], used: false }));
  const closed: Loop[] = [];

  for (let i = 0; i < remaining.length; i++) {
    if (remaining[i].used) continue;
    remaining[i].used = true;
    const current: Pt[] = [...remaining[i].pts];

    // Already closed?
    if (current.length >= 3 && ptDist(current[0], current[current.length - 1]) <= tol) {
      closed.push(dedupeLoop(current, tol * 0.1));
      continue;
    }

    let progressed = true;
    while (progressed) {
      progressed = false;
      const tail = current[current.length - 1];
      const head = current[0];
      if (current.length >= 4 && ptDist(head, tail) <= tol) {
        break;
      }

      let bestIdx = -1;
      let bestDist = tol;
      let bestReverse = false;
      let bestPrepend = false;

      for (let j = 0; j < remaining.length; j++) {
        if (remaining[j].used) continue;
        const cand = remaining[j].pts;
        const cStart = cand[0];
        const cEnd = cand[cand.length - 1];

        const d1 = ptDist(tail, cStart);
        if (d1 <= bestDist) {
          bestDist = d1;
          bestIdx = j;
          bestReverse = false;
          bestPrepend = false;
        }
        const d2 = ptDist(tail, cEnd);
        if (d2 <= bestDist) {
          bestDist = d2;
          bestIdx = j;
          bestReverse = true;
          bestPrepend = false;
        }
        const d3 = ptDist(head, cEnd);
        if (d3 <= bestDist) {
          bestDist = d3;
          bestIdx = j;
          bestReverse = false;
          bestPrepend = true;
        }
        const d4 = ptDist(head, cStart);
        if (d4 <= bestDist) {
          bestDist = d4;
          bestIdx = j;
          bestReverse = true;
          bestPrepend = true;
        }
      }

      if (bestIdx >= 0) {
        remaining[bestIdx].used = true;
        const seg = bestReverse
          ? [...remaining[bestIdx].pts].reverse()
          : remaining[bestIdx].pts;
        if (bestPrepend) {
          current.unshift(...seg.slice(0, -1));
        } else {
          current.push(...seg.slice(1));
        }
        progressed = true;
      }
    }

    if (current.length >= 3 && ptDist(current[0], current[current.length - 1]) <= tol * 3) {
      closed.push(dedupeLoop(current, Math.min(tol * 0.2, 0.01)));
    }
  }

  return closed;
}

/** Classify closed loops into outer boundaries and their internal holes by nesting depth */
export function classifyRegions(loops: Loop[]): PartRegion[] {
  const valid = loops
    .map((l) => dedupeLoop(l, 0.005))
    .filter((l) => l.length >= 3 && absArea(l) > 0.05);

  if (valid.length === 0) return [];

  // Sort largest area first
  valid.sort((a, b) => absArea(b) - absArea(a));

  // Compute immediate parent for each loop (smallest enclosing loop)
  const parent: number[] = valid.map(() => -1);
  for (let i = 0; i < valid.length; i++) {
    const samplePt = valid[i][0];
    for (let j = i - 1; j >= 0; j--) {
      if (pointInPolygon(samplePt, valid[j])) {
        parent[i] = j;
        break;
      }
    }
  }

  // Depth of each loop (0 = outer, 1 = hole, 2 = island inside hole, ...)
  const depth = (idx: number): number => {
    let d = 0;
    let p = parent[idx];
    while (p !== -1) {
      d++;
      p = parent[p];
    }
    return d;
  };

  const regionMap = new Map<number, PartRegion>();
  for (let i = 0; i < valid.length; i++) {
    if (depth(i) % 2 === 0) {
      regionMap.set(i, { outer: ensureCCW(valid[i]), holes: [] });
    }
  }
  for (let i = 0; i < valid.length; i++) {
    if (depth(i) % 2 === 1) {
      const pIdx = parent[i];
      const reg = regionMap.get(pIdx);
      if (reg) {
        reg.holes.push(ensureCW(valid[i]));
      }
    }
  }

  return Array.from(regionMap.values());
}

export function parseDxfString(
  dxfText: string,
  fileName: string,
  unitOverride: UnitOverride = 'auto'
): ParsedPart {
  const warnings: string[] = [];
  const parser = new DxfParser();
  const dxf = parser.parseSync(dxfText);
  if (!dxf || !dxf.entities || dxf.entities.length === 0) {
    throw new Error('Fișierul DXF este gol sau nu a putut fi citit.');
  }

  const detectedUnit = detectUnits(dxf.header as Record<string, unknown> | undefined);
  const entities = dxf.entities as unknown as RawEntity[];

  const closedLoops: Loop[] = [];
  const openChains: PolyChain[] = [];
  let ignoredCount = 0;

  for (const ent of entities) {
    switch (ent.type) {
      case 'CIRCLE': {
        if (ent.center && ent.radius && ent.radius > 0) {
          closedLoops.push(circleLoop(ent.center.x, ent.center.y, ent.radius, 72));
        }
        break;
      }
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const verts = ent.vertices ?? [];
        if (verts.length < 2) break;
        const pts: Pt[] = [];
        const isClosed =
          Boolean(ent.shape) ||
          (verts.length >= 3 &&
            Math.hypot(
              verts[0].x - verts[verts.length - 1].x,
              verts[0].y - verts[verts.length - 1].y
            ) < 1e-3);

        const count = isClosed ? verts.length : verts.length - 1;
        for (let i = 0; i < count; i++) {
          const v1 = verts[i];
          const v2 = verts[(i + 1) % verts.length];
          const bulge = v1.bulge ?? 0;
          if (Math.abs(bulge) > 1e-6) {
            pts.push(...tessellateBulge(v1, v2, bulge, 16));
          } else {
            pts.push({ x: v1.x, y: v1.y });
          }
        }
        if (!isClosed) {
          const last = verts[verts.length - 1];
          pts.push({ x: last.x, y: last.y });
          openChains.push({ pts });
        } else {
          closedLoops.push(dedupeLoop(pts));
        }
        break;
      }
      case 'LINE': {
        const verts = ent.vertices ?? [];
        if (verts.length >= 2) {
          openChains.push({
            pts: [
              { x: verts[0].x, y: verts[0].y },
              { x: verts[1].x, y: verts[1].y },
            ],
          });
        }
        break;
      }
      case 'ARC': {
        if (ent.center && ent.radius && ent.startAngle !== undefined && ent.endAngle !== undefined) {
          const pts = sampleArc(ent.center.x, ent.center.y, ent.radius, ent.startAngle, ent.endAngle);
          if (pts.length >= 2) openChains.push({ pts });
        }
        break;
      }
      case 'ELLIPSE': {
        const pts = sampleEllipse(ent);
        if (pts.length >= 3) {
          if (ptDist(pts[0], pts[pts.length - 1]) < 0.05) {
            closedLoops.push(dedupeLoop(pts));
          } else {
            openChains.push({ pts });
          }
        }
        break;
      }
      case 'SPLINE': {
        const pts = sampleSpline(ent);
        if (pts.length >= 3) {
          if (ptDist(pts[0], pts[pts.length - 1]) < 0.05) {
            closedLoops.push(dedupeLoop(pts));
          } else {
            openChains.push({ pts });
          }
        }
        break;
      }
      default: {
        ignoredCount++;
        break;
      }
    }
  }

  if (ignoredCount > 0) {
    warnings.push(`${ignoredCount} entități nesuportate (ex: TEXT/DIMENSION) au fost ignorate.`);
  }

  // Decide scale factor to millimeters
  let unitToMm = 1.0;
  if (unitOverride === 'in') {
    unitToMm = 25.4;
  } else if (unitOverride === 'mm') {
    unitToMm = 1.0;
  } else {
    // Auto
    if (detectedUnit === 'in') {
      unitToMm = 25.4;
      warnings.push('Unități detectate: inch — convertit automat în mm (×25.4).');
    } else if (detectedUnit === 'unknown') {
      const roughBox = computeBBox([
        ...closedLoops,
        ...openChains.map((c) => c.pts),
      ]);
      const maxDim = Math.max(roughBox.width, roughBox.height);
      if (maxDim > 0 && maxDim < 18) {
        warnings.push(
          `Unitatea nu este specificată în DXF (dimensiune maximă ${maxDim.toFixed(2)}). Dacă piesa e în inch, schimbă unitatea pe "Inch".`
        );
      }
    }
  }

  // Estimate tolerance in raw units before scaling
  const snapTol = unitToMm === 25.4 ? 0.01 : 0.2;
  if (openChains.length > 0) {
    const stitched = chainOpenSegments(openChains, snapTol);
    closedLoops.push(...stitched);
    if (stitched.length === 0 && closedLoops.length === 0) {
      warnings.push('Segmentele deschise nu formează un contur închis valid.');
    }
  }

  if (closedLoops.length === 0) {
    throw new Error(
      'Nu s-a găsit niciun contur închis în DXF. Asigură-te că piesa are contur exterior continuu (LWPOLYLINE/LINE/ARC).'
    );
  }

  // Scale to mm and normalize origin near (0, 0) for clean viewing/export
  const scaledLoops = closedLoops.map((l) =>
    l.map((p) => ({ x: p.x * unitToMm, y: p.y * unitToMm }))
  );
  const rawBBox = computeBBox(scaledLoops);
  const normalizedLoops = scaledLoops.map((l) =>
    l.map((p) => ({ x: p.x - rawBBox.minX, y: p.y - rawBBox.minY }))
  );

  const regions = classifyRegions(normalizedLoops);
  if (regions.length === 0) {
    throw new Error('Contururile DXF sunt prea mici sau invalide pentru procesare.');
  }

  const allOuter = regions.map((r) => r.outer);
  const bbox = computeBBox(allOuter);

  return {
    name: fileName.replace(/\.dxf$/i, ''),
    regions,
    bbox,
    detectedUnit,
    warnings,
    entityCount: entities.length,
  };
}
