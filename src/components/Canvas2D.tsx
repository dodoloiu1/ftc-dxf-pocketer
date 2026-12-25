import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize2, Grid, ShieldAlert, Ruler } from 'lucide-react';
import type { Loop, ParsedPart, PocketParams, PocketResult } from '../types';

interface Canvas2DProps {
  part: ParsedPart;
  result: PocketResult;
  params: PocketParams;
  theme: 'dark' | 'light';
  resetSignal: number;
}

interface ViewState {
  scale: number; // px per mm
  tx: number; // screen X of world (0,0)
  ty: number; // screen Y of world (0,0)
}

function traceLoop(ctx: CanvasRenderingContext2D, loop: Loop) {
  if (loop.length === 0) return;
  ctx.moveTo(loop[0].x, loop[0].y);
  for (let i = 1; i < loop.length; i++) {
    ctx.lineTo(loop[i].x, loop[i].y);
  }
  ctx.closePath();
}

export const Canvas2D: React.FC<Canvas2DProps> = ({
  part,
  result,
  params,
  theme,
  resetSignal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [view, setView] = useState<ViewState>({ scale: 3, tx: 100, ty: 400 });
  const [cursorMm, setCursorMm] = useState<{ x: number; y: number } | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [showDims, setShowDims] = useState(true);

  const dragRef = useRef<{ active: boolean; x: number; y: number; tx: number; ty: number }>({
    active: false,
    x: 0,
    y: 0,
    tx: 0,
    ty: 0,
  });

  // Resize observer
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
      ty: size.h * 0.5 + cy * scale, // Y-up world
    });
  }, [part.bbox, size.w, size.h]);

  // Refit when part changes or global Reset viewport is clicked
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

      if (minor * scale >= 6) {
        drawGridLines(minor, colors.gridMinor);
      }
      drawGridLines(step, colors.gridMajor);

      // Origin axes
      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.axis;
      ctx.beginPath();
      ctx.moveTo(0, ty);
      ctx.lineTo(size.w, ty);
      ctx.moveTo(tx, 0);
      ctx.lineTo(tx, size.h);
      ctx.stroke();
    }

    // World transform (Y-up!)
    ctx.save();
    ctx.translate(tx, ty);
    ctx.scale(scale, -scale);

    // 1. Solid plate material fill
    ctx.beginPath();
    for (const region of part.regions) {
      traceLoop(ctx, region.outer);
      for (const h of region.holes) {
        traceLoop(ctx, h);
      }
    }
    ctx.fillStyle = colors.plate;
    ctx.fill('evenodd');

    // 2. Safe Zone overlay
    if (showSafeZone && result.safeZones.length > 0) {
      ctx.beginPath();
      for (const sz of result.safeZones) {
        traceLoop(ctx, sz.outer);
        for (const isl of sz.islands) {
          traceLoop(ctx, isl);
        }
      }
      ctx.fillStyle = colors.safeFill;
      ctx.fill('evenodd');
      ctx.strokeStyle = colors.safeStroke;
      ctx.lineWidth = 1 / scale;
      ctx.setLineDash([5 / scale, 4 / scale]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 3. Pockets (ILC brand color)
    if (result.pockets.length > 0) {
      ctx.beginPath();
      for (const pk of result.pockets) {
        traceLoop(ctx, pk.outer);
        for (const isl of pk.islands) {
          traceLoop(ctx, isl);
        }
      }
      ctx.fillStyle = params.mode === 'through' ? colors.pocketCut : colors.pocketBlind;
      ctx.fill('evenodd');

      ctx.strokeStyle = colors.pocketStroke;
      ctx.lineWidth = 1.4 / scale;
      ctx.stroke();

      ctx.fillStyle = params.mode === 'through' ? colors.pocketFill : colors.pocketFillBlind;
      ctx.fill('evenodd');
    }

    // 4. Outer contours
    ctx.strokeStyle = colors.outer;
    ctx.lineWidth = 1.6 / scale;
    ctx.beginPath();
    for (const region of part.regions) {
      traceLoop(ctx, region.outer);
    }
    ctx.stroke();

    // 5. Original holes
    ctx.strokeStyle = colors.hole;
    ctx.lineWidth = 1.4 / scale;
    ctx.beginPath();
    for (const region of part.regions) {
      for (const h of region.holes) {
        traceLoop(ctx, h);
      }
    }
    ctx.stroke();

    ctx.restore();

    // 6. Overall dimension callouts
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
  }, [part, result, params.mode, view, size, showGrid, showSafeZone, showDims, theme]);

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
    if (e.button !== 0 && e.button !== 1) return;
    dragRef.current = { active: true, x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      setCursorMm({
        x: (mx - view.tx) / view.scale,
        y: (view.ty - my) / view.scale,
      });
    }
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    setView((v) => ({ ...v, tx: dragRef.current.tx + dx, ty: dragRef.current.ty + dy }));
  };

  const stopDrag = () => {
    dragRef.current.active = false;
  };

  return (
    <div className="viewport-inner">
      <div className="vp-header">
        <span className="vp-title">2D DXF</span>
        <div className="vp-tools">
          <button
            className={`vp-btn ${showGrid ? 'active' : ''}`}
            onClick={() => setShowGrid((v) => !v)}
            title="Grilă milimetrică"
          >
            <Grid size={12} strokeWidth={1.6} />
            <span>Grilă</span>
          </button>
          <button
            className={`vp-btn ${showSafeZone ? 'active' : ''}`}
            onClick={() => setShowSafeZone((v) => !v)}
            title="Afișează zona sigură (după margini perete și găuri)"
          >
            <ShieldAlert size={12} strokeWidth={1.6} />
            <span>Zonă sigură</span>
          </button>
          <button
            className={`vp-btn ${showDims ? 'active' : ''}`}
            onClick={() => setShowDims((v) => !v)}
            title="Cote gabarit"
          >
            <Ruler size={12} strokeWidth={1.6} />
            <span>Cote</span>
          </button>
          <button className="vp-btn" onClick={fitView} title="Încadrează piesa (dublu-click)">
            <Maximize2 size={12} strokeWidth={1.6} />
            <span>Fit</span>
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
        }}
        onDoubleClick={fitView}
      >
        <canvas ref={canvasRef} className="viewport-canvas" />
      </div>

      <div className="vp-footer">
        <span className="legend-item">
          <i className="swatch swatch-outer" /> Contur
        </span>
        <span className="legend-item">
          <i className="swatch swatch-hole" /> Găuri
        </span>
        <span className="legend-item">
          <i className="swatch swatch-pocket" /> Pocket ({params.mode === 'through' ? 'Through' : `Blind ${params.pocketDepth} mm`})
        </span>
        {cursorMm && (
          <span className="cursor-readout">
            X {cursorMm.x.toFixed(1)}  Y {cursorMm.y.toFixed(1)} mm
          </span>
        )}
      </div>
    </div>
  );
};
