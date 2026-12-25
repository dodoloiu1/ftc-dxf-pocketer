import type { BBox, Loop, Pt } from '../types';

export function signedArea(loop: Loop): number {
  let a = 0;
  const n = loop.length;
  for (let i = 0; i < n; i++) {
    const p1 = loop[i];
    const p2 = loop[(i + 1) % n];
    a += p1.x * p2.y - p2.x * p1.y;
  }
  return a * 0.5;
}

export function absArea(loop: Loop): number {
  return Math.abs(signedArea(loop));
}

export function ensureCCW(loop: Loop): Loop {
  return signedArea(loop) < 0 ? [...loop].reverse() : loop;
}

export function ensureCW(loop: Loop): Loop {
  return signedArea(loop) > 0 ? [...loop].reverse() : loop;
}

export function computeBBox(loops: Loop[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of loops) {
    for (const p of loop) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 100, maxY: 100, width: 100, height: 100 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function pointInPolygon(pt: Pt, loop: Loop): boolean {
  let inside = false;
  const n = loop.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = loop[i].x;
    const yi = loop[i].y;
    const xj = loop[j].x;
    const yj = loop[j].y;

    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function dedupeLoop(loop: Loop, eps = 1e-4): Loop {
  if (loop.length === 0) return [];
  const out: Loop = [loop[0]];
  for (let i = 1; i < loop.length; i++) {
    const prev = out[out.length - 1];
    const curr = loop[i];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > eps) {
      out.push(curr);
    }
  }
  while (
    out.length > 2 &&
    Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= eps
  ) {
    out.pop();
  }
  return out;
}

/**
 * Tessellate a DXF bulge segment from p1 to p2.
 * bulge = tan(includedAngle / 4). Positive = CCW, negative = CW.
 */
export function tessellateBulge(p1: Pt, p2: Pt, bulge: number, segPerQuarter = 10): Pt[] {
  if (Math.abs(bulge) < 1e-6) return [p1];
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return [p1];

  const theta = 4 * Math.atan(bulge); // signed included angle
  const sinHalf = Math.sin(theta * 0.5);
  if (Math.abs(sinHalf) < 1e-6) return [p1];

  const r = chord / (2 * Math.abs(sinHalf));
  // Center offset perpendicular to chord
  const halfChord = chord * 0.5;
  const distToCenter = Math.sqrt(Math.max(0, r * r - halfChord * halfChord));
  const ux = -dy / chord;
  const uy = dx / chord;
  const sign = bulge > 0 ? 1 : -1;
  // When |theta| > PI, center flips to the opposite side
  const flip = Math.abs(theta) > Math.PI ? -1 : 1;

  const mx = (p1.x + p2.x) * 0.5;
  const my = (p1.y + p2.y) * 0.5;
  const cx = mx + ux * distToCenter * sign * flip;
  const cy = my + uy * distToCenter * sign * flip;

  const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
  const steps = Math.max(4, Math.ceil((Math.abs(theta) / (Math.PI * 0.5)) * segPerQuarter));
  const pts: Pt[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const ang = startAngle + theta * t;
    pts.push({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
  }
  return pts;
}

export function circleLoop(cx: number, cy: number, r: number, segments = 48): Loop {
  const pts: Loop = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return pts;
}

export function roundedRectLoop(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  arcSegs = 8
): Loop {
  const cr = Math.max(0, Math.min(r, w * 0.5 - 1e-4, h * 0.5 - 1e-4));
  if (cr < 1e-3) {
    return [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ];
  }
  const corners = [
    { cx: x + w - cr, cy: y + cr, a0: -Math.PI * 0.5, a1: 0 },
    { cx: x + w - cr, cy: y + h - cr, a0: 0, a1: Math.PI * 0.5 },
    { cx: x + cr, cy: y + h - cr, a0: Math.PI * 0.5, a1: Math.PI },
    { cx: x + cr, cy: y + cr, a0: Math.PI, a1: Math.PI * 1.5 },
  ];
  const pts: Loop = [];
  for (const c of corners) {
    for (let i = 0; i <= arcSegs; i++) {
      const a = c.a0 + ((c.a1 - c.a0) * i) / arcSegs;
      pts.push({ x: c.cx + cr * Math.cos(a), y: c.cy + cr * Math.sin(a) });
    }
  }
  return dedupeLoop(pts);
}

export function scaleLoops(loops: Loop[], factor: number): Loop[] {
  return loops.map((l) => l.map((p) => ({ x: p.x * factor, y: p.y * factor })));
}
