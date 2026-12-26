import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Eraser,
  Grid,
  Hand,
  Maximize2,
  Ruler,
  ShieldAlert,
  Slash,
  SquarePlus,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  CanvasTool,
  DenseZone,
  KeepoutBox,
  Loop,
  ManualRib,
  ParsedPart,
  PocketParams,
  PocketPolygon,
  PocketResult,
  Pt,
} from '../types';
import { pointInPolygon } from '../geometry/math';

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
  onAddKeepout: (box: Omit<KeepoutBox, 'id'>) => void;
  onAddRib: (rib: Omit<ManualRib, 'id'>) => void;
  onAddDenseZone: (zone: Omit<DenseZone, 'id'>) => void;
  onRemoveRib: (id: string) => void;
  onRemoveKeepout: (id: string) => void;
  onRemoveDenseZone: (id: string) => void;
  onClearManualEdits: () => void;
  onToggleExcludePocket: (pocketId: string) => void;
  hasManualEdits: boolean;
}

interface ViewState {
  scale: number; // px per mm
  tx: number;
  ty: number;
}

function traceLoop(ctx: CanvasRenderingContext2D, loop: Loop) {
  if (loop.length === 0) return;
  ctx.moveTo(loop[0].x, loop[0].y);
  for (let i = 1; i < loop.length; i++) {
    ctx.lineTo(loop[i].x, loop[i].y);
  }
  ctx.closePath();
}

function hitTestPocket(
  x: number,
  y: number,
  pockets: PocketPolygon[]
): PocketPolygon | null {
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

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInBox(px: number, py: number, b: { x1: number; y1: number; x2: number; y2: number }): boolean {
  const minX = Math.min(b.x1, b.x2);
  const maxX = Math.max(b.x1, b.x2);
  const minY = Math.min(b.y1, b.y2);
  const maxY = Math.max(b.y1, b.y2);
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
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
  onAddKeepout,
  onAddRib,
  onAddDenseZone,
  onRemoveRib,
  onRemoveKeepout,
  onRemoveDenseZone,
  onClearManualEdits,
  onToggleExcludePocket,
  hasManualEdits,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<ViewState>({ scale: 3, tx: 100, ty: 400 });
  const [cursorMm, setCursorMm] = useState<Pt | null>(null);
  const [snapPt, setSnapPt] = useState<Pt | null>(null);
  const [hoveredPocket, setHoveredPocket] = useState<{
    id: string;
    areaMm2: number;
    excluded: boolean;
  } | null>(null);
  const [draftBox, setDraftBox] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const [draftRib, setDraftRib] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);

  const [showGrid, setShowGrid] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [showDims, setShowDims] = useState(true);

  const dragRef = useRef<{
    active: boolean;
    mode: 'pan' | 'keepout' | 'dense' | 'rib';
    x: number;
    y: number;
    tx: number;
    ty: number;
    wx: number;
    wy: number;
  }>({
    active: false,
    mode: 'pan',
    x: 0,
    y: 0,
    tx: 0,
    ty: 0,
    wx: 0,
    wy: 0,
  });

  // Precompute magnetic snap targets (hole centers & outer corners) for manual rib drawing
  const snapTargets = useMemo<Pt[]>(() => {
    const pts: Pt[] = [];
    for (const reg of part.regions) {
      for (const h of reg.holes) {
        pts.push(loopCentroid(h));
      }
      if (reg.outer.length <= 64) {
        for (const p of reg.outer) pts.push(p);
      }
    }
    return pts;
  }, [part]);

  const applySnap = useCallback(
    (w: Pt): { pt: Pt; snapped: Pt | null } => {
      const snapMm = Math.max(4, Math.min(10, 14 / view.scale));
      let best: Pt | null = null;
      let bestD = snapMm;
      for (const s of snapTargets) {
        const d = Math.hypot(w.x - s.x, w.y - s.y);
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      return best ? { pt: best, snapped: best } : { pt: w, snapped: null };
    },
    [snapTargets, view.scale]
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
          exclStroke: 'rgba(248, 113, 113, 0.72)',
          exclFill: 'rgba(239, 68, 68, 0.14)',
          keepoutStroke: '#f59e0b',
          keepoutFill: 'rgba(245, 158, 11, 0.16)',
          denseStroke: '#38bdf8',
          denseFill: 'rgba(56, 189, 248, 0.1)',
          ribLine: 'rgba(249, 115, 22, 0.75)',
          ribDraft: 'rgba(249, 115, 22, 0.48)',
          snapRing: '#34d399',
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
          exclStroke: 'rgba(185, 28, 28, 0.75)',
          exclFill: 'rgba(220, 38, 38, 0.12)',
          keepoutStroke: '#b45309',
          keepoutFill: 'rgba(217, 119, 6, 0.14)',
          denseStroke: '#0369a1',
          denseFill: 'rgba(2, 132, 199, 0.09)',
          ribLine: 'rgba(194, 65, 12, 0.85)',
          ribDraft: 'rgba(194, 65, 12, 0.42)',
          snapRing: '#059669',
          outer: '#140b0c',
          hole: '#594245',
          dimLine: 'rgba(46, 20, 22, 0.5)',
          dimText: '#140b0c',
        };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, size.w, size.h);

    const { scale, tx, ty } = view;

    // Adaptive CAD grid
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

    // World transform (Y-up)
    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(scale, -scale);

    // 1. Solid plate material
    ctx.beginPath();
    for (const region of part.regions) {
      traceLoop(ctx, region.outer);
      for (const h of region.holes) traceLoop(ctx, h);
    }
    ctx.fillStyle = colors.plate;
    ctx.fill('evenodd');

    // 2. Dense reinforced zone background tint
    for (const dz of denseZones) {
      const x = Math.min(dz.x1, dz.x2);
      const y = Math.min(dz.y1, dz.y2);
      const w = Math.abs(dz.x2 - dz.x1);
      const h = Math.abs(dz.y2 - dz.y1);
      ctx.fillStyle = colors.denseFill;
      ctx.fillRect(x, y, w, h);
    }

    // 3. Safe Zone overlay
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

    // 5. Hovered pocket highlight
    if (hoveredPocket && !hoveredPocket.excluded) {
      const hp = result.pockets.find((p) => p.id === hoveredPocket.id);
      if (hp) {
        ctx.beginPath();
        traceLoop(ctx, hp.outer);
        for (const isl of hp.islands) traceLoop(ctx, isl);
        ctx.fillStyle = tool === 'exclude' ? colors.exclFill : colors.pocketHover;
        ctx.fill('evenodd');
        ctx.strokeStyle = tool === 'exclude' ? colors.exclStroke : colors.pocketStroke;
        ctx.lineWidth = 2.2 / scale;
        ctx.stroke();
      }
    }

    // 6. Manually excluded pockets (dashed)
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

    // 7. Manual Keepout Boxes
    for (const k of keepouts) {
      const x = Math.min(k.x1, k.x2);
      const y = Math.min(k.y1, k.y2);
      const w = Math.abs(k.x2 - k.x1);
      const h = Math.abs(k.y2 - k.y1);
      ctx.fillStyle = colors.keepoutFill;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = colors.keepoutStroke;
      ctx.lineWidth = 1.4 / scale;
      ctx.setLineDash([5 / scale, 3 / scale]);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }

    // 8. Dense Zone outlines
    for (const dz of denseZones) {
      const x = Math.min(dz.x1, dz.x2);
      const y = Math.min(dz.y1, dz.y2);
      const w = Math.abs(dz.x2 - dz.x1);
      const h = Math.abs(dz.y2 - dz.y1);
      ctx.strokeStyle = colors.denseStroke;
      ctx.lineWidth = 1.4 / scale;
      ctx.setLineDash([6 / scale, 3 / scale]);
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
    }

    // 9. Manual Ribs centerlines (subtle dashed guide showing where user placed them)
    for (const r of ribs) {
      ctx.strokeStyle = colors.ribLine;
      ctx.lineWidth = 1.4 / scale;
      ctx.setLineDash([4 / scale, 3 / scale]);
      ctx.beginPath();
      ctx.moveTo(r.x1, r.y1);
      ctx.lineTo(r.x2, r.y2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Draft rib preview (exact capsule width!)
    if (draftRib) {
      ctx.save();
      ctx.strokeStyle = colors.ribDraft;
      ctx.lineWidth = params.ribWidth;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(draftRib.x1, draftRib.y1);
      ctx.lineTo(draftRib.x2, draftRib.y2);
      ctx.stroke();
      ctx.strokeStyle = colors.ribLine;
      ctx.lineWidth = 1.2 / scale;
      ctx.beginPath();
      ctx.moveTo(draftRib.x1, draftRib.y1);
      ctx.lineTo(draftRib.x2, draftRib.y2);
      ctx.stroke();
      ctx.restore();
    }

    // Draft box preview (keepout or dense)
    if (draftBox) {
      const x = Math.min(draftBox.x1, draftBox.x2);
      const y = Math.min(draftBox.y1, draftBox.y2);
      const w = Math.abs(draftBox.x2 - draftBox.x1);
      const h = Math.abs(draftBox.y2 - draftBox.y1);
      const isDense = dragRef.current.mode === 'dense';
      ctx.fillStyle = isDense ? colors.denseFill : colors.keepoutFill;
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = isDense ? colors.denseStroke : colors.keepoutStroke;
      ctx.lineWidth = 1.8 / scale;
      ctx.strokeRect(x, y, w, h);
    }

    // Magnetic snap ring when drawing ribs
    if (tool === 'rib' && snapPt) {
      ctx.strokeStyle = colors.snapRing;
      ctx.lineWidth = 1.8 / scale;
      ctx.beginPath();
      ctx.arc(snapPt.x, snapPt.y, 6 / scale, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 10. Outer contours
    ctx.strokeStyle = colors.outer;
    ctx.lineWidth = 1.6 / scale;
    ctx.beginPath();
    for (const region of part.regions) traceLoop(ctx, region.outer);
    ctx.stroke();

    // 11. Original holes
    ctx.strokeStyle = colors.hole;
    ctx.lineWidth = 1.4 / scale;
    ctx.beginPath();
    for (const region of part.regions) {
      for (const h of region.holes) traceLoop(ctx, h);
    }
    ctx.stroke();

    ctx.restore();

    // Screen-space small badges on dense/keepout zones
    ctx.font = '600 10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const dz of denseZones) {
      const sx = tx + Math.min(dz.x1, dz.x2) * scale + 4;
      const sy = ty - Math.max(dz.y1, dz.y2) * scale + 4;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - 2, sy - 1, 56, 13);
      ctx.fillStyle = colors.denseStroke;
      ctx.fillText(`DENS ${dz.factor.toFixed(1)}×`, sx, sy + 1);
    }
    for (const k of keepouts) {
      const sx = tx + Math.min(k.x1, k.x2) * scale + 4;
      const sy = ty - Math.max(k.y1, k.y2) * scale + 4;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - 2, sy - 1, 36, 13);
      ctx.fillStyle = colors.keepoutStroke;
      ctx.fillText('SOLID', sx, sy + 1);
    }

    // Draft dimension callouts
    if (draftBox) {
      const isDense = dragRef.current.mode === 'dense';
      const wMm = Math.abs(draftBox.x2 - draftBox.x1);
      const hMm = Math.abs(draftBox.y2 - draftBox.y1);
      const sx = tx + ((draftBox.x1 + draftBox.x2) * 0.5) * scale;
      const sy = ty - Math.max(draftBox.y1, draftBox.y2) * scale - 14;
      const label = `${isDense ? 'DENS ' : ''}${wMm.toFixed(1)} × ${hMm.toFixed(1)} mm`;
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      const lw = ctx.measureText(label).width + 10;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - lw * 0.5, sy - 8, lw, 16);
      ctx.fillStyle = isDense ? colors.denseStroke : colors.keepoutStroke;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy);
    }

    if (draftRib) {
      const len = Math.hypot(draftRib.x2 - draftRib.x1, draftRib.y2 - draftRib.y1);
      const sx = tx + ((draftRib.x1 + draftRib.x2) * 0.5) * scale;
      const sy = ty - ((draftRib.y1 + draftRib.y2) * 0.5) * scale - 16;
      const label = `Rib ${len.toFixed(1)} mm · w ${params.ribWidth.toFixed(1)}`;
      ctx.font = '500 11px "IBM Plex Mono", monospace';
      const lw = ctx.measureText(label).width + 10;
      ctx.fillStyle = colors.bg;
      ctx.fillRect(sx - lw * 0.5, sy - 8, lw, 16);
      ctx.fillStyle = colors.ribLine;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy);
    }

    // 12. Overall dimension callouts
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
    params.ribWidth,
    view,
    size,
    showGrid,
    showSafeZone,
    showDims,
    theme,
    hoveredPocket,
    keepouts,
    ribs,
    denseZones,
    draftBox,
    draftRib,
    snapPt,
    tool,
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
      };
      return;
    }

    if (e.button === 0 && tool === 'exclude') {
      // Eraser checks: manual rib -> keepout -> denseZone -> pocket toggle
      for (const r of ribs) {
        if (distToSegment(rawW.x, rawW.y, r.x1, r.y1, r.x2, r.y2) <= Math.max(3.5, r.width * 0.6)) {
          onRemoveRib(r.id);
          return;
        }
      }
      for (const k of keepouts) {
        if (pointInBox(rawW.x, rawW.y, k)) {
          onRemoveKeepout(k.id);
          return;
        }
      }
      for (const dz of denseZones) {
        if (pointInBox(rawW.x, rawW.y, dz)) {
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
      if (hitExcl) {
        onToggleExcludePocket(hitExcl.id);
      }
      return;
    }

    if (e.button === 0 && (tool === 'keepout' || tool === 'dense')) {
      dragRef.current = {
        active: true,
        mode: tool,
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        wx: rawW.x,
        wy: rawW.y,
      };
      setDraftBox({ x1: rawW.x, y1: rawW.y, x2: rawW.x, y2: rawW.y });
      return;
    }

    if (e.button === 0 && tool === 'rib') {
      const { pt } = applySnap(rawW);
      dragRef.current = {
        active: true,
        mode: 'rib',
        x: e.clientX,
        y: e.clientY,
        tx: view.tx,
        ty: view.ty,
        wx: pt.x,
        wy: pt.y,
      };
      setDraftRib({ x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const rawW = screenToWorld(mx, my);
    setCursorMm(rawW);

    if (tool === 'rib') {
      const { pt, snapped } = applySnap(rawW);
      setSnapPt(snapped);
      if (dragRef.current.active && dragRef.current.mode === 'rib') {
        setDraftRib({
          x1: dragRef.current.wx,
          y1: dragRef.current.wy,
          x2: pt.x,
          y2: pt.y,
        });
        return;
      }
    } else if (snapPt) {
      setSnapPt(null);
    }

    if (dragRef.current.active) {
      if (dragRef.current.mode === 'pan') {
        const dx = e.clientX - dragRef.current.x;
        const dy = e.clientY - dragRef.current.y;
        setView((v) => ({ ...v, tx: dragRef.current.tx + dx, ty: dragRef.current.ty + dy }));
      } else if (dragRef.current.mode === 'keepout' || dragRef.current.mode === 'dense') {
        setDraftBox({
          x1: dragRef.current.wx,
          y1: dragRef.current.wy,
          x2: rawW.x,
          y2: rawW.y,
        });
      }
      return;
    }

    const hitActive = hitTestPocket(rawW.x, rawW.y, result.pockets);
    if (hitActive) {
      setHoveredPocket({ id: hitActive.id, areaMm2: hitActive.areaMm2, excluded: false });
      return;
    }
    const hitExcl = hitTestPocket(rawW.x, rawW.y, result.excludedPockets);
    if (hitExcl) {
      setHoveredPocket({ id: hitExcl.id, areaMm2: hitExcl.areaMm2, excluded: true });
      return;
    }
    setHoveredPocket(null);
  };

  const stopDrag = () => {
    if (dragRef.current.active) {
      if ((dragRef.current.mode === 'keepout' || dragRef.current.mode === 'dense') && draftBox) {
        const wMm = Math.abs(draftBox.x2 - draftBox.x1);
        const hMm = Math.abs(draftBox.y2 - draftBox.y1);
        if (dragRef.current.mode === 'keepout' && wMm >= 3 && hMm >= 3) {
          onAddKeepout(draftBox);
        } else if (dragRef.current.mode === 'dense' && wMm >= 10 && hMm >= 10) {
          onAddDenseZone({ ...draftBox, factor: 1.6 });
        }
        setDraftBox(null);
      } else if (dragRef.current.mode === 'rib' && draftRib) {
        const len = Math.hypot(draftRib.x2 - draftRib.x1, draftRib.y2 - draftRib.y1);
        if (len >= 5) {
          onAddRib({ ...draftRib, width: params.ribWidth });
        }
        setDraftRib(null);
      }
    }
    dragRef.current.active = false;
  };

  const canvasCursor =
    tool === 'keepout' || tool === 'dense' || tool === 'rib'
      ? 'crosshair'
      : tool === 'exclude'
        ? hoveredPocket
          ? 'pointer'
          : 'default'
        : 'grab';

  return (
    <div className="viewport-inner" data-tour="canvas2d">
      <div className="vp-header">
        <div className="vp-tools">
          <span className="vp-title" style={{ marginRight: 6 }}>
            2D
          </span>
          <button
            className={`vp-btn ${tool === 'pan' ? 'active' : ''}`}
            onClick={() => onToolChange('pan')}
            title="Navigare / Pan (V)"
          >
            <Hand size={12} strokeWidth={1.6} />
            <span>Pan</span>
          </button>
          <button
            className={`vp-btn ${tool === 'exclude' ? 'active' : ''}`}
            onClick={() => onToolChange('exclude')}
            title="Click pe pocket / nervură / zonă pentru a o șterge sau restaura (X)"
          >
            <Eraser size={12} strokeWidth={1.6} />
            <span>Elimină</span>
          </button>
          <button
            className={`vp-btn ${tool === 'keepout' ? 'active' : ''}`}
            onClick={() => onToolChange('keepout')}
            title="Keep solid: trage un dreptunghi fără pocket-uri (K)"
          >
            <SquarePlus size={12} strokeWidth={1.6} />
            <span>Keep solid</span>
          </button>
          <button
            className={`vp-btn ${tool === 'rib' ? 'active' : ''}`}
            onClick={() => onToolChange('rib')}
            title="Nervură manuală: trage o linie între două puncte (snap pe găuri și colțuri) (R)"
          >
            <Slash size={12} strokeWidth={1.8} />
            <span>Nervură</span>
          </button>
          <button
            className={`vp-btn ${tool === 'dense' ? 'active' : ''}`}
            onClick={() => onToolChange('dense')}
            title="Zonă cu densitate mare: nervuri mai groase și celule mai dese (D)"
          >
            <Zap size={12} strokeWidth={1.6} />
            <span>Densitate</span>
          </button>
          {hasManualEdits && (
            <button
              className="vp-btn vp-btn-danger"
              onClick={onClearManualEdits}
              title="Șterge toate editările manuale (nervuri, zone solide, densitate, excluderi)"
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
            title="Afișează zona sigură"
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
          <button className="vp-btn" onClick={fitView} title="Încadrează piesa (F)">
            <Maximize2 size={12} strokeWidth={1.6} />
          </button>
        </div>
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
          setSnapPt(null);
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
