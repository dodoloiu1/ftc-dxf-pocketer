import type { Pt } from '../types';

export interface Tri {
  a: number;
  b: number;
  c: number;
}

interface CircumCircle {
  cx: number;
  cy: number;
  r2: number;
}

function circumcircle(p1: Pt, p2: Pt, p3: Pt): CircumCircle | null {
  const ax = p1.x;
  const ay = p1.y;
  const bx = p2.x;
  const by = p2.y;
  const cx = p3.x;
  const cy = p3.y;

  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-9) return null;

  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;

  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const dx = ux - ax;
  const dy = uy - ay;
  return { cx: ux, cy: uy, r2: dx * dx + dy * dy };
}

/**
 * Pure TypeScript Bowyer-Watson Delaunay triangulation.
 * Deterministic, zero dependencies, fast for typical CAD plates (<1500 seed nodes).
 */
export function delaunayTriangulate(inputPoints: Pt[]): Tri[] {
  const n = inputPoints.length;
  if (n < 3) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of inputPoints) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const dx = maxX - minX;
  const dy = maxY - minY;
  const dMax = Math.max(dx, dy, 1);
  const midX = (minX + maxX) * 0.5;
  const midY = (minY + maxY) * 0.5;

  // Super-triangle well outside all points
  const pts: Pt[] = [
    ...inputPoints,
    { x: midX - 20 * dMax, y: midY - dMax },
    { x: midX, y: midY + 20 * dMax },
    { x: midX + 20 * dMax, y: midY - dMax },
  ];

  const s0 = n;
  const s1 = n + 1;
  const s2 = n + 2;

  let triangles: Array<{ a: number; b: number; c: number; cc: CircumCircle }> = [];
  const superCC = circumcircle(pts[s0], pts[s1], pts[s2]);
  if (!superCC) return [];
  triangles.push({ a: s0, b: s1, c: s2, cc: superCC });

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const bad: typeof triangles = [];
    const good: typeof triangles = [];

    for (const t of triangles) {
      const dist2 = (p.x - t.cc.cx) ** 2 + (p.y - t.cc.cy) ** 2;
      if (dist2 <= t.cc.r2 + 1e-9) {
        bad.push(t);
      } else {
        good.push(t);
      }
    }

    // Extract boundary edges of the polygonal hole (edges appearing exactly once)
    const edgeCount = new Map<string, { u: number; v: number; count: number }>();
    const addEdge = (u: number, v: number) => {
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const key = `${lo}_${hi}`;
      const existing = edgeCount.get(key);
      if (existing) {
        existing.count++;
      } else {
        edgeCount.set(key, { u, v, count: 1 });
      }
    };

    for (const t of bad) {
      addEdge(t.a, t.b);
      addEdge(t.b, t.c);
      addEdge(t.c, t.a);
    }

    triangles = good;
    for (const edge of edgeCount.values()) {
      if (edge.count !== 1) continue;
      const cc = circumcircle(pts[edge.u], pts[edge.v], p);
      if (!cc) continue;
      // Ensure CCW winding
      const cross =
        (pts[edge.v].x - pts[edge.u].x) * (p.y - pts[edge.u].y) -
        (pts[edge.v].y - pts[edge.u].y) * (p.x - pts[edge.u].x);
      if (cross >= 0) {
        triangles.push({ a: edge.u, b: edge.v, c: i, cc });
      } else {
        triangles.push({ a: edge.v, b: edge.u, c: i, cc });
      }
    }
  }

  // Drop triangles connected to super-triangle vertices
  return triangles
    .filter((t) => t.a < n && t.b < n && t.c < n)
    .map(({ a, b, c }) => ({ a, b, c }));
}
