import ClipperLib from 'clipper-lib';
import {
  MATERIAL_PRESETS,
  type Loop,
  type ParsedPart,
  type PartRegion,
  type PocketParams,
  type PocketPolygon,
  type PocketResult,
  type Pt,
} from '../types';
import { absArea, ensureCCW, ensureCW } from './math';

const SCALE = 1000; // 1 micron precision
const ARC_TOLERANCE = 0.08 * SCALE; // smooth CNC fillet arcs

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

/** Round internal corners of pocket ExPolygons using morphological open (inset + outset) */
function applyCornerFilletEx(
  exPolys: ClipperLib.ExPolygons,
  radiusMm: number
): CPaths {
  if (exPolys.length === 0) return [];
  if (radiusMm < 0.08) {
    return ClipperLib.JS.ExPolygonsToPaths(exPolys);
  }
  const out: CPaths = [];
  for (const ex of exPolys) {
    const groupPaths: CPaths = [ex.outer, ...ex.holes];
    const inset = offsetPaths(groupPaths, -radiusMm, ClipperLib.JoinType.jtRound);
    if (inset.length === 0) {
      // Pocket is narrower than 2*filletRadius — keep original without erasing it
      out.push(...groupPaths);
      continue;
    }
    const outset = offsetPaths(inset, radiusMm, ClipperLib.JoinType.jtRound);
    if (outset.length === 0) {
      out.push(...groupPaths);
    } else {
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

export function computePockets(part: ParsedPart, params: PocketParams): PocketResult {
  const warnings: string[] = [];
  const wallMargin = Math.max(0.5, params.wallMargin);
  const holeMargin = Math.max(0, params.holeMargin);
  const filletR = Math.max(0, params.filletRadius);
  const minArea = Math.max(0, params.minPocketArea);
  const thickness = Math.max(0.2, params.thickness);
  const effectiveDepth =
    params.mode === 'through'
      ? thickness
      : Math.max(0.1, Math.min(params.pocketDepth, thickness - 0.1));

  if (params.mode === 'blind' && params.pocketDepth >= thickness) {
    warnings.push(
      `Adâncimea pocket-ului (${params.pocketDepth.toFixed(2)} mm) ≥ grosimea plăcii (${thickness.toFixed(2)} mm). Folosește modul "Through" sau micșorează adâncimea.`
    );
  }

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
    if (region.holes.length > 0) {
      const keepouts: CPaths = [];
      for (const h of region.holes) {
        const hCCW = ensureCCW(h);
        const hc = toCPath(hCCW);
        const expanded =
          holeMargin > 0.05
            ? offsetPaths([hc], holeMargin, ClipperLib.JoinType.jtRound)
            : [hc];
        keepouts.push(...expanded);
      }
      if (keepouts.length > 0) {
        safe = booleanPaths(safe, keepouts, ClipperLib.ClipType.ctDifference);
      }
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
      return { outer, islands };
    })
    .filter((p): p is PocketPolygon => p !== null);

  if (safeZones.length === 0) {
    warnings.push(
      'Zona sigură pentru pocket este goală. Încearcă să reduci "Margine perete" sau "Margine găuri".'
    );
  }

  // Generate raw pockets as proper ExPolygons (with optional solid islands inside!)
  let rawPocketEx: ClipperLib.ExPolygons = [];
  if (params.pattern === 'offset') {
    rawPocketEx = safeEx;
  } else {
    const cx = (part.bbox.minX + part.bbox.maxX) * 0.5;
    const cy = (part.bbox.minY + part.bbox.maxY) * 0.5;
    const diag = Math.hypot(part.bbox.width, part.bbox.height);
    const patternCells = generatePatternCells(cx, cy, diag, params);
    rawPocketEx = booleanExPolygons(
      allSafePaths,
      patternCells,
      ClipperLib.ClipType.ctIntersection
    );
  }

  // Apply CNC corner fillet rounding and rebuild clean ExPolygons
  const filletedPaths = applyCornerFilletEx(rawPocketEx, filletR);
  const filletedEx = pathsToExPolygons(filletedPaths);

  const finalPockets: PocketPolygon[] = [];
  const acceptedPocketPaths: CPaths = [];
  let droppedSlivers = 0;

  for (const ex of filletedEx) {
    const area = exPolygonAreaMm2(ex);
    if (area < minArea) {
      if (area > 1) droppedSlivers++;
      continue;
    }
    const outer = cleanLoop(ex.outer, true);
    if (!outer) continue;
    const islands = ex.holes
      .map((h) => cleanLoop(h, false))
      .filter((l): l is Loop => l !== null && absArea(l) > 0.5);

    finalPockets.push({ outer, islands });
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

  const mat = MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];
  const originalVolumeMm3 = originalAreaMm2 * thickness;
  const removedVolumeMm3 = pocketAreaMm2 * effectiveDepth;
  const finalVolumeMm3 = Math.max(0, originalVolumeMm3 - removedVolumeMm3);

  // 1 cm^3 = 1000 mm^3
  const originalWeightG = (originalVolumeMm3 / 1000) * mat.densityGcm3;
  const finalWeightG = (finalVolumeMm3 / 1000) * mat.densityGcm3;
  const savedWeightG = originalWeightG - finalWeightG;
  const savedPercent = originalWeightG > 0 ? (savedWeightG / originalWeightG) * 100 : 0;

  return {
    safeZones,
    pockets: finalPockets,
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
    },
    warnings,
  };
}
