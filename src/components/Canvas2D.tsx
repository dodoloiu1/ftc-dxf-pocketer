import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  Eye,
  EyeOff,
  Grid,
  Hand,
  Maximize2,
  MousePointer2,
  RotateCcw,
  Ruler,
  ShieldAlert,
  Slash,
  SquarePlus,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  CanvasTool,
  DenseShape,
  DenseZone,
  KeepoutBox,
  Loop,
  ManualRib,
  ParsedPart,
  PocketEdit,
  PocketParams,
  PocketPolygon,
  PocketResult,
  Pt,
  TopoOverlayMode,
  TopoResultData,
} from '../types';
import ClipperLib from 'clipper-lib';
import { circleLoop, ensureCCW, pointInPolygon } from '../geometry/math';
import { RichTooltip } from './RichTooltip';

interface Canvas2DProps {
  part: ParsedPart;
  result: PocketResult;
  params: PocketParams;
  theme: 'dark' | 'light';
  resetSignal: number;
  tool: CanvasTool;
  onToolChange: (t: CanvasTool) => void;
  keepouts: KeepoutBox[];
  ribs: ManualRib[];
  denseZones: DenseZone[];
  pocketEdits: PocketEdit[];
  activeLayerId: string | null;
  onSelectLayer: (id: string | null) => void;
  onAddKeepout: (box: Omit<KeepoutBox, 'id'>) => void;
  onAddRib: (rib: Omit<ManualRib, 'id'>) => void;
  onAddDenseZone: (zone: Omit<DenseZone, 'id'>) => void;
  onUpdateRib: (rib: ManualRib, coalesce?: boolean) => void;
  onUpdateDenseZone: (dz: DenseZone, coalesce?: boolean) => void;
  onToggleKeepoutHidden: (id: string) => void;
  onUpsertPocketEdits: (edits: PocketEdit[], coalesceKey?: string) => void;
  onResetPocketEdits: (ids: string[]) => void;
  onExcludePockets: (ids: string[]) => void;
  onRemoveRib: (id: string) => void;
  onRemoveKeepout: (id: string) => void;
  onRemoveDenseZone: (id: string) => void;
  onClearManualEdits: () => void;
  onToggleExcludePocket: (pocketId: string) => void;
  hasManualEdits: boolean;
  topoResult?: TopoResultData | null;
  topoOverlay?: TopoOverlayMode;
}

interface ViewState {
  scale: number;
  tx: number;
  ty: number;
}

type SnapKind =
  | 'hole'
  | 'corner'
  | 'junction'
  | 'pocket-edge-mid'
  | 'pocket-vertex'
  | 'mid'
  | 'edge'
  | 'intersect';

/**
 * Merge consecutive nearly-collinear segments of a closed pocket loop into clean
 * straight wall runs, skipping rounded fillet arcs. Handles wrap-around at index 0.
 */
function extractStraightEdgeRuns(
  loop: Loop,
  minRunLenMm = 6,
  maxAngleDeg = 5
): Array<{ a: Pt; b: Pt; len: number; mid: Pt }> {
  const n = loop.length;
  if (n < 3) return [];
  const cosTol = Math.cos((maxAngleDeg * Math.PI) / 180);

  // Build unit direction for each edge; ignore degenerate zero-length edges
  const segs: Array<{ a: Pt; b: Pt; dx: number; dy: number; len: number }> = [];
  for (let i = 0; i < n; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.05) continue;
    segs.push({ a, b, dx: (b.x - a.x) / len, dy: (b.y - a.y) / len, len });
  }
  if (segs.length === 0) return [];

  const rawRuns: Array<{ a: Pt; b: Pt; dx: number; dy: number; len: number }> = [];
  for (const s of segs) {
    const prev = rawRuns[rawRuns.length - 1];
    if (prev && prev.dx * s.dx + prev.dy * s.dy >= cosTol) {
      prev.b = s.b;
      prev.len += s.len;
      const dx = prev.b.x - prev.a.x;
      const dy = prev.b.y - prev.a.y;
      const dl = Math.hypot(dx, dy) || 1;
      prev.dx = dx / dl;
      prev.dy = dy / dl;
    } else {
      rawRuns.push({ ...s });
    }
  }

  // Wrap-around merge if last run continues straight into first run
  if (rawRuns.length > 1) {
    const first = rawRuns[0];
    const last = rawRuns[rawRuns.length - 1];
    if (last.dx * first.dx + last.dy * first.dy >= cosTol) {
      first.a = last.a;
      first.len += last.len;
      const dx = first.b.x - first.a.x;
      const dy = first.b.y - first.a.y;
      const dl = Math.hypot(dx, dy) || 1;
      first.dx = dx / dl;
      first.dy = dy / dl;
      rawRuns.pop();
    }
  }

  const out: Array<{ a: Pt; b: Pt; len: number; mid: Pt }> = [];
  for (const r of rawRuns) {
    if (r.len < minRunLenMm) continue;
    // Skip very short segments that come from coarse arc facets (check straight-line span vs cumulative length)
    const span = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y);
    if (span < minRunLenMm || span / r.len < 0.96) continue;
    out.push({
      a: r.a,
      b: r.b,
      len: span,
      mid: { x: (r.a.x + r.b.x) * 0.5, y: (r.a.y + r.b.y) * 0.5 },
    });
  }
  return out;
}

function segmentIntersect(
  a1: Pt,
  a2: Pt,
  b1: Pt,
  b2: Pt
): Pt | null {
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) < 1e-6) return null;
  const t = ((b1.x - a1.x) * dby - (b1.y - a1.y) * dbx) / denom;
  const u = ((b1.x - a1.x) * day - (b1.y - a1.y) * dax) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { x: a1.x + t * dax, y: a1.y + t * day };
  }
  return null;
}

/** Find the virtual sharp-corner intersection between two straight pocket edges separated by a fillet */
function lineLineIntersectBounded(
  a1: Pt,
  a2: Pt,
  b1: Pt,
  b2: Pt,
  maxExtMm = 18
): Pt | null {
  const la = Math.hypot(a2.x - a1.x, a2.y - a1.y);
  const lb = Math.hypot(b2.x - b1.x, b2.y - b1.y);
  if (la < 5 || lb < 5) return null;
  const dax = a2.x - a1.x;
  const day = a2.y - a1.y;
  const dbx = b2.x - b1.x;
  const dby = b2.y - b1.y;
  const denom = dax * dby - day * dbx;
  if (Math.abs(denom) / (la * lb) < 0.25) return null; // nearly parallel
  const t = ((b1.x - a1.x) * dby - (b1.y - a1.y) * dbx) / denom;
  const p = { x: a1.x + t * dax, y: a1.y + t * day };
  const da = Math.min(Math.hypot(p.x - a1.x, p.y - a1.y), Math.hypot(p.x - a2.x, p.y - a2.y));
  const db = Math.min(Math.hypot(p.x - b1.x, p.y - b1.y), Math.hypot(p.x - b2.x, p.y - b2.y));
  if (da <= maxExtMm && db <= maxExtMm) return p;
  return null;
}

interface SnapHit {
  pt: Pt;
  kind: SnapKind;
  label: string;
}

function traceLoop(ctx: CanvasRenderingContext2D, loop: Loop) {
  if (loop.length === 0) return;
  ctx.moveTo(loop[0].x, loop[0].y);
  for (let i = 1; i < loop.length; i++) {
    ctx.lineTo(loop[i].x, loop[i].y);
  }
  ctx.closePath();
}

function hitTestPocket(x: number, y: number, pockets: PocketPolygon[]): PocketPolygon | null {
  for (const pk of pockets) {
    if (!pointInPolygon({ x, y }, pk.outer)) continue;
    let inIsland = false;
    for (const isl of pk.islands) {
      if (pointInPolygon({ x, y }, isl)) {
        inIsland = true;
        break;
      }
    }
    if (!inIsland) return pk;
  }
  return null;
}

function closestPointOnSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): { pt: Pt; dist: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return { pt: { x: x1, y: y1 }, dist: Math.hypot(px - x1, py - y1) };
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  const qx = x1 + t * dx;
  const qy = y1 + t * dy;
  return { pt: { x: qx, y: qy }, dist: Math.hypot(px - qx, py - qy) };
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

function getDensePoints(dz: DenseZone): Pt[] {
  if (Array.isArray(dz.points) && dz.points.length >= 3) return dz.points;
  if (
    dz.x1 !== undefined &&
    dz.y1 !== undefined &&
    dz.x2 !== undefined &&
    dz.y2 !== undefined
  ) {
    return [
      { x: dz.x1, y: dz.y1 },
      { x: dz.x2, y: dz.y1 },
      { x: dz.x2, y: dz.y2 },
      { x: dz.x1, y: dz.y2 },
    ];
  }
  return [];
}

function getKeepoutPoints(k: KeepoutBox): Pt[] {
  if (Array.isArray(k.points) && k.points.length >= 3) return k.points;
  return [
    { x: k.x1, y: k.y1 },
    { x: k.x2, y: k.y1 },
    { x: k.x2, y: k.y2 },
    { x: k.x1, y: k.y2 },
  ];
}

function pointsBBox(pts: Pt[]): { x1: number; y1: number; x2: number; y2: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x1: minX, y1: minY, x2: maxX, y2: maxY };
}

function getDensePct(dz: DenseZone): number {
  if (typeof dz.densityPct === 'number') return dz.densityPct;
  if (typeof dz.factor === 'number') return Math.round((dz.factor - 1) * 100);
  return 60;
}

function pointInBox(px: number, py: number, b: { x1: number; y1: number; x2: number; y2: number }): boolean {
  const minX = Math.min(b.x1, b.x2);
  const maxX = Math.max(b.x1, b.x2);
  const minY = Math.min(b.y1, b.y2);
  const maxY = Math.max(b.y1, b.y2);
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

function makeCapsulePolygonFromStroke(pts: Pt[], radius: number): Pt[] {
  if (pts.length === 0) return [];
  if (pts.length === 1) {
    return circleLoop(pts[0].x, pts[0].y, radius, 40);
  }
  // Thin out ultra-close samples so ClipperOffset produces silky smooth arcs without tiny kinks
  const thinned: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = thinned[thinned.length - 1];
    if (Math.hypot(pts[i].x - prev.x, pts[i].y - prev.y) >= 2.0) {
      thinned.push(pts[i]);
    }
  }
  const last = pts[pts.length - 1];
  const tail = thinned[thinned.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > 0.25) {
    thinned.push(last);
  }
  if (thinned.length === 1) {
    return circleLoop(thinned[0].x, thinned[0].y, radius, 40);
  }

  // True Minkowski swept-circle capsule via ClipperLib (zero self-intersections, round end caps!)
  const S = 1000;
  const co = new ClipperLib.ClipperOffset(2.5, 0.35 * S);
  co.AddPath(
    thinned.map((p) => ({ X: Math.round(p.x * S), Y: Math.round(p.y * S) })),
    ClipperLib.JoinType.jtRound,
    ClipperLib.EndType.etOpenRound
  );
  const sol: ClipperLib.IntPoint[][] = [];
  co.Execute(sol, radius * S);
  if (sol.length === 0) {
    return circleLoop(thinned[0].x, thinned[0].y, radius, 40);
  }

  // Pick the largest positive-area (CCW outer) contour; ignore any inner pinch hole
  let best = sol[0];
  let bestArea = -Infinity;
  for (const path of sol) {
    const a = ClipperLib.Clipper.Area(path);
    if (a > bestArea) {
      bestArea = a;
      best = path;
    }
  }
  const cleaned = ClipperLib.Clipper.CleanPolygon(best, 0.2 * S);
  const src = cleaned.length >= 3 ? cleaned : best;
  return ensureCCW(src.map((p) => ({ x: p.X / S, y: p.Y / S })));
}

export const Canvas2D: React.FC<Canvas2DProps> = ({
  part,
  result,
  params,
  theme,
  resetSignal,
  tool,
  onToolChange,
  keepouts,
  ribs,
  denseZones,
  pocketEdits,
  activeLayerId,
  onSelectLayer,
  onAddKeepout,
  onAddRib,
  onAddDenseZone,
  onUpdateRib,
  onUpdateDenseZone,
  onToggleKeepoutHidden,
  onUpsertPocketEdits,
  onResetPocketEdits,
  onExcludePockets,
  onRemoveRib,
  onRemoveKeepout,
  onRemoveDenseZone,
  onClearManualEdits,
  onToggleExcludePocket,
  hasManualEdits,
  topoResult = null,
  topoOverlay = 'none',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<ViewState>({ scale: 3, tx: 100, ty: 400 });
  const [cursorMm, setCursorMm] = useState<Pt | null>(null);
  const [snapHit, setSnapHit] = useState<SnapHit | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [scaleMode, setScaleMode] = useState<'individual' | 'group'>('individual');
  const [marqueeBox, setMarqueeBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [hoveredPocket, setHoveredPocket] = useState<{
    id: string;
    areaMm2: number;
    excluded: boolean;
  } | null>(null);
  const [hoveredRibId, setHoveredRibId] = useState<string | null>(null);
  const [hoveredRibHandle, setHoveredRibHandle] = useState<'p1' | 'p2' | null>(null);
  const [hoveredZone, setHoveredZone] = useState<{ kind: 'keepout' | 'dense'; id: string } | null>(null);

  // Contextual settings for Dense, Keep solid & Rib tools
  const [denseShape, setDenseShape] = useState<DenseShape>('rect');
  const [densePct, setDensePct] = useState<number>(60);
  const [brushRadius, setBrushRadius] = useState<number>(24);
  const [keepoutShape, setKeepoutShape] = useState<DenseShape>('rect');
  const [keepoutBrushRadius, setKeepoutBrushRadius] = useState<number>(20);
  const [ribDrawWidth, setRibDrawWidth] = useState<number>(params.ribWidth);

  useEffect(() => {
    setRibDrawWidth(params.ribWidth);
  }, [params.ribWidth]);

  // Live drawing drafts
  const [draftBox, setDraftBox] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [draftPoly, setDraftPoly] = useState<Pt[] | null>(null);
  const [draftRib, setDraftRib] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    endValid: boolean;
  } | null>(null);

  const [showGrid, setShowGrid] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [showDims, setShowDims] = useState(true);

  const dragRef = useRef<{
    active: boolean;
    mode:
      | 'pan'
      | 'keepout'
      | 'keepout-circle'
      | 'keepout-lasso'
      | 'dense-rect'
      | 'dense-circle'
      | 'dense-lasso'
      | 'rib'
      | 'rib-end1'
      | 'rib-end2'
      | 'rib-move'
      | 'move-pockets'
      | 'marquee';
    x: number;
    y: number;
    tx: number;
    ty: number;
    wx: number;
    wy: number;
    startEdits: Record<string, { dx: number; dy: number }>;
    startRib: ManualRib | null;
  }>({
    active: false,
    mode: 'pan',
    x: 0,
    y: 0,
    tx: 0,
    ty: 0,
    wx: 0,
    wy: 0,
    startEdits: {},
    startRib: null,
  });

  const activeRibIndex = useMemo(
    () => (activeLayerId ? ribs.findIndex((r) => r.id === activeLayerId) : -1),
    [activeLayerId, ribs]
  );
  const activeRib = activeRibIndex >= 0 ? ribs[activeRibIndex] : null;
  const activeKeepoutIndex = useMemo(
    () => (activeLayerId ? keepouts.findIndex((k) => k.id === activeLayerId) : -1),
    [activeLayerId, keepouts]
  );
  const activeKeepout = activeKeepoutIndex >= 0 ? keepouts[activeKeepoutIndex] : null;
  const activeDenseIndex = useMemo(
    () => (activeLayerId ? denseZones.findIndex((d) => d.id === activeLayerId) : -1),
    [activeLayerId, denseZones]
  );
  const activeDense = activeDenseIndex >= 0 ? denseZones[activeDenseIndex] : null;
  const isDraggingRibEnd =
    dragRef.current.active &&
    (dragRef.current.mode === 'rib-end1' || dragRef.current.mode === 'rib-end2');

  // Drop selected IDs that no longer exist after parameter changes
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const liveSet = new Set(result.pockets.map((p) => p.id));
      const next = prev.filter((id) => liveSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [result.pockets]);

  const primaryEdit = useMemo<PocketEdit | null>(() => {
    if (selectedIds.length === 0) return null;
    const firstId = selectedIds[0];
    return (
      pocketEdits.find((e) => e.id === firstId) ?? {
        id: firstId,
        scale: 1,
        dx: 0,
        dy: 0,
        affectNeighbors: true,
      }
    );
  }, [selectedIds, pocketEdits]);

  const computeGroupPivot = useCallback(
    (ids: string[]): Pt => {
      const idSet = new Set(ids);
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (const pk of result.pockets) {
        if (!idSet.has(pk.id)) continue;
        const c = loopCentroid(pk.outer);
        sx += c.x;
        sy += c.y;
        count++;
      }
      return count > 0 ? { x: sx / count, y: sy / count } : { x: 0, y: 0 };
    },
    [result.pockets]
  );

  const applySelectionScale = (nextScale: number) => {
    if (selectedIds.length === 0) return;
    const sharedPivot =
      scaleMode === 'group' && selectedIds.length > 1
        ? computeGroupPivot(selectedIds)
        : undefined;
    const edits: PocketEdit[] = selectedIds.map((id) => {
      const prev = pocketEdits.find((e) => e.id === id);
      return {
        id,
        scale: nextScale,
        dx: prev?.dx ?? 0,
        dy: prev?.dy ?? 0,
        affectNeighbors: prev?.affectNeighbors ?? primaryEdit?.affectNeighbors ?? true,
        scalePivot: sharedPivot,
      };
    });
    onUpsertPocketEdits(edits, `pscale:${selectedIds.length}`);
  };

  const applySelectionScaleMode = (nextMode: 'individual' | 'group') => {
    setScaleMode(nextMode);
    if (selectedIds.length < 2) return;
    const sharedPivot =
      nextMode === 'group' ? computeGroupPivot(selectedIds) : undefined;
    const edits: PocketEdit[] = selectedIds.map((id) => {
      const prev = pocketEdits.find((e) => e.id === id);
      return {
        id,
        scale: prev?.scale ?? primaryEdit?.scale ?? 1,
        dx: prev?.dx ?? 0,
        dy: prev?.dy ?? 0,
        affectNeighbors: prev?.affectNeighbors ?? primaryEdit?.affectNeighbors ?? true,
        scalePivot: sharedPivot,
      };
    });
    onUpsertPocketEdits(edits);
  };

  const applySelectionAffect = (affect: boolean) => {
    if (selectedIds.length === 0) return;
    const edits: PocketEdit[] = selectedIds.map((id) => {
      const prev = pocketEdits.find((e) => e.id === id);
      return {
        id,
        scale: prev?.scale ?? 1,
        dx: prev?.dx ?? 0,
        dy: prev?.dy ?? 0,
        affectNeighbors: affect,
        scalePivot: prev?.scalePivot,
      };
    });
    onUpsertPocketEdits(edits);
  };

  // Rich magnetic snap targets: holes, corners, pocket centers, pocket vertices, edge midpoints, rib midpoints
  const snapPoints = useMemo<SnapHit[]>(() => {
    const list: SnapHit[] = [];
    for (const reg of part.regions) {
      for (const h of reg.holes) {
        list.push({ pt: loopCentroid(h), kind: 'hole', label: 'Centru gaură' });
      }
      if (reg.outer.length <= 64) {
        for (let i = 0; i < reg.outer.length; i++) {
          const a = reg.outer[i];
          const b = reg.outer[(i + 1) % reg.outer.length];
          list.push({ pt: a, kind: 'corner', label: 'Colț' });
          list.push({
            pt: { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 },
            kind: 'mid',
            label: 'Mijloc latură',
          });
        }
      }
    }
    for (const r of ribs) {
      list.push({ pt: { x: r.x1, y: r.y1 }, kind: 'corner', label: 'Capăt nervură' });
      list.push({ pt: { x: r.x2, y: r.y2 }, kind: 'corner', label: 'Capăt nervură' });
      list.push({
        pt: { x: (r.x1 + r.x2) * 0.5, y: (r.y1 + r.y2) * 0.5 },
        kind: 'mid',
        label: 'Mijloc nervură',
      });
    }
    const virtualCorners: Array<{ pt: Pt; pi: number }> = [];
    const maxCornerExt = Math.max(14, params.filletRadius * 4);
    for (let pi = 0; pi < result.pockets.length; pi++) {
      const pk = result.pockets[pi];
      // Extract true straight pocket edges (ignoring rounded fillet arcs)
      const straightRuns = extractStraightEdgeRuns(pk.outer, 6, 5);
      for (const run of straightRuns) {
        list.push({
          pt: run.mid,
          kind: 'pocket-edge-mid',
          label: 'Mijloc margine pocket',
        });
      }
      for (const isl of pk.islands) {
        for (const run of extractStraightEdgeRuns(isl, 6, 5)) {
          list.push({
            pt: run.mid,
            kind: 'pocket-edge-mid',
            label: 'Mijloc margine insulă',
          });
        }
      }
      // Sample prominent vertices of pocket (low-priority fallback snap)
      const step = Math.max(1, Math.floor(pk.outer.length / 8));
      for (let i = 0; i < pk.outer.length; i += step) {
        list.push({ pt: pk.outer[i], kind: 'pocket-vertex', label: 'Vârf pocket' });
      }
      // Collect virtual sharp corners of adjacent straight walls so we can cluster
      // them into true solid junction nodes shared by multiple pockets.
      const longSegs = straightRuns.filter((r) => r.len >= 6);
      if (longSegs.length >= 2) {
        for (let i = 0; i < longSegs.length; i++) {
          const rA = longSegs[i];
          const rB = longSegs[(i + 1) % longSegs.length];
          const hit = lineLineIntersectBounded(rA.a, rA.b, rB.a, rB.b, maxCornerExt);
          if (hit) {
            virtualCorners.push({ pt: hit, pi });
          }
        }
      }
    }

    // Collect hole centers + approximate radii so junction nodes near holes are suppressed cleanly
    const holeInfos: Array<{ c: Pt; r: number }> = [];
    for (const reg of part.regions) {
      for (const h of reg.holes) {
        const c = loopCentroid(h);
        let maxR = 0;
        for (const p of h) {
          const d = Math.hypot(p.x - c.x, p.y - c.y);
          if (d > maxR) maxR = d;
        }
        holeInfos.push({ c, r: maxR });
      }
    }

    // Cluster virtual sharp corners from distinct pockets into true junction node centers
    const joinR = Math.max(
      8,
      Math.min(params.cellSize * 0.36, params.ribWidth * 2.5 + 3)
    );
    const holeClearancePad = Math.max(4, params.ribWidth);
    const usedCorner = new Array<boolean>(virtualCorners.length).fill(false);
    for (let i = 0; i < virtualCorners.length; i++) {
      if (usedCorner[i]) continue;
      const group: Array<{ pt: Pt; pi: number }> = [];
      const queue: number[] = [i];
      usedCorner[i] = true;
      while (queue.length > 0) {
        const cur = queue.shift()!;
        group.push(virtualCorners[cur]);
        for (let j = 0; j < virtualCorners.length; j++) {
          if (usedCorner[j]) continue;
          if (
            Math.hypot(
              virtualCorners[j].pt.x - virtualCorners[cur].pt.x,
              virtualCorners[j].pt.y - virtualCorners[cur].pt.y
            ) <= joinR
          ) {
            usedCorner[j] = true;
            queue.push(j);
          }
        }
      }
      // Average 1 point per distinct pocket so every meeting pocket weighs equally
      const byPocket = new Map<number, { sx: number; sy: number; n: number }>();
      for (const g of group) {
        const prev = byPocket.get(g.pi);
        if (prev) {
          prev.sx += g.pt.x;
          prev.sy += g.pt.y;
          prev.n++;
        } else {
          byPocket.set(g.pi, { sx: g.pt.x, sy: g.pt.y, n: 1 });
        }
      }
      if (byPocket.size >= 2) {
        let sx = 0;
        let sy = 0;
        for (const v of byPocket.values()) {
          sx += v.sx / v.n;
          sy += v.sy / v.n;
        }
        const nodePt = { x: sx / byPocket.size, y: sy / byPocket.size };
        // Skip junction dots that sit very close to a hole (use the hole center snap instead!)
        const tooCloseToHole = holeInfos.some(
          (hi) =>
            Math.hypot(nodePt.x - hi.c.x, nodePt.y - hi.c.y) <=
            hi.r + params.holeMargin + holeClearancePad
        );
        if (!tooCloseToHole) {
          list.push({
            pt: nodePt,
            kind: 'junction',
            label: `Nod (${byPocket.size} pockets)`,
          });
        }
      }
    }

    // Real intersections between manual ribs, outer edges, and other manual ribs
    for (let i = 0; i < ribs.length; i++) {
      const r1 = ribs[i];
      const a1 = { x: r1.x1, y: r1.y1 };
      const a2 = { x: r1.x2, y: r1.y2 };
      for (let j = i + 1; j < ribs.length; j++) {
        const r2 = ribs[j];
        const hit = segmentIntersect(a1, a2, { x: r2.x1, y: r2.y1 }, { x: r2.x2, y: r2.y2 });
        if (hit) list.push({ pt: hit, kind: 'intersect', label: 'Intersecție nervuri' });
      }
      for (const reg of part.regions) {
        for (let k = 0; k < reg.outer.length; k++) {
          const hit = segmentIntersect(
            a1,
            a2,
            reg.outer[k],
            reg.outer[(k + 1) % reg.outer.length]
          );
          if (hit) list.push({ pt: hit, kind: 'intersect', label: 'Intersecție contur' });
        }
      }
    }
    return list;
  }, [part, ribs, result.pockets, params.cellSize, params.ribWidth, params.filletRadius, params.holeMargin]);

  const findSnap = useCallback(
    (w: Pt): SnapHit | null => {
      const pointTol = Math.max(4, Math.min(11, 14 / view.scale));
      let best: SnapHit | null = null;
      let bestD = pointTol;

      // Priority pass 1: exact structural points (holes, junctions, corners, intersect, pocket edge mids, mids)
      // Give pocket-vertex a lower priority so it never steals a snap from structural nodes/midpoints
      const primaryKinds = new Set<SnapKind>([
        'hole',
        'junction',
        'corner',
        'intersect',
        'pocket-edge-mid',
        'mid',
      ]);
      for (const sp of snapPoints) {
        const d = Math.hypot(w.x - sp.pt.x, w.y - sp.pt.y);
        if (d >= pointTol) continue;
        const isPrimary = primaryKinds.has(sp.kind);
        const effD = sp.kind === 'junction' ? d * 0.62 : isPrimary ? d * 0.72 : d;
        if (effD < bestD) {
          bestD = effD;
          best = sp;
        }
      }
      if (best) return best;

      // Priority pass 2: nearest point on outer boundary edges or existing ribs
      const edgeTol = Math.max(3.5, Math.min(8, 10 / view.scale));
      let bestEdge: SnapHit | null = null;
      let bestEdgeD = edgeTol;
      for (const reg of part.regions) {
        for (let i = 0; i < reg.outer.length; i++) {
          const a = reg.outer[i];
          const b = reg.outer[(i + 1) % reg.outer.length];
          const hit = closestPointOnSegment(w.x, w.y, a.x, a.y, b.x, b.y);
          if (hit.dist < bestEdgeD) {
            bestEdgeD = hit.dist;
            bestEdge = { pt: hit.pt, kind: 'edge', label: 'Margine' };
          }
        }
      }
      for (const r of ribs) {
        const hit = closestPointOnSegment(w.x, w.y, r.x1, r.y1, r.x2, r.y2);
        if (hit.dist < bestEdgeD) {
          bestEdgeD = hit.dist;
          bestEdge = { pt: hit.pt, kind: 'edge', label: 'Nervură' };
        }
      }
      return bestEdge;
    },
    [snapPoints, part, ribs, view.scale]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          setSize({ w: Math.round(width), h: Math.round(height) });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitView = useCallback(() => {
    const pad = 48;
    const bw = Math.max(1, part.bbox.width);
    const bh = Math.max(1, part.bbox.height);
    const scaleX = Math.max(0.1, (size.w - pad * 2) / bw);
    const scaleY = Math.max(0.1, (size.h - pad * 2) / bh);
    const scale = Math.min(scaleX, scaleY);
    const cx = (part.bbox.minX + part.bbox.maxX) * 0.5;
    const cy = (part.bbox.minY + part.bbox.maxY) * 0.5;
    setView({
      scale,
      tx: size.w * 0.5 - cx * scale,
      ty: size.h * 0.5 + cy * scale,
    });
  }, [part.bbox, size.w, size.h]);

  const fittedPartRef = useRef<ParsedPart | null>(null);
  useEffect(() => {
    if (size.w > 50 && size.h > 50 && fittedPartRef.current !== part) {
      fittedPartRef.current = part;
      fitView();
    }
  }, [part, size.w, size.h, fitView]);

  const lastResetRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal !== lastResetRef.current) {
      lastResetRef.current = resetSignal;
      fitView();
    }
  }, [resetSignal, fitView]);

  const screenToWorld = useCallback(
    (mx: number, my: number): Pt => ({
      x: (mx - view.tx) / view.scale,
      y: (view.ty - my) / view.scale,
    }),
    [view]
  );

  // Render scene
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size.w * dpr;
    canvas.height = size.h * dpr;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const isDark = theme === 'dark';
    const colors = isDark
      ? {
          bg: '#0b0809',
          gridMinor: 'rgba(255, 255, 255, 0.035)',
          gridMajor: 'rgba(255, 255, 255, 0.09)',
          axis: 'rgba(255, 255, 255, 0.24)',
          plate: '#1f181b',
          safeFill: 'rgba(201, 198, 255, 0.08)',
          safeStroke: 'rgba(201, 198, 255, 0.6)',
          pocketCut: '#0b0809',
          pocketBlind: '#151018',
          pocketStroke: '#c9c6ff',
          pocketFill: 'rgba(201, 198, 255, 0.22)',
          pocketFillBlind: 'rgba(201, 198, 255, 0.34)',
          pocketHover: 'rgba(201, 198, 255, 0.42)',
          selStroke: '#ffffff',
          selFill: 'rgba(255, 255, 255, 0.22)',
          exclStroke: 'rgba(248, 113, 113, 0.72)',
          exclFill: 'rgba(239, 68, 68, 0.14)',
          keepoutStroke: '#f59e0b',
          keepoutFill: 'rgba(245, 158, 11, 0.16)',
          denseStroke: '#38bdf8',
          denseFill: 'rgba(56, 189, 248, 0.12)',
          ribLine: 'rgba(249, 115, 22, 0.85)',
          ribDraft: 'rgba(249, 115, 22, 0.45)',
          ribBad: 'rgba(239, 68, 68, 0.8)',
          snapOk: '#34d399',
          outer: '#faf8fa',
          hole: '#b4acb1',
          dimLine: 'rgba(255, 255, 255, 0.42)',
          dimText: '#faf8fa',
        }
      : {
          bg: '#faf8f8',
          gridMinor: 'rgba(46, 20, 22, 0.05)',
          gridMajor: 'rgba(46, 20, 22, 0.12)',
          axis: 'rgba(46, 20, 22, 0.28)',
          plate: '#e0d7d7',
          safeFill: 'rgba(110, 28, 35, 0.06)',
          safeStroke: 'rgba(110, 28, 35, 0.55)',
          pocketCut: '#faf8f8',
          pocketBlind: '#efe6e6',
          pocketStroke: '#6e1c23',
          pocketFill: 'rgba(110, 28, 35, 0.18)',
          pocketFillBlind: 'rgba(110, 28, 35, 0.3)',
          pocketHover: 'rgba(110, 28, 35, 0.38)',
          selStroke: '#140b0c',
          selFill: 'rgba(110, 28, 35, 0.3)',
          exclStroke: 'rgba(185, 28, 28, 0.75)',
          exclFill: 'rgba(220, 38, 38, 0.12)',
          keepoutStroke: '#b45309',
          keepoutFill: 'rgba(217, 119, 6, 0.14)',
          denseStroke: '#0369a1',
          denseFill: 'rgba(2, 132, 199, 0.1)',
          ribLine: 'rgba(194, 65, 12, 0.9)',
          ribDraft: 'rgba(194, 65, 12, 0.42)',
          ribBad: 'rgba(220, 38, 38, 0.8)',
          snapOk: '#059669',
          outer: '#140b0c',
          hole: '#594245',
          dimLine: 'rgba(46, 20, 22, 0.5)',
          dimText: '#140b0c',
        };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, size.w, size.h);

    const { scale, tx, ty } = view;

    if (showGrid) {
      const targetPx = 48;
      const rawStep = targetPx / scale;
      const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
      const norm = rawStep / mag;
      const step = norm < 2 ? mag : norm < 5 ? mag * 2 : mag * 5;
      const minor = step / 5;

      const worldMinX = -tx / scale;
      const worldMaxX = (size.w - tx) / scale;
      const worldMinY = (ty - size.h) / scale;
      const worldMaxY = ty / scale;

      const drawGridLines = (gStep: number, color: string) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.beginPath();
        const xStart = Math.floor(worldMinX / gStep) * gStep;
        for (let x = xStart; x <= worldMaxX; x += gStep) {
          const sx = Math.round(tx + x * scale) + 0.5;
          ctx.moveTo(sx, 0);
          ctx.lineTo(sx, size.h);
        }
        const yStart = Math.floor(worldMinY / gStep) * gStep;
        for (let y = yStart; y <= worldMaxY; y += gStep) {
          const sy = Math.round(ty - y * scale) + 0.5;
          ctx.moveTo(0, sy);
          ctx.lineTo(size.w, sy);
        }
        ctx.stroke();
      };

      if (minor * scale >= 6) drawGridLines(minor, colors.gridMinor);
      drawGridLines(step, colors.gridMajor);

      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.axis;
      ctx.beginPath();
      ctx.moveTo(0, ty);
      ctx.lineTo(size.w, ty);
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, size.h);
      ctx.stroke();
    }

    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(scale, -scale);

    // 1. Solid plate
    ctx.beginPath();
    for (const region of part.regions) {
      traceLoop(ctx, region.outer);
      for (const h of region.holes) traceLoop(ctx, h);
    }
    ctx.fillStyle = colors.plate;
    ctx.fill('evenodd');

    // 2. Dense zones background tint
    for (const dz of denseZones) {
      const pts = getDensePoints(dz);
      if (pts.length < 3) continue;
      ctx.save();
      ctx.globalAlpha = dz.hidden ? 0.25 : 1;
      ctx.beginPath();
      traceLoop(ctx, pts);
      ctx.fillStyle = colors.denseFill;
      ctx.fill();
      ctx.restore();
    }

    // 2b. Real FEM Topology Heatmap (von Mises stress or relative density)
    if (params.pattern === 'topology' && topoResult && topoOverlay !== 'none') {
      const { nx, ny, dx, minX, minY, activeMask, density, stress, maxStressMpa } = topoResult;
      const maxS = Math.max(1e-4, maxStressMpa);
      for (let iy = 0; iy < ny; iy++) {
        for (let ix = 0; ix < nx; ix++) {
          const ei = iy * nx + ix;
          if (!activeMask[ei]) continue;
          const x = minX + ix * dx;
          const y = minY + iy * dx;
          if (topoOverlay === 'density') {
            const d = density[ei];
            if (d < 0.08) continue;
            ctx.fillStyle = isDark
              ? `rgba(201, 198, 255, ${(d * 0.72).toFixed(3)})`
              : `rgba(110, 28, 35, ${(d * 0.68).toFixed(3)})`;
          } else {
            // Stress heatmap: cool blue -> cyan -> amber -> crimson
            const t = Math.min(1, Math.sqrt(stress[ei] / maxS));
            if (density[ei] < 0.15) continue;
            let r = 30;
            let g = 100;
            let b = 220;
            if (t < 0.33) {
              const u = t / 0.33;
              r = Math.round(30 + u * 20);
              g = Math.round(100 + u * 115);
              b = Math.round(220 - u * 60);
            } else if (t < 0.66) {
              const u = (t - 0.33) / 0.33;
              r = Math.round(50 + u * 195);
              g = Math.round(215 - u * 45);
              b = Math.round(160 - u * 135);
            } else {
              const u = (t - 0.66) / 0.34;
              r = Math.round(245 - u * 6);
              g = Math.round(170 - u * 120);
              b = Math.round(25 + u * 35);
            }
            ctx.fillStyle = `rgba(${r},${g},${b},0.72)`;
          }
          ctx.fillRect(x, y, dx + 0.06, dx + 0.06);
        }
      }
    }

    // 3. Safe zone overlay
    if (showSafeZone && result.safeZones.length > 0) {
      ctx.beginPath();
      for (const sz of result.safeZones) {
        traceLoop(ctx, sz.outer);
        for (const isl of sz.islands) traceLoop(ctx, isl);
      }
      ctx.fillStyle = colors.safeFill;
      ctx.fill('evenodd');
      ctx.strokeStyle = colors.safeStroke;
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([5 / scale, 4 / scale]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Active pockets
    if (result.pockets.length > 0) {
      ctx.beginPath();
      for (const pk of result.pockets) {
        traceLoop(ctx, pk.outer);
        for (const isl of pk.islands) traceLoop(ctx, isl);
      }
      ctx.fillStyle = params.mode === 'through' ? colors.pocketCut : colors.pocketBlind;
      ctx.fill('evenodd');
      ctx.strokeStyle = colors.pocketStroke;
      ctx.lineWidth = 1.4 / scale;
      ctx.stroke();
      ctx.fillStyle = params.mode === 'through' ? colors.pocketFill : colors.pocketFillBlind;
      ctx.fill('evenodd');
    }

    // 5. Hovered / Multi-Selected pocket highlights
    const selSet = new Set(selectedIds);
    if (hoveredPocket && !hoveredPocket.excluded && !selSet.has(hoveredPocket.id)) {
      const hp = result.pockets.find((p) => p.id === hoveredPocket.id);
      if (hp) {
        ctx.beginPath();
        traceLoop(ctx, hp.outer);
        for (const isl of hp.islands) traceLoop(ctx, isl);
        ctx.fillStyle = tool === 'exclude' ? colors.exclFill : colors.pocketHover;
        ctx.fill('evenodd');
        ctx.strokeStyle = tool === 'exclude' ? colors.exclStroke : colors.pocketStroke;
        ctx.lineWidth = 2.1 / scale;
        ctx.stroke();
      }
    }

    if (selectedIds.length > 0) {
      let sx = 0;
      let sy = 0;
      let cnt = 0;
      for (const pk of result.pockets) {
        if (!selSet.has(pk.id)) continue;
        ctx.beginPath();
        traceLoop(ctx, pk.outer);
        for (const isl of pk.islands) traceLoop(ctx, isl);
        ctx.fillStyle = colors.selFill;
        ctx.fill('evenodd');
        ctx.strokeStyle = colors.selStroke;
        ctx.lineWidth = 2.2 / scale;
        ctx.stroke();
        const c = loopCentroid(pk.outer);
        sx += c.x;
        sy += c.y;
        cnt++;
        ctx.fillStyle = colors.selStroke;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 3.2 / scale, 0, Math.PI * 2);
        ctx.fill();
      }
      if (cnt > 1 && scaleMode === 'group') {
        const gx = sx / cnt;
        const gy = sy / cnt;
        const r = 7 / scale;
        ctx.strokeStyle = colors.snapOk;
        ctx.lineWidth = 1.6 / scale;
        ctx.beginPath();
        ctx.moveTo(gx - r, gy);
        ctx.lineTo(gx + r, gy);
        ctx.moveTo(gx, gy - r);
        ctx.lineTo(gx, gy + r);
        ctx.stroke();
      }
    }

    if (marqueeBox) {
      const mx = Math.min(marqueeBox.x1, marqueeBox.x2);
      const my = Math.min(marqueeBox.y1, marqueeBox.y2);
      const mw = Math.abs(marqueeBox.x2 - marqueeBox.x1);
      const mh = Math.abs(marqueeBox.y2 - marqueeBox.y1);
      ctx.fillStyle = colors.safeFill;
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeStyle = colors.selStroke;
      ctx.lineWidth = 1.2 / scale;
      ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.strokeRect(mx, my, mw, mh);
      ctx.setLineDash([]);
    }

    // 6. Excluded pockets
    if (result.excludedPockets.length > 0) {
      ctx.setLineDash([4 / scale, 3 / scale]);
      for (const ep of result.excludedPockets) {
        ctx.beginPath();
        traceLoop(ctx, ep.outer);
        for (const isl of ep.islands) traceLoop(ctx, isl);
        ctx.fillStyle = colors.exclFill;
        ctx.fill('evenodd');
        ctx.strokeStyle = colors.exclStroke;
        ctx.lineWidth = hoveredPocket?.id === ep.id ? 2.2 / scale : 1.2 / scale;
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    // 7. Keepout zones (rect, brush capsule, lasso)
    for (const k of keepouts) {
      const pts = getKeepoutPoints(k);
      if (pts.length < 3) continue;
      const isAct = activeLayerId === k.id;
      const isDelHover = tool === 'exclude' && hoveredZone?.kind === 'keepout' && hoveredZone.id === k.id;
      const isSelHover = tool === 'select' && hoveredZone?.kind === 'keepout' && hoveredZone.id === k.id;
      ctx.save();
      ctx.globalAlpha = k.hidden ? 0.28 : 1;
      ctx.beginPath();
      traceLoop(ctx, pts);
      ctx.fillStyle = isDelHover ? 'rgba(239, 68, 68, 0.28)' : colors.keepoutFill;
      ctx.fill();
      ctx.strokeStyle = isDelHover ? '#ef4444' : isAct ? '#ffffff' : isSelHover ? '#fbbf24' : colors.keepoutStroke;
      ctx.lineWidth = (isAct || isDelHover ? 2.6 : 1.4) / scale;
      ctx.setLineDash(isAct || isDelHover ? [] : [5 / scale, 3 / scale]);
      ctx.stroke();
      ctx.restore();
    }

    // 8. Dense zone outlines
    for (const dz of denseZones) {
      const pts = getDensePoints(dz);
      if (pts.length < 3) continue;
      const isAct = activeLayerId === dz.id;
      const isDelHover = tool === 'exclude' && hoveredZone?.kind === 'dense' && hoveredZone.id === dz.id;
      const isSelHover = tool === 'select' && hoveredZone?.kind === 'dense' && hoveredZone.id === dz.id;
      ctx.save();
      ctx.globalAlpha = dz.hidden ? 0.28 : 1;
      ctx.beginPath();
      traceLoop(ctx, pts);
      if (isDelHover) {
        ctx.fillStyle = 'rgba(239, 68, 68, 0.22)';
        ctx.fill();
      }
      ctx.strokeStyle = isDelHover ? '#ef4444' : isAct ? '#ffffff' : isSelHover ? '#7dd3fc' : colors.denseStroke;
      ctx.lineWidth = (isAct || isDelHover ? 2.6 : 1.4) / scale;
      ctx.setLineDash(isAct || isDelHover ? [] : [6 / scale, 3 / scale]);
      ctx.stroke();
      ctx.restore();
    }

    // 9. Manual ribs (with full-width selection capsule, hover states & draggable endpoint handles!)
    for (const r of ribs) {
      const isAct = activeLayerId === r.id;
      const isDelHover = tool === 'exclude' && hoveredRibId === r.id;
      const isSelHover = (tool === 'select' || tool === 'rib') && hoveredRibId === r.id;
      ctx.save();
      ctx.globalAlpha = r.hidden ? 0.3 : 1;
      // Show true-width body tint when selected or hovered so user instantly sees the rib!
      if (isAct || isDelHover || isSelHover) {
        ctx.strokeStyle = isDelHover
          ? 'rgba(239, 68, 68, 0.42)'
          : isAct
            ? 'rgba(249, 115, 22, 0.34)'
            : 'rgba(249, 115, 22, 0.2)';
        ctx.lineWidth = r.width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(r.x1, r.y1);
        ctx.lineTo(r.x2, r.y2);
        ctx.stroke();
      }
      // Crisp centerline
      ctx.strokeStyle = isDelHover ? '#ef4444' : isAct ? '#ffffff' : colors.ribLine;
      ctx.lineWidth = (isAct || isDelHover ? 2.6 : isSelHover ? 2.2 : 1.5) / scale;
      ctx.setLineDash(isAct || isDelHover ? [] : [4 / scale, 3 / scale]);
      ctx.beginPath();
      ctx.moveTo(r.x1, r.y1);
      ctx.lineTo(r.x2, r.y2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draggable endpoint handles on selected rib!
      if (isAct) {
        const hr = 6.2 / scale;
        const pts: Array<{ pt: Pt; key: 'p1' | 'p2' }> = [
          { pt: { x: r.x1, y: r.y1 }, key: 'p1' },
          { pt: { x: r.x2, y: r.y2 }, key: 'p2' },
        ];
        for (const h of pts) {
          const hot = hoveredRibHandle === h.key;
          ctx.beginPath();
          ctx.arc(h.pt.x, h.pt.y, hot ? hr * 1.25 : hr, 0, Math.PI * 2);
          ctx.fillStyle = hot ? '#34d399' : '#ffffff';
          ctx.fill();
          ctx.strokeStyle = hot ? '#064e3b' : '#f97316';
          ctx.lineWidth = 2.2 / scale;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // Draft rib preview (green/orange when valid snapped, red when floating!)
    if (draftRib) {
      ctx.save();
      ctx.strokeStyle = draftRib.endValid ? colors.ribDraft : colors.ribBad;
      ctx.lineWidth = ribDrawWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(draftRib.x1, draftRib.y1);
      ctx.lineTo(draftRib.x2, draftRib.y2);
      ctx.stroke();
      ctx.strokeStyle = draftRib.endValid ? colors.ribLine : '#ef4444';
      ctx.lineWidth = 1.4 / scale;
      ctx.beginPath();
      ctx.moveTo(draftRib.x1, draftRib.y1);
      ctx.lineTo(draftRib.x2, draftRib.y2);
      ctx.stroke();
      ctx.restore();
    }

    // Draft box / lasso / circle brush previews
    if (draftBox) {
      const x = Math.min(draftBox.x1, draftBox.x2);
      const y = Math.min(draftBox.y1, draftBox.y2);
      const w = Math.abs(draftBox.x2 - draftBox.x1);
      const h = Math.abs(draftBox.y2 - draftBox.y1);
      const isDense = dragRef.current.mode === 'dense-rect';
      ctx.fillStyle = isDense ? colors.denseFill : colors.keepoutFill;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = isDense ? colors.denseStroke : colors.keepoutStroke;
      ctx.lineWidth = 1.8 / scale;
      ctx.strokeRect(x, y, w, h);
    }

    if (draftPoly && draftPoly.length >= 2) {
      const isKeep = dragRef.current.mode === 'keepout-circle' || dragRef.current.mode === 'keepout-lasso';
      if (dragRef.current.mode === 'dense-circle' || dragRef.current.mode === 'keepout-circle') {
        ctx.save();
        ctx.strokeStyle = isKeep ? colors.keepoutFill : colors.denseFill;
        ctx.lineWidth = (isKeep ? keepoutBrushRadius : brushRadius) * 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(draftPoly[0].x, draftPoly[0].y);
        for (let i = 1; i < draftPoly.length; i++) ctx.lineTo(draftPoly[i].x, draftPoly[i].y);
        ctx.stroke();
        ctx.restore();
      } else {
        ctx.beginPath();
        traceLoop(ctx, draftPoly);
        ctx.fillStyle = isKeep ? colors.keepoutFill : colors.denseFill;
        ctx.fill();
        ctx.strokeStyle = isKeep ? colors.keepoutStroke : colors.denseStroke;
        ctx.lineWidth = 1.6 / scale;
        ctx.stroke();
      }
    }

    // Live circular brush cursor preview (Dense & Keep solid)
    if (cursorMm && ((tool === 'dense' && denseShape === 'circle') || (tool === 'keepout' && keepoutShape === 'circle'))) {
      const isKeep = tool === 'keepout';
      ctx.strokeStyle = isKeep ? colors.keepoutStroke : colors.denseStroke;
      ctx.lineWidth = 1.3 / scale;
      ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.beginPath();
      ctx.arc(cursorMm.x, cursorMm.y, isKeep ? keepoutBrushRadius : brushRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Subtle target dots on multi-pocket junction nodes, pocket edge midpoints & hole centers while drawing/dragging a rib
    const showSnapTargets = tool === 'rib' || isDraggingRibEnd;
    if (showSnapTargets) {
      ctx.save();
      const dotR = 2.6 / scale;
      const nodeR = 3.2 / scale;
      ctx.fillStyle = isDark ? 'rgba(52, 211, 153, 0.7)' : 'rgba(5, 150, 105, 0.72)';
      for (const sp of snapPoints) {
        if (sp.kind === 'junction') {
          ctx.beginPath();
          ctx.arc(sp.pt.x, sp.pt.y, nodeR, 0, Math.PI * 2);
          ctx.fill();
        } else if (sp.kind === 'pocket-edge-mid' || sp.kind === 'hole') {
          ctx.beginPath();
          ctx.arc(sp.pt.x, sp.pt.y, dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    // Distinct magnetic snap marker for Rib tool or dragging rib endpoint
    if (showSnapTargets && snapHit) {
      const s = 6 / scale;
      ctx.strokeStyle = colors.snapOk;
      ctx.fillStyle = colors.snapOk;
      ctx.lineWidth = 1.8 / scale;
      ctx.beginPath();
      if (snapHit.kind === 'corner') {
        ctx.strokeRect(snapHit.pt.x - s, snapHit.pt.y - s, s * 2, s * 2);
      } else if (snapHit.kind === 'intersect') {
        // Crisp X crosshair marker for rib/contour intersections
        ctx.moveTo(snapHit.pt.x - s, snapHit.pt.y - s);
        ctx.lineTo(snapHit.pt.x + s, snapHit.pt.y + s);
        ctx.moveTo(snapHit.pt.x - s, snapHit.pt.y + s);
        ctx.lineTo(snapHit.pt.x + s, snapHit.pt.y - s);
        ctx.stroke();
      } else if (snapHit.kind === 'junction') {
        // Concentric target circle for multi-pocket junction node center
        ctx.arc(snapHit.pt.x, snapHit.pt.y, s * 1.15, 0, Math.PI * 2);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(snapHit.pt.x, snapHit.pt.y, s * 0.42, 0, Math.PI * 2);
        ctx.fill();
      } else if (snapHit.kind === 'mid' || snapHit.kind === 'pocket-edge-mid') {
        ctx.moveTo(snapHit.pt.x, snapHit.pt.y + s);
        ctx.lineTo(snapHit.pt.x + s, snapHit.pt.y);
        ctx.lineTo(snapHit.pt.x, snapHit.pt.y - s);
        ctx.lineTo(snapHit.pt.x - s, snapHit.pt.y);
        ctx.closePath();
        ctx.stroke();
      } else {
        ctx.arc(snapHit.pt.x, snapHit.pt.y, s, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 10. Outer contours & holes
    ctx.strokeStyle = colors.outer;
    ctx.lineWidth = 1.6 / scale;
    ctx.beginPath();
    for (const region of part.regions) traceLoop(ctx, region.outer);
    ctx.stroke();

    ctx.strokeStyle = colors.hole;
    ctx.lineWidth = 1.4 / scale;
    ctx.beginPath();
    for (const region of part.regions) {
      for (const h of region.holes) traceLoop(ctx, h);
    }
    ctx.stroke();

    // 11. FEM Boundary Conditions overlay (fixed support triangles & load arrows)
    if (params.pattern === 'topology' && topoResult) {
      const supR = 7.5 / scale;
      ctx.fillStyle = 'rgba(52, 211, 153, 0.22)';
      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 1.8 / scale;
      for (const sp of topoResult.supportPts) {
        ctx.beginPath();
        ctx.moveTo(sp.x, sp.y - supR * 0.2);
        ctx.lineTo(sp.x - supR * 0.85, sp.y - supR * 1.45);
        ctx.lineTo(sp.x + supR * 0.85, sp.y - supR * 1.45);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      const arrowLen = 24 / scale;
      const headLen = 6.5 / scale;
      const dxL = topoResult.loadDir.x;
      const dyL = topoResult.loadDir.y;
      const nxL = -dyL;
      const nyL = dxL;
      ctx.strokeStyle = '#ef4444';
      ctx.fillStyle = '#ef4444';
      ctx.lineWidth = 2.2 / scale;
      for (const lp of topoResult.loadPts) {
        const ex = lp.x + dxL * arrowLen;
        const ey = lp.y + dyL * arrowLen;
        ctx.beginPath();
        ctx.moveTo(lp.x, lp.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - dxL * headLen + nxL * headLen * 0.45, ey - dyL * headLen + nyL * headLen * 0.45);
        ctx.lineTo(ex - dxL * headLen - nxL * headLen * 0.45, ey - dyL * headLen - nyL * headLen * 0.45);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.restore();

    // Screen-space badges
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const dz of denseZones) {
      const pts = getDensePoints(dz);
      if (pts.length === 0) continue;
      const minX = Math.min(...pts.map((p) => p.x));
      const maxY = Math.max(...pts.map((p) => p.y));
      const sx = tx + minX * scale + 4;
      const sy = ty - maxY * scale + 4;
      const txt = `+${getDensePct(dz)}%${dz.hidden ? ' (ascuns)' : ''}`;
      const tw = ctx.measureText(txt).width + 8;
      ctx.globalAlpha = dz.hidden ? 0.45 : 1;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - 2, sy - 1, tw, 13);
      ctx.fillStyle = activeLayerId === dz.id ? '#ffffff' : colors.denseStroke;
      ctx.fillText(txt, sx + 2, sy + 1);
      ctx.globalAlpha = 1;
    }
    for (const k of keepouts) {
      const pts = getKeepoutPoints(k);
      if (pts.length === 0) continue;
      const minX = Math.min(...pts.map((p) => p.x));
      const maxY = Math.max(...pts.map((p) => p.y));
      const sx = tx + minX * scale + 4;
      const sy = ty - maxY * scale + 4;
      const txt = k.hidden ? 'SOLID (ascuns)' : 'SOLID';
      const tw = ctx.measureText(txt).width + 6;
      ctx.globalAlpha = k.hidden ? 0.45 : 1;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - 2, sy - 1, tw, 13);
      ctx.fillStyle = activeLayerId === k.id ? '#ffffff' : colors.keepoutStroke;
      ctx.fillText(txt, sx, sy + 1);
      ctx.globalAlpha = 1;
    }

    // Snap label beside cursor
    if ((tool === 'rib' || isDraggingRibEnd) && snapHit) {
      const sx = tx + snapHit.pt.x * scale + 12;
      const sy = ty - snapHit.pt.y * scale - 16;
      ctx.font = '500 10px "IBM Plex Mono", monospace';
      const lw = ctx.measureText(snapHit.label).width + 8;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx, sy, lw, 14);
      ctx.fillStyle = colors.snapOk;
      ctx.fillText(snapHit.label, sx + 4, sy + 2);
    }

    // Live tooltip in Elimină (X) when hovering a rib or zone
    if (tool === 'exclude' && cursorMm && (hoveredRibId || hoveredZone)) {
      const sx = tx + cursorMm.x * scale + 12;
      const sy = ty - cursorMm.y * scale - 18;
      const lbl = hoveredRibId ? 'Click = șterge nervura' : 'Click = șterge zona';
      ctx.font = '600 10.5px "IBM Plex Mono", monospace';
      const lw = ctx.measureText(lbl).width + 10;
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(sx, sy, lw, 16);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(lbl, sx + 5, sy + 3);
    }

    if (draftRib) {
      const len = Math.hypot(draftRib.x2 - draftRib.x1, draftRib.y2 - draftRib.y1);
      if (len >= 4) {
        const sx = tx + ((draftRib.x1 + draftRib.x2) * 0.5) * scale;
        const sy = ty - ((draftRib.y1 + draftRib.y2) * 0.5) * scale - 18;
        const label = draftRib.endValid
          ? `Rib ${len.toFixed(1)} mm`
          : 'Fixează capătul pe un punct de snap';
        ctx.font = '500 11px "IBM Plex Mono", monospace';
        const lw = ctx.measureText(label).width + 10;
        ctx.fillStyle = colors.bg;
        ctx.fillRect(sx - lw * 0.5, sy - 8, lw, 16);
        ctx.fillStyle = draftRib.endValid ? colors.ribLine : '#ef4444';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, sx, sy);
      }
    }

    if (draftBox) {
      const isDense = dragRef.current.mode === 'dense-rect';
      const wMm = Math.abs(draftBox.x2 - draftBox.x1);
      const hMm = Math.abs(draftBox.y2 - draftBox.y1);
      const sx = tx + ((draftBox.x1 + draftBox.x2) * 0.5) * scale;
      const sy = ty - Math.max(draftBox.y1, draftBox.y2) * scale - 14;
      const label = `${isDense ? `+${densePct}% ` : ''}${wMm.toFixed(1)} × ${hMm.toFixed(1)} mm`;
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      const lw = ctx.measureText(label).width + 10;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - lw * 0.5, sy - 8, lw, 16);
      ctx.fillStyle = isDense ? colors.denseStroke : colors.keepoutStroke;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy);
    }

    // Overall dimension callouts
    if (showDims) {
      const { minX, minY, maxX, maxY, width, height } = part.bbox;
      const sx1 = tx + minX * scale;
      const sx2 = tx + maxX * scale;
      const syTop = ty - maxY * scale;
      const syBot = ty - minY * scale;

      ctx.strokeStyle = colors.dimLine;
      ctx.lineWidth = 1;
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const dy = syBot + 24;
      ctx.beginPath();
      ctx.moveTo(sx1, syBot + 6);
      ctx.lineTo(sx1, dy + 6);
      ctx.moveTo(sx2, syBot + 6);
      ctx.lineTo(sx2, dy + 6);
      ctx.moveTo(sx1, dy);
      ctx.lineTo(sx2, dy);
      ctx.stroke();

      const wLabel = `${width.toFixed(1)} mm`;
      const wm = ctx.measureText(wLabel).width + 10;
      ctx.fillStyle = colors.bg;
      ctx.fillRect((sx1 + sx2 - wm) * 0.5, dy - 8, wm, 16);
      ctx.fillStyle = colors.dimText;
      ctx.fillText(wLabel, (sx1 + sx2) * 0.5, dy);

      const dx = sx2 + 24;
      ctx.beginPath();
      ctx.moveTo(sx2 + 6, syTop);
      ctx.lineTo(dx + 6, syTop);
      ctx.moveTo(sx2 + 6, syBot);
      ctx.lineTo(dx + 6, syBot);
      ctx.moveTo(dx, syTop);
      ctx.lineTo(dx, syBot);
      ctx.stroke();

      const hLabel = `${height.toFixed(1)} mm`;
      ctx.save();
      ctx.translate(dx, (syTop + syBot) * 0.5);
      ctx.rotate(-Math.PI * 0.5);
      const hm = ctx.measureText(hLabel).width + 10;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(-hm * 0.5, -8, hm, 16);
      ctx.fillStyle = colors.dimText;
      ctx.fillText(hLabel, 0, 0);
      ctx.restore();
    }
  }, [
    part,
    result,
    params.mode,
    params.pattern,
    params.ribWidth,
    topoResult,
    topoOverlay,
    ribDrawWidth,
    activeLayerId,
    view,
    size,
    showGrid,
    showSafeZone,
    showDims,
    theme,
    hoveredPocket,
    hoveredRibId,
    hoveredRibHandle,
    hoveredZone,
    selectedIds,
    scaleMode,
    marqueeBox,
    keepouts,
    ribs,
    denseZones,
    draftBox,
    draftPoly,
    draftRib,
    snapHit,
    snapPoints,
    tool,
    denseShape,
    densePct,
    brushRadius,
    keepoutShape,
    keepoutBrushRadius,
    cursorMm,
  ]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setView((v) => {
      const nextScale = Math.max(0.2, Math.min(80, v.scale * factor));
      const wx = (mx - v.tx) / v.scale;
      const wy = (v.ty - my) / v.scale;
      return {
        scale: nextScale,
        tx: mx - wx * nextScale,
        ty: my + wy * nextScale,
      };
    });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const rawW = screenToWorld(mx, my);

    if (e.button === 1 || e.button === 2 || tool === 'pan') {
      dragRef.current = {
        active: true,
        mode: 'pan',
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        wx: rawW.x,
        wy: rawW.y,
        startEdits: {},
        startRib: null,
      };
      return;
    }

    // Allow dragging the endpoint handles of the currently selected rib in BOTH Selectează and Nervură!
    if (e.button === 0 && activeRib && (tool === 'select' || tool === 'rib')) {
      const hTol = Math.max(6, 11 / view.scale);
      if (Math.hypot(rawW.x - activeRib.x1, rawW.y - activeRib.y1) <= hTol) {
        dragRef.current = {
          active: true,
          mode: 'rib-end1',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: { ...activeRib },
        };
        return;
      }
      if (Math.hypot(rawW.x - activeRib.x2, rawW.y - activeRib.y2) <= hTol) {
        dragRef.current = {
          active: true,
          mode: 'rib-end2',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: { ...activeRib },
        };
        return;
      }
    }

    if (e.button === 0 && tool === 'select') {
      // 1. Hit-test manual ribs first so they are effortless to select, move, resize, or delete!
      let hitRib: ManualRib | null = null;
      let bestRibD = Infinity;
      for (const r of ribs) {
        const tol = Math.max(4.5, r.width * 0.55 + 4 / view.scale);
        const d = closestPointOnSegment(rawW.x, rawW.y, r.x1, r.y1, r.x2, r.y2).dist;
        if (d <= tol && d < bestRibD) {
          bestRibD = d;
          hitRib = r;
        }
      }
      if (hitRib) {
        setSelectedIds([]);
        onSelectLayer(hitRib.id);
        dragRef.current = {
          active: true,
          mode: 'rib-move',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: { ...hitRib },
        };
        return;
      }

      // 2. Hit-test pockets
      const hit = hitTestPocket(rawW.x, rawW.y, result.pockets);
      if (hit) {
        onSelectLayer(null);
        let nextSel: string[];
        if (e.shiftKey) {
          nextSel = selectedIds.includes(hit.id)
            ? selectedIds.filter((id) => id !== hit.id)
            : [...selectedIds, hit.id];
          setSelectedIds(nextSel);
          return;
        }
        nextSel = selectedIds.includes(hit.id) ? selectedIds : [hit.id];
        setSelectedIds(nextSel);
        const startEdits: Record<string, { dx: number; dy: number }> = {};
        for (const id of nextSel) {
          const ex = pocketEdits.find((pe) => pe.id === id);
          startEdits[id] = { dx: ex?.dx ?? 0, dy: ex?.dy ?? 0 };
        }
        dragRef.current = {
          active: true,
          mode: 'move-pockets',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits,
          startRib: null,
        };
        return;
      }

      // 3. Hit-test keepout boxes & dense zones
      for (const k of keepouts) {
        const pts = getKeepoutPoints(k);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          setSelectedIds([]);
          onSelectLayer(k.id);
          return;
        }
      }
      for (const dz of denseZones) {
        const pts = getDensePoints(dz);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          setSelectedIds([]);
          onSelectLayer(dz.id);
          return;
        }
      }

      // 4. Empty space -> marquee select
      if (!e.shiftKey) {
        setSelectedIds([]);
        onSelectLayer(null);
      }
      dragRef.current = {
        active: true,
        mode: 'marquee',
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        wx: rawW.x,
        wy: rawW.y,
        startEdits: {},
        startRib: null,
      };
      setMarqueeBox({ x1: rawW.x, y1: rawW.y, x2: rawW.x, y2: rawW.y });
      return;
    }

    if (e.button === 0 && tool === 'exclude') {
      for (const r of ribs) {
        const tol = Math.max(4.5, r.width * 0.6 + 4 / view.scale);
        if (closestPointOnSegment(rawW.x, rawW.y, r.x1, r.y1, r.x2, r.y2).dist <= tol) {
          onRemoveRib(r.id);
          return;
        }
      }
      for (const k of keepouts) {
        const pts = getKeepoutPoints(k);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          onRemoveKeepout(k.id);
          return;
        }
      }
      for (const dz of denseZones) {
        const pts = getDensePoints(dz);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          onRemoveDenseZone(dz.id);
          return;
        }
      }
      const hitActive = hitTestPocket(rawW.x, rawW.y, result.pockets);
      if (hitActive) {
        onToggleExcludePocket(hitActive.id);
        return;
      }
      const hitExcl = hitTestPocket(rawW.x, rawW.y, result.excludedPockets);
      if (hitExcl) onToggleExcludePocket(hitExcl.id);
      return;
    }

    if (e.button === 0 && tool === 'keepout') {
      if (keepoutShape === 'rect') {
        dragRef.current = {
          active: true,
          mode: 'keepout',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftBox({ x1: rawW.x, y1: rawW.y, x2: rawW.x, y2: rawW.y });
      } else if (keepoutShape === 'circle') {
        dragRef.current = {
          active: true,
          mode: 'keepout-circle',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftPoly([rawW]);
      } else {
        dragRef.current = {
          active: true,
          mode: 'keepout-lasso',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftPoly([rawW]);
      }
      return;
    }

    if (e.button === 0 && tool === 'dense') {
      if (denseShape === 'rect') {
        dragRef.current = {
          active: true,
          mode: 'dense-rect',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftBox({ x1: rawW.x, y1: rawW.y, x2: rawW.x, y2: rawW.y });
      } else if (denseShape === 'circle') {
        dragRef.current = {
          active: true,
          mode: 'dense-circle',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftPoly([rawW]);
      } else {
        dragRef.current = {
          active: true,
          mode: 'dense-lasso',
          x: e.clientX,
          y: e.clientY,
          tx: view.tx,
          ty: view.ty,
          wx: rawW.x,
          wy: rawW.y,
          startEdits: {},
          startRib: null,
        };
        setDraftPoly([rawW]);
      }
      return;
    }

    if (e.button === 0 && tool === 'rib') {
      // Remember if an existing rib sits under the cursor: quick click selects it, drag draws a new rib!
      let clickedRib: ManualRib | null = null;
      let bestRibD = Infinity;
      for (const r of ribs) {
        const tol = Math.max(5, r.width * 0.6 + 5 / view.scale);
        const d = closestPointOnSegment(rawW.x, rawW.y, r.x1, r.y1, r.x2, r.y2).dist;
        if (d <= tol && d < bestRibD) {
          bestRibD = d;
          clickedRib = r;
        }
      }
      const hit = findSnap(rawW);
      if (!hit) {
        if (clickedRib) {
          setSelectedIds([]);
          onSelectLayer(clickedRib.id);
        }
        return;
      }
      dragRef.current = {
        active: true,
        mode: 'rib',
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        wx: hit.pt.x,
        wy: hit.pt.y,
        startEdits: {},
        startRib: clickedRib,
      };
      setDraftRib({ x1: hit.pt.x, y1: hit.pt.y, x2: hit.pt.x, y2: hit.pt.y, endValid: false });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const rawW = screenToWorld(mx, my);
    setCursorMm(rawW);

    const draggingEnd =
      dragRef.current.active &&
      (dragRef.current.mode === 'rib-end1' || dragRef.current.mode === 'rib-end2');

    if (tool === 'rib' || draggingEnd) {
      const hit = findSnap(rawW);
      setSnapHit(hit);
      if (dragRef.current.active && dragRef.current.mode === 'rib') {
        const endPt = hit ? hit.pt : rawW;
        const len = Math.hypot(endPt.x - dragRef.current.wx, endPt.y - dragRef.current.wy);
        setDraftRib({
          x1: dragRef.current.wx,
          y1: dragRef.current.wy,
          x2: endPt.x,
          y2: endPt.y,
          endValid: Boolean(hit) && len >= 5,
        });
        return;
      }
      if (draggingEnd && dragRef.current.startRib) {
        const sr = dragRef.current.startRib;
        const pt = hit ? hit.pt : rawW;
        const other = dragRef.current.mode === 'rib-end1' ? { x: sr.x2, y: sr.y2 } : { x: sr.x1, y: sr.y1 };
        if (Math.hypot(pt.x - other.x, pt.y - other.y) >= 4) {
          onUpdateRib(
            dragRef.current.mode === 'rib-end1'
              ? { ...sr, x1: pt.x, y1: pt.y }
              : { ...sr, x2: pt.x, y2: pt.y },
            true
          );
        }
        return;
      }
    } else if (snapHit) {
      setSnapHit(null);
    }

    if (dragRef.current.active) {
      if (dragRef.current.mode === 'pan') {
        const dx = e.clientX - dragRef.current.x;
        const dy = e.clientY - dragRef.current.y;
        setView((v) => ({ ...v, tx: dragRef.current.tx + dx, ty: dragRef.current.ty + dy }));
      } else if (dragRef.current.mode === 'rib-move' && dragRef.current.startRib) {
        const ddx = rawW.x - dragRef.current.wx;
        const ddy = rawW.y - dragRef.current.wy;
        if (Math.hypot(ddx, ddy) > 0.3) {
          const sr = dragRef.current.startRib;
          onUpdateRib(
            {
              ...sr,
              x1: sr.x1 + ddx,
              y1: sr.y1 + ddy,
              x2: sr.x2 + ddx,
              y2: sr.y2 + ddy,
            },
            true
          );
        }
      } else if (dragRef.current.mode === 'move-pockets' && selectedIds.length > 0) {
        const ddx = rawW.x - dragRef.current.wx;
        const ddy = rawW.y - dragRef.current.wy;
        if (Math.hypot(ddx, ddy) > 0.5) {
          const edits: PocketEdit[] = selectedIds.map((id) => {
            const base = dragRef.current.startEdits[id] ?? { dx: 0, dy: 0 };
            const prev = pocketEdits.find((pe) => pe.id === id);
            return {
              id,
              scale: prev?.scale ?? 1,
              dx: base.dx + ddx,
              dy: base.dy + ddy,
              affectNeighbors: prev?.affectNeighbors ?? primaryEdit?.affectNeighbors ?? true,
              scalePivot: prev?.scalePivot,
            };
          });
          onUpsertPocketEdits(edits, `pmove:${selectedIds.length}`);
        }
      } else if (dragRef.current.mode === 'marquee') {
        setMarqueeBox({ x1: dragRef.current.wx, y1: dragRef.current.wy, x2: rawW.x, y2: rawW.y });
      } else if (dragRef.current.mode === 'keepout' || dragRef.current.mode === 'dense-rect') {
        setDraftBox({ x1: dragRef.current.wx, y1: dragRef.current.wy, x2: rawW.x, y2: rawW.y });
      } else if (
        (dragRef.current.mode === 'dense-circle' ||
          dragRef.current.mode === 'dense-lasso' ||
          dragRef.current.mode === 'keepout-circle' ||
          dragRef.current.mode === 'keepout-lasso') &&
        draftPoly
      ) {
        const last = draftPoly[draftPoly.length - 1];
        if (Math.hypot(rawW.x - last.x, rawW.y - last.y) >= 3) {
          setDraftPoly([...draftPoly, rawW]);
        }
      }
      return;
    }

    // Track hovered rib handle (for active selected rib)
    if (activeRib && (tool === 'select' || tool === 'rib')) {
      const hTol = Math.max(6, 11 / view.scale);
      if (Math.hypot(rawW.x - activeRib.x1, rawW.y - activeRib.y1) <= hTol) {
        setHoveredRibHandle('p1');
        setHoveredRibId(activeRib.id);
        setHoveredPocket(null);
        setHoveredZone(null);
        return;
      }
      if (Math.hypot(rawW.x - activeRib.x2, rawW.y - activeRib.y2) <= hTol) {
        setHoveredRibHandle('p2');
        setHoveredRibId(activeRib.id);
        setHoveredPocket(null);
        setHoveredZone(null);
        return;
      }
    }
    setHoveredRibHandle(null);

    // Track hovered rib body (for Select, Rib, and Exclude tools)
    if (tool === 'select' || tool === 'exclude' || tool === 'rib') {
      for (const r of ribs) {
        const tol = Math.max(4.5, r.width * 0.55 + 4 / view.scale);
        if (closestPointOnSegment(rawW.x, rawW.y, r.x1, r.y1, r.x2, r.y2).dist <= tol) {
          setHoveredRibId(r.id);
          setHoveredPocket(null);
          setHoveredZone(null);
          return;
        }
      }
    }
    setHoveredRibId(null);

    const hitActive = hitTestPocket(rawW.x, rawW.y, result.pockets);
    if (hitActive) {
      setHoveredZone(null);
      setHoveredPocket({ id: hitActive.id, areaMm2: hitActive.areaMm2, excluded: false });
      return;
    }
    const hitExcl = hitTestPocket(rawW.x, rawW.y, result.excludedPockets);
    if (hitExcl) {
      setHoveredZone(null);
      setHoveredPocket({ id: hitExcl.id, areaMm2: hitExcl.areaMm2, excluded: true });
      return;
    }
    setHoveredPocket(null);

    if (tool === 'select' || tool === 'exclude') {
      for (const k of keepouts) {
        const pts = getKeepoutPoints(k);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          setHoveredZone({ kind: 'keepout', id: k.id });
          return;
        }
      }
      for (const dz of denseZones) {
        const pts = getDensePoints(dz);
        if (pts.length >= 3 && pointInPolygon(rawW, pts)) {
          setHoveredZone({ kind: 'dense', id: dz.id });
          return;
        }
      }
    }
    setHoveredZone(null);
  };

  const stopDrag = () => {
    if (dragRef.current.active) {
      const m = dragRef.current.mode;
      if (m === 'marquee' && marqueeBox) {
        const inside = result.pockets
          .filter((pk) => {
            const c = loopCentroid(pk.outer);
            return pointInBox(c.x, c.y, marqueeBox);
          })
          .map((pk) => pk.id);
        if (inside.length > 0) {
          setSelectedIds((prev) => Array.from(new Set([...prev, ...inside])));
        }
        setMarqueeBox(null);
      } else if (m === 'keepout' && draftBox) {
        if (Math.abs(draftBox.x2 - draftBox.x1) >= 3 && Math.abs(draftBox.y2 - draftBox.y1) >= 3) {
          onAddKeepout({ ...draftBox, shape: 'rect' });
        }
        setDraftBox(null);
      } else if (m === 'keepout-circle' && draftPoly) {
        const poly = makeCapsulePolygonFromStroke(draftPoly, keepoutBrushRadius);
        if (poly.length >= 3) {
          onAddKeepout({ ...pointsBBox(poly), shape: 'circle', points: poly });
        }
        setDraftPoly(null);
      } else if (m === 'keepout-lasso' && draftPoly) {
        if (draftPoly.length >= 3) {
          onAddKeepout({ ...pointsBBox(draftPoly), shape: 'lasso', points: draftPoly });
        }
        setDraftPoly(null);
      } else if (m === 'dense-rect' && draftBox) {
        if (Math.abs(draftBox.x2 - draftBox.x1) >= 8 && Math.abs(draftBox.y2 - draftBox.y1) >= 8) {
          onAddDenseZone({
            shape: 'rect',
            densityPct: densePct,
            points: [
              { x: draftBox.x1, y: draftBox.y1 },
              { x: draftBox.x2, y: draftBox.y1 },
              { x: draftBox.x2, y: draftBox.y2 },
              { x: draftBox.x1, y: draftBox.y2 },
            ],
          });
        }
        setDraftBox(null);
      } else if (m === 'dense-circle' && draftPoly) {
        const poly = makeCapsulePolygonFromStroke(draftPoly, brushRadius);
        if (poly.length >= 3) {
          onAddDenseZone({ shape: 'circle', densityPct: densePct, points: poly });
        }
        setDraftPoly(null);
      } else if (m === 'dense-lasso' && draftPoly) {
        if (draftPoly.length >= 3) {
          onAddDenseZone({ shape: 'lasso', densityPct: densePct, points: draftPoly });
        }
        setDraftPoly(null);
      } else if (m === 'rib-end1' || m === 'rib-end2' || m === 'rib-move') {
        dragRef.current.startRib = null;
      } else if (m === 'rib' && draftRib) {
        const len = Math.hypot(draftRib.x2 - draftRib.x1, draftRib.y2 - draftRib.y1);
        if (len < 4 && dragRef.current.startRib) {
          setSelectedIds([]);
          onSelectLayer(dragRef.current.startRib.id);
        } else if (draftRib.endValid) {
          onAddRib({
            x1: draftRib.x1,
            y1: draftRib.y1,
            x2: draftRib.x2,
            y2: draftRib.y2,
            width: ribDrawWidth,
          });
        }
        dragRef.current.startRib = null;
        setDraftRib(null);
      }
    }
    dragRef.current.active = false;
  };

  const canvasCursor = hoveredRibHandle
    ? 'grab'
    : tool === 'keepout' || tool === 'dense' || tool === 'rib'
      ? hoveredRibId && tool === 'rib'
        ? 'pointer'
        : 'crosshair'
      : tool === 'select'
        ? hoveredRibId || hoveredPocket || hoveredZone
          ? 'move'
          : 'default'
        : tool === 'exclude'
          ? hoveredRibId || hoveredPocket || hoveredZone
            ? 'pointer'
            : 'default'
          : 'grab';

  const modeHint =
    tool === 'pan'
      ? 'Trage pentru a muta · Scroll pentru zoom · Dublu-click = Fit'
      : tool === 'select'
        ? 'Click pe o nervură, un pocket sau o zonă pentru editare · Shift+Click selecție multiplă'
        : tool === 'rib'
          ? 'Trage între două puncte verzi (noduri, mijloc margini, găuri) · Click pe o nervură existentă = editare'
          : tool === 'dense'
            ? 'Desenează o zonă unde vrei nervuri mai dese și celule mai mici'
            : tool === 'keepout'
              ? 'Alege Pătrat, Brush sau Lasso pentru zone care rămân 100% solide'
              : 'Click direct pe o nervură, zonă sau pocket ca să-l ștergi imediat';

  return (
    <div className="viewport-inner" data-tour="canvas2d">
      <div className="vp-header vp-header-rich">
        <div className="vp-tools vp-tools-rich">
          <span className="vp-title" style={{ marginRight: 4 }}>
            2D
          </span>
          <RichTooltip
            title="Pan / Navigare"
            shortcut="V"
            preview="pan"
            body="Trage cu mouse-ul ca să muți placa în 2D. Scroll mărește sau micșorează în jurul cursorului."
          >
            <button
              className={`vp-tool-pill ${tool === 'pan' ? 'active' : ''}`}
              onClick={() => onToolChange('pan')}
            >
              <Hand size={12} strokeWidth={1.7} />
              <span>Pan</span>
              <kbd className="vp-kbd">V</kbd>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Selectează & Editează"
            shortcut="S"
            preview="select"
            body="Click pe o nervură ca să îi tragi capetele, schimbi grosimea sau ștergi cu Delete. Click / Shift+Click pe pocket-uri pentru mutare și scalare."
          >
            <button
              className={`vp-tool-pill ${tool === 'select' ? 'active' : ''}`}
              onClick={() => onToolChange('select')}
            >
              <MousePointer2 size={12} strokeWidth={1.7} />
              <span>Select</span>
              <kbd className="vp-kbd">S</kbd>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Nervură manuală"
            shortcut="R"
            preview="rib"
            body="Trage între două puncte verzi: noduri între pocket-uri, mijloc margini, găuri sau colțuri. Trage capetele ● după desenare ca să o ajustezi."
          >
            <button
              className={`vp-tool-pill pill-rib ${tool === 'rib' ? 'active' : ''}`}
              onClick={() => onToolChange('rib')}
            >
              <i className="tool-dot dot-rib" />
              <Slash size={12} strokeWidth={1.9} />
              <span>Nervură</span>
              <kbd className="vp-kbd">R</kbd>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Zonă de Densitate"
            shortcut="D"
            preview="dense"
            body="Alege Pătrat, Cerc (Brush) sau Lasso și crește procentual densitatea nervurilor și celulelor în zona desenată."
          >
            <button
              className={`vp-tool-pill pill-dense ${tool === 'dense' ? 'active' : ''}`}
              onClick={() => onToolChange('dense')}
            >
              <i className="tool-dot dot-dense" />
              <Zap size={12} strokeWidth={1.7} />
              <span>Densitate</span>
              <kbd className="vp-kbd">D</kbd>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Keep solid"
            shortcut="K"
            preview="keepout"
            body="Alege Pătrat, Brush sau Lasso peste zonele care trebuie să rămână 100% pline (ex. sub cutie de viteze sau șuruburi)."
          >
            <button
              className={`vp-tool-pill pill-keepout ${tool === 'keepout' ? 'active' : ''}`}
              onClick={() => onToolChange('keepout')}
            >
              <i className="tool-dot dot-keepout" />
              <SquarePlus size={12} strokeWidth={1.7} />
              <span>Keep solid</span>
              <kbd className="vp-kbd">K</kbd>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Șterge 1 clic"
            shortcut="X"
            preview="exclude"
            body="Click pe o nervură, zonă sau pocket ca să-l elimini instant (roșu = ce va fi șters)."
          >
            <button
              className={`vp-tool-pill pill-exclude ${tool === 'exclude' ? 'active' : ''}`}
              onClick={() => onToolChange('exclude')}
            >
              <i className="tool-dot dot-exclude" />
              <Eraser size={12} strokeWidth={1.7} />
              <span>Elimină</span>
              <kbd className="vp-kbd">X</kbd>
            </button>
          </RichTooltip>
          {hasManualEdits && (
            <button
              className="vp-btn vp-btn-danger"
              onClick={() => {
                setSelectedIds([]);
                onSelectLayer(null);
                onClearManualEdits();
              }}
              title="Șterge toate editările manuale"
            >
              <Trash2 size={12} strokeWidth={1.6} />
            </button>
          )}
        </div>

        <div className="vp-tools">
          <button
            className={`vp-btn ${showGrid ? 'active' : ''}`}
            onClick={() => setShowGrid((v) => !v)}
            title="Grilă milimetrică"
          >
            <Grid size={12} strokeWidth={1.6} />
          </button>
          <button
            className={`vp-btn ${showSafeZone ? 'active' : ''}`}
            onClick={() => setShowSafeZone((v) => !v)}
            title="Zonă sigură"
          >
            <ShieldAlert size={12} strokeWidth={1.6} />
          </button>
          <button
            className={`vp-btn ${showDims ? 'active' : ''}`}
            onClick={() => setShowDims((v) => !v)}
            title="Cote gabarit"
          >
            <Ruler size={12} strokeWidth={1.6} />
          </button>
          <button className="vp-btn" onClick={fitView} title="Fit (F)">
            <Maximize2 size={12} strokeWidth={1.6} />
          </button>
        </div>
      </div>

      {/* Clean single-line mode strip with inline draw settings */}
      <div className="vp-mode-strip">
        {tool === 'rib' ? (
          <>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Grosime nouă:</span>
              <input
                type="range"
                className="vp-subbar-slider"
                min={1.5}
                max={20}
                step={0.5}
                value={ribDrawWidth}
                onChange={(e) => setRibDrawWidth(parseFloat(e.target.value))}
              />
              <span className="vp-subbar-val">{ribDrawWidth.toFixed(1)} mm</span>
            </div>
            <span className="vp-subbar-hint">{modeHint}</span>
          </>
        ) : tool === 'dense' ? (
          <>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Formă:</span>
              {(['rect', 'circle', 'lasso'] as DenseShape[]).map((sh) => (
                <button
                  key={sh}
                  className={`vp-btn ${denseShape === sh ? 'active' : ''}`}
                  onClick={() => setDenseShape(sh)}
                >
                  {sh === 'rect' ? 'Pătrat' : sh === 'circle' ? 'Brush' : 'Lasso'}
                </button>
              ))}
            </div>
            {denseShape === 'circle' && (
              <div className="vp-subbar-group">
                <span className="vp-subbar-lbl">Rază:</span>
                <input
                  type="range"
                  className="vp-subbar-slider"
                  min={10}
                  max={60}
                  step={2}
                  value={brushRadius}
                  onChange={(e) => setBrushRadius(parseFloat(e.target.value))}
                />
                <span className="vp-subbar-val">{brushRadius} mm</span>
              </div>
            )}
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Densitate:</span>
              <input
                type="range"
                className="vp-subbar-slider"
                min={20}
                max={200}
                step={10}
                value={densePct}
                onChange={(e) => setDensePct(parseFloat(e.target.value))}
              />
              <span className="vp-subbar-val">+{densePct}%</span>
            </div>
          </>
        ) : tool === 'keepout' ? (
          <>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Formă:</span>
              {(['rect', 'circle', 'lasso'] as DenseShape[]).map((sh) => (
                <button
                  key={sh}
                  className={`vp-btn ${keepoutShape === sh ? 'active' : ''}`}
                  onClick={() => setKeepoutShape(sh)}
                >
                  {sh === 'rect' ? 'Pătrat' : sh === 'circle' ? 'Brush' : 'Lasso'}
                </button>
              ))}
            </div>
            {keepoutShape === 'circle' && (
              <div className="vp-subbar-group">
                <span className="vp-subbar-lbl">Rază:</span>
                <input
                  type="range"
                  className="vp-subbar-slider"
                  min={8}
                  max={60}
                  step={2}
                  value={keepoutBrushRadius}
                  onChange={(e) => setKeepoutBrushRadius(parseFloat(e.target.value))}
                />
                <span className="vp-subbar-val">{keepoutBrushRadius} mm</span>
              </div>
            )}
            <span className="vp-subbar-hint">{modeHint}</span>
          </>
        ) : (
          <span className="vp-mode-hint">{modeHint}</span>
        )}
      </div>

      <div
        ref={containerRef}
        className="vp-stage"
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={stopDrag}
        onMouseLeave={() => {
          stopDrag();
          setCursorMm(null);
          setHoveredPocket(null);
          setHoveredRibId(null);
          setHoveredRibHandle(null);
          setHoveredZone(null);
          setSnapHit(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => {
          if (tool === 'pan') fitView();
        }}
      >
        <canvas
          ref={canvasRef}
          className="viewport-canvas"
          style={{ cursor: canvasCursor }}
        />

        {/* Floating Bottom-Center Context Inspector Card */}
        {activeRib && (
          <div className="vp-float-card" onMouseDown={(e) => e.stopPropagation()}>
            <div className="vp-fc-title">
              <i className="tool-dot dot-rib" />
              <span>Nervură #{activeRibIndex + 1}</span>
              <span className="vp-fc-meta">
                {Math.hypot(activeRib.x2 - activeRib.x1, activeRib.y2 - activeRib.y1).toFixed(1)} mm
              </span>
            </div>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Grosime</span>
              <input
                type="range"
                className="vp-subbar-slider"
                min={1.5}
                max={20}
                step={0.5}
                value={activeRib.width}
                onChange={(e) =>
                  onUpdateRib({ ...activeRib, width: parseFloat(e.target.value) }, true)
                }
              />
              <span className="vp-subbar-val">{activeRib.width.toFixed(1)} mm</span>
            </div>
            <div className="vp-fc-actions">
              <button
                className="vp-btn"
                onClick={() => onUpdateRib({ ...activeRib, hidden: !activeRib.hidden }, false)}
                title={activeRib.hidden ? 'Arată nervura' : 'Ascunde nervura'}
              >
                {activeRib.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{activeRib.hidden ? 'Arată' : 'Ascunde'}</span>
              </button>
              <button
                className="vp-btn vp-btn-danger-solid"
                onClick={() => onRemoveRib(activeRib.id)}
                title="Șterge această nervură (tasta Delete)"
              >
                <Trash2 size={12} />
                <span>Șterge (Del)</span>
              </button>
            </div>
            <div className="vp-fc-hint">
              Trage capetele ● albe pentru snap sau corpul pentru mutare
            </div>
          </div>
        )}

        {!activeRib && activeDense && (
          <div className="vp-float-card" onMouseDown={(e) => e.stopPropagation()}>
            <div className="vp-fc-title">
              <i className="tool-dot dot-dense" />
              <span>Zonă Densitate #{activeDenseIndex + 1}</span>
              <span className="vp-fc-meta">+{getDensePct(activeDense)}%</span>
            </div>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Densitate</span>
              <input
                type="range"
                className="vp-subbar-slider"
                min={20}
                max={200}
                step={10}
                value={getDensePct(activeDense)}
                onChange={(e) =>
                  onUpdateDenseZone(
                    { ...activeDense, densityPct: parseFloat(e.target.value) },
                    true
                  )
                }
              />
              <span className="vp-subbar-val">+{getDensePct(activeDense)}%</span>
            </div>
            <div className="vp-fc-actions">
              <button
                className="vp-btn"
                onClick={() =>
                  onUpdateDenseZone({ ...activeDense, hidden: !activeDense.hidden }, false)
                }
              >
                {activeDense.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{activeDense.hidden ? 'Arată' : 'Ascunde'}</span>
              </button>
              <button
                className="vp-btn vp-btn-danger-solid"
                onClick={() => onRemoveDenseZone(activeDense.id)}
              >
                <Trash2 size={12} />
                <span>Șterge (Del)</span>
              </button>
            </div>
          </div>
        )}

        {!activeRib && !activeDense && activeKeepout && (
          <div className="vp-float-card" onMouseDown={(e) => e.stopPropagation()}>
            <div className="vp-fc-title">
              <i className="tool-dot dot-keepout" />
              <span>Keep solid #{activeKeepoutIndex + 1}</span>
              <span className="vp-fc-meta">
                {Math.abs(activeKeepout.x2 - activeKeepout.x1).toFixed(0)}×
                {Math.abs(activeKeepout.y2 - activeKeepout.y1).toFixed(0)} mm
              </span>
            </div>
            <div className="vp-fc-actions">
              <button
                className="vp-btn"
                onClick={() => onToggleKeepoutHidden(activeKeepout.id)}
              >
                {activeKeepout.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                <span>{activeKeepout.hidden ? 'Arată' : 'Ascunde'}</span>
              </button>
              <button
                className="vp-btn vp-btn-danger-solid"
                onClick={() => onRemoveKeepout(activeKeepout.id)}
              >
                <Trash2 size={12} />
                <span>Șterge (Del)</span>
              </button>
            </div>
          </div>
        )}

        {!activeRib && !activeDense && !activeKeepout && primaryEdit && (
          <div className="vp-float-card vp-float-card-wide" onMouseDown={(e) => e.stopPropagation()}>
            <span className="vp-subbar-badge">
              {selectedIds.length} {selectedIds.length === 1 ? 'pocket' : 'pocket-uri'}
            </span>
            <div className="vp-subbar-group">
              <span className="vp-subbar-lbl">Scară</span>
              <input
                type="range"
                className="vp-subbar-slider"
                min={35}
                max={120}
                step={5}
                value={Math.round(primaryEdit.scale * 100)}
                onChange={(e) => applySelectionScale(parseFloat(e.target.value) / 100)}
              />
              <span className="vp-subbar-val">{Math.round(primaryEdit.scale * 100)}%</span>
            </div>
            {selectedIds.length > 1 && (
              <div className="vp-subbar-group">
                <button
                  className={`vp-btn ${scaleMode === 'individual' ? 'active' : ''}`}
                  onClick={() => applySelectionScaleMode('individual')}
                >
                  Separat
                </button>
                <button
                  className={`vp-btn ${scaleMode === 'group' ? 'active' : ''}`}
                  onClick={() => applySelectionScaleMode('group')}
                >
                  Ca 1 obiect
                </button>
              </div>
            )}
            <div className="vp-subbar-group">
              <button
                className={`vp-btn ${!primaryEdit.affectNeighbors ? 'active' : ''}`}
                onClick={() => applySelectionAffect(false)}
              >
                Vecini ficși
              </button>
              <button
                className={`vp-btn ${primaryEdit.affectNeighbors ? 'active' : ''}`}
                onClick={() => applySelectionAffect(true)}
              >
                Împinge vecini
              </button>
            </div>
            <div className="vp-fc-actions">
              <button className="vp-btn" onClick={() => onResetPocketEdits(selectedIds)}>
                <RotateCcw size={11} /> Reset
              </button>
              <button
                className="vp-btn vp-btn-danger-solid"
                onClick={() => {
                  onExcludePockets(selectedIds);
                  setSelectedIds([]);
                }}
              >
                Elimină
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="vp-footer">
        <span className="legend-item">
          <i className="swatch swatch-outer" /> Contur
        </span>
        <span className="legend-item">
          <i className="swatch swatch-hole" /> Găuri
        </span>
        <span className="legend-item">
          <i className="swatch swatch-pocket" /> Pocket
        </span>
        {hoveredPocket && (
          <span className="cursor-hover-info">
            {hoveredPocket.excluded
              ? `Exclus (${hoveredPocket.areaMm2.toFixed(0)} mm²)`
              : `Pocket: ${hoveredPocket.areaMm2.toFixed(0)} mm²`}
          </span>
        )}
        <span className="cursor-readout">
          {cursorMm ? `X ${cursorMm.x.toFixed(1)}  Y ${cursorMm.y.toFixed(1)} mm` : ''}
          {'  '}
          {Math.round(view.scale * 33.3)}%
        </span>
      </div>
    </div>
  );
};
