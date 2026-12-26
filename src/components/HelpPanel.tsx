import React, { useState } from 'react';
import {
  BookOpen,
  Download,
  Keyboard,
  Layers,
  MousePointer2,
  Play,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';

interface HelpPanelProps {
  open: boolean;
  onClose: () => void;
  onStartTour: () => void;
}

type SectionId =
  | 'start'
  | 'params'
  | 'multi'
  | 'edit2d'
  | 'select'
  | 'export'
  | 'keys';

const SECTIONS: Array<{ id: SectionId; label: string; icon: React.ReactNode }> = [
  { id: 'start', label: 'Început rapid', icon: <Sparkles size={13} strokeWidth={1.7} /> },
  { id: 'params', label: 'Parametri CNC', icon: <Sliders size={13} strokeWidth={1.7} /> },
  { id: 'multi', label: 'Tab-uri paralele', icon: <Layers size={13} strokeWidth={1.7} /> },
  { id: 'edit2d', label: 'Nervuri & Densitate', icon: <BookOpen size={13} strokeWidth={1.7} /> },
  { id: 'select', label: 'Selectare & Scară', icon: <MousePointer2 size={13} strokeWidth={1.7} /> },
  { id: 'export', label: 'Export DXF / STL', icon: <Download size={13} strokeWidth={1.7} /> },
  { id: 'keys', label: 'Scurtături', icon: <Keyboard size={13} strokeWidth={1.7} /> },
];

/* Crisp vector technical illustrations themed with CSS vars */
const DiagramMargins: React.FC = () => (
  <svg viewBox="0 0 280 120" className="help-diagram" aria-label="Schema margini și fillet">
    <rect x="10" y="10" width="260" height="100" rx="6" className="hd-plate" />
    <rect x="28" y="28" width="96" height="64" rx="12" className="hd-pocket" />
    <polygon points="156,28 242,28 242,92" className="hd-pocket" />
    <circle cx="140" cy="60" r="9" className="hd-hole" />
    <circle cx="140" cy="60" r="20" className="hd-dashed" />
    <line x1="10" y1="60" x2="28" y2="60" className="hd-dim" />
    <text x="19" y="54" textAnchor="middle" className="hd-txt">wall</text>
    <text x="140" y="34" textAnchor="middle" className="hd-txt">hole</text>
    <text x="76" y="64" textAnchor="middle" className="hd-txt-accent">fillet R</text>
    <line x1="124" y1="90" x2="156" y2="90" className="hd-dim" />
    <text x="140" y="103" textAnchor="middle" className="hd-txt">rib width</text>
  </svg>
);

const DiagramThroughBlind: React.FC = () => (
  <svg viewBox="0 0 280 96" className="help-diagram" aria-label="Through vs Blind">
    <g>
      <rect x="12" y="24" width="30" height="44" className="hd-plate" />
      <rect x="92" y="24" width="30" height="44" className="hd-plate" />
      <rect x="42" y="24" width="50" height="44" className="hd-cut" />
      <text x="67" y="84" textAnchor="middle" className="hd-txt">Through (străpuns)</text>
    </g>
    <g>
      <rect x="158" y="24" width="110" height="44" className="hd-plate" />
      <rect x="188" y="24" width="50" height="26" className="hd-cut" />
      <line x1="238" y1="24" x2="250" y2="24" className="hd-dim" />
      <line x1="238" y1="50" x2="250" y2="50" className="hd-dim" />
      <text x="256" y="40" className="hd-txt-accent">depth</text>
      <text x="213" y="84" textAnchor="middle" className="hd-txt">Blind (cu fund)</text>
    </g>
  </svg>
);

const DiagramPatterns: React.FC = () => (
  <svg viewBox="0 0 280 90" className="help-diagram" aria-label="Modele pocket">
    <g transform="translate(8,10)">
      <rect width="78" height="58" rx="4" className="hd-plate" />
      <polygon points="8,10 38,10 24,38" className="hd-pocket" />
      <polygon points="44,10 70,10 56,34" className="hd-pocket" />
      <polygon points="10,48 30,48 48,18" className="hd-pocket" />
      <text x="39" y="74" textAnchor="middle" className="hd-txt">Truss</text>
    </g>
    <g transform="translate(101,10)">
      <rect width="78" height="58" rx="4" className="hd-plate" />
      <polygon points="10,12 36,12 23,34" className="hd-pocket" />
      <polygon points="42,12 68,12 55,34" className="hd-pocket" />
      <polygon points="26,48 52,48 39,24" className="hd-pocket" />
      <text x="39" y="74" textAnchor="middle" className="hd-txt">Isogrid</text>
    </g>
    <g transform="translate(194,10)">
      <rect width="78" height="58" rx="4" className="hd-plate" />
      <polygon points="22,12 36,12 43,24 36,36 22,36 15,24" className="hd-pocket" />
      <polygon points="48,22 62,22 69,34 62,46 48,46 41,34" className="hd-pocket" />
      <text x="39" y="74" textAnchor="middle" className="hd-txt">Hex</text>
    </g>
  </svg>
);

const DiagramSnapLegend: React.FC = () => (
  <svg viewBox="0 0 280 86" className="help-diagram" aria-label="Puncte de snap">
    <circle cx="28" cy="24" r="6" className="hd-snap" />
    <text x="44" y="28" className="hd-txt">Centru gaură / margine</text>
    <rect x="22" y="48" width="12" height="12" className="hd-snap" />
    <text x="44" y="58" className="hd-txt">Colț exterior / capăt rib</text>
    <polygon points="168,18 175,24 168,30 161,24" className="hd-snap" />
    <text x="184" y="28" className="hd-txt">Mijloc / centru</text>
    <g stroke="#34d399" strokeWidth="1.8">
      <line x1="162" y1="48" x2="174" y2="60" />
      <line x1="162" y1="60" x2="174" y2="48" />
    </g>
    <text x="184" y="58" className="hd-txt">Intersecție</text>
  </svg>
);

const DiagramScaleModes: React.FC = () => (
  <svg viewBox="0 0 280 100" className="help-diagram" aria-label="Individual vs Impreuna">
    <g>
      <rect x="12" y="12" width="118" height="64" rx="4" className="hd-plate" />
      <polygon points="22,22 64,22 43,66" className="hd-dashed" />
      <polygon points="30,30 56,30 43,58" className="hd-pocket" />
      <polygon points="74,66 116,66 95,22" className="hd-dashed" />
      <polygon points="82,58 108,58 95,30" className="hd-pocket" />
      <text x="71" y="92" textAnchor="middle" className="hd-txt">Individual (pe centrul său)</text>
    </g>
    <g>
      <rect x="150" y="12" width="118" height="64" rx="4" className="hd-plate" />
      <rect x="160" y="20" width="98" height="48" className="hd-dashed" />
      <polygon points="175,28 205,28 190,60" className="hd-pocket" />
      <polygon points="211,60 241,60 226,28" className="hd-pocket" />
      <circle cx="208" cy="44" r="3" className="hd-snap-dot" />
      <text x="209" y="92" textAnchor="middle" className="hd-txt">Împreună (ca 1 obiect)</text>
    </g>
  </svg>
);

const DiagramDenseShapes: React.FC = () => (
  <svg viewBox="0 0 280 86" className="help-diagram" aria-label="Forme densitate">
    <rect x="16" y="16" width="66" height="46" className="hd-dense" />
    <text x="49" y="76" textAnchor="middle" className="hd-txt">Pătrat</text>
    <circle cx="140" cy="39" r="24" className="hd-dense" />
    <text x="140" y="76" textAnchor="middle" className="hd-txt">Cerc (Brush)</text>
    <polygon points="204,22 246,16 262,46 232,62 198,50" className="hd-dense" />
    <text x="230" y="76" textAnchor="middle" className="hd-txt">Lasso</text>
  </svg>
);

const DiagramDxfLayers: React.FC = () => (
  <svg viewBox="0 0 280 84" className="help-diagram" aria-label="Straturi DXF">
    <rect x="14" y="14" width="252" height="18" rx="2" className="hd-plate" />
    <text x="24" y="27" className="hd-txt">OUTER — contur exterior (alb)</text>
    <rect x="14" y="36" width="252" height="18" rx="2" className="hd-plate" />
    <text x="24" y="49" className="hd-txt">HOLES — găuri existente păstrate</text>
    <rect x="14" y="58" width="252" height="18" rx="2" className="hd-pocket" />
    <text x="24" y="71" className="hd-txt-accent">POCKETS — buzunare frezate</text>
  </svg>
);

export const HelpPanel: React.FC<HelpPanelProps> = ({ open, onClose, onStartTour }) => {
  const [section, setSection] = useState<SectionId>('start');

  if (!open) return null;

  return (
    <aside className="help-panel" aria-label="Ghid și documentație">
      <div className="help-panel-head">
        <span className="help-panel-title">
          <BookOpen size={14} strokeWidth={1.7} />
          <span>Ghid ILC Robotix</span>
        </span>
        <button className="tour-skip-icon" onClick={onClose} aria-label="Închide ajutorul">
          <X size={15} strokeWidth={1.8} />
        </button>
      </div>

      <div className="help-panel-cta">
        <button className="btn btn-primary" style={{ width: '100%', justifyContent: 'center' }} onClick={onStartTour}>
          <Play size={13} strokeWidth={2} />
          <span>Pornește tutorialul interactiv</span>
        </button>
      </div>

      <nav className="help-nav" aria-label="Secțiuni ghid">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className={`help-nav-btn ${section === s.id ? 'active' : ''}`}
            onClick={() => setSection(s.id)}
          >
            {s.icon}
            <span>{s.label}</span>
          </button>
        ))}
      </nav>

      <div className="help-content">
        {section === 'start' && (
          <article className="help-article">
            <h3>Început rapid</h3>
            <p>
              <strong>ILC Robotix STL Pocketer</strong> transformă plăci DXF de FTC în piese ușurate,
              gata de CNC, laser sau printare 3D.
            </p>
            <ol>
              <li>Apasă <strong>Încarcă DXF</strong> (sau trage fișierele peste ecran). Suportă LINE, ARC, CIRCLE, LWPOLYLINE, POLYLINE și SPLINE.</li>
              <li>Alege un <strong>Preset rapid</strong> (<code>CNC 1/8"</code>, <code>Heavy Duty</code>, <code>Laser</code>, <code>3D Print</code>).</li>
              <li>Verifică previzualizarea <strong>2D DXF</strong> și <strong>3D STL</strong> (folosește butonul <strong>Top</strong> pentru vedere de sus).</li>
              <li>Descarcă <strong>DXF</strong>, <strong>STL</strong> sau <strong>SVG</strong>.</li>
            </ol>
            <DiagramPatterns />
            <p className="help-tip">
              Toate setările, tab-urile și editările se salvează automat în browser (<code>localStorage</code>).
            </p>
          </article>
        )}

        {section === 'params' && (
          <article className="help-article">
            <h3>Parametri CNC & grosimi</h3>
            <DiagramMargins />
            <ul>
              <li><strong>Margine perete (wall):</strong> material păstrat pe conturul exterior.</li>
              <li><strong>Margine găuri (hole):</strong> guler continuu în jurul găurilor de rulment/șurub.</li>
              <li><strong>Lățime nervură (rib):</strong> grosimea pereților dintre pocket-uri.</li>
              <li><strong>Fillet colțuri:</strong> trebuie să fie <code>≥ diametru freză / 2</code>. Aplicația avertizează automat cu roșu dacă e prea mic.</li>
              <li><strong>Unități grosime:</strong> comută între <strong>mm</strong> (<code>2, 3, 4, 5 mm</code>) și <strong>in</strong> (<code>1/16" … 1/4"</code>). Default: <strong>4 mm</strong>.</li>
            </ul>
            <DiagramThroughBlind />
            <p className="help-tip">
              <strong>Dublu-click</strong> pe orice slider (sau pe etichetă) îl resetează la valoarea inițială.
            </p>
          </article>
        )}

        {section === 'multi' && (
          <article className="help-article">
            <h3>Lucru în paralel cu mai multe fișiere</h3>
            <p>
              Poți încărca mai multe fișiere <code>.dxf</code> odată. Fiecare primește propriul tab în bara de sus.
            </p>
            <ul>
              <li><strong>Doar activ:</strong> slider-ele schimbă doar placa selectată.</li>
              <li><strong>Toate (N):</strong> bara devine burgundy și orice modificare se aplică simultan tuturor plăcilor — ideal pentru un design unitar pe robot.</li>
              <li><strong>Aliniază toate:</strong> copiază instant setările tab-ului activ peste restul tab-urilor.</li>
              <li><strong>Export batch:</strong> <code>Toate DXF</code> / <code>Toate STL</code> descarcă toate piesele la rând.</li>
            </ul>
            <p className="help-tip">
              Punctul plin de pe un tab înseamnă că are exact aceleași setări cu tab-ul activ; punctul gol înseamnă setări diferite.
            </p>
          </article>
        )}

        {section === 'edit2d' && (
          <article className="help-article">
            <h3>Nervuri manuale & Zone de densitate</h3>
            <p>
              <strong>Nervură (R):</strong> trage manual un braț structural între două puncte. Pentru rezistență reală, aplicația <strong>nu permite capete lăsate în aer</strong> — ambele capete trebuie să se lipească de un punct de snap:
            </p>
            <DiagramSnapLegend />
            <p>
              <strong>Densitate (D):</strong> întărește local zonele solicitate (ex. prindere șasiu sau reductor) crescând procentual grosimea nervurilor și compactând celulele (<code>+20% … +200%</code>).
            </p>
            <DiagramDenseShapes />
            <ul>
              <li><strong>Keep solid (K):</strong> dreptunghi complet solid, fără pocket-uri.</li>
              <li><strong>Elimină (X):</strong> radieră universală — click pe un pocket, nervură, zonă Keep solid sau zonă de densitate.</li>
            </ul>
          </article>
        )}

        {section === 'select' && (
          <article className="help-article">
            <h3>Selectare multiplă, scară & mutare</h3>
            <p>
              Activează unealta <strong>Selectează (S)</strong> pentru a modela fin pocket-uri individuale sau grupuri întregi:
            </p>
            <ul>
              <li><strong>Click:</strong> selectează un singur pocket.</li>
              <li><strong>Shift + Click:</strong> adaugă sau scoate pocket-uri din selecție.</li>
              <li><strong>Drag pe spațiu gol:</strong> trage un dreptunghi de selecție peste mai multe pocket-uri.</li>
              <li><strong>Drag pe selecție:</strong> mută toate pocket-urile selectate împreună.</li>
            </ul>
            <DiagramScaleModes />
            <ul>
              <li><strong>Scară Individual:</strong> fiecare pocket se micșorează pe propriul centru → îngroașă nervurile din jurul fiecăruia.</li>
              <li><strong>Scară Împreună:</strong> întregul grup se scalează ca <strong>un singur obiect</strong> față de centrul comun.</li>
              <li><strong>Afectează vecinii:</strong> când muți, pocket-urile vecine se recalculează automat păstrând lățimea nervurilor.</li>
            </ul>
          </article>
        )}

        {section === 'export' && (
          <article className="help-article">
            <h3>Export DXF, STL & SVG</h3>
            <DiagramDxfLayers />
            <ul>
              <li><strong>DXF:</strong> AutoCAD compatibil, unități în <strong>mm</strong>, straturi separate pentru CAM / LightBurn / Onshape.</li>
              <li><strong>STL:</strong> fișier binar în <strong>mm</strong>, gata de slicer sau verificare în Onshape / Fusion.</li>
              <li><strong>SVG:</strong> vector 1:1 pentru tăiere laser sau imagini curate de portofoliu.</li>
            </ul>
          </article>
        )}

        {section === 'keys' && (
          <article className="help-article">
            <h3>Scurtături de tastatură</h3>
            <div className="help-keys">
              <div><kbd>V</kbd><span>Pan / Navigare 2D</span></div>
              <div><kbd>S</kbd><span>Selectează (Scară / Mutare)</span></div>
              <div><kbd>X</kbd><span>Elimină / Restaurează</span></div>
              <div><kbd>K</kbd><span>Keep solid (zonă plină)</span></div>
              <div><kbd>R</kbd><span>Nervură manuală (cu snap)</span></div>
              <div><kbd>D</kbd><span>Densitate (Pătrat / Cerc / Lasso)</span></div>
              <div><kbd>F</kbd><span>Încadrează (Fit 2D/3D)</span></div>
              <div><kbd>Shift+Click</kbd><span>Selecție multiplă pocket-uri</span></div>
              <div><kbd>Ctrl+Z</kbd><span>Undo</span></div>
              <div><kbd>Ctrl+Shift+Z</kbd><span>Redo</span></div>
              <div><kbd>Esc</kbd><span>Revino la Pan / închide tutorial</span></div>
            </div>
          </article>
        )}
      </div>
    </aside>
  );
};
