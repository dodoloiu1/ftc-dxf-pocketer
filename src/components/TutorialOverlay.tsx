import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';

export interface TourStep {
  target?: string; // CSS selector (data-tour="...")
  title: string;
  body: string;
  placement?: 'bottom' | 'right' | 'left' | 'top' | 'center';
}

const TOUR_STEPS: TourStep[] = [
  {
    target: '[data-tour="upload"]',
    title: 'Încarcă plăcile DXF',
    body: 'Poți selecta unul sau mai multe fișiere .dxf odată (sau le tragi direct peste ecran). Fiecare placă se deschide automat într-un tab separat.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="tabs"]',
    title: 'Lucru în paralel',
    body: 'Comută între plăci, adaugă exemple FTC sau compară rezultatele. Folosește comutatorul „Doar activ” / „Toate” ca să aplici aceleași setări pe toate piesele.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="inspector"]',
    title: 'Preseturi & parametri CNC',
    body: 'Alege rapid un preset (CNC 1/8", Heavy Duty, Laser, 3D Print) și ajustează nervurile, marginile sau fillet-ul. Dublu-click pe orice slider îl resetează.',
    placement: 'right',
  },
  {
    target: '[data-tour="canvas2d"]',
    title: 'Editare directă în 2D',
    body: 'Selectează (S) un pocket pentru scară/mutare (Independent sau Afectează vecinii), elimină (X), adaugă Keep solid (K), nervuri ancorate cu snap inclusiv pe intersecții (R) sau zone de Densitate (+%) cu Pătrat, Cerc (Brush) și Lasso (D).',
    placement: 'left',
  },
  {
    target: '[data-tour="export"]',
    title: 'Export DXF, STL & SVG',
    body: 'Descarcă DXF pe straturi separate (OUTER, HOLES, POCKETS), STL binar în milimetri (Through sau Blind) sau SVG 1:1. Folosește Ctrl+Z oricând pentru Undo.',
    placement: 'bottom',
  },
];

interface TutorialOverlayProps {
  open: boolean;
  onClose: () => void;
}

export const TutorialOverlay: React.FC<TutorialOverlayProps> = ({ open, onClose }) => {
  const [stepIdx, setStepIdx] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!open) {
      setStepIdx(0);
      return;
    }

    const updateRect = () => {
      const step = TOUR_STEPS[stepIdx];
      if (!step?.target) {
        setRect(null);
        return;
      }
      const el = document.querySelector(step.target);
      if (el instanceof HTMLElement) {
        setRect(el.getBoundingClientRect());
      } else {
        setRect(null);
      }
    };

    updateRect();
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, true);
    return () => {
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, true);
    };
  }, [open, stepIdx]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        if (stepIdx < TOUR_STEPS.length - 1) setStepIdx((i) => i + 1);
        else onClose();
      } else if (e.key === 'ArrowLeft') {
        if (stepIdx > 0) setStepIdx((i) => i - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, stepIdx, onClose]);

  if (!open) return null;

  const step = TOUR_STEPS[stepIdx];
  const isLast = stepIdx === TOUR_STEPS.length - 1;
  const pad = 6;

  // Compute safe card position anchored near spotlight rect
  const cardW = 328;
  const cardH = 180;
  let cardTop = Math.max(24, window.innerHeight * 0.5 - cardH * 0.5);
  let cardLeft = Math.max(16, window.innerWidth * 0.5 - cardW * 0.5);

  if (rect) {
    if (step.placement === 'bottom') {
      cardTop = rect.bottom + 14;
      cardLeft = rect.left;
    } else if (step.placement === 'right') {
      cardTop = Math.max(60, rect.top + 16);
      cardLeft = rect.right + 14;
    } else if (step.placement === 'left') {
      cardTop = Math.max(60, rect.top + 48);
      cardLeft = rect.left - cardW - 14;
    } else if (step.placement === 'top') {
      cardTop = rect.top - cardH - 14;
      cardLeft = rect.left;
    }
    // Clamp inside viewport cleanly
    cardLeft = Math.max(12, Math.min(window.innerWidth - cardW - 12, cardLeft));
    cardTop = Math.max(12, Math.min(window.innerHeight - cardH - 12, cardTop));
  }

  return (
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="Ghid rapid">
      {/* Cutout spotlight using crisp box-shadow frame */}
      {rect ? (
        <div
          className="tour-spotlight"
          style={{
            top: Math.max(0, rect.top - pad),
            left: Math.max(0, rect.left - pad),
            width: Math.min(window.innerWidth, rect.width + pad * 2),
            height: Math.min(window.innerHeight, rect.height + pad * 2),
          }}
        />
      ) : (
        <div className="tour-backdrop" />
      )}

      <div
        className="tour-card"
        style={{ top: `${cardTop}px`, left: `${cardLeft}px`, width: `${cardW}px` }}
      >
        <div className="tour-card-head">
          <span className="tour-step-count">
            Pasul {stepIdx + 1} / {TOUR_STEPS.length}
          </span>
          <button
            className="tour-skip-icon"
            onClick={onClose}
            aria-label="Închide tutorialul"
            title="Sari peste (Esc)"
          >
            <X size={14} strokeWidth={1.8} />
          </button>
        </div>

        <h3 className="tour-title">{step.title}</h3>
        <p className="tour-body">{step.body}</p>

        <div className="tour-card-foot">
          <button className="tour-skip-btn" onClick={onClose}>
            Sari peste
          </button>
          <div className="tour-nav-btns">
            {stepIdx > 0 && (
              <button
                className="btn"
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              >
                Înapoi
              </button>
            )}
            <button
              className="btn btn-primary"
              onClick={() => {
                if (isLast) onClose();
                else setStepIdx((i) => i + 1);
              }}
            >
              {isLast ? 'Gata' : 'Următorul'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
