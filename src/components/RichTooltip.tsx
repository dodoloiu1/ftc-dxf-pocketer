import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type TooltipPreviewId =
  | 'pan'
  | 'select'
  | 'exclude'
  | 'keepout'
  | 'rib'
  | 'dense'
  | 'topview'
  | 'dxf'
  | 'stl'
  | 'svg'
  | 'sync';

const MiniPreview: React.FC<{ id: TooltipPreviewId }> = ({ id }) => {
  switch (id) {
    case 'pan':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="14" y="6" width="92" height="34" rx="3" className="hd-plate" />
          <path d="M44 23 L76 23 M60 11 L60 35" stroke="var(--accent)" strokeWidth="1.8" />
          <circle cx="60" cy="23" r="3" fill="var(--accent)" />
        </svg>
      );
    case 'select':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <polygon points="18,36 46,10 56,36" className="hd-pocket" />
          <polygon points="64,36 86,10 102,36" className="hd-dashed" />
          <polygon points="71,32 86,16 95,32" className="hd-pocket" />
          <rect x="12" y="6" width="96" height="34" rx="2" fill="none" stroke="var(--accent)" strokeWidth="1" strokeDasharray="3 2" />
        </svg>
      );
    case 'exclude':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <polygon points="18,36 42,10 54,36" className="hd-pocket" />
          <polygon points="64,36 88,10 102,36" fill="rgba(239,68,68,0.16)" stroke="#ef4444" strokeWidth="1.3" strokeDasharray="3 2" />
          <line x1="78" y1="18" x2="90" y2="30" stroke="#ef4444" strokeWidth="1.8" />
          <line x1="90" y1="18" x2="78" y2="30" stroke="#ef4444" strokeWidth="1.8" />
        </svg>
      );
    case 'keepout':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="10" y="6" width="100" height="34" rx="3" className="hd-plate" />
          <polygon points="16,12 42,12 28,34" className="hd-pocket" />
          <rect x="46" y="10" width="32" height="26" fill="rgba(245,158,11,0.22)" stroke="#f59e0b" strokeWidth="1.4" strokeDasharray="3 2" />
          <polygon points="84,12 104,12 96,34" className="hd-pocket" />
        </svg>
      );
    case 'rib':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="10" y="6" width="100" height="34" rx="3" className="hd-plate" />
          <line x1="24" y1="34" x2="96" y2="12" stroke="#f97316" strokeWidth="5.5" strokeLinecap="round" />
          <circle cx="24" cy="34" r="3.5" fill="none" stroke="#34d399" strokeWidth="1.6" />
          <circle cx="96" cy="12" r="3.5" fill="none" stroke="#34d399" strokeWidth="1.6" />
        </svg>
      );
    case 'dense':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="10" y="6" width="100" height="34" rx="3" className="hd-plate" />
          <circle cx="60" cy="23" r="15" className="hd-dense" />
          <polygon points="52,18 60,12 64,22" className="hd-pocket" />
          <polygon points="62,24 69,20 66,31" className="hd-pocket" />
          <polygon points="51,26 59,25 56,33" className="hd-pocket" />
        </svg>
      );
    case 'topview':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="28" y="10" width="64" height="26" rx="2" className="hd-plate" />
          <line x1="60" y1="2" x2="60" y2="16" stroke="var(--accent)" strokeWidth="1.6" />
          <polygon points="56,14 64,14 60,20" fill="var(--accent)" />
        </svg>
      );
    case 'dxf':
    case 'stl':
    case 'svg':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="20" y="8" width="80" height="30" rx="2" className="hd-plate" />
          <text x="60" y="27" textAnchor="middle" className="hd-txt-accent" style={{ fontSize: '12px' }}>
            .{id.toUpperCase()}
          </text>
        </svg>
      );
    case 'sync':
      return (
        <svg viewBox="0 0 120 46" className="rt-svg">
          <rect x="12" y="10" width="28" height="26" rx="2" className="hd-pocket" />
          <rect x="46" y="10" width="28" height="26" rx="2" className="hd-pocket" />
          <rect x="80" y="10" width="28" height="26" rx="2" className="hd-pocket" />
          <line x1="40" y1="23" x2="46" y2="23" stroke="var(--accent)" strokeWidth="2" />
          <line x1="74" y1="23" x2="80" y2="23" stroke="var(--accent)" strokeWidth="2" />
        </svg>
      );
  }
};

interface RichTooltipProps {
  title: string;
  body: string;
  shortcut?: string;
  preview?: TooltipPreviewId;
  delayMs?: number;
  children: React.ReactElement;
}

export const RichTooltip: React.FC<RichTooltipProps> = ({
  title,
  body,
  shortcut,
  preview,
  delayMs = 550,
  children,
}) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const timerRef = useRef<number | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => clearTimer(), []);

  const handleEnter = () => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      const el = wrapRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const cardW = 228;
      const cardH = preview ? 132 : 76;
      let top = r.bottom + 8;
      let left = r.left + r.width * 0.5 - cardW * 0.5;
      if (top + cardH > window.innerHeight - 12) {
        top = Math.max(12, r.top - cardH - 8);
      }
      left = Math.max(10, Math.min(window.innerWidth - cardW - 10, left));
      setPos({ top, left });
      setOpen(true);
    }, delayMs);
  };

  const handleLeave = () => {
    clearTimer();
    setOpen(false);
  };

  return (
    <span
      ref={wrapRef}
      style={{ display: 'inline-flex' }}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onMouseDown={handleLeave}
    >
      {children}
      {open &&
        createPortal(
          <div
            className="rt-card"
            style={{ top: `${pos.top}px`, left: `${pos.left}px` }}
            role="tooltip"
          >
            {preview && <MiniPreview id={preview} />}
            <div className="rt-head">
              <span className="rt-title">{title}</span>
              {shortcut && <kbd className="rt-kbd">{shortcut}</kbd>}
            </div>
            <p className="rt-body">{body}</p>
          </div>,
          document.body
        )}
    </span>
  );
};
