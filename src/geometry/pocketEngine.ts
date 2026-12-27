import ClipperLib from 'clipper-lib';
import {
  MATERIAL_PRESETS,
  type DenseZone,
  type KeepoutBox,
  type Loop,
  type ManualRib,
  type ParsedPart,
  type PartRegion,
  type PocketEdit,
  type PocketParams,
  type PocketPolygon,
  type PocketResult,
  type Pt,
  type TopoConfig,
  type TopoResultData,
} from '../types';
import { delaunayTriangulate } from './delaunay';
import { absArea, computeBBox, ensureCCW, ensureCW, pointInPolygon } from './math';

export interface PocketExtras {
  keepouts?: KeepoutBox[];
  excludedIds?: string[];
  ribs?: ManualRib[];
  denseZones?: DenseZone[];
  pocketEdits?: PocketEdit[];
  topoVoidLoops?: Loop[];
  topoData?: TopoResultData | null;
  topoConfig?: TopoConfig;
}

/** Merge matching active FEM grid cells into a smooth Clipper region (removes staircase steps) */
function buildTopoZonePaths(
  topo: TopoResultData,
  predicate: (ei: number, normStress: number, dens: number) => boolean,
  smoothRadiusMm: number
): CPaths {
  const { nx, ny, dx, minX, minY, activeMask, density, stress, maxStressMpa } = topo;
  const maxS = Math.max(1e-4, maxStressMpa);
  const rects: CPaths = [];
  const pad = 0.08;
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const ei = iy * nx + ix;
      if (!activeMask[ei]) continue;
      // Use sqrt stress normalization so moderate load paths stand out clearly against peak corner singularities
      const normS = Math.sqrt(Math.max(0, stress[ei]) / maxS);
      if (!predicate(ei, normS, density[ei])) continue;
      const x1 = minX + ix * dx - pad;
      const y1 = minY + iy * dx - pad;
      const x2 = x1 + dx + pad * 2;
      const y2 = y1 + dx + pad * 2;
      rects.push(boxToCPath({ x1, y1, x2, y2 }));
    }
  }
  if (rects.length === 0) return [];
  const union = booleanPaths(rects, [], ClipperLib.ClipType.ctUnion);
  if (smoothRadiusMm < 0.25 || union.length === 0) return union;
  // Gentle morphological smooth (expand + contract) turns pixelated grid steps into organic CNC edges
  const expanded = offsetPaths(union, smoothRadiusMm, ClipperLib.JoinType.jtRound);
  if (expanded.length === 0) return union;
  return offsetPaths(expanded, -smoothRadiusMm, ClipperLib.JoinType.jtRound);
}

function cleanPolygonToCPath(points: Pt[]): CPath | null {
  if (!Array.isArray(points) || points.length < 3) return null;
  const raw = toCPath(ensureCCW(points));
  // Heal self-intersecting lassos or legacy overlapping brush strokes cleanly
  const simplified = ClipperLib.Clipper.SimplifyPolygon(
    raw,
    ClipperLib.PolyFillType.pftNonZero
  );
  if (simplified.length === 0) return null;
  let best = simplified[0];
  let bestA = Math.abs(ClipperLib.Clipper.Area(best));
  for (let i = 1; i < simplified.length; i++) {
    const a = Math.abs(ClipperLib.Clipper.Area(simplified[i]));
    if (a > bestA) {
      bestA = a;
      best = simplified[i];
    }
  }
  if (ClipperLib.Clipper.Area(best) < 0) best.reverse();
  return best.length >= 3 ? best : null;
}

function denseZoneToCPath(dz: DenseZone): CPath | null {
  if (Array.isArray(dz.points) && dz.points.length >= 3) {
    return cleanPolygonToCPath(dz.points);
  }
  if (
    dz.x1 !== undefined &&
    dz.y1 !== undefined &&
    dz.x2 !== undefined &&
    dz.y2 !== undefined
  ) {
    if (Math.abs(dz.x2 - dz.x1) < 3 || Math.abs(dz.y2 - dz.y1) < 3) return null;
    return boxToCPath({ x1: dz.x1, y1: dz.y1, x2: dz.x2, y2: dz.y2 });
  }
  return null;
}

function keepoutToCPath(k: KeepoutBox): CPath | null {
  if (Array.isArray(k.points) && k.points.length >= 3) {
    return cleanPolygonToCPath(k.points);
  }
  if (Math.abs(k.x2 - k.x1) <= 0.5 || Math.abs(k.y2 - k.y1) <= 0.5) return null;
  return boxToCPath(k);
}

function getDensePct(dz: DenseZone): number {
  if (typeof dz.densityPct === 'number' && Number.isFinite(dz.densityPct)) {
    return Math.max(10, Math.min(250, dz.densityPct));
  }
  if (typeof dz.factor === 'number' && Number.isFinite(dz.factor)) {
    return Math.max(10, Math.min(250, Math.round((dz.factor - 1) * 100)));
  }
  return 60;
}

function transformLoop(loop: Loop, cx: number, cy: number, scale: number, dx: number, dy: number): Loop {
  return loop.map((p) => ({
    x: cx + (p.x - cx) * scale + dx,
    y: cy + (p.y - cy) * scale + dy,
  }));
}

function buildRibPaths(ribs: ManualRib[]): CPaths {
  const out: CPaths = [];
  for (const r of ribs) {
    const len = Math.hypot(r.x2 - r.x1, r.y2 - r.y1);
    if (len < 1.0) continue;
    const halfW = Math.max(0.8, r.width) * 0.5;
    const co = new ClipperLib.ClipperOffset(2.5, ARC_TOLERANCE);
    co.AddPath(
      [
        { X: Math.round(r.x1 * SCALE), Y: Math.round(r.y1 * SCALE) },
        { X: Math.round(r.x2 * SCALE), Y: Math.round(r.y2 * SCALE) },
      ],
      ClipperLib.JoinType.jtRound,
      ClipperLib.EndType.etOpenRound
    );
    const sol: CPaths = [];
    co.Execute(sol, halfW * SCALE);
    out.push(...sol);
  }
  return out;
}

function boxToCPath(b: { x1: number; y1: number; x2: number; y2: number }): CPath {
  const minX = Math.min(b.x1, b.x2);
  const maxX = Math.max(b.x1, b.x2);
  const minY = Math.min(b.y1, b.y2);
  const maxY = Math.max(b.y1, b.y2);
  return toCPath(
    ensureCCW([
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
    ])
  );
}

function loopPerimeter(loop: Loop): number {
  let len = 0;
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    len += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return len;
}

function makePocketKey(outer: Loop): string {
  const c = loopCentroid(outer);
  // Quantize to 2 mm grid so tiny rounding changes keep exclusions stable
  return `${Math.round(c.x / 2) * 2}_${Math.round(c.y / 2) * 2}`;
}

const SCALE = 1000; // 1 micron precision
const ARC_TOLERANCE = 0.008 * SCALE; // high-res 8 µm CNC fillet arcs (~12-16 segments per corner)

type CPath = ClipperLib.IntPoint[];
type CPaths = CPath[];

function toCPath(loop: Loop): CPath {
  return loop.map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) }));
}

function fromCPath(path: CPath): Loop {
  return path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));
}

function offsetPaths(
  paths: CPaths,
  deltaMm: number,
  joinType: ClipperLib.JoinType = ClipperLib.JoinType.jtMiter
): CPaths {
  if (paths.length === 0) return [];
  if (Math.abs(deltaMm) < 1e-4) return paths;
  const co = new ClipperLib.ClipperOffset(2.5, ARC_TOLERANCE);
  co.AddPaths(paths, joinType, ClipperLib.EndType.etClosedPolygon);
  const out: CPaths = [];
  co.Execute(out, deltaMm * SCALE);
  return out;
}

function booleanPaths(
  subject: CPaths,
  clip: CPaths,
  clipType: ClipperLib.ClipType
): CPaths {
  if (subject.length === 0) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length > 0) {
    c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  }
  const out: CPaths = [];
  c.Execute(
    clipType,
    out,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return out;
}

function booleanExPolygons(
  subject: CPaths,
  clip: CPaths,
  clipType: ClipperLib.ClipType
): ClipperLib.ExPolygons {
  if (subject.length === 0) return [];
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length > 0) {
    c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  }
  const tree = new ClipperLib.PolyTree();
  c.Execute(
    clipType,
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return ClipperLib.JS.PolyTreeToExPolygons(tree);
}

function pathsToExPolygons(paths: CPaths): ClipperLib.ExPolygons {
  return booleanExPolygons(paths, [], ClipperLib.ClipType.ctUnion);
}

/** Rotate a point around (cx, cy) by angleRad */
function rotatePt(p: Pt, cx: number, cy: number, cosA: number, sinA: number): Pt {
  const dx = p.x - cx;
  const dy = p.y - cy;
  return {
    x: cx + dx * cosA - dy * sinA,
    y: cy + dx * sinA + dy * cosA,
  };
}

/**
 * Subdivide a closed loop so consecutive points are roughly `maxSeg` mm apart.
 */
function sampleLoopEvenly(loop: Loop, maxSeg: number): Pt[] {
  const pts: Pt[] = [];
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.round(len / maxSeg));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      pts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }
  return pts;
}

function loopCentroid(loop: Loop): Pt {
  let sx = 0;
  let sy = 0;
  for (const p of loop) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, loop.length);
  return { x: sx / n, y: sy / n };
}

function resampleLoopByArcLength(loop: Loop, spacing: number): Pt[] {
  const n = loop.length;
  if (n < 3) return [];
  let perim = 0;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    perim += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const count = Math.max(6, Math.round(perim / spacing));
  const step = perim / count;
  const out: Pt[] = [];
  let target = 0;
  let acc = 0;
  for (let i = 0; i < n && out.length < count; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    while (target <= acc + segLen && out.length < count) {
      const t = segLen > 1e-6 ? (target - acc) / segLen : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      target += step;
    }
    acc += segLen;
  }
  return out;
}

/**
 * Generates adaptive Delaunay truss pockets inspired by Onshape Lighten:
 * - Outer contour corners & evenly sampled edges act as truss nodes
 * - Small mounting/bolt holes anchor rib intersections at their centers
 * - Large cutouts place a ring of radial truss nodes around their margin
 * - Staggered interior seed points fill open bays with balanced triangles
 * - Each triangle is inset by ribWidth / 2 to produce uniform structural ribs
 */
function generateAdaptiveTrussCells(
  part: ParsedPart,
  params: PocketParams
): CPaths {
  const cell = Math.max(12, params.cellSize);
  const rib = Math.max(1.0, params.ribWidth);
  const holeMargin = Math.max(0, params.holeMargin);
  const halfRib = rib * 0.5;
  const minDist = cell * 0.44;
  const minDist2 = minDist * minDist;

  const ang = (params.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const partCx = (part.bbox.minX + part.bbox.maxX) * 0.5;
  const partCy = (part.bbox.minY + part.bbox.maxY) * 0.5;

  const out: CPaths = [];

  for (const region of part.regions) {
    const seeds: Pt[] = [];
    const addIfSpaced = (p: Pt, d2Limit = minDist2) => {
      for (const s of seeds) {
        const dx = p.x - s.x;
        const dy = p.y - s.y;
        if (dx * dx + dy * dy < d2Limit) return false;
      }
      seeds.push(p);
      return true;
    };

    // 1. Small hole centers first (highest structural priority — ribs meet at bolts!)
    const largeHoles: Loop[] = [];
    const largeHoleKeepouts: Loop[] = [];
    const largeHoleAnchorRings: Loop[] = [];
    for (const h of region.holes) {
      const hArea = absArea(h);
      const rEq = Math.sqrt(hArea / Math.PI);
      if (rEq >= cell * 0.36) {
        largeHoles.push(h);
        const hCCW = toCPath(ensureCCW(h));
        const exp =
          holeMargin > 0.1
            ? offsetPaths([hCCW], holeMargin, ClipperLib.JoinType.jtRound)
            : [hCCW];
        for (const ep of exp) {
          largeHoleKeepouts.push(ensureCCW(fromCPath(ep)));
        }
        // Pull truss anchor nodes slightly inside the hole collar so radial ribs
        // terminate cleanly inside the curved ring without chord-vs-arc slivers.
        const anchorOffset = Math.max(0.1, holeMargin - halfRib * 1.15);
        const anchorPaths =
          anchorOffset > 0.1
            ? offsetPaths([hCCW], anchorOffset, ClipperLib.JoinType.jtRound)
            : [hCCW];
        for (const ap of anchorPaths) {
          largeHoleAnchorRings.push(ensureCCW(fromCPath(ap)));
        }
      } else {
        addIfSpaced(loopCentroid(h), (cell * 0.25) ** 2);
      }
    }

    // 2. Ring of anchor nodes inside large cutout collars (seamless radial spokes, zero chord slivers)
    for (const ringLoop of largeHoleAnchorRings) {
      const ring = resampleLoopByArcLength(ringLoop, cell * 0.92);
      for (const p of ring) {
        addIfSpaced(p, (cell * 0.35) ** 2);
      }
    }

    // 3. Outer contour vertices (preserve sharp corners) + subdivided edge nodes
    const outerLoop = ensureCCW(region.outer);
    const outerBB = computeBBox([outerLoop]);
    // Keep actual corners first
    for (const p of outerLoop) {
      addIfSpaced(p, (cell * 0.28) ** 2);
    }
    const edgeSamples = sampleLoopEvenly(outerLoop, cell * 0.95);
    for (const p of edgeSamples) {
      addIfSpaced(p, (cell * 0.35) ** 2);
    }

    // 4. Interior staggered triangular lattice nodes inside open bays
    const diag = Math.hypot(outerBB.width, outerBB.height);
    const half = diag * 0.6;
    const hStep = (cell * Math.sqrt(3)) / 2;
    const cols = Math.ceil(half / cell) + 2;
    const rows = Math.ceil(half / hStep) + 2;

    for (let r = -rows; r <= rows; r++) {
      const y = partCy + r * hStep + params.offsetY;
      const xShift = r % 2 === 0 ? 0 : cell * 0.5;
      for (let c = -cols; c <= cols; c++) {
        const x = partCx + c * cell + xShift + params.offsetX;
        const p = rotatePt({ x, y }, partCx, partCy, cosA, sinA);
        if (!pointInPolygon(p, outerLoop)) continue;
        // Skip interior points inside large hole keepouts
        let insideLarge = false;
        for (const lh of largeHoleKeepouts) {
          if (pointInPolygon(p, lh)) {
            insideLarge = true;
            break;
          }
        }
        if (insideLarge) continue;
        addIfSpaced(p, minDist2);
      }
    }

    if (seeds.length < 3) continue;

    // 5. Delaunay triangulation
    const tris = delaunayTriangulate(seeds);

    for (const t of tris) {
      const p1 = seeds[t.a];
      const p2 = seeds[t.b];
      const p3 = seeds[t.c];
      const cent = { x: (p1.x + p2.x + p3.x) / 3, y: (p1.y + p2.y + p3.y) / 3 };
      if (!pointInPolygon(cent, outerLoop)) continue;

      let insideHole = false;
      for (const lh of largeHoles) {
        if (pointInPolygon(cent, lh)) {
          insideHole = true;
          break;
        }
      }
      if (insideHole) continue;

      const cp = toCPath(ensureCCW([p1, p2, p3]));
      const shrunk = offsetPaths([cp], -halfRib, ClipperLib.JoinType.jtMiter);
      for (const sp of shrunk) {
        if (ClipperLib.Clipper.Area(sp) / (SCALE * SCALE) > 2.0) {
          out.push(sp);
        }
      }
    }
  }

  return out;
}

/** Generate pocket cell polygons covering the part bounding box */
function generatePatternCells(
  cx: number,
  cy: number,
  diag: number,
  params: PocketParams
): CPaths {
  const cell = Math.max(6, params.cellSize);
  const rib = Math.max(0.8, params.ribWidth);
  const ang = (params.angleDeg * Math.PI) / 180;
  const cosA = Math.cos(ang);
  const sinA = Math.sin(ang);
  const half = diag * 0.65;

  const ox = cx + params.offsetX;
  const oy = cy + params.offsetY;

  const rawCells: Loop[] = [];

  if (params.pattern === 'rect') {
    const pitch = cell;
    const n = Math.ceil(half / pitch) + 1;
    for (let ix = -n; ix <= n; ix++) {
      for (let iy = -n; iy <= n; iy++) {
        const x0 = cx + ix * pitch + params.offsetX;
        const y0 = cy + iy * pitch + params.offsetY;
        const sq: Loop = [
          { x: x0, y: y0 },
          { x: x0 + pitch, y: y0 },
          { x: x0 + pitch, y: y0 + pitch },
          { x: x0, y: y0 + pitch },
        ];
        rawCells.push(sq.map((p) => rotatePt(p, cx, cy, cosA, sinA)));
      }
    }
  } else if (params.pattern === 'hex') {
    // Pointy-top hexagons tiling seamlessly
    const side = cell / Math.sqrt(3);
    const dx = Math.sqrt(3) * side;
    const dy = 1.5 * side;
    const cols = Math.ceil(half / dx) + 2;
    const rows = Math.ceil(half / dy) + 2;

    for (let r = -rows; r <= rows; r++) {
      const rowShift = r % 2 === 0 ? 0 : dx * 0.5;
      for (let c = -cols; c <= cols; c++) {
        const hx = ox + c * dx + rowShift;
        const hy = oy + r * dy;
        const hex: Loop = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 3) * k + Math.PI / 6;
          hex.push(
            rotatePt(
              { x: hx + side * Math.cos(a), y: hy + side * Math.sin(a) },
              cx,
              cy,
              cosA,
              sinA
            )
          );
        }
        rawCells.push(hex);
      }
    }
  } else if (params.pattern === 'isogrid') {
    // Equilateral triangles tiling seamlessly
    const s = cell;
    const h = (s * Math.sqrt(3)) / 2;
    const cols = Math.ceil(half / s) + 2;
    const rows = Math.ceil(half / h) + 2;

    for (let r = -rows; r <= rows; r++) {
      const y0 = oy + r * h;
      const y1 = y0 + h;
      const xShift = r % 2 === 0 ? 0 : s * 0.5;
      for (let c = -cols; c <= cols; c++) {
        const x0 = ox + c * s + xShift;
        // Upward triangle
        const up: Loop = [
          { x: x0, y: y0 },
          { x: x0 + s, y: y0 },
          { x: x0 + s * 0.5, y: y1 },
        ];
        // Downward triangle
        const dn: Loop = [
          { x: x0 + s, y: y0 },
          { x: x0 + s * 1.5, y: y1 },
          { x: x0 + s * 0.5, y: y1 },
        ];
        rawCells.push(up.map((p) => rotatePt(p, cx, cy, cosA, sinA)));
        rawCells.push(dn.map((p) => rotatePt(p, cx, cy, cosA, sinA)));
      }
    }
  }

  // Inset every cell by half the rib width to create uniform structural ribs
  const halfRib = rib * 0.5;
  const out: CPaths = [];
  for (const cellLoop of rawCells) {
    const cp = toCPath(ensureCCW(cellLoop));
    const shrunk = offsetPaths([cp], -halfRib, ClipperLib.JoinType.jtMiter);
    for (const sp of shrunk) {
      if (ClipperLib.Clipper.Area(sp) / (SCALE * SCALE) > 2.0) {
        out.push(sp);
      }
    }
  }
  return out;
}

/**
 * Round internal corners of pocket ExPolygons using morphological open (inset + outset).
 * - Any razor-thin sliver narrower than 2 * radiusMm collapses during inset and is dropped.
 * - If a pocket pinches off into a main body + a tiny corner "lollipop" lobe near a hole,
 *   we drop the tiny detached sub-lobe BEFORE outsetting so it never reconnects into a
 *   fragile keyhole/pinch-neck!
 */
function applyCornerFilletEx(
  exPolys: ClipperLib.ExPolygons,
  radiusMm: number
): CPaths {
  if (exPolys.length === 0) return [];
  if (radiusMm < 0.08) {
    return ClipperLib.JS.ExPolygonsToPaths(exPolys);
  }
  const minSubLobeMm2 = Math.max(3.5, radiusMm * radiusMm * 0.9);
  const out: CPaths = [];
  for (const ex of exPolys) {
    const groupPaths: CPaths = [ex.outer, ...ex.holes];
    const inset = offsetPaths(groupPaths, -radiusMm, ClipperLib.JoinType.jtRound);
    if (inset.length === 0) {
      // Un-machinable sliver narrower than 2*filletRadius — drop it cleanly!
      continue;
    }

    // Separate surviving positive outer lobes from inner island holes
    const positiveLobes = inset.filter((p) => ClipperLib.Clipper.Area(p) > 0);
    const negativeHoles = inset.filter((p) => ClipperLib.Clipper.Area(p) < 0);
    if (positiveLobes.length === 0) continue;

    // Filter out tiny pinched-off "lollipop" lobes before outsetting so they can't kiss back
    let keptLobes = positiveLobes;
    if (positiveLobes.length > 1) {
      const areas = positiveLobes.map((p) => ClipperLib.Clipper.Area(p) / (SCALE * SCALE));
      const maxA = Math.max(...areas);
      keptLobes = positiveLobes.filter(
        (_, i) => areas[i] >= minSubLobeMm2 && areas[i] >= maxA * 0.25
      );
      if (keptLobes.length === 0) {
        keptLobes = [positiveLobes[areas.indexOf(maxA)]];
      }
    }

    const outset = offsetPaths([...keptLobes, ...negativeHoles], radiusMm, ClipperLib.JoinType.jtRound);
    if (outset.length > 0) {
      out.push(...outset);
    }
  }
  return out;
}

function cleanLoop(path: CPath, isOuter: boolean): Loop | null {
  const cleaned = ClipperLib.Clipper.CleanPolygon(path, 0.008 * SCALE);
  const src = cleaned.length >= 3 ? cleaned : path;
  if (src.length < 3) return null;
  const loop = fromCPath(src);
  return isOuter ? ensureCCW(loop) : ensureCW(loop);
}

function exPolygonAreaMm2(ex: ClipperLib.ExPolygon): number {
  let a = Math.abs(ClipperLib.Clipper.Area(ex.outer));
  for (const h of ex.holes) {
    a -= Math.abs(ClipperLib.Clipper.Area(h));
  }
  return Math.max(0, a / (SCALE * SCALE));
}

export function computePockets(
  part: ParsedPart,
  params: PocketParams,
  extras: PocketExtras = {}
): PocketResult {
  const warnings: string[] = [];
  const wallMargin = Math.max(0.5, params.wallMargin);
  const holeMargin = Math.max(0, params.holeMargin);
  const filletR = Math.max(0, params.filletRadius);
  const minArea = Math.max(0, params.minPocketArea);
  const endmillDia = Math.max(0, params.endmillDia ?? 0);
  const thickness = Math.max(0.2, params.thickness);
  const effectiveDepth =
    params.mode === 'through'
      ? thickness
      : Math.max(0.1, Math.min(params.pocketDepth, thickness - 0.1));
  const keepouts = (extras.keepouts ?? []).filter((k) => !k.hidden);
  const excludedSet = new Set(extras.excludedIds ?? []);
  const manualRibs = (extras.ribs ?? []).filter((r) => !r.hidden);
  const rawDenseZones = (extras.denseZones ?? []).filter((d) => !d.hidden);
  const validDenseZones = rawDenseZones
    .map((d) => ({ zone: d, path: denseZoneToCPath(d), pct: getDensePct(d) }))
    .filter((item): item is { zone: DenseZone; path: CPath; pct: number } => item.path !== null);
  const pocketEditMap = new Map<string, PocketEdit>();
  for (const pe of extras.pocketEdits ?? []) {
    if (pe && typeof pe.id === 'string') {
      pocketEditMap.set(pe.id, pe);
    }
  }

  if (params.mode === 'blind' && params.pocketDepth >= thickness) {
    warnings.push(
      `Adâncimea pocket-ului (${params.pocketDepth.toFixed(2)} mm) ≥ grosimea plăcii (${thickness.toFixed(2)} mm). Folosește modul "Through" sau micșorează adâncimea.`
    );
  }

  if (endmillDia > 0.2 && filletR < endmillDia * 0.5 - 0.02) {
    warnings.push(
      `Fillet-ul (${filletR.toFixed(2)} mm) e mai mic decât raza frezei (${(endmillDia * 0.5).toFixed(2)} mm pentru Ø${endmillDia.toFixed(2)} mm). Crește raza pentru frezare curată.`
    );
  }

  const manualKeepoutPaths: CPaths = keepouts
    .map(keepoutToCPath)
    .filter((p): p is CPath => p !== null);

  const manualRibPaths: CPaths = buildRibPaths(manualRibs);

  // Build original solid Clipper paths & safe zone Clipper paths
  const originalSolidPaths: CPaths = [];
  const allSafePaths: CPaths = [];
  let originalAreaMm2 = 0;

  for (const region of part.regions) {
    const outerCCW = ensureCCW(region.outer);
    const outerArea = absArea(outerCCW);
    const holesArea = region.holes.reduce((s, h) => s + absArea(h), 0);
    originalAreaMm2 += Math.max(0, outerArea - holesArea);

    const outerPath = toCPath(outerCCW);
    originalSolidPaths.push(outerPath);
    for (const h of region.holes) {
      originalSolidPaths.push(toCPath(ensureCW(h)));
    }

    let safe = offsetPaths([outerPath], -wallMargin, ClipperLib.JoinType.jtRound);
    const holeKeepouts: CPaths = [];
    if (region.holes.length > 0) {
      for (const h of region.holes) {
        const hCCW = ensureCCW(h);
        const hc = toCPath(hCCW);
        const expanded =
          holeMargin > 0.05
            ? offsetPaths([hc], holeMargin, ClipperLib.JoinType.jtRound)
            : [hc];
        holeKeepouts.push(...expanded);
      }
    }
    const combinedKeepouts = [...holeKeepouts, ...manualKeepoutPaths, ...manualRibPaths];
    if (combinedKeepouts.length > 0) {
      safe = booleanPaths(safe, combinedKeepouts, ClipperLib.ClipType.ctDifference);
    }
    allSafePaths.push(...safe);
  }

  const safeEx = pathsToExPolygons(allSafePaths);
  const safeZones: PocketPolygon[] = safeEx
    .map((ex) => {
      const outer = cleanLoop(ex.outer, true);
      if (!outer) return null;
      const islands = ex.holes
        .map((h) => cleanLoop(h, false))
        .filter((l): l is Loop => l !== null);
      return {
        id: makePocketKey(outer),
        areaMm2: exPolygonAreaMm2(ex),
        outer,
        islands,
      };
    })
    .filter((p): p is PocketPolygon => p !== null);

  if (safeZones.length === 0) {
    warnings.push(
      'Zona sigură pentru pocket este goală. Redu "Margine perete", "Margine găuri" sau șterge zonele solide.'
    );
  }

  // Helper to clip a given safe region against a pocket pattern
  const clipWithPattern = (safeRegion: CPaths, p: PocketParams): ClipperLib.ExPolygons => {
    if (safeRegion.length === 0) return [];
    if (p.pattern === 'offset') {
      return pathsToExPolygons(safeRegion);
    }
    if (p.pattern === 'topology') {
      const topo = extras.topoData ?? null;
      const cfg = extras.topoConfig;
      const combineMode = cfg?.combineMode ?? 'combined';
      const infillPattern = cfg?.infillPattern ?? 'isogrid';
      const lowStressCutout = cfg?.lowStressCutout ?? true;
      const loops = extras.topoVoidLoops ?? topo?.voidLoops ?? [];

      // Helper to extract exact even-odd void polygons from Marching Squares contours
      const getVoidPaths = (): CPaths => {
        if (loops.length === 0) return [];
        const rawPaths: CPaths = [];
        for (const l of loops) {
          if (l.length >= 3) rawPaths.push(toCPath(l));
        }
        if (rawPaths.length === 0) return [];
        const c = new ClipperLib.Clipper();
        c.AddPaths(rawPaths, ClipperLib.PolyType.ptSubject, true);
        const vp: CPaths = [];
        c.Execute(
          ClipperLib.ClipType.ctUnion,
          vp,
          ClipperLib.PolyFillType.pftEvenOdd,
          ClipperLib.PolyFillType.pftEvenOdd
        );
        return vp;
      };

      // Mode 1: Pure organic SIMP topology voids
      if (combineMode === 'organic' || !topo) {
        const voidPaths = getVoidPaths();
        if (voidPaths.length === 0) return [];
        return booleanExPolygons(safeRegion, voidPaths, ClipperLib.ClipType.ctIntersection);
      }

      const smoothR = Math.max(1.5, topo.dx * 0.45);
      const collarHalf = Math.max(1.2, p.ribWidth * 0.45);

      // Mode 2: Real stress-graded CNC pocketing across the entire plate (zero giant empty holes)
      if (combineMode === 'graded') {
        const peakZone = buildTopoZonePaths(topo, (_, ns) => ns >= 0.78, smoothR);
        const highZone = buildTopoZonePaths(topo, (_, ns) => ns >= 0.5 && ns < 0.78, smoothR);
        const medZone = buildTopoZonePaths(topo, (_, ns) => ns >= 0.28 && ns < 0.5, smoothR);

        // Peak stress corners stay 100% solid (reinforced hubs!)
        const claimedPeak =
          peakZone.length > 0 ? offsetPaths(peakZone, collarHalf * 0.5, ClipperLib.JoinType.jtRound) : [];
        const highSafe =
          highZone.length > 0
            ? booleanPaths(
                booleanPaths(safeRegion, highZone, ClipperLib.ClipType.ctIntersection),
                claimedPeak,
                ClipperLib.ClipType.ctDifference
              )
            : [];
        const claimedHigh =
          highZone.length > 0
            ? booleanPaths(
                claimedPeak,
                offsetPaths(highZone, collarHalf, ClipperLib.JoinType.jtRound),
                ClipperLib.ClipType.ctUnion
              )
            : claimedPeak;
        const medSafe =
          medZone.length > 0
            ? booleanPaths(
                booleanPaths(safeRegion, medZone, ClipperLib.ClipType.ctIntersection),
                claimedHigh,
                ClipperLib.ClipType.ctDifference
              )
            : [];
        const claimedMed =
          medZone.length > 0
            ? booleanPaths(
                claimedHigh,
                offsetPaths(medZone, collarHalf, ClipperLib.JoinType.jtRound),
                ClipperLib.ClipType.ctUnion
              )
            : claimedHigh;
        const lowSafe =
          claimedMed.length > 0
            ? booleanPaths(safeRegion, claimedMed, ClipperLib.ClipType.ctDifference)
            : safeRegion;

        const out: ClipperLib.ExPolygons = [];
        out.push(
          ...clipWithPattern(highSafe, {
            ...p,
            pattern: infillPattern,
            ribWidth: Math.min(18, Math.max(2.5, p.ribWidth * 1.45)),
            cellSize: Math.max(14, p.cellSize * 0.86),
          })
        );
        out.push(
          ...clipWithPattern(medSafe, {
            ...p,
            pattern: infillPattern,
            ribWidth: Math.max(2.0, p.ribWidth * 1.05),
            cellSize: Math.max(14, p.cellSize),
          })
        );
        out.push(
          ...clipWithPattern(lowSafe, {
            ...p,
            pattern: infillPattern,
            ribWidth: Math.max(2.0, p.ribWidth * 0.72),
            cellSize: Math.min(95, p.cellSize * 1.28),
          })
        );
        return out;
      }

      // Mode 3 (DEFAULT): COMBINED — hollow low-stress dead zones completely (true topology opt)
      // AND pocket the heavy load-bearing A-frame/truss core with stress-graded CNC cells!
      const voidPaths = lowStressCutout ? getVoidPaths() : [];
      const voidClipped =
        voidPaths.length > 0
          ? booleanPaths(safeRegion, voidPaths, ClipperLib.ClipType.ctIntersection)
          : [];
      const voidCollar =
        voidPaths.length > 0
          ? offsetPaths(voidPaths, Math.max(2.0, p.ribWidth * 0.75), ClipperLib.JoinType.jtRound)
          : [];
      const coreSafe =
        voidCollar.length > 0
          ? booleanPaths(safeRegion, voidCollar, ClipperLib.ClipType.ctDifference)
          : safeRegion;

      // Protect peak red/orange von Mises stress concentrations inside the load-bearing core
      const peakSolid = buildTopoZonePaths(topo, (_, ns) => ns >= 0.72, smoothR * 0.85);
      const medHeavy = buildTopoZonePaths(topo, (_, ns) => ns >= 0.45 && ns < 0.72, smoothR * 0.85);

      const coreAvailable =
        peakSolid.length > 0
          ? booleanPaths(coreSafe, peakSolid, ClipperLib.ClipType.ctDifference)
          : coreSafe;
      const coreHeavySafe =
        medHeavy.length > 0
          ? booleanPaths(coreAvailable, medHeavy, ClipperLib.ClipType.ctIntersection)
          : [];
      const coreHeavyCollar =
        medHeavy.length > 0
          ? offsetPaths(medHeavy, collarHalf, ClipperLib.JoinType.jtRound)
          : [];
      const coreStdSafe =
        coreHeavyCollar.length > 0
          ? booleanPaths(coreAvailable, coreHeavyCollar, ClipperLib.ClipType.ctDifference)
          : coreAvailable;

      const out: ClipperLib.ExPolygons = [];
      if (voidClipped.length > 0) {
        out.push(...pathsToExPolygons(voidClipped));
      }
      if (coreHeavySafe.length > 0) {
        out.push(
          ...clipWithPattern(coreHeavySafe, {
            ...p,
            pattern: infillPattern,
            ribWidth: Math.min(18, Math.max(2.5, p.ribWidth * 1.28)),
            cellSize: Math.max(14, p.cellSize * 0.88),
          })
        );
      }
      if (coreStdSafe.length > 0) {
        out.push(
          ...clipWithPattern(coreStdSafe, {
            ...p,
            pattern: infillPattern,
            ribWidth: Math.max(2.0, p.ribWidth),
            cellSize: Math.max(14, p.cellSize),
          })
        );
      }
      return out;
    }
    if (p.pattern === 'truss') {
      const trussCells = generateAdaptiveTrussCells(part, p);
      return booleanExPolygons(safeRegion, trussCells, ClipperLib.ClipType.ctIntersection);
    }
    const cx = (part.bbox.minX + part.bbox.maxX) * 0.5;
    const cy = (part.bbox.minY + part.bbox.maxY) * 0.5;
    const diag = Math.hypot(part.bbox.width, part.bbox.height);
    const patternCells = generatePatternCells(cx, cy, diag, p);
    return booleanExPolygons(safeRegion, patternCells, ClipperLib.ClipType.ctIntersection);
  };

  // Generate raw pockets (splitting normal vs graded high-density reinforced zones)
  let rawPocketEx: ClipperLib.ExPolygons = [];
  if (params.pattern === 'topology' || validDenseZones.length === 0) {
    rawPocketEx = clipWithPattern(allSafePaths, params);
  } else {
    // Group overlapping zones by densityPct (highest density takes precedence on overlap)
    const buckets = new Map<number, CPaths>();
    for (const item of validDenseZones) {
      const bucketKey = Math.round(item.pct / 10) * 10;
      const arr = buckets.get(bucketKey) ?? [];
      arr.push(item.path);
      buckets.set(bucketKey, arr);
    }
    const sortedPctLevels = Array.from(buckets.keys()).sort((a, b) => b - a);
    const collarHalf = Math.max(1.2, params.ribWidth * 0.35);

    let claimedOuter: CPaths = [];
    const combined: ClipperLib.ExPolygons = [];

    for (const pct of sortedPctLevels) {
      const union = booleanPaths(buckets.get(pct)!, [], ClipperLib.ClipType.ctUnion);
      const outer = offsetPaths(union, collarHalf, ClipperLib.JoinType.jtRound);
      const inner = offsetPaths(union, -collarHalf, ClipperLib.JoinType.jtRound);
      let zoneSafe = booleanPaths(allSafePaths, inner, ClipperLib.ClipType.ctIntersection);
      if (claimedOuter.length > 0) {
        zoneSafe = booleanPaths(zoneSafe, claimedOuter, ClipperLib.ClipType.ctDifference);
      }

      const factor = 1 + pct / 100;
      const denseParams: PocketParams = {
        ...params,
        pattern: params.pattern === 'offset' ? 'isogrid' : params.pattern,
        ribWidth: Math.min(20, Math.max(2.0, params.ribWidth * factor)),
        cellSize: Math.max(12, params.cellSize / Math.sqrt(factor)),
      };
      combined.push(...clipWithPattern(zoneSafe, denseParams));
      claimedOuter =
        claimedOuter.length === 0
          ? outer
          : booleanPaths(claimedOuter, outer, ClipperLib.ClipType.ctUnion);
    }

    const normalSafe = booleanPaths(allSafePaths, claimedOuter, ClipperLib.ClipType.ctDifference);
    combined.push(...clipWithPattern(normalSafe, params));
    rawPocketEx = combined;
  }

  // Apply CNC corner fillet rounding and rebuild clean ExPolygons
  const filletedPaths = applyCornerFilletEx(rawPocketEx, filletR);
  const filletedEx = pathsToExPolygons(filletedPaths);

  const basePockets: PocketPolygon[] = [];
  const excludedPockets: PocketPolygon[] = [];
  let droppedSlivers = 0;

  // Drop slender needle slivers whose hydraulic width (2*area/perim) is too narrow for clean CNC milling
  const minHydraulicWidth = Math.max(0.8, filletR * 0.85);

  for (const ex of filletedEx) {
    const area = exPolygonAreaMm2(ex);
    if (area < minArea) {
      if (area > 1) droppedSlivers++;
      continue;
    }
    const outer = cleanLoop(ex.outer, true);
    if (!outer) continue;
    const perim = loopPerimeter(outer);
    if (perim > 1 && (2 * area) / perim < minHydraulicWidth) {
      droppedSlivers++;
      continue;
    }
    const islands = ex.holes
      .map((h) => cleanLoop(h, false))
      .filter((l): l is Loop => l !== null && absArea(l) > 0.5);

    const id = makePocketKey(outer);
    const poly: PocketPolygon = { id, areaMm2: area, outer, islands };

    if (excludedSet.has(id)) {
      excludedPockets.push(poly);
      continue;
    }
    basePockets.push(poly);
  }

  // Apply per-pocket Scale / Move edits (with optional neighbor push/carve!)
  let finalPockets: PocketPolygon[] = basePockets;
  if (pocketEditMap.size > 0) {
    const neighborHalos: Array<{ ownerId: string; paths: CPaths }> = [];
    const transformedMap = new Map<string, PocketPolygon>();

    for (const pk of basePockets) {
      const edit = pocketEditMap.get(pk.id);
      if (!edit) continue;
      const sc = Math.max(0.3, Math.min(1.3, edit.scale));
      const dx = edit.dx || 0;
      const dy = edit.dy || 0;
      if (Math.abs(sc - 1) < 1e-3 && Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) continue;

      const pivot = edit.scalePivot ?? loopCentroid(pk.outer);
      const tOuter = toCPath(ensureCCW(transformLoop(pk.outer, pivot.x, pivot.y, sc, dx, dy)));
      const tIslands = pk.islands.map((isl) =>
        toCPath(ensureCW(transformLoop(isl, pivot.x, pivot.y, sc, dx, dy)))
      );
      const clippedEx = booleanExPolygons(
        [tOuter, ...tIslands],
        allSafePaths,
        ClipperLib.ClipType.ctIntersection
      );
      if (clippedEx.length === 0) continue;

      // Pick the largest surviving clipped piece for this pocket id
      let best = clippedEx[0];
      let bestA = exPolygonAreaMm2(best);
      for (let i = 1; i < clippedEx.length; i++) {
        const a = exPolygonAreaMm2(clippedEx[i]);
        if (a > bestA) {
          bestA = a;
          best = clippedEx[i];
        }
      }
      const cleanOut = cleanLoop(best.outer, true);
      if (!cleanOut || bestA < 4) continue;
      const cleanIsl = best.holes
        .map((h) => cleanLoop(h, false))
        .filter((l): l is Loop => l !== null && absArea(l) > 0.5);

      transformedMap.set(pk.id, {
        id: pk.id,
        areaMm2: bestA,
        outer: cleanOut,
        islands: cleanIsl,
      });

      if (edit.affectNeighbors) {
        const halo = offsetPaths(
          [toCPath(cleanOut)],
          Math.max(1.5, params.ribWidth),
          ClipperLib.JoinType.jtRound
        );
        if (halo.length > 0) {
          neighborHalos.push({ ownerId: pk.id, paths: halo });
        }
      }
    }

    const nextList: PocketPolygon[] = [];
    for (const pk of basePockets) {
      const candidate = transformedMap.get(pk.id) ?? pk;
      const applicableHalos = neighborHalos
        .filter((h) => h.ownerId !== pk.id)
        .flatMap((h) => h.paths);

      if (applicableHalos.length === 0) {
        nextList.push(candidate);
        continue;
      }

      const rawCarved = booleanExPolygons(
        [toCPath(candidate.outer), ...candidate.islands.map(toCPath)],
        applicableHalos,
        ClipperLib.ClipType.ctDifference
      );
      if (rawCarved.length === 0) continue;

      const carvedFilleted = pathsToExPolygons(applyCornerFilletEx(rawCarved, filletR));
      for (const cf of carvedFilleted) {
        const a = exPolygonAreaMm2(cf);
        if (a < Math.max(8, minArea * 0.5)) continue;
        const cOut = cleanLoop(cf.outer, true);
        if (!cOut) continue;
        const cPerim = loopPerimeter(cOut);
        if (cPerim > 1 && (2 * a) / cPerim < minHydraulicWidth * 0.85) continue;
        const cIsl = cf.holes
          .map((h) => cleanLoop(h, false))
          .filter((l): l is Loop => l !== null && absArea(l) > 0.5);
        nextList.push({ id: pk.id, areaMm2: a, outer: cOut, islands: cIsl });
      }
    }
    finalPockets = nextList;
  }

  const acceptedPocketPaths: CPaths = [];
  for (const pk of finalPockets) {
    acceptedPocketPaths.push(toCPath(pk.outer));
    for (const isl of pk.islands) {
      acceptedPocketPaths.push(toCPath(isl));
    }
  }

  if (droppedSlivers > 0) {
    warnings.push(
      `${droppedSlivers} pocket-uri foarte mici (< ${minArea} mm²) au fost eliminate automat.`
    );
  }

  // Compute EXACT remaining top-face solid via Clipper boolean difference
  let solidAfterEx = booleanExPolygons(
    originalSolidPaths,
    acceptedPocketPaths,
    ClipperLib.ClipType.ctDifference
  );

  // In Topology Opt + Through mode, automatically connect any floating hole bosses
  // (e.g. unloaded or weakly-linked mounting holes sliced off by thresholding/fillet)
  // straight to the nearest main solid body with a smoothly filleted structural rib!
  if (params.pattern === 'topology' && params.mode === 'through' && solidAfterEx.length > part.regions.length) {
    const sortedEx = [...solidAfterEx].sort(
      (a, b) => exPolygonAreaMm2(b) - exPolygonAreaMm2(a)
    );
    const mainBodies = sortedEx.slice(0, part.regions.length);
    const detachedIslands = sortedEx.slice(part.regions.length);
    const bridgeW = Math.max(6.5, filletR * 2.1, Math.min(12, wallMargin * 0.9));

    const autoBridges: ManualRib[] = [];
    const mainPts: Pt[] = [];
    for (const mb of mainBodies) {
      const mLoop = fromCPath(mb.outer);
      const step = Math.max(1, Math.floor(mLoop.length / 180));
      for (let i = 0; i < mLoop.length; i += step) mainPts.push(mLoop[i]);
      for (const h of mb.holes) {
        const hl = fromCPath(h);
        const hStep = Math.max(1, Math.floor(hl.length / 90));
        for (let i = 0; i < hl.length; i += hStep) mainPts.push(hl[i]);
      }
    }

    for (let idx = 0; idx < detachedIslands.length; idx++) {
      const islLoop = fromCPath(detachedIslands[idx].outer);
      let bestA = islLoop[0];
      let bestB = mainPts[0];
      let bestD2 = Infinity;
      const iStep = Math.max(1, Math.floor(islLoop.length / 48));
      for (let i = 0; i < islLoop.length; i += iStep) {
        const a = islLoop[i];
        for (let j = 0; j < mainPts.length; j++) {
          const b = mainPts[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestA = a;
            bestB = b;
          }
        }
      }
      if (bestA && bestB && Number.isFinite(bestD2)) {
        // Extend slightly inward into both solid bodies for seamless boolean union
        const vx = bestB.x - bestA.x;
        const vy = bestB.y - bestA.y;
        const vl = Math.hypot(vx, vy) || 1;
        const pad = Math.min(2.0, bridgeW * 0.35);
        autoBridges.push({
          id: `auto_br_${idx}`,
          x1: bestA.x - (vx / vl) * pad,
          y1: bestA.y - (vy / vl) * pad,
          x2: bestB.x + (vx / vl) * pad,
          y2: bestB.y + (vy / vl) * pad,
          width: bridgeW,
        });
      }
    }

    if (autoBridges.length > 0) {
      const bridgePaths = buildRibPaths(autoBridges);
      const bridgedRaw = booleanPaths(
        acceptedPocketPaths,
        bridgePaths,
        ClipperLib.ClipType.ctDifference
      );
      const bridgedEx = pathsToExPolygons(applyCornerFilletEx(pathsToExPolygons(bridgedRaw), filletR));
      const rebuiltPockets: PocketPolygon[] = [];
      const rebuiltPaths: CPaths = [];
      for (const ex of bridgedEx) {
        const a = exPolygonAreaMm2(ex);
        if (a < Math.max(12, minArea * 0.5)) continue;
        const outer = cleanLoop(ex.outer, true);
        if (!outer) continue;
        const islands = ex.holes
          .map((h) => cleanLoop(h, false))
          .filter((l): l is Loop => l !== null && absArea(l) > 0.5);
        rebuiltPockets.push({ id: makePocketKey(outer), areaMm2: a, outer, islands });
        rebuiltPaths.push(toCPath(outer));
        for (const isl of islands) rebuiltPaths.push(toCPath(isl));
      }
      if (rebuiltPockets.length > 0) {
        finalPockets = rebuiltPockets;
        acceptedPocketPaths.length = 0;
        acceptedPocketPaths.push(...rebuiltPaths);
        solidAfterEx = booleanExPolygons(
          originalSolidPaths,
          acceptedPocketPaths,
          ClipperLib.ClipType.ctDifference
        );
      }
    }
  }

  const solidAfter: PartRegion[] = [];
  let finalTopAreaMm2 = 0;

  for (const ex of solidAfterEx) {
    const outer = cleanLoop(ex.outer, true);
    if (!outer) continue;
    const holes = ex.holes
      .map((h) => cleanLoop(h, false))
      .filter((l): l is Loop => l !== null && absArea(l) > 0.1);
    solidAfter.push({ outer, holes });
    finalTopAreaMm2 += exPolygonAreaMm2(ex);
  }

  if (params.mode === 'through' && solidAfter.length > part.regions.length) {
    const detached = solidAfter.length - part.regions.length;
    warnings.push(
      `Atenție: ${detached} ${detached === 1 ? 'insulă este izolată' : 'insule sunt izolate'} în modul Through (bosaje de găuri fără nervură de legătură). Schimbă pe modul Blind sau ajustează modelul/celula.`
    );
  }

  const pocketAreaMm2 = Math.max(0, originalAreaMm2 - finalTopAreaMm2);

  // Total CNC / laser cut perimeter (outer + original holes + active pockets & islands)
  let cutLengthMm = 0;
  for (const reg of part.regions) {
    cutLengthMm += loopPerimeter(reg.outer);
    for (const h of reg.holes) cutLengthMm += loopPerimeter(h);
  }
  for (const pk of finalPockets) {
    cutLengthMm += loopPerimeter(pk.outer);
    for (const isl of pk.islands) cutLengthMm += loopPerimeter(isl);
  }

  const mat = MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];
  const originalVolumeMm3 = originalAreaMm2 * thickness;
  const removedVolumeMm3 = pocketAreaMm2 * effectiveDepth;
  const finalVolumeMm3 = Math.max(0, originalVolumeMm3 - removedVolumeMm3);

  const originalWeightG = (originalVolumeMm3 / 1000) * mat.densityGcm3;
  const finalWeightG = (finalVolumeMm3 / 1000) * mat.densityGcm3;
  const savedWeightG = originalWeightG - finalWeightG;
  const savedPercent = originalWeightG > 0 ? (savedWeightG / originalWeightG) * 100 : 0;

  return {
    safeZones,
    pockets: finalPockets,
    excludedPockets,
    solidAfter,
    stats: {
      originalAreaMm2,
      pocketAreaMm2,
      finalTopAreaMm2,
      originalVolumeMm3,
      finalVolumeMm3,
      originalWeightG,
      finalWeightG,
      savedWeightG,
      savedPercent,
      pocketCount: finalPockets.length,
      cutLengthMm,
    },
    warnings,
  };
}
