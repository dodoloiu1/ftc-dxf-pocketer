/**
 * Real 2D Plane-Stress FEM + SIMP Topology Optimization Engine
 * Based on Sigmund (2001) / Andreassen et al. (2011) `top88` formulation:
 * - Exact Q4 bilinear plane-stress element stiffness matrix Ke (8x8) via 2x2 Gauss quadrature
 * - Preconditioned Conjugate Gradient (Jacobi-PCG) matrix-free solver in Float64Array
 * - Spatial sensitivity filter (eliminates checkerboarding)
 * - Optimality Criteria (OC) bisection enforcing exact target volume fraction
 * - Real element von Mises stress (MPa) & displacement (mm) computation
 * - Smooth Marching Squares void contour extraction + Laplacian fairing
 */
import type {
  KeepoutBox,
  Loop,
  ManualRib,
  MaterialPreset,
  ParsedPart,
  PocketParams,
  Pt,
  TopoConfig,
  TopoResultData,
} from '../types';
import { absArea, pointInPolygon } from './math';

export interface TopoInput {
  key: string;
  part: ParsedPart;
  params: PocketParams;
  material: MaterialPreset;
  config: TopoConfig;
  keepouts: KeepoutBox[];
  ribs: ManualRib[];
}

export type TopoProgressFn = (iter: number, total: number, compliance: number) => void;

/** Build exact 8x8 unit-thickness, unit-Young's-modulus Q4 square plane-stress stiffness matrix */
function buildQ4UnitKe(nu: number): Float64Array {
  // Constitutive matrix D for E = 1, plane stress
  const c = 1 / (1 - nu * nu);
  const D00 = c;
  const D01 = c * nu;
  const D22 = c * (1 - nu) * 0.5;

  // Gauss points +/- 1/sqrt(3)
  const gp = [-1 / Math.sqrt(3), 1 / Math.sqrt(3)];
  const Ke = new Float64Array(64);

  // Node local coordinates for Q4: 0=(-1,-1), 1=(1,-1), 2=(1,1), 3=(-1,1)
  // Note: for a square element of size dx, Jacobian J = (dx/2)*I, detJ = dx^2/4, B ~ 2/dx,
  // so B^T D B detJ is completely scale-invariant with respect to dx!
  const xiN = [-1, 1, 1, -1];
  const etaN = [-1, -1, 1, 1];
  const B = new Float64Array(3 * 8);

  for (const xi of gp) {
    for (const eta of gp) {
      for (let i = 0; i < 4; i++) {
        // dN/dxi, dN/deta (factors of 2/dx cancel with detJ = dx^2/4)
        const dNdx = 0.25 * xiN[i] * (1 + etaN[i] * eta);
        const dNdy = 0.25 * etaN[i] * (1 + xiN[i] * xi);
        const col = i * 2;
        B[0 * 8 + col] = dNdx;
        B[0 * 8 + col + 1] = 0;
        B[1 * 8 + col] = 0;
        B[1 * 8 + col + 1] = dNdy;
        B[2 * 8 + col] = dNdy;
        B[2 * 8 + col + 1] = dNdx;
      }
      // Ke += B^T * D * B (weight = 1, detJ cancels)
      for (let r = 0; r < 8; r++) {
        const b0r = B[0 * 8 + r];
        const b1r = B[1 * 8 + r];
        const b2r = B[2 * 8 + r];
        const db0 = D00 * b0r + D01 * b1r;
        const db1 = D01 * b0r + D00 * b1r;
        const db2 = D22 * b2r;
        for (let k = 0; k < 8; k++) {
          Ke[r * 8 + k] += db0 * B[0 * 8 + k] + db1 * B[1 * 8 + k] + db2 * B[2 * 8 + k];
        }
      }
    }
  }
  return Ke;
}

/** Build center-point B matrix (for physical strain eps = B_center * u_e with dx in mm) */
function buildCenterB(dx: number): Float64Array {
  // At (xi=0, eta=0): dN_i/dx = 0.5 * xiN[i] / dx, dN_i/dy = 0.5 * etaN[i] / dx
  const inv = 0.5 / dx;
  const xiN = [-1, 1, 1, -1];
  const etaN = [-1, -1, 1, 1];
  const B = new Float64Array(24);
  for (let i = 0; i < 4; i++) {
    const gx = xiN[i] * inv;
    const gy = etaN[i] * inv;
    const col = i * 2;
    B[0 * 8 + col] = gx;
    B[1 * 8 + col + 1] = gy;
    B[2 * 8 + col] = gy;
    B[2 * 8 + col + 1] = gx;
  }
  return B;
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

function pointInPart(pt: Pt, part: ParsedPart): boolean {
  for (const reg of part.regions) {
    if (!pointInPolygon(pt, reg.outer)) continue;
    let inHole = false;
    for (const h of reg.holes) {
      if (pointInPolygon(pt, h)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / l2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function minDistToLoop(pt: Pt, loop: Loop): number {
  let best = Infinity;
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const d = distToSegment(pt.x, pt.y, a.x, a.y, b.x, b.y);
    if (d < best) best = d;
  }
  return best;
}

interface HoleSummary {
  c: Pt;
  r: number;
  area: number;
  loop: Loop;
}

function collectBoundaryConditions(
  part: ParsedPart,
  config: TopoConfig
): { supportPts: Pt[]; loadPts: Pt[]; loadDir: Pt } {
  const { minX, maxX, minY, maxY, width, height } = part.bbox;
  const majorX = width >= height;
  const holes: HoleSummary[] = [];
  for (const reg of part.regions) {
    for (const h of reg.holes) {
      const c = loopCentroid(h);
      let maxR = 0;
      for (const p of h) {
        const d = Math.hypot(p.x - c.x, p.y - c.y);
        if (d > maxR) maxR = d;
      }
      holes.push({ c, r: maxR, area: absArea(h), loop: h });
    }
  }

  const radOffset = (config.forceAngleDeg * Math.PI) / 180;
  const rotateVec = (vx: number, vy: number): Pt => {
    const cos = Math.cos(radOffset);
    const sin = Math.sin(radOffset);
    return { x: vx * cos - vy * sin, y: vx * sin + vy * cos };
  };

  if (config.loadCase === 'hub' && holes.length >= 2) {
    // Fix outer mounting bolts, apply radial load to the largest central bore
    const sortedByArea = [...holes].sort((a, b) => b.area - a.area);
    const bore = sortedByArea[0];
    const bolts = sortedByArea.slice(1).map((h) => h.c);
    // Sample 8 points around the big bore rim
    const loadPts: Pt[] = [];
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      loadPts.push({
        x: bore.c.x + Math.cos(ang) * (bore.r + 3),
        y: bore.c.y + Math.sin(ang) * (bore.r + 3),
      });
    }
    return {
      supportPts: bolts,
      loadPts,
      loadDir: rotateVec(0, -1),
    };
  }

  if (holes.length >= 2) {
    const sorted = [...holes].sort((a, b) => (majorX ? a.c.x - b.c.x : a.c.y - b.c.y));
    const span = majorX ? width : height;
    const minCoord = majorX ? sorted[0].c.x : sorted[0].c.y;
    const maxCoord = majorX ? sorted[sorted.length - 1].c.x : sorted[sorted.length - 1].c.y;

    const supportHoles = sorted.filter((h) => (majorX ? h.c.x : h.c.y) <= minCoord + span * 0.24);
    const loadHoles = sorted.filter((h) => (majorX ? h.c.x : h.c.y) >= maxCoord - span * 0.24);

    const supportPts = (supportHoles.length > 0 ? supportHoles : [sorted[0]]).map((h) => h.c);
    const loadPts = (loadHoles.length > 0 ? loadHoles : [sorted[sorted.length - 1]]).map((h) => h.c);

    if (config.loadCase === 'tension') {
      return { supportPts, loadPts, loadDir: rotateVec(majorX ? 1 : 0, majorX ? 0 : 1) };
    }
    if (config.loadCase === 'shear') {
      return {
        supportPts,
        loadPts,
        loadDir: rotateVec(majorX ? 0.707 : -0.707, majorX ? -0.707 : 0.707),
      };
    }
    // Cantilever bending (perpendicular to major axis)
    return { supportPts, loadPts, loadDir: rotateVec(majorX ? 0 : 1, majorX ? -1 : 0) };
  }

  // Fallback for parts without holes: anchor left/bottom edge, load opposite center
  const supportPts = majorX
    ? [
        { x: minX + width * 0.04, y: minY + height * 0.2 },
        { x: minX + width * 0.04, y: maxY - height * 0.2 },
      ]
    : [
        { x: minX + width * 0.2, y: minY + height * 0.04 },
        { x: maxX - width * 0.2, y: minY + height * 0.04 },
      ];
  const loadPts = majorX
    ? [{ x: maxX - width * 0.04, y: (minY + maxY) * 0.5 }]
    : [{ x: (minX + maxX) * 0.5, y: maxY - height * 0.04 }];
  const baseDir =
    config.loadCase === 'tension'
      ? majorX
        ? { x: 1, y: 0 }
        : { x: 0, y: 1 }
      : config.loadCase === 'shear'
        ? { x: 0.707, y: -0.707 }
        : majorX
          ? { x: 0, y: -1 }
          : { x: 1, y: 0 };

  return { supportPts, loadPts, loadDir: rotateVec(baseDir.x, baseDir.y) };
}

/** Smooth Marching Squares extraction of void regions (field < iso) from a 2D nodal scalar field */
function extractVoidLoops(
  nodalField: Float32Array,
  nx: number,
  ny: number,
  dx: number,
  minX: number,
  minY: number,
  iso: number
): Loop[] {
  const cols = nx + 1;
  // Collect directed iso-contour segments where solid is on LEFT, void is on RIGHT
  interface Seg {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }
  const segs: Seg[] = [];

  const interp = (v0: number, v1: number): number => {
    const dv = v1 - v0;
    if (Math.abs(dv) < 1e-9) return 0.5;
    return Math.max(0.05, Math.min(0.95, (iso - v0) / dv));
  };

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      // Corners: bl(0,0), br(1,0), tr(1,1), tl(0,1)
      const v0 = nodalField[iy * cols + ix];
      const v1 = nodalField[iy * cols + ix + 1];
      const v2 = nodalField[(iy + 1) * cols + ix + 1];
      const v3 = nodalField[(iy + 1) * cols + ix];

      // Mark void corners (v < iso) as 1 -> extracts closed loops around VOID islands!
      let mask = 0;
      if (v0 < iso) mask |= 1;
      if (v1 < iso) mask |= 2;
      if (v2 < iso) mask |= 4;
      if (v3 < iso) mask |= 8;
      if (mask === 0 || mask === 15) continue;

      const x0 = minX + ix * dx;
      const y0 = minY + iy * dx;
      // Edge points: bottom(0-1), right(1-2), top(3-2), left(0-3)
      const bX = x0 + interp(v0, v1) * dx;
      const bY = y0;
      const rX = x0 + dx;
      const rY = y0 + interp(v1, v2) * dx;
      const tX = x0 + interp(v3, v2) * dx;
      const tY = y0 + dx;
      const lX = x0;
      const lY = y0 + interp(v0, v3) * dx;

      // CCW orientation around void interior (so void pockets come out CCW)
      switch (mask) {
        case 1:
          segs.push({ x1: lX, y1: lY, x2: bX, y2: bY });
          break;
        case 2:
          segs.push({ x1: bX, y1: bY, x2: rX, y2: rY });
          break;
        case 3:
          segs.push({ x1: lX, y1: lY, x2: rX, y2: rY });
          break;
        case 4:
          segs.push({ x1: rX, y1: rY, x2: tX, y2: tY });
          break;
        case 5:
          segs.push({ x1: lX, y1: lY, x2: tX, y2: tY });
          segs.push({ x1: bX, y1: bY, x2: rX, y2: rY });
          break;
        case 6:
          segs.push({ x1: bX, y1: bY, x2: tX, y2: tY });
          break;
        case 7:
          segs.push({ x1: lX, y1: lY, x2: tX, y2: tY });
          break;
        case 8:
          segs.push({ x1: tX, y1: tY, x2: lX, y2: lY });
          break;
        case 9:
          segs.push({ x1: tX, y1: tY, x2: bX, y2: bY });
          break;
        case 10:
          segs.push({ x1: bX, y1: bY, x2: lX, y2: lY });
          segs.push({ x1: tX, y1: tY, x2: rX, y2: rY });
          break;
        case 11:
          segs.push({ x1: tX, y1: tY, x2: rX, y2: rY });
          break;
        case 12:
          segs.push({ x1: rX, y1: rY, x2: lX, y2: lY });
          break;
        case 13:
          segs.push({ x1: rX, y1: rY, x2: bX, y2: bY });
          break;
        case 14:
          segs.push({ x1: bX, y1: bY, x2: lX, y2: lY });
          break;
      }
    }
  }

  // Chain segments into closed loops by snapped vertex hash
  const keyOf = (x: number, y: number) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
  const startMap = new Map<string, number[]>();
  for (let i = 0; i < segs.length; i++) {
    const k = keyOf(segs[i].x1, segs[i].y1);
    const arr = startMap.get(k);
    if (arr) arr.push(i);
    else startMap.set(k, [i]);
  }

  const used = new Uint8Array(segs.length);
  const rawLoops: Loop[] = [];

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    const loop: Loop = [];
    let cur = i;
    let guard = 0;
    while (guard++ < segs.length + 5) {
      used[cur] = 1;
      const s = segs[cur];
      loop.push({ x: s.x1, y: s.y1 });
      const nextList = startMap.get(keyOf(s.x2, s.y2));
      if (!nextList) break;
      let nextIdx = -1;
      for (const cand of nextList) {
        if (!used[cand]) {
          nextIdx = cand;
          break;
        }
      }
      if (nextIdx === -1) break;
      cur = nextIdx;
    }
    if (loop.length >= 4) {
      // Smooth staircase jitter with 2 passes of gentle Laplacian smoothing
      let curLoop = loop;
      for (let pass = 0; pass < 2; pass++) {
        const next: Loop = new Array(curLoop.length);
        const n = curLoop.length;
        for (let k = 0; k < n; k++) {
          const prev = curLoop[(k - 1 + n) % n];
          const p = curLoop[k];
          const nxt = curLoop[(k + 1) % n];
          next[k] = {
            x: p.x * 0.5 + (prev.x + nxt.x) * 0.25,
            y: p.y * 0.5 + (prev.y + nxt.y) * 0.25,
          };
        }
        curLoop = next;
      }
      // Preserve exact Marching Squares winding! (Outer void contours vs inner solid islands)
      if (absArea(curLoop) >= dx * dx * 0.6) {
        rawLoops.push(curLoop);
      }
    }
  }
  return rawLoops;
}

/** Run authentic 2D Plane-Stress SIMP Topology Optimization */
export function runTopologyOptimization(
  input: TopoInput,
  onProgress?: TopoProgressFn
): TopoResultData {
  const t0 = performance.now();
  const { part, params, material, config, keepouts, ribs, key } = input;
  const { minX, minY, width, height } = part.bbox;

  const maxSpan = Math.max(width, height, 10);
  const res = config.meshRes;
  const dx = maxSpan / res;
  const nx = Math.max(6, Math.ceil(width / dx));
  const ny = Math.max(6, Math.ceil(height / dx));
  const cols = nx + 1;
  const numNodes = cols * (ny + 1);
  const numDOFs = numNodes * 2;
  const numElems = nx * ny;

  // Material constants (SI-consistent in mm & N -> MPa!)
  // 1 GPa = 1000 MPa = 1000 N/mm^2
  const E0 = material.youngGpa * 1000; // N/mm^2 (MPa)
  const nu = material.poisson;
  const thickness = Math.max(0.2, params.thickness);
  const Emin = 1e-6 * E0;
  const penal = 3.0;
  const volFrac = Math.max(0.22, Math.min(0.82, config.volFrac));

  const activeMask = new Uint8Array(numElems);
  const passiveSolid = new Uint8Array(numElems);

  // Map DXF geometry, margins, manual keepouts, and manual ribs onto the Q4 mesh
  const visibleKeepouts = keepouts.filter((k) => !k.hidden);
  const visibleRibs = ribs.filter((r) => !r.hidden);
  const wallPad = Math.max(dx * 0.75, params.wallMargin * 0.9);
  const holePad = Math.max(dx * 0.75, params.holeMargin * 0.9);

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const ei = iy * nx + ix;
      const cx = minX + (ix + 0.5) * dx;
      const cy = minY + (iy + 0.5) * dx;
      const pt = { x: cx, y: cy };
      if (!pointInPart(pt, part)) continue;
      activeMask[ei] = 1;

      // Mark wall margin, hole collars, keepouts & manual ribs as passive solid
      let solid = false;
      for (const reg of part.regions) {
        if (minDistToLoop(pt, reg.outer) <= wallPad) {
          solid = true;
          break;
        }
        for (const h of reg.holes) {
          if (minDistToLoop(pt, h) <= holePad) {
            solid = true;
            break;
          }
        }
        if (solid) break;
      }
      if (!solid) {
        for (const k of visibleKeepouts) {
          if (Array.isArray(k.points) && k.points.length >= 3) {
            if (pointInPolygon(pt, k.points)) {
              solid = true;
              break;
            }
          } else if (
            cx >= Math.min(k.x1, k.x2) &&
            cx <= Math.max(k.x1, k.x2) &&
            cy >= Math.min(k.y1, k.y2) &&
            cy <= Math.max(k.y1, k.y2)
          ) {
            solid = true;
            break;
          }
        }
      }
      if (!solid) {
        for (const r of visibleRibs) {
          if (distToSegment(cx, cy, r.x1, r.y1, r.x2, r.y2) <= Math.max(dx * 0.5, r.width * 0.55)) {
            solid = true;
            break;
          }
        }
      }
      if (solid) passiveSolid[ei] = 1;
    }
  }

  // Boundary conditions
  const { supportPts, loadPts, loadDir } = collectBoundaryConditions(part, config);

  // Precompute active element node DOF indices (eDofs: 8 ints per element)
  const elemNodeIdx = (ix: number, iy: number) => [
    iy * cols + ix,
    iy * cols + ix + 1,
    (iy + 1) * cols + ix + 1,
    (iy + 1) * cols + ix,
  ];

  // Ensure connectivity from supports by keeping the connected component of active elements
  const fixedDof = new Uint8Array(numDOFs);
  const activeNode = new Uint8Array(numNodes);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!activeMask[iy * nx + ix]) continue;
      for (const ni of elemNodeIdx(ix, iy)) activeNode[ni] = 1;
    }
  }

  const nearestActiveNodes = (target: Pt, count: number): number[] => {
    const cands: Array<{ ni: number; d: number }> = [];
    for (let iy = 0; iy <= ny; iy++) {
      for (let ix = 0; ix <= nx; ix++) {
        const ni = iy * cols + ix;
        if (!activeNode[ni]) continue;
        const x = minX + ix * dx;
        const y = minY + iy * dx;
        cands.push({ ni, d: Math.hypot(x - target.x, y - target.y) });
      }
    }
    cands.sort((a, b) => a.d - b.d);
    return cands.slice(0, count).map((c) => c.ni);
  };

  // Pin 4 nearest active nodes around each support hole (prevents pin singularity!)
  const supportNodeList: number[] = [];
  for (const sp of supportPts) {
    for (const ni of nearestActiveNodes(sp, 4)) {
      fixedDof[ni * 2] = 1;
      fixedDof[ni * 2 + 1] = 1;
      supportNodeList.push(ni);
    }
  }

  // BFS flood fill active elements connected to support nodes to avoid singular floating islands
  const connected = new Uint8Array(numElems);
  const q: number[] = [];
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const ei = iy * nx + ix;
      if (!activeMask[ei]) continue;
      if (elemNodeIdx(ix, iy).some((ni) => fixedDof[ni * 2] === 1)) {
        connected[ei] = 1;
        q.push(ei);
      }
    }
  }
  while (q.length > 0) {
    const ei = q.pop()!;
    const ix = ei % nx;
    const iy = (ei - ix) / nx;
    const nbrs = [
      ix > 0 ? ei - 1 : -1,
      ix < nx - 1 ? ei + 1 : -1,
      iy > 0 ? ei - nx : -1,
      iy < ny - 1 ? ei + nx : -1,
    ];
    for (const nb of nbrs) {
      if (nb >= 0 && activeMask[nb] && !connected[nb]) {
        connected[nb] = 1;
        q.push(nb);
      }
    }
  }
  for (let ei = 0; ei < numElems; ei++) {
    if (!connected[ei]) {
      activeMask[ei] = 0;
      passiveSolid[ei] = 0;
    }
  }

  // Build compact list of active elements + 8-DOF mapping
  const activeElems: number[] = [];
  for (let ei = 0; ei < numElems; ei++) {
    if (activeMask[ei]) activeElems.push(ei);
  }
  const nAct = activeElems.length;
  const eDofs = new Int32Array(nAct * 8);
  const activeLocal = new Int32Array(numElems).fill(-1);
  for (let a = 0; a < nAct; a++) {
    const ei = activeElems[a];
    activeLocal[ei] = a;
    const ix = ei % nx;
    const iy = (ei - ix) / nx;
    const ns = elemNodeIdx(ix, iy);
    for (let k = 0; k < 4; k++) {
      eDofs[a * 8 + k * 2] = ns[k] * 2;
      eDofs[a * 8 + k * 2 + 1] = ns[k] * 2 + 1;
    }
  }

  // Build real load vector F (Newtons)
  const F = new Float64Array(numDOFs);
  const loadNodeSet = new Set<number>();
  for (const lp of loadPts) {
    for (const ni of nearestActiveNodes(lp, 2)) {
      if (!fixedDof[ni * 2]) loadNodeSet.add(ni);
    }
  }
  const fMagTotal = Math.max(1, config.forceN);
  if (loadNodeSet.size > 0) {
    const fPerNode = fMagTotal / loadNodeSet.size;
    for (const ni of loadNodeSet) {
      F[ni * 2] += fPerNode * loadDir.x;
      F[ni * 2 + 1] += fPerNode * loadDir.y;
    }
  }

  // Exact unit element stiffness matrix Ke (scaled by plate thickness t)
  const Ke = buildQ4UnitKe(nu);
  const KeT = new Float64Array(64);
  for (let i = 0; i < 64; i++) KeT[i] = Ke[i] * thickness;

  // Initial densities & designable mask
  const x = new Float64Array(nAct);
  const xNew = new Float64Array(nAct);
  const designCount = activeElems.filter((ei) => !passiveSolid[ei]).length;
  for (let a = 0; a < nAct; a++) {
    x[a] = passiveSolid[activeElems[a]] ? 1.0 : volFrac;
  }

  // Precompute spatial sensitivity filter weights (rMin = 1.75 * dx)
  const rMin = 1.75;
  const rCeil = Math.ceil(rMin);
  const filterOffsets: Array<{ dx: number; dy: number; w: number }> = [];
  for (let oy = -rCeil; oy <= rCeil; oy++) {
    for (let ox = -rCeil; ox <= rCeil; ox++) {
      const dist = Math.hypot(ox, oy);
      if (dist < rMin) filterOffsets.push({ dx: ox, dy: oy, w: rMin - dist });
    }
  }

  // Reusable PCG buffers
  const U = new Float64Array(numDOFs);
  const R = new Float64Array(numDOFs);
  const Z = new Float64Array(numDOFs);
  const P = new Float64Array(numDOFs);
  const Ap = new Float64Array(numDOFs);
  const diag = new Float64Array(numDOFs);
  const Ee = new Float64Array(nAct);
  const ce = new Float64Array(nAct);
  const dc = new Float64Array(nAct);
  const dcf = new Float64Array(nAct);

  /** Matrix-free Jacobi-PCG solve of K(x) * U = F */
  const solveFEM = (maxCgIter: number, tol: number) => {
    diag.fill(0);
    for (let a = 0; a < nAct; a++) {
      const stiffness = Emin + Math.pow(x[a], penal) * (E0 - Emin);
      Ee[a] = stiffness;
      const base = a * 8;
      for (let i = 0; i < 8; i++) {
        diag[eDofs[base + i]] += stiffness * KeT[i * 8 + i];
      }
    }

    // R = F - K*U (warm-start from previous U!)
    Ap.fill(0);
    for (let a = 0; a < nAct; a++) {
      const st = Ee[a];
      const base = a * 8;
      const d0 = eDofs[base], d1 = eDofs[base + 1], d2 = eDofs[base + 2], d3 = eDofs[base + 3];
      const d4 = eDofs[base + 4], d5 = eDofs[base + 5], d6 = eDofs[base + 6], d7 = eDofs[base + 7];
      const u0 = U[d0], u1 = U[d1], u2 = U[d2], u3 = U[d3];
      const u4 = U[d4], u5 = U[d5], u6 = U[d6], u7 = U[d7];
      Ap[d0] += st * (KeT[0]*u0 + KeT[1]*u1 + KeT[2]*u2 + KeT[3]*u3 + KeT[4]*u4 + KeT[5]*u5 + KeT[6]*u6 + KeT[7]*u7);
      Ap[d1] += st * (KeT[8]*u0 + KeT[9]*u1 + KeT[10]*u2 + KeT[11]*u3 + KeT[12]*u4 + KeT[13]*u5 + KeT[14]*u6 + KeT[15]*u7);
      Ap[d2] += st * (KeT[16]*u0 + KeT[17]*u1 + KeT[18]*u2 + KeT[19]*u3 + KeT[20]*u4 + KeT[21]*u5 + KeT[22]*u6 + KeT[23]*u7);
      Ap[d3] += st * (KeT[24]*u0 + KeT[25]*u1 + KeT[26]*u2 + KeT[27]*u3 + KeT[28]*u4 + KeT[29]*u5 + KeT[30]*u6 + KeT[31]*u7);
      Ap[d4] += st * (KeT[32]*u0 + KeT[33]*u1 + KeT[34]*u2 + KeT[35]*u3 + KeT[36]*u4 + KeT[37]*u5 + KeT[38]*u6 + KeT[39]*u7);
      Ap[d5] += st * (KeT[40]*u0 + KeT[41]*u1 + KeT[42]*u2 + KeT[43]*u3 + KeT[44]*u4 + KeT[45]*u5 + KeT[46]*u6 + KeT[47]*u7);
      Ap[d6] += st * (KeT[48]*u0 + KeT[49]*u1 + KeT[50]*u2 + KeT[51]*u3 + KeT[52]*u4 + KeT[53]*u5 + KeT[54]*u6 + KeT[55]*u7);
      Ap[d7] += st * (KeT[56]*u0 + KeT[57]*u1 + KeT[58]*u2 + KeT[59]*u3 + KeT[60]*u4 + KeT[61]*u5 + KeT[62]*u6 + KeT[63]*u7);
    }

    let fNorm2 = 0;
    let rzOld = 0;
    for (let i = 0; i < numDOFs; i++) {
      if (fixedDof[i]) {
        U[i] = 0;
        R[i] = 0;
        Z[i] = 0;
        P[i] = 0;
        continue;
      }
      fNorm2 += F[i] * F[i];
      const ri = F[i] - Ap[i];
      R[i] = ri;
      const invD = diag[i] > 1e-18 ? 1 / diag[i] : 0;
      const zi = ri * invD;
      Z[i] = zi;
      P[i] = zi;
      rzOld += ri * zi;
    }

    const tol2 = Math.max(1e-20, fNorm2 * tol * tol);
    for (let it = 0; it < maxCgIter; it++) {
      Ap.fill(0);
      for (let a = 0; a < nAct; a++) {
        const st = Ee[a];
        const base = a * 8;
        const d0 = eDofs[base], d1 = eDofs[base + 1], d2 = eDofs[base + 2], d3 = eDofs[base + 3];
        const d4 = eDofs[base + 4], d5 = eDofs[base + 5], d6 = eDofs[base + 6], d7 = eDofs[base + 7];
        const p0 = P[d0], p1 = P[d1], p2 = P[d2], p3 = P[d3];
        const p4 = P[d4], p5 = P[d5], p6 = P[d6], p7 = P[d7];
        Ap[d0] += st * (KeT[0]*p0 + KeT[1]*p1 + KeT[2]*p2 + KeT[3]*p3 + KeT[4]*p4 + KeT[5]*p5 + KeT[6]*p6 + KeT[7]*p7);
        Ap[d1] += st * (KeT[8]*p0 + KeT[9]*p1 + KeT[10]*p2 + KeT[11]*p3 + KeT[12]*p4 + KeT[13]*p5 + KeT[14]*p6 + KeT[15]*p7);
        Ap[d2] += st * (KeT[16]*p0 + KeT[17]*p1 + KeT[18]*p2 + KeT[19]*p3 + KeT[20]*p4 + KeT[21]*p5 + KeT[22]*p6 + KeT[23]*p7);
        Ap[d3] += st * (KeT[24]*p0 + KeT[25]*p1 + KeT[26]*p2 + KeT[27]*p3 + KeT[28]*p4 + KeT[29]*p5 + KeT[30]*p6 + KeT[31]*p7);
        Ap[d4] += st * (KeT[32]*p0 + KeT[33]*p1 + KeT[34]*p2 + KeT[35]*p3 + KeT[36]*p4 + KeT[37]*p5 + KeT[38]*p6 + KeT[39]*p7);
        Ap[d5] += st * (KeT[40]*p0 + KeT[41]*p1 + KeT[42]*p2 + KeT[43]*p3 + KeT[44]*p4 + KeT[45]*p5 + KeT[46]*p6 + KeT[47]*p7);
        Ap[d6] += st * (KeT[48]*p0 + KeT[49]*p1 + KeT[50]*p2 + KeT[51]*p3 + KeT[52]*p4 + KeT[53]*p5 + KeT[54]*p6 + KeT[55]*p7);
        Ap[d7] += st * (KeT[56]*p0 + KeT[57]*p1 + KeT[58]*p2 + KeT[59]*p3 + KeT[60]*p4 + KeT[61]*p5 + KeT[62]*p6 + KeT[63]*p7);
      }

      let pAp = 0;
      for (let i = 0; i < numDOFs; i++) {
        if (!fixedDof[i]) pAp += P[i] * Ap[i];
      }
      if (pAp <= 1e-24) break;
      const alpha = rzOld / pAp;

      let rNorm2 = 0;
      let rzNew = 0;
      for (let i = 0; i < numDOFs; i++) {
        if (fixedDof[i]) continue;
        U[i] += alpha * P[i];
        const ri = R[i] - alpha * Ap[i];
        R[i] = ri;
        rNorm2 += ri * ri;
        const zi = diag[i] > 1e-18 ? ri / diag[i] : 0;
        Z[i] = zi;
        rzNew += ri * zi;
      }
      if (rNorm2 <= tol2) break;
      const beta = rzOld > 1e-24 ? rzNew / rzOld : 0;
      for (let i = 0; i < numDOFs; i++) {
        if (!fixedDof[i]) P[i] = Z[i] + beta * P[i];
      }
      rzOld = rzNew;
    }
  };

  const computeCompliance = (): number => {
    let comp = 0;
    for (let a = 0; a < nAct; a++) {
      const base = a * 8;
      let ueKeUe = 0;
      for (let i = 0; i < 8; i++) {
        const ui = U[eDofs[base + i]];
        let rowSum = 0;
        const kRow = i * 8;
        for (let j = 0; j < 8; j++) {
          rowSum += KeT[kRow + j] * U[eDofs[base + j]];
        }
        ueKeUe += ui * rowSum;
      }
      ce[a] = ueKeUe;
      comp += Ee[a] * ueKeUe;
    }
    return comp;
  };

  // Baseline solid plate compliance (all x = 1)
  for (let a = 0; a < nAct; a++) x[a] = 1.0;
  solveFEM(320, 1e-4);
  const complianceSolid = computeCompliance();

  // Reset designable elements to target volume fraction for SIMP loop
  for (let a = 0; a < nAct; a++) {
    x[a] = passiveSolid[activeElems[a]] ? 1.0 : volFrac;
  }

  const maxIters = config.meshRes >= 54 ? 22 : config.meshRes >= 44 ? 26 : 28;
  let complianceOpt = complianceSolid;
  let iterations = 0;

  for (let iter = 1; iter <= maxIters; iter++) {
    iterations = iter;
    solveFEM(260, 2e-4);
    complianceOpt = computeCompliance();

    // Exact SIMP sensitivities: dc_e = -p * x_e^(p-1) * (E0 - Emin) * u_e^T KeT u_e
    for (let a = 0; a < nAct; a++) {
      dc[a] = -penal * Math.pow(x[a], penal - 1) * (E0 - Emin) * ce[a];
    }

    // Spatial mesh-independent sensitivity filter
    for (let a = 0; a < nAct; a++) {
      const ei = activeElems[a];
      const ix = ei % nx;
      const iy = (ei - ix) / nx;
      let sumW = 0;
      let sumVal = 0;
      for (const fo of filterOffsets) {
        const jx = ix + fo.dx;
        const jy = iy + fo.dy;
        if (jx < 0 || jx >= nx || jy < 0 || jy >= ny) continue;
        const nb = activeLocal[jy * nx + jx];
        if (nb < 0) continue;
        sumW += fo.w;
        sumVal += fo.w * x[nb] * dc[nb];
      }
      dcf[a] = sumVal / Math.max(1e-9, x[a] * sumW);
    }

    // Optimality Criteria (OC) bisection enforcing exact volume fraction
    let l1 = 0;
    let l2 = 1e9;
    const move = 0.2;
    const targetSum = designCount * volFrac;
    while (l2 - l1 > 1e-4 * (l1 + l2)) {
      const lmid = 0.5 * (l1 + l2);
      let sum = 0;
      for (let a = 0; a < nAct; a++) {
        if (passiveSolid[activeElems[a]]) {
          xNew[a] = 1.0;
          continue;
        }
        const bval = Math.max(0, -dcf[a] / Math.max(1e-24, lmid));
        const cand = Math.max(
          0.001,
          Math.max(x[a] - move, Math.min(1.0, Math.min(x[a] + move, x[a] * Math.sqrt(bval))))
        );
        xNew[a] = cand;
        sum += cand;
      }
      if (sum > targetSum) l1 = lmid;
      else l2 = lmid;
    }

    let maxChange = 0;
    for (let a = 0; a < nAct; a++) {
      const diff = Math.abs(xNew[a] - x[a]);
      if (diff > maxChange) maxChange = diff;
      x[a] = xNew[a];
    }

    onProgress?.(iter, maxIters, complianceOpt);
    if (iter >= 10 && maxChange < 0.015) break;
  }

  // Final converged FEM solve for accurate stress & displacement
  solveFEM(420, 5e-5);
  complianceOpt = computeCompliance();

  // Compute max nodal displacement (mm)
  let maxDispMm = 0;
  for (let i = 0; i < numNodes; i++) {
    if (!activeNode[i]) continue;
    const d = Math.hypot(U[i * 2], U[i * 2 + 1]);
    if (d > maxDispMm) maxDispMm = d;
  }

  // Compute real element von Mises stress (MPa) at element center
  const Bc = buildCenterB(dx);
  const cMat = E0 / (1 - nu * nu);
  const D00 = cMat;
  const D01 = cMat * nu;
  const D22 = cMat * (1 - nu) * 0.5;

  const density = new Float32Array(numElems);
  const stress = new Float32Array(numElems);
  let maxStressMpa = 0;

  for (let a = 0; a < nAct; a++) {
    const ei = activeElems[a];
    density[ei] = x[a];
    const base = a * 8;
    let epsX = 0;
    let epsY = 0;
    let gamXY = 0;
    for (let j = 0; j < 8; j++) {
      const uj = U[eDofs[base + j]];
      epsX += Bc[0 * 8 + j] * uj;
      epsY += Bc[1 * 8 + j] * uj;
      gamXY += Bc[2 * 8 + j] * uj;
    }
    // Scale stress by physical relative density factor (relaxed stress for solid load paths)
    const densFactor = x[a] > 0.2 ? x[a] : 0;
    const sx = (D00 * epsX + D01 * epsY) * densFactor;
    const sy = (D01 * epsX + D00 * epsY) * densFactor;
    const txy = D22 * gamXY * densFactor;
    const vm = Math.sqrt(Math.max(0, sx * sx - sx * sy + sy * sy + 3 * txy * txy));
    stress[ei] = vm;
    if (vm > maxStressMpa) maxStressMpa = vm;
  }

  // Build smooth nodal density field for Marching Squares extraction
  // Nodes outside active domain are clamped high (1.0) so void contours close cleanly inside the plate!
  const nodalField = new Float32Array(numNodes);
  for (let iy = 0; iy <= ny; iy++) {
    for (let ix = 0; ix <= nx; ix++) {
      let sum = 0;
      let cnt = 0;
      let touchesPassive = false;
      for (let oy = -1; oy <= 0; oy++) {
        for (let ox = -1; ox <= 0; ox++) {
          const ex = ix + ox;
          const ey = iy + oy;
          if (ex < 0 || ex >= nx || ey < 0 || ey >= ny) {
            sum += 1.0;
            cnt++;
            continue;
          }
          const ei = ey * nx + ex;
          if (!activeMask[ei]) {
            sum += 1.0;
            cnt++;
          } else {
            if (passiveSolid[ei]) touchesPassive = true;
            sum += density[ei];
            cnt++;
          }
        }
      }
      nodalField[iy * cols + ix] = touchesPassive ? 1.0 : sum / Math.max(1, cnt);
    }
  }

  // Calibrate iso-threshold by counting solid designable elements to match target volFrac closely
  let solidSum = 0;
  for (let a = 0; a < nAct; a++) {
    if (!passiveSolid[activeElems[a]]) solidSum += x[a];
  }
  const volFracActual = designCount > 0 ? solidSum / designCount : 1;

  // Pick clean binary iso-level (bisect 0.25..0.75 so density >= iso covers ~volFrac)
  let isoLo = 0.2;
  let isoHi = 0.78;
  for (let b = 0; b < 12; b++) {
    const mid = 0.5 * (isoLo + isoHi);
    let kept = 0;
    for (let a = 0; a < nAct; a++) {
      if (!passiveSolid[activeElems[a]] && x[a] >= mid) kept++;
    }
    if (kept / Math.max(1, designCount) > volFrac) isoLo = mid;
    else isoHi = mid;
  }
  const iso = 0.5 * (isoLo + isoHi);
  const voidLoops = extractVoidLoops(nodalField, nx, ny, dx, minX, minY, iso);

  const stiffnessRatio = complianceOpt > 1e-18 ? Math.min(1, complianceSolid / complianceOpt) : 1;
  const safetyFactor = maxStressMpa > 1e-3 ? material.yieldMpa / maxStressMpa : 99;

  return {
    key,
    nx,
    ny,
    dx,
    minX,
    minY,
    activeMask,
    density,
    stress,
    maxStressMpa,
    maxDispMm,
    complianceSolid,
    complianceOpt,
    stiffnessRatio,
    safetyFactor,
    volFracActual,
    iterations,
    elapsedMs: Math.round(performance.now() - t0),
    supportPts,
    loadPts,
    loadDir,
    voidLoops,
  };
}
