import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  FileCode2,
  Hexagon,
  RotateCcw,
  Square,
  Upload,
} from 'lucide-react';
import {
  DEFAULT_PARAMS,
  MATERIAL_PRESETS,
  type ParsedPart,
  type PatternType,
  type PocketParams,
  type UnitOverride,
} from './types';
import { parseDxfString } from './geometry/dxfParser';
import { SAMPLE_PARTS } from './geometry/samples';
import { computePockets } from './geometry/pocketEngine';
import { buildPocketedDXF, buildPocketedSTL, downloadBlob } from './geometry/exporters';
import { Canvas2D } from './components/Canvas2D';
import { Viewer3D } from './components/Viewer3D';
import './App.css';

type ViewMode = '2d' | '3d' | 'split';

const PATTERNS: Array<{ id: PatternType; label: string; desc: string }> = [
  { id: 'truss', label: 'Adaptive Truss', desc: 'Stil Lighten / FTC' },
  { id: 'isogrid', label: 'Isogrid', desc: 'Triunghiuri uniforme' },
  { id: 'hex', label: 'Hex Grid', desc: 'Fagure rigid' },
  { id: 'rect', label: 'Rect Grid', desc: 'Grilă CNC' },
  { id: 'offset', label: 'Full Pocket', desc: 'Un singur contur' },
];

const THICKNESS_PRESETS = [
  { label: '2 mm', val: 2.0 },
  { label: '1/8"', val: 3.175 },
  { label: '3/16"', val: 4.762 },
  { label: '1/4"', val: 6.35 },
];

interface ParamSliderProps {
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number) => void;
}

const ParamSlider: React.FC<ParamSliderProps> = ({
  label,
  value,
  defaultValue,
  min,
  max,
  step,
  unit = 'mm',
  onChange,
}) => {
  const clamped = Math.max(min, Math.min(max, value));
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;
  const isModified = Math.abs(value - defaultValue) > 1e-4;

  return (
    <div className="param-row">
      <div className="param-head">
        <span
          className="param-label-wrap"
          onDoubleClick={() => onChange(defaultValue)}
          title={`Dublu-click pentru reset la ${defaultValue} ${unit}`}
        >
          <span className="param-label">{label}</span>
          {isModified && <span className="modified-dot" aria-label="Modificat" />}
        </span>
        <span className="param-input-wrap">
          <input
            className="param-num"
            type="number"
            step={step}
            value={Number.isFinite(value) ? Number(value.toFixed(3)) : 0}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v)) onChange(v);
            }}
          />
          <span className="param-unit">{unit}</span>
        </span>
      </div>
      <input
        className="param-slider"
        style={{ ['--pct' as string]: `${pct}%` }}
        type="range"
        min={min}
        max={max}
        step={step}
        value={clamped}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        onDoubleClick={() => onChange(defaultValue)}
        title={`Dublu-click pentru reset la ${defaultValue} ${unit}`}
      />
    </div>
  );
};

export function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sampleId, setSampleId] = useState<string>('topplate');
  const [rawDxf, setRawDxf] = useState<{ text: string; name: string } | null>(null);
  const [customPart, setCustomPart] = useState<ParsedPart | null>(null);
  const [params, setParams] = useState<PocketParams>(DEFAULT_PARAMS);
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const activePart = useMemo<ParsedPart>(() => {
    if (customPart) return customPart;
    const sample = SAMPLE_PARTS.find((s) => s.id === sampleId) ?? SAMPLE_PARTS[0];
    return sample.build();
  }, [customPart, sampleId]);

  const result = useMemo(() => computePockets(activePart, params), [activePart, params]);

  const allWarnings = useMemo(
    () => [...activePart.warnings, ...result.warnings],
    [activePart.warnings, result.warnings]
  );

  const activeMaterial =
    MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];

  const updateParam = <K extends keyof PocketParams>(key: K, val: PocketParams[K]) => {
    setParams((prev) => ({ ...prev, [key]: val }));
  };

  const loadDxfFile = async (file: File, unitOverride: UnitOverride = params.unitOverride) => {
    try {
      setErrorMsg(null);
      const text = await file.text();
      const parsed = parseDxfString(text, file.name, unitOverride);
      setRawDxf({ text, name: file.name });
      setCustomPart(parsed);
      setSampleId('custom');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Eroare la citirea fișierului DXF.');
    }
  };

  const handleUnitChange = (u: UnitOverride) => {
    updateParam('unitOverride', u);
    if (rawDxf) {
      try {
        setErrorMsg(null);
        setCustomPart(parseDxfString(rawDxf.text, rawDxf.name, u));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Eroare la re-parsarea DXF.');
      }
    }
  };

  const handleSampleChange = (id: string) => {
    if (id === 'custom') return;
    setErrorMsg(null);
    setCustomPart(null);
    setRawDxf(null);
    setSampleId(id);
  };

  const handleExportDXF = () => {
    const dxf = buildPocketedDXF(activePart, result);
    downloadBlob(dxf, `${activePart.name}_pocketed.dxf`, 'application/dxf');
  };

  const handleExportSTL = () => {
    try {
      const stl = buildPocketedSTL(activePart, result, params);
      downloadBlob(stl, `${activePart.name}_pocketed.stl`, 'model/stl');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? `Export STL eșuat: ${err.message}` : 'Export STL eșuat.'
      );
    }
  };

  // Drag & drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void loadDxfFile(file);
    }
  };

  const s = result.stats;

  return (
    <div
      className="app-shell"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Hidden File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".dxf,.DXF"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadDxfFile(f);
          e.target.value = '';
        }}
      />

      {/* Top Toolbar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true">
              <Hexagon size={18} strokeWidth={1.8} />
            </span>
            <span className="brand-title">FTC Pocketer</span>
          </div>

          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            <Upload size={15} strokeWidth={1.6} />
            <span>Încarcă DXF</span>
          </button>

          <select
            className="sample-select"
            value={sampleId}
            onChange={(e) => handleSampleChange(e.target.value)}
            title="Alege o piesă exemplu sau fișierul încărcat"
          >
            {customPart && (
              <option value="custom">{customPart.name}.dxf</option>
            )}
            {SAMPLE_PARTS.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {sp.label} ({sp.subtitle})
              </option>
            ))}
          </select>
        </div>

        <div className="topbar-center">
          <div className="seg-group" role="tablist" aria-label="Mod vizualizare">
            <button
              className={`seg-btn ${viewMode === '2d' ? 'active' : ''}`}
              onClick={() => setViewMode('2d')}
            >
              <Square size={14} strokeWidth={1.6} /> 2D
            </button>
            <button
              className={`seg-btn ${viewMode === 'split' ? 'active' : ''}`}
              onClick={() => setViewMode('split')}
            >
              <Columns2 size={14} strokeWidth={1.6} /> Split
            </button>
            <button
              className={`seg-btn ${viewMode === '3d' ? 'active' : ''}`}
              onClick={() => setViewMode('3d')}
            >
              <Box size={14} strokeWidth={1.6} /> 3D
            </button>
          </div>
        </div>

        <div className="topbar-right">
          <button
            className="btn"
            onClick={handleExportDXF}
            title="Descarcă DXF cu straturi separate: OUTER, HOLES, POCKETS"
          >
            <FileCode2 size={15} strokeWidth={1.6} />
            <span>Export DXF</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={handleExportSTL}
            title="Descarcă model 3D STL binar în milimetri"
          >
            <Download size={15} strokeWidth={1.6} />
            <span>Export STL</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <div className="workspace">
        {/* Left Parameter Sidebar */}
        <aside className="sidebar">
          <div className="section">
            <div className="section-header">
              <span>Model pocket</span>
              <button
                className="reset-link"
                onClick={() => setParams(DEFAULT_PARAMS)}
                title="Resetează toți parametrii"
              >
                <RotateCcw size={12} strokeWidth={1.6} />
                <span>Reset</span>
              </button>
            </div>
            <div className="pattern-grid">
              {PATTERNS.map((pt) => (
                <button
                  key={pt.id}
                  className={`pattern-btn ${pt.id === 'truss' ? 'pattern-btn-wide' : ''} ${params.pattern === pt.id ? 'active' : ''}`}
                  onClick={() => updateParam('pattern', pt.id)}
                >
                  <span className="pattern-name">{pt.label}</span>
                  <span className="pattern-desc">{pt.desc}</span>
                </button>
              ))}
            </div>

            <div className="mode-toggle">
              <button
                className={`mode-btn ${params.mode === 'through' ? 'active' : ''}`}
                onClick={() => updateParam('mode', 'through')}
              >
                Through
              </button>
              <button
                className={`mode-btn ${params.mode === 'blind' ? 'active' : ''}`}
                onClick={() => updateParam('mode', 'blind')}
              >
                Blind
              </button>
            </div>
          </div>

          <div className="section">
            <div className="section-header">
              <span>Dimensiuni</span>
            </div>

            <ParamSlider
              label="Grosime placă (STL)"
              value={params.thickness}
              defaultValue={DEFAULT_PARAMS.thickness}
              min={1}
              max={15}
              step={0.125}
              onChange={(v) => updateParam('thickness', Math.max(0.2, v))}
            />
            <div className="chip-row">
              {THICKNESS_PRESETS.map((tp) => (
                <button
                  key={tp.label}
                  className={`chip ${Math.abs(params.thickness - tp.val) < 0.02 ? 'active' : ''}`}
                  onClick={() => updateParam('thickness', tp.val)}
                >
                  {tp.label}
                </button>
              ))}
            </div>

            {params.mode === 'blind' && (
              <ParamSlider
                label="Adâncime pocket"
                value={params.pocketDepth}
                defaultValue={DEFAULT_PARAMS.pocketDepth}
                min={0.2}
                max={Math.max(0.5, params.thickness - 0.2)}
                step={0.1}
                onChange={(v) => updateParam('pocketDepth', Math.max(0.1, v))}
              />
            )}

            <ParamSlider
              label="Margine perete"
              value={params.wallMargin}
              defaultValue={DEFAULT_PARAMS.wallMargin}
              min={1}
              max={20}
              step={0.5}
              onChange={(v) => updateParam('wallMargin', Math.max(0.5, v))}
            />

            <ParamSlider
              label="Margine găuri"
              value={params.holeMargin}
              defaultValue={DEFAULT_PARAMS.holeMargin}
              min={0.5}
              max={18}
              step={0.5}
              onChange={(v) => updateParam('holeMargin', Math.max(0, v))}
            />

            {params.pattern !== 'offset' && (
              <>
                <ParamSlider
                  label="Lățime nervură (rib)"
                  value={params.ribWidth}
                  defaultValue={DEFAULT_PARAMS.ribWidth}
                  min={1.5}
                  max={14}
                  step={0.25}
                  onChange={(v) => updateParam('ribWidth', Math.max(0.8, v))}
                />
                <ParamSlider
                  label="Dimensiune celulă"
                  value={params.cellSize}
                  defaultValue={DEFAULT_PARAMS.cellSize}
                  min={12}
                  max={90}
                  step={1}
                  onChange={(v) => updateParam('cellSize', Math.max(6, v))}
                />
              </>
            )}

            <ParamSlider
              label="Fillet colțuri (CNC)"
              value={params.filletRadius}
              defaultValue={DEFAULT_PARAMS.filletRadius}
              min={0}
              max={8}
              step={0.25}
              onChange={(v) => updateParam('filletRadius', Math.max(0, v))}
            />
          </div>

          <div className="section">
            <button
              className="section-toggle"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              <span>Ajustări fine</span>
              {showAdvanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            </button>

            {showAdvanced && (
              <>
                {params.pattern !== 'offset' && (
                  <>
                    <ParamSlider
                      label="Unghi grilă"
                      value={params.angleDeg}
                      defaultValue={DEFAULT_PARAMS.angleDeg}
                      min={-90}
                      max={90}
                      step={1}
                      unit="°"
                      onChange={(v) => updateParam('angleDeg', v)}
                    />
                    <div className="two-col">
                      <div className="param-row">
                        <span className="param-label">Offset X</span>
                        <span className="param-input-wrap" style={{ width: '100%' }}>
                          <input
                            className="param-num"
                            style={{ flex: 1 }}
                            type="number"
                            step={1}
                            value={params.offsetX}
                            onChange={(e) =>
                              updateParam('offsetX', parseFloat(e.target.value) || 0)
                            }
                          />
                          <span className="param-unit">mm</span>
                        </span>
                      </div>
                      <div className="param-row">
                        <span className="param-label">Offset Y</span>
                        <span className="param-input-wrap" style={{ width: '100%' }}>
                          <input
                            className="param-num"
                            style={{ flex: 1 }}
                            type="number"
                            step={1}
                            value={params.offsetY}
                            onChange={(e) =>
                              updateParam('offsetY', parseFloat(e.target.value) || 0)
                            }
                          />
                          <span className="param-unit">mm</span>
                        </span>
                      </div>
                    </div>
                  </>
                )}

                <ParamSlider
                  label="Arie minimă pocket"
                  value={params.minPocketArea}
                  defaultValue={DEFAULT_PARAMS.minPocketArea}
                  min={0}
                  max={250}
                  step={5}
                  unit="mm²"
                  onChange={(v) => updateParam('minPocketArea', Math.max(0, v))}
                />

                <div className="param-row">
                  <span className="param-label">Unități intrare DXF</span>
                  <select
                    className="mat-select"
                    value={params.unitOverride}
                    onChange={(e) => handleUnitChange(e.target.value as UnitOverride)}
                  >
                    <option value="auto">
                      Auto (detectat: {activePart.detectedUnit === 'unknown' ? 'nespecificat' : activePart.detectedUnit})
                    </option>
                    <option value="mm">Milimetri (mm)</option>
                    <option value="in">Inch (×25.4 → mm)</option>
                  </select>
                </div>
              </>
            )}
          </div>

          <div className="section">
            <div className="section-header">
              <span>Material</span>
            </div>
            <select
              className="mat-select"
              value={params.materialId}
              onChange={(e) => updateParam('materialId', e.target.value)}
            >
              {MATERIAL_PRESETS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.densityGcm3.toFixed(2)} g/cm³)
                </option>
              ))}
            </select>
            <div className="mat-meta">
              <span>
                <i
                  className="mat-swatch"
                  style={{ background: activeMaterial.colorHex }}
                />
                {activeMaterial.name}
              </span>
              <span>{activeMaterial.densityGcm3.toFixed(2)} g/cm³</span>
            </div>
          </div>
        </aside>

        {/* Central Viewport Area */}
        <main className="viewport-area">
          {errorMsg && (
            <div className="error-banner" role="alert">
              <AlertTriangle size={16} strokeWidth={1.6} />
              <span>{errorMsg}</span>
              <button
                className="error-close"
                onClick={() => setErrorMsg(null)}
                aria-label="Închide eroarea"
              >
                ×
              </button>
            </div>
          )}

          {(viewMode === '2d' || viewMode === 'split') && (
            <section className="viewport-pane">
              <span className="viewport-badge">2D DXF</span>
              <Canvas2D part={activePart} result={result} params={params} />
            </section>
          )}

          {(viewMode === '3d' || viewMode === 'split') && (
            <section className="viewport-pane">
              <span className="viewport-badge">3D STL</span>
              <Viewer3D part={activePart} result={result} params={params} />
            </section>
          )}
        </main>
      </div>

      {/* Bottom Engineering Status Bar */}
      <footer className="statusbar">
        <div className="stat-group">
          <div className="stat-item">
            <span className="stat-k">Gabarit</span>
            <span className="stat-v">
              {activePart.bbox.width.toFixed(1)} × {activePart.bbox.height.toFixed(1)} ×{' '}
              {params.thickness.toFixed(2)} mm
            </span>
          </div>
          <div className="stat-item">
            <span className="stat-k">Pocket-uri</span>
            <span className="stat-v">{s.pocketCount}</span>
          </div>
          <div className="stat-item">
            <span className="stat-k">Greutate</span>
            <span className="stat-v">
              {s.originalWeightG.toFixed(1)} g → {s.finalWeightG.toFixed(1)} g
            </span>
          </div>
          <div className="stat-item">
            <span className="stat-k">Economie</span>
            <span className="stat-saved-val">
              −{s.savedPercent.toFixed(1)}% ({s.savedWeightG.toFixed(1)} g)
            </span>
          </div>
        </div>

        <div>
          {allWarnings.length > 0 && (
            <button
              className="warn-trigger"
              onClick={() => setShowWarnings((v) => !v)}
            >
              <AlertTriangle size={14} strokeWidth={1.6} />
              <span>
                {allWarnings.length} {allWarnings.length === 1 ? 'atenționare' : 'atenționări'}
              </span>
            </button>
          )}
        </div>
      </footer>

      {showWarnings && allWarnings.length > 0 && (
        <div className="warn-popover">
          <div className="section-header">
            <span>Atenționări geometrie</span>
            <button className="error-close" onClick={() => setShowWarnings(false)}>
              ×
            </button>
          </div>
          <ul>
            {allWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {isDragging && (
        <div className="drop-overlay">
          <Upload size={44} />
          <span>Lasă fișierul DXF aici</span>
          <span className="drop-sub">Suportă LINE, ARC, CIRCLE, LWPOLYLINE, POLYLINE, SPLINE</span>
        </div>
      )}
    </div>
  );
}

export default App;
