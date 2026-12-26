import ClipperLib from 'clipper-lib';
import {
  MATERIAL_PRESETS,
  type DenseZone,
  type KeepoutBox,
  type Loop,
  type ManualRib,
  type ParsedPart,
  type PartRegion,
  type PocketParams,
  type PocketPolygon,
  type PocketResult,
  type Pt,
} from '../types';
import { delaunayTriangulate } from './delaunay';
import { absArea, computeBBox, ensureCCW, ensureCW, pointInPolygon } from './math';

export interface PocketExtras {
  keepouts?: KeepoutBox[];
  excludedIds?: string[];
  ribs?: ManualRib[];
  denseZones?: DenseZone[];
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
const ARC_TOLERANCE = 0.025 * SCALE; // silky-smooth CNC fillet arcs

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
  const cleaned = ClipperLib.Clipper.CleanPolygon(path, 0.025 * SCALE);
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
  const keepouts = extras.keepouts ?? [];
  const excludedSet = new Set(extras.excludedIds ?? []);
  const manualRibs = extras.ribs ?? [];
  const denseZones = (extras.denseZones ?? []).filter(
    (d) => Math.abs(d.x2 - d.x1) > 4 && Math.abs(d.y2 - d.y1) > 4
  );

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
    .filter((k) => Math.abs(k.x2 - k.x1) > 0.5 && Math.abs(k.y2 - k.y1) > 0.5)
    .map(boxToCPath);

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

  // Generate raw pockets (splitting normal vs high-density reinforced zones if present)
  let rawPocketEx: ClipperLib.ExPolygons = [];
  if (denseZones.length === 0) {
    rawPocketEx = clipWithPattern(allSafePaths, params);
  } else {
    const denseRaw = denseZones.map(boxToCPath);
    const denseUnion = booleanPaths(denseRaw, [], ClipperLib.ClipType.ctUnion);
    const collarHalf = Math.max(1.2, params.ribWidth * 0.35);
    const denseOuter = offsetPaths(denseUnion, collarHalf, ClipperLib.JoinType.jtRound);
    const denseInner = offsetPaths(denseUnion, -collarHalf, ClipperLib.JoinType.jtRound);

    const normalSafe = booleanPaths(allSafePaths, denseOuter, ClipperLib.ClipType.ctDifference);
    const denseSafe = booleanPaths(allSafePaths, denseInner, ClipperLib.ClipType.ctIntersection);

    const avgFactor =
      denseZones.reduce((acc, d) => acc + Math.max(1.2, d.factor || 1.6), 0) /
      denseZones.length;
    const denseParams: PocketParams = {
      ...params,
      // If base pattern is hollow 'offset', reinforce with a sturdy isogrid inside dense zone
      pattern: params.pattern === 'offset' ? 'isogrid' : params.pattern,
      ribWidth: Math.min(18, Math.max(2.0, params.ribWidth * avgFactor)),
      cellSize: Math.max(14, params.cellSize / Math.sqrt(avgFactor)),
    };

    const normalEx = clipWithPattern(normalSafe, params);
    const denseEx = clipWithPattern(denseSafe, denseParams);
    rawPocketEx = [...normalEx, ...denseEx];
  }

  // Apply CNC corner fillet rounding and rebuild clean ExPolygons
  const filletedPaths = applyCornerFilletEx(rawPocketEx, filletR);
  const filletedEx = pathsToExPolygons(filletedPaths);

  const finalPockets: PocketPolygon[] = [];
  const excludedPockets: PocketPolygon[] = [];
  const acceptedPocketPaths: CPaths = [];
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

    finalPockets.push(poly);
    acceptedPocketPaths.push(toCPath(outer));
    for (const isl of islands) {
      acceptedPocketPaths.push(toCPath(isl));
    }
  }

  if (droppedSlivers > 0) {
    warnings.push(
      `${droppedSlivers} pocket-uri foarte mici (< ${minArea} mm²) au fost eliminate automat.`
    );
  }

  // Compute EXACT remaining top-face solid via Clipper boolean difference
  const solidAfterEx = booleanExPolygons(
    originalSolidPaths,
    acceptedPocketPaths,
    ClipperLib.ClipType.ctDifference
  );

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
