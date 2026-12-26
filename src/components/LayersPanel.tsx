import React from 'react';
import { Eye, EyeOff, RotateCcw, Trash2 } from 'lucide-react';
import type { DenseZone, KeepoutBox, ManualRib, PocketEdit } from '../types';

interface LayersPanelProps {
  ribs: ManualRib[];
  denseZones: DenseZone[];
  keepouts: KeepoutBox[];
  pocketEdits: PocketEdit[];
  excludedIds: string[];
  activeLayerId: string | null;
  onSelectLayer: (id: string | null) => void;
  onUpdateRib: (rib: ManualRib, coalesce?: boolean) => void;
  onUpdateDenseZone: (dz: DenseZone, coalesce?: boolean) => void;
  onToggleKeepoutHidden: (id: string) => void;
  onRemoveRib: (id: string) => void;
  onRemoveDenseZone: (id: string) => void;
  onRemoveKeepout: (id: string) => void;
  onUpsertPocketEdits: (edits: PocketEdit[], coalesceKey?: string) => void;
  onResetPocketEdits: (ids: string[]) => void;
  onRestoreExcluded: (id: string) => void;
  onClearAll: () => void;
}

export const LayersPanel: React.FC<LayersPanelProps> = ({
  ribs,
  denseZones,
  keepouts,
  pocketEdits,
  excludedIds,
  activeLayerId,
  onSelectLayer,
  onUpdateRib,
  onUpdateDenseZone,
  onToggleKeepoutHidden,
  onRemoveRib,
  onRemoveDenseZone,
  onRemoveKeepout,
  onUpsertPocketEdits,
  onResetPocketEdits,
  onRestoreExcluded,
  onClearAll,
}) => {
  const total =
    ribs.length + denseZones.length + keepouts.length + pocketEdits.length + excludedIds.length;

  if (total === 0) {
    return (
      <div className="layers-empty">
        <p>Nu ai încă elemente manuale pe această placă.</p>
        <p className="layers-empty-hint">
          Folosește în 2D <strong>Nervură (R)</strong>, <strong>Densitate (D)</strong>,{' '}
          <strong>Keep solid (K)</strong> sau <strong>Selectează (S)</strong> — tot ce creezi
          apare aici ca layer editabil, exact ca path-urile din Pedro Pathing.
        </p>
      </div>
    );
  }

  return (
    <div className="layers-wrap">
      <div className="layers-top">
        <span className="layers-count">{total} elemente</span>
        <button className="reset-link" onClick={onClearAll} title="Șterge toate elementele manuale">
          <Trash2 size={11} strokeWidth={1.6} />
          <span>Șterge tot</span>
        </button>
      </div>

      {ribs.length > 0 && (
        <div className="layers-group">
          <div className="layers-group-title">Nervuri manuale ({ribs.length})</div>
          {ribs.map((r, i) => {
            const selected = activeLayerId === r.id;
            const len = Math.hypot(r.x2 - r.x1, r.y2 - r.y1);
            return (
              <div
                key={r.id}
                className={`layer-card ${selected ? 'active' : ''} ${r.hidden ? 'hidden-item' : ''}`}
              >
                <div
                  className="layer-row"
                  onClick={() => onSelectLayer(selected ? null : r.id)}
                >
                  <span className="layer-dot" style={{ background: '#f97316' }} />
                  <span className="layer-name">Nervură #{i + 1}</span>
                  <span className="layer-meta">{r.width.toFixed(1)} mm</span>
                  <button
                    className="layer-icon-btn"
                    title={r.hidden ? 'Arată' : 'Ascunde'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateRib({ ...r, hidden: !r.hidden }, false);
                    }}
                  >
                    {r.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    className="layer-icon-btn danger"
                    title="Șterge nervura"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveRib(r.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                {selected && (
                  <div className="layer-props">
                    <div className="lp-row">
                      <span>Grosime</span>
                      <input
                        type="range"
                        className="vp-subbar-slider"
                        min={1.5}
                        max={20}
                        step={0.5}
                        value={r.width}
                        onChange={(e) =>
                          onUpdateRib({ ...r, width: parseFloat(e.target.value) }, true)
                        }
                      />
                      <span className="lp-val">{r.width.toFixed(1)} mm</span>
                    </div>
                    <div className="lp-coords">
                      <span>Lungime: {len.toFixed(1)} mm</span>
                      <span>
                        ({r.x1.toFixed(0)}, {r.y1.toFixed(0)}) → ({r.x2.toFixed(0)}, {r.y2.toFixed(0)})
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {denseZones.length > 0 && (
        <div className="layers-group">
          <div className="layers-group-title">Zone Densitate ({denseZones.length})</div>
          {denseZones.map((dz, i) => {
            const selected = activeLayerId === dz.id;
            const pct =
              typeof dz.densityPct === 'number'
                ? dz.densityPct
                : typeof dz.factor === 'number'
                  ? Math.round((dz.factor - 1) * 100)
                  : 60;
            const shapeLabel =
              dz.shape === 'circle' ? 'Brush' : dz.shape === 'lasso' ? 'Lasso' : 'Pătrat';
            return (
              <div
                key={dz.id}
                className={`layer-card ${selected ? 'active' : ''} ${dz.hidden ? 'hidden-item' : ''}`}
              >
                <div
                  className="layer-row"
                  onClick={() => onSelectLayer(selected ? null : dz.id)}
                >
                  <span className="layer-dot" style={{ background: '#38bdf8' }} />
                  <span className="layer-name">
                    {shapeLabel} #{i + 1}
                  </span>
                  <span className="layer-meta">+{pct}%</span>
                  <button
                    className="layer-icon-btn"
                    title={dz.hidden ? 'Arată' : 'Ascunde'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateDenseZone({ ...dz, hidden: !dz.hidden }, false);
                    }}
                  >
                    {dz.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    className="layer-icon-btn danger"
                    title="Șterge zona"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveDenseZone(dz.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                {selected && (
                  <div className="layer-props">
                    <div className="lp-row">
                      <span>Densitate</span>
                      <input
                        type="range"
                        className="vp-subbar-slider"
                        min={20}
                        max={200}
                        step={10}
                        value={pct}
                        onChange={(e) =>
                          onUpdateDenseZone(
                            { ...dz, densityPct: parseFloat(e.target.value) },
                            true
                          )
                        }
                      />
                      <span className="lp-val">+{pct}%</span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {keepouts.length > 0 && (
        <div className="layers-group">
          <div className="layers-group-title">Keep solid ({keepouts.length})</div>
          {keepouts.map((k, i) => {
            const selected = activeLayerId === k.id;
            const w = Math.abs(k.x2 - k.x1);
            const h = Math.abs(k.y2 - k.y1);
            const shapeLabel =
              k.shape === 'circle' ? 'Brush' : k.shape === 'lasso' ? 'Lasso' : 'Solid';
            return (
              <div
                key={k.id}
                className={`layer-card ${selected ? 'active' : ''} ${k.hidden ? 'hidden-item' : ''}`}
              >
                <div
                  className="layer-row"
                  onClick={() => onSelectLayer(selected ? null : k.id)}
                >
                  <span className="layer-dot" style={{ background: '#f59e0b' }} />
                  <span className="layer-name">
                    {shapeLabel} #{i + 1}
                  </span>
                  <span className="layer-meta">
                    {w.toFixed(0)}×{h.toFixed(0)}
                  </span>
                  <button
                    className="layer-icon-btn"
                    title={k.hidden ? 'Arată' : 'Ascunde'}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleKeepoutHidden(k.id);
                    }}
                  >
                    {k.hidden ? <EyeOff size={12} /> : <Eye size={12} />}
                  </button>
                  <button
                    className="layer-icon-btn danger"
                    title="Șterge zona"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveKeepout(k.id);
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pocketEdits.length > 0 && (
        <div className="layers-group">
          <div className="layers-group-title">Pocket-uri editate ({pocketEdits.length})</div>
          {pocketEdits.map((pe, i) => {
            const selected = activeLayerId === pe.id;
            return (
              <div key={pe.id} className={`layer-card ${selected ? 'active' : ''}`}>
                <div
                  className="layer-row"
                  onClick={() => onSelectLayer(selected ? null : pe.id)}
                >
                  <span className="layer-dot" style={{ background: 'var(--accent)' }} />
                  <span className="layer-name">Pocket #{i + 1}</span>
                  <span className="layer-meta">{Math.round(pe.scale * 100)}%</span>
                  <button
                    className="layer-icon-btn"
                    title="Resetează editarea"
                    onClick={(e) => {
                      e.stopPropagation();
                      onResetPocketEdits([pe.id]);
                    }}
                  >
                    <RotateCcw size={12} />
                  </button>
                </div>
                {selected && (
                  <div className="layer-props">
                    <div className="lp-row">
                      <span>Scară</span>
                      <input
                        type="range"
                        className="vp-subbar-slider"
                        min={35}
                        max={120}
                        step={5}
                        value={Math.round(pe.scale * 100)}
                        onChange={(e) =>
                          onUpsertPocketEdits(
                            [{ ...pe, scale: parseFloat(e.target.value) / 100 }],
                            `lscale:${pe.id}`
                          )
                        }
                      />
                      <span className="lp-val">{Math.round(pe.scale * 100)}%</span>
                    </div>
                    <div className="lp-coords">
                      <span>
                        Mutat: ({pe.dx.toFixed(1)}, {pe.dy.toFixed(1)}) mm
                      </span>
                      <button
                        className="reset-link"
                        onClick={() =>
                          onUpsertPocketEdits([
                            { ...pe, affectNeighbors: !pe.affectNeighbors },
                          ])
                        }
                      >
                        {pe.affectNeighbors ? 'Împinge vecinii' : 'Independent'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {excludedIds.length > 0 && (
        <div className="layers-group">
          <div className="layers-group-title">Pocket-uri excluse ({excludedIds.length})</div>
          {excludedIds.map((id, i) => (
            <div key={id} className="layer-card">
              <div className="layer-row">
                <span className="layer-dot" style={{ background: '#ef4444' }} />
                <span className="layer-name">Exclus #{i + 1}</span>
                <span className="layer-meta">{id}</span>
                <button
                  className="reset-link"
                  onClick={() => onRestoreExcluded(id)}
                  title="Restaurează pocket-ul"
                >
                  <RotateCcw size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
