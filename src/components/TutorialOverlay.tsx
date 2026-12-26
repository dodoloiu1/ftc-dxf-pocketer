import React, { useEffect, useState } from 'react';
import { BookOpen, X } from 'lucide-react';

export interface TourStep {
  target?: string;
  title: string;
  body: string;
  placement?: 'bottom' | 'right' | 'left' | 'top' | 'center';
}

const TOUR_STEPS: TourStep[] = [
  {
    target: '[data-tour="upload"]',
    title: '1. Încarcă plăcile DXF',
    body: 'Selectează unul sau mai multe fișiere .dxf odată (sau trage-le direct peste fereastră). Fiecare placă se deschide automat într-un tab separat.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="tabs"]',
    title: '2. Tab-uri paralele & aspect unitar',
    body: 'Folosește „Doar activ” ca să modifici o singură piesă, sau „Toate” ca să aplici aceleași setări pe tot robotul. Punctul plin de pe tab arată care plăci sunt aliniate.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="inspector"]',
    title: '3. Preseturi & grosime',
    body: 'Pornește rapid cu CNC 1/8", Heavy Duty, Laser sau 3D Print. Poți alege grosimea în mm (2–5 mm) sau in (1/16"–1/4"). Dublu-click pe orice slider îl resetează.',
    placement: 'right',
  },
  {
    target: '[data-tour="canvas2d"]',
    title: '4. Selectare multiplă, scară & mutare',
    body: 'Cu Selectează (S): click pe un pocket, Shift+Click sau trage un dreptunghi pe spațiu gol pentru selecție multiplă. Scalează „Individual” sau „Împreună” (ca un singur obiect) și mută cu sau fără a afecta vecinii.',
    placement: 'left',
  },
  {
    target: '[data-tour="canvas2d"]',
    title: '5. Nervuri & Zone de densitate',
    body: 'Nervură (R) se ancorează automat pe găuri, colțuri și intersecții (zero capete în aer). Densitate (D) îți oferă Pătrat, Cerc (Brush) și Lasso cu procent (+20%…+200%).',
    placement: 'left',
  },
  {
    target: '[data-tour="export"]',
    title: '6. Export DXF, STL & SVG',
    body: 'Descarcă DXF pe straturi (OUTER, HOLES, POCKETS), STL binar în mm (Through / Blind) sau SVG 1:1. Folosește Ctrl+Z / Ctrl+Shift+Z pentru Undo / Redo.',
    placement: 'bottom',
  },
  {
    target: '[data-tour="help"]',
    title: '7. Ghid complet oricând',
    body: 'Butonul „?” deschide panoul lateral cu articole, diagrame și scurtături de tastatură. Poți relansa acest tutorial oricând de acolo.',
    placement: 'bottom',
  },
];

interface TutorialOverlayProps {
  open: boolean;
  onClose: () => void;
  onOpenHelp: () => void;
}

export const TutorialOverlay: React.FC<TutorialOverlayProps> = ({
  open,
  onClose,
  onOpenHelp,
}) => {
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

  const cardW = 352;
  const cardH = 196;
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
      cardTop = Math.max(60, rect.top + 52);
      cardLeft = rect.left - cardW - 14;
    } else if (step.placement === 'top') {
      cardTop = rect.top - cardH - 14;
      cardLeft = rect.left;
    }
    cardLeft = Math.max(12, Math.min(window.innerWidth - cardW - 12, cardLeft));
    cardTop = Math.max(12, Math.min(window.innerHeight - cardH - 12, cardTop));
  }

  return (
    <div className="tour-layer" role="dialog" aria-modal="true" aria-label="Tutorial interactiv">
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
          <div className="tour-dots" aria-label={`Pasul ${stepIdx + 1} din ${TOUR_STEPS.length}`}>
            {TOUR_STEPS.map((_, i) => (
              <span
                key={i}
                className={`tour-dot ${i === stepIdx ? 'active' : i < stepIdx ? 'done' : ''}`}
              />
            ))}
          </div>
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
            {isLast && (
              <button
                className="btn"
                onClick={() => {
                  onClose();
                  onOpenHelp();
                }}
              >
                <BookOpen size={12} strokeWidth={1.7} />
                <span>Ghid</span>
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
