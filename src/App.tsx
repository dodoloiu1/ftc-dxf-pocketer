import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronRight,
  Columns2,
  CopyCheck,
  Download,
  FileCode2,
  Link2,
  Moon,
  Plus,
  Redo2,
  RefreshCcw,
  RotateCcw,
  Square,
  Sun,
  Undo2,
  Unlink2,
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
type ThemeMode = 'dark' | 'light';

interface RawDxfData {
  text: string;
  name: string;
}

interface WorkspaceTab {
  id: string;
  label: string;
  sampleId: string | null; // null when custom DXF
  rawDxf: RawDxfData | null;
  params: PocketParams;
}

interface WorkspaceSnapshot {
  tabs: WorkspaceTab[];
  activeTabId: string;
}

interface PersistedState {
  tabs: WorkspaceTab[];
  activeTabId: string;
  syncAll: boolean;
  theme: ThemeMode;
  viewMode: ViewMode;
  showAdvanced: boolean;
  sidebarWidth: number;
  splitRatio: number;
}

const STORAGE_KEY = 'ilc-pocketer-state-v2';
const LEGACY_STORAGE_KEY = 'ftc-pocketer-state-v1';
const MAX_HISTORY = 60;
const COALESCE_MS = 450;
const DEFAULT_SIDEBAR_WIDTH = 272;
const DEFAULT_SPLIT_RATIO = 0.5;
const MIN_SIDEBAR_WIDTH = 210;
const MAX_SIDEBAR_WIDTH = 520;
const MIN_SPLIT_RATIO = 0.2;
const MAX_SPLIT_RATIO = 0.8;

const PATTERNS: Array<{ id: PatternType; label: string; desc: string }> = [
  { id: 'truss', label: 'Adaptive Truss', desc: 'Delaunay' },
  { id: 'isogrid', label: 'Isogrid', desc: 'Triunghi' },
  { id: 'hex', label: 'Hex Grid', desc: 'Fagure' },
  { id: 'rect', label: 'Rect Grid', desc: 'CNC' },
  { id: 'offset', label: 'Full Pocket', desc: 'Offset' },
];

const THICKNESS_PRESETS = [
  { label: '2 mm', val: 2.0 },
  { label: '1/8"', val: 3.175 },
  { label: '3/16"', val: 4.762 },
  { label: '1/4"', val: 6.35 },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function makeTabId(): string {
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeSampleTab(sampleId: string, params: PocketParams = DEFAULT_PARAMS): WorkspaceTab {
  const sp = SAMPLE_PARTS.find((s) => s.id === sampleId) ?? SAMPLE_PARTS[0];
  return {
    id: makeTabId(),
    label: sp.label,
    sampleId: sp.id,
    rawDxf: null,
    params: { ...params },
  };
}

function cloneSnapshot(s: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    activeTabId: s.activeTabId,
    tabs: s.tabs.map((t) => ({
      ...t,
      params: { ...t.params },
    })),
  };
}

function loadPersistedState(): {
  snapshot: WorkspaceSnapshot;
  syncAll: boolean;
  theme: ThemeMode;
  viewMode: ViewMode;
  showAdvanced: boolean;
  sidebarWidth: number;
  splitRatio: number;
} {
  const defaultTab = makeSampleTab('topplate');
  const fallback = {
    snapshot: { tabs: [defaultTab], activeTabId: defaultTab.id },
    syncAll: false,
    theme: 'dark' as ThemeMode,
    viewMode: 'split' as ViewMode,
    showAdvanced: false,
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    splitRatio: DEFAULT_SPLIT_RATIO,
  };

  try {
    const rawV2 = window.localStorage.getItem(STORAGE_KEY);
    if (rawV2) {
      const data = JSON.parse(rawV2) as Partial<PersistedState>;
      const validTabs: WorkspaceTab[] = [];
      if (Array.isArray(data.tabs)) {
        for (const t of data.tabs) {
          if (!t || typeof t.id !== 'string') continue;
          const params: PocketParams = { ...DEFAULT_PARAMS, ...(t.params ?? {}) };
          if (t.rawDxf && typeof t.rawDxf.text === 'string' && typeof t.rawDxf.name === 'string') {
            validTabs.push({
              id: t.id,
              label: typeof t.label === 'string' ? t.label : t.rawDxf.name,
              sampleId: null,
              rawDxf: { text: t.rawDxf.text, name: t.rawDxf.name },
              params,
            });
          } else {
            const sp =
              SAMPLE_PARTS.find((s) => s.id === t.sampleId) ?? SAMPLE_PARTS[0];
            validTabs.push({
              id: t.id,
              label: typeof t.label === 'string' ? t.label : sp.label,
              sampleId: sp.id,
              rawDxf: null,
              params,
            });
          }
        }
      }

      if (validTabs.length === 0) {
        validTabs.push(defaultTab);
      }

      const activeTabId = validTabs.some((t) => t.id === data.activeTabId)
        ? (data.activeTabId as string)
        : validTabs[0].id;

      return {
        snapshot: { tabs: validTabs, activeTabId },
        syncAll: Boolean(data.syncAll),
        theme: data.theme === 'light' ? 'light' : 'dark',
        viewMode:
          data.viewMode === '2d' || data.viewMode === '3d' || data.viewMode === 'split'
            ? data.viewMode
            : 'split',
        showAdvanced: Boolean(data.showAdvanced),
        sidebarWidth:
          typeof data.sidebarWidth === 'number' && Number.isFinite(data.sidebarWidth)
            ? clamp(data.sidebarWidth, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)
            : DEFAULT_SIDEBAR_WIDTH,
        splitRatio:
          typeof data.splitRatio === 'number' && Number.isFinite(data.splitRatio)
            ? clamp(data.splitRatio, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
            : DEFAULT_SPLIT_RATIO,
      };
    }

    // Migrate v1 state smoothly if present
    const rawV1 = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (rawV1) {
      const old = JSON.parse(rawV1) as {
        params?: Partial<PocketParams>;
        sampleId?: string;
        rawDxf?: RawDxfData | null;
        viewMode?: ViewMode;
        showAdvanced?: boolean;
        sidebarWidth?: number;
        splitRatio?: number;
      };
      const params: PocketParams = { ...DEFAULT_PARAMS, ...(old.params ?? {}) };
      const tab: WorkspaceTab = old.rawDxf
        ? {
            id: makeTabId(),
            label: old.rawDxf.name.replace(/\.dxf$/i, ''),
            sampleId: null,
            rawDxf: old.rawDxf,
            params,
          }
        : makeSampleTab(old.sampleId ?? 'topplate', params);
      return {
        snapshot: { tabs: [tab], activeTabId: tab.id },
        syncAll: false,
        theme: 'dark',
        viewMode:
          old.viewMode === '2d' || old.viewMode === '3d' || old.viewMode === 'split'
            ? old.viewMode
            : 'split',
        showAdvanced: Boolean(old.showAdvanced),
        sidebarWidth:
          typeof old.sidebarWidth === 'number'
            ? clamp(old.sidebarWidth, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)
            : DEFAULT_SIDEBAR_WIDTH,
        splitRatio:
          typeof old.splitRatio === 'number'
            ? clamp(old.splitRatio, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
            : DEFAULT_SPLIT_RATIO,
      };
    }
  } catch {
    return fallback;
  }

  return fallback;
}

function buildPartForTab(tab: WorkspaceTab): { part: ParsedPart; error: string | null } {
  if (tab.rawDxf) {
    try {
      const part = parseDxfString(
        tab.rawDxf.text,
        tab.rawDxf.name,
        tab.params.unitOverride
      );
      return { part, error: null };
    } catch (err) {
      const sp = SAMPLE_PARTS[0];
      return {
        part: sp.build(),
        error: err instanceof Error ? err.message : 'Eroare la citirea DXF.',
      };
    }
  }
  const sp = SAMPLE_PARTS.find((s) => s.id === tab.sampleId) ?? SAMPLE_PARTS[0];
  return { part: sp.build(), error: null };
}

interface ParamSliderProps {
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (v: number, coalesce?: boolean) => void;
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
          onDoubleClick={() => onChange(defaultValue, false)}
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
              if (Number.isFinite(v)) onChange(v, true);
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
        onChange={(e) => onChange(parseFloat(e.target.value), true)}
        onDoubleClick={() => onChange(defaultValue, false)}
        title={`Dublu-click pentru reset la ${defaultValue} ${unit}`}
      />
    </div>
  );
};

export function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialRef = useRef<ReturnType<typeof loadPersistedState> | null>(null);
  if (initialRef.current === null) {
    initialRef.current = loadPersistedState();
  }
  const initial = initialRef.current;

  const [tabs, setTabs] = useState<WorkspaceTab[]>(initial.snapshot.tabs);
  const [activeTabId, setActiveTabId] = useState<string>(initial.snapshot.activeTabId);
  const [syncAll, setSyncAll] = useState<boolean>(initial.syncAll);
  const [theme, setTheme] = useState<ThemeMode>(initial.theme);
  const [viewMode, setViewMode] = useState<ViewMode>(initial.viewMode);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(initial.showAdvanced);
  const [sidebarWidth, setSidebarWidth] = useState<number>(initial.sidebarWidth);
  const [splitRatio, setSplitRatio] = useState<number>(initial.splitRatio);
  const [activeSplitter, setActiveSplitter] = useState<'sidebar' | 'split' | null>(null);
  const [resetSignal, setResetSignal] = useState<number>(0);
  const viewportAreaRef = useRef<HTMLElement>(null);

  const [warningsDismissed, setWarningsDismissed] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // Sync theme attribute on document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Undo / Redo history across tabs & parameters
  const currentSnapRef = useRef<WorkspaceSnapshot>(initial.snapshot);
  const pastRef = useRef<WorkspaceSnapshot[]>([]);
  const futureRef = useRef<WorkspaceSnapshot[]>([]);
  const lastCoalesceRef = useRef<{ key: string | null; at: number }>({ key: null, at: 0 });
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  useEffect(() => {
    currentSnapRef.current = { tabs, activeTabId };
  }, [tabs, activeTabId]);

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: pastRef.current.length > 0,
      canRedo: futureRef.current.length > 0,
    });
  }, []);

  const commitSnapshot = useCallback(
    (next: WorkspaceSnapshot, coalesceKey?: string) => {
      const now = Date.now();
      const canCoalesce =
        Boolean(coalesceKey) &&
        lastCoalesceRef.current.key === coalesceKey &&
        now - lastCoalesceRef.current.at < COALESCE_MS;

      if (!canCoalesce) {
        pastRef.current.push(cloneSnapshot(currentSnapRef.current));
        if (pastRef.current.length > MAX_HISTORY) pastRef.current.shift();
      }
      futureRef.current = [];
      lastCoalesceRef.current = { key: coalesceKey ?? null, at: now };
      currentSnapRef.current = next;
      setTabs(next.tabs);
      setActiveTabId(next.activeTabId);
      syncHistoryMeta();
    },
    [syncHistoryMeta]
  );

  const handleUndo = useCallback(() => {
    const prev = pastRef.current.pop();
    if (!prev) return;
    futureRef.current.push(cloneSnapshot(currentSnapRef.current));
    lastCoalesceRef.current = { key: null, at: 0 };
    currentSnapRef.current = prev;
    setTabs(prev.tabs);
    setActiveTabId(prev.activeTabId);
    setErrorMsg(null);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  const handleRedo = useCallback(() => {
    const next = futureRef.current.pop();
    if (!next) return;
    pastRef.current.push(cloneSnapshot(currentSnapRef.current));
    lastCoalesceRef.current = { key: null, at: 0 };
    currentSnapRef.current = next;
    setTabs(next.tabs);
    setActiveTabId(next.activeTabId);
    setErrorMsg(null);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'TEXTAREA' ||
          (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text'))
      ) {
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((k === 'z' && e.shiftKey) || k === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  // Persist everything to localStorage (debounced 200ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const payload: PersistedState = {
        tabs,
        activeTabId,
        syncAll,
        theme,
        viewMode,
        showAdvanced,
        sidebarWidth,
        splitRatio,
      };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Fallback when raw DXFs exceed browser quota: persist settings & sample tabs
        try {
          const compactTabs = tabs.map((t) =>
            t.rawDxf ? makeSampleTab('topplate', t.params) : t
          );
          window.localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
              ...payload,
              tabs: compactTabs,
              activeTabId: compactTabs[0]?.id ?? activeTabId,
            })
          );
        } catch {
          // ignore
        }
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [tabs, activeTabId, syncAll, theme, viewMode, showAdvanced, sidebarWidth, splitRatio]);

  // Active tab & computed geometry
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );
  const params = activeTab.params;

  const parsedCacheRef = useRef<Map<string, { key: string; out: { part: ParsedPart; error: string | null } }>>(
    new Map()
  );
  const activeParsed = useMemo(() => {
    const cacheKey = `${activeTab.id}|${activeTab.sampleId ?? ''}|${activeTab.rawDxf?.name ?? ''}|${activeTab.rawDxf?.text.length ?? 0}|${activeTab.params.unitOverride}`;
    const hit = parsedCacheRef.current.get(activeTab.id);
    if (hit && hit.key === cacheKey) return hit.out;
    const out = buildPartForTab(activeTab);
    parsedCacheRef.current.set(activeTab.id, { key: cacheKey, out });
    return out;
  }, [activeTab]);

  const activePart = activeParsed.part;
  const result = useMemo(() => computePockets(activePart, params), [activePart, params]);

  const allWarnings = useMemo(() => {
    const list = [...activePart.warnings, ...result.warnings];
    if (activeParsed.error) list.unshift(activeParsed.error);
    return list;
  }, [activePart.warnings, result.warnings, activeParsed.error]);

  const activeMaterial =
    MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];

  // Compare style params between two tabs so users can visually see which tabs share the same look
  const styleSignature = (p: PocketParams) =>
    `${p.pattern}|${p.mode}|${p.thickness}|${p.pocketDepth}|${p.wallMargin}|${p.holeMargin}|${p.ribWidth}|${p.cellSize}|${p.filletRadius}|${p.angleDeg}|${p.materialId}`;
  const activeStyleSig = useMemo(() => styleSignature(params), [params]);
  const mismatchedCount = useMemo(
    () => tabs.filter((t) => t.id !== activeTab.id && styleSignature(t.params) !== activeStyleSig).length,
    [tabs, activeTab.id, activeStyleSig]
  );

  // Update parameter on active tab OR all tabs when syncAll is enabled
  const updateParam = <K extends keyof PocketParams>(
    key: K,
    val: PocketParams[K],
    coalesce = true
  ) => {
    const curr = currentSnapRef.current;
    const targetTabs = syncAll
      ? curr.tabs.map((t) => ({ ...t, params: { ...t.params, [key]: val } }))
      : curr.tabs.map((t) =>
          t.id === curr.activeTabId
            ? { ...t, params: { ...t.params, [key]: val } }
            : t
        );
    commitSnapshot(
      { tabs: targetTabs, activeTabId: curr.activeTabId },
      coalesce ? `${syncAll ? 'ALL' : curr.activeTabId}:${String(key)}` : undefined
    );
  };

  const handleApplyParamsToAll = () => {
    const curr = currentSnapRef.current;
    const src = curr.tabs.find((t) => t.id === curr.activeTabId);
    if (!src || curr.tabs.length < 2) return;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) => ({ ...t, params: { ...src.params } })),
    });
  };

  const handleResetParams = () => {
    const curr = currentSnapRef.current;
    const nextTabs = syncAll
      ? curr.tabs.map((t) => ({ ...t, params: { ...DEFAULT_PARAMS } }))
      : curr.tabs.map((t) =>
          t.id === curr.activeTabId ? { ...t, params: { ...DEFAULT_PARAMS } } : t
        );
    commitSnapshot({ tabs: nextTabs, activeTabId: curr.activeTabId });
  };

  const handleResetViewport = () => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    setSplitRatio(DEFAULT_SPLIT_RATIO);
    setViewMode('split');
    setResetSignal((n) => n + 1);
  };

  // Multi-file DXF upload (opens each valid DXF in its own tab!)
  const loadDxfFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).filter((f) => /\.dxf$/i.test(f.name));
    if (files.length === 0) {
      setErrorMsg('Selectează unul sau mai multe fișiere .dxf valide.');
      return;
    }

    const curr = currentSnapRef.current;
    const baseParams =
      curr.tabs.find((t) => t.id === curr.activeTabId)?.params ?? DEFAULT_PARAMS;
    const added: WorkspaceTab[] = [];
    const errors: string[] = [];

    for (const file of files) {
      try {
        const text = await file.text();
        parseDxfString(text, file.name, baseParams.unitOverride);
        added.push({
          id: makeTabId(),
          label: file.name.replace(/\.dxf$/i, ''),
          sampleId: null,
          rawDxf: { text, name: file.name },
          params: { ...baseParams },
        });
      } catch (err) {
        errors.push(
          `${file.name}: ${err instanceof Error ? err.message : 'eroare la parsare'}`
        );
      }
    }

    if (added.length > 0) {
      commitSnapshot({
        tabs: [...curr.tabs, ...added],
        activeTabId: added[added.length - 1].id,
      });
    }
    if (errors.length > 0) {
      setErrorMsg(errors.join(' | '));
    } else {
      setErrorMsg(null);
    }
  };

  const handleAddSampleTab = (sampleId: string) => {
    if (!sampleId) return;
    const curr = currentSnapRef.current;
    const baseParams =
      curr.tabs.find((t) => t.id === curr.activeTabId)?.params ?? DEFAULT_PARAMS;
    const newTab = makeSampleTab(sampleId, syncAll ? baseParams : DEFAULT_PARAMS);
    commitSnapshot({
      tabs: [...curr.tabs, newTab],
      activeTabId: newTab.id,
    });
  };

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const curr = currentSnapRef.current;
    if (curr.tabs.length <= 1) {
      // Never leave workspace empty — reset to fresh default sample
      const fresh = makeSampleTab('topplate');
      commitSnapshot({ tabs: [fresh], activeTabId: fresh.id });
      return;
    }
    const idx = curr.tabs.findIndex((t) => t.id === id);
    const nextTabs = curr.tabs.filter((t) => t.id !== id);
    const nextActive =
      curr.activeTabId === id
        ? nextTabs[Math.min(idx, nextTabs.length - 1)].id
        : curr.activeTabId;
    parsedCacheRef.current.delete(id);
    commitSnapshot({ tabs: nextTabs, activeTabId: nextActive });
  };

  // Single & Batch Exports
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

  const handleExportAllDXF = () => {
    tabs.forEach((t, idx) => {
      const { part } = buildPartForTab(t);
      const res = computePockets(part, t.params);
      const dxf = buildPocketedDXF(part, res);
      window.setTimeout(() => {
        downloadBlob(dxf, `${part.name}_pocketed.dxf`, 'application/dxf');
      }, idx * 140);
    });
  };

  const handleExportAllSTL = () => {
    tabs.forEach((t, idx) => {
      try {
        const { part } = buildPartForTab(t);
        const res = computePockets(part, t.params);
        const stl = buildPocketedSTL(part, res, t.params);
        window.setTimeout(() => {
          downloadBlob(stl, `${part.name}_pocketed.stl`, 'model/stl');
        }, idx * 180);
      } catch (err) {
        setErrorMsg(
          `Export STL eșuat (${t.label}): ${err instanceof Error ? err.message : 'eroare'}`
        );
      }
    });
  };

  // Panel splitters
  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setActiveSplitter('sidebar');
    document.body.classList.add('resizing-col');

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(
        clamp(startWidth + (ev.clientX - startX), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH)
      );
    };
    const onUp = () => {
      setActiveSplitter(null);
      document.body.classList.remove('resizing-col');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startSplitResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const area = viewportAreaRef.current;
    if (!area) return;
    setActiveSplitter('split');
    document.body.classList.add('resizing-col');

    const onMove = (ev: PointerEvent) => {
      const rect = area.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSplitRatio(clamp((ev.clientX - rect.left) / rect.width, MIN_SPLIT_RATIO, MAX_SPLIT_RATIO));
    };
    const onUp = () => {
      setActiveSplitter(null);
      document.body.classList.remove('resizing-col');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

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
    if (e.dataTransfer.files?.length) {
      void loadDxfFiles(e.dataTransfer.files);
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
      {/* Hidden Multi-File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".dxf,.DXF"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files?.length) void loadDxfFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Top Toolbar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand">
            <img
              src="./ilc-logo.png"
              alt="ILC Robotix"
              className="brand-logo"
              width={26}
              height={26}
            />
            <span className="brand-title">ILC Robotix</span>
            <span className="brand-sub">STL Pocketer</span>
          </div>

          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} strokeWidth={1.6} />
            <span>Încarcă DXF</span>
          </button>

          <span className="tb-sep" />

          <button
            className="btn btn-icon"
            onClick={handleUndo}
            disabled={!historyMeta.canUndo}
            title="Anulează (Ctrl+Z)"
            aria-label="Anulează"
          >
            <Undo2 size={14} strokeWidth={1.6} />
          </button>
          <button
            className="btn btn-icon"
            onClick={handleRedo}
            disabled={!historyMeta.canRedo}
            title="Refă (Ctrl+Shift+Z)"
            aria-label="Refă"
          >
            <Redo2 size={14} strokeWidth={1.6} />
          </button>
        </div>

        <div className="topbar-center">
          <div className="seg-group" role="tablist" aria-label="Mod vizualizare">
            <button
              className={`seg-btn ${viewMode === '2d' ? 'active' : ''}`}
              onClick={() => setViewMode('2d')}
            >
              <Square size={12} strokeWidth={1.6} /> 2D
            </button>
            <button
              className={`seg-btn ${viewMode === 'split' ? 'active' : ''}`}
              onClick={() => setViewMode('split')}
            >
              <Columns2 size={13} strokeWidth={1.6} /> Split
            </button>
            <button
              className={`seg-btn ${viewMode === '3d' ? 'active' : ''}`}
              onClick={() => setViewMode('3d')}
            >
              <Box size={13} strokeWidth={1.6} /> 3D
            </button>
          </div>

          <button
            className="btn btn-quiet"
            onClick={handleResetViewport}
            title="Resetează panourile (50/50, sidebar) și camerele 2D/3D"
          >
            <RefreshCcw size={13} strokeWidth={1.6} />
            <span>Reset viewport</span>
          </button>
        </div>

        <div className="topbar-right">
          <button
            className="btn btn-icon btn-quiet"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Comută la modul luminos' : 'Comută la modul întunecat'}
            aria-label="Schimbă tema"
          >
            {theme === 'dark' ? (
              <Sun size={15} strokeWidth={1.6} />
            ) : (
              <Moon size={15} strokeWidth={1.6} />
            )}
          </button>

          <span className="tb-sep" />

          <button
            className="btn"
            onClick={handleExportDXF}
            title="Descarcă DXF pentru tab-ul activ (straturi OUTER, HOLES, POCKETS)"
          >
            <FileCode2 size={14} strokeWidth={1.6} />
            <span>Export DXF</span>
          </button>
          <button
            className="btn btn-primary"
            onClick={handleExportSTL}
            title="Descarcă STL binar în mm pentru tab-ul activ"
          >
            <Download size={14} strokeWidth={1.6} />
            <span>Export STL</span>
          </button>
        </div>
      </header>

      {/* Multi-File Document Tab Bar */}
      <div className="tabbar">
        <div className="tabs-scroll" role="tablist" aria-label="Fișiere deschise">
          {tabs.map((tab) => {
            const matched = styleSignature(tab.params) === activeStyleSig;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={tab.id === activeTab.id}
                className={`doc-tab ${tab.id === activeTab.id ? 'active' : ''}`}
                onClick={() => {
                  setActiveTabId(tab.id);
                  setErrorMsg(null);
                }}
                title={
                  tab.rawDxf
                    ? `${tab.rawDxf.name} · ${matched ? 'Aceleași setări' : 'Setări diferite'}`
                    : `Exemplu: ${tab.label} · ${matched ? 'Aceleași setări' : 'Setări diferite'}`
                }
              >
                {tabs.length > 1 && (
                  <span
                    className={`tab-sync-dot ${syncAll ? 'linked' : matched ? 'matched' : ''}`}
                    aria-hidden="true"
                  />
                )}
                <span className="doc-tab-name">{tab.label}</span>
                <span
                  className="doc-tab-close"
                  role="button"
                  aria-label={`Închide ${tab.label}`}
                  onClick={(e) => handleCloseTab(tab.id, e)}
                >
                  ×
                </span>
              </button>
            );
          })}

          <div className="tab-add-wrap">
            <button
              className="tab-add-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Deschide unul sau mai multe DXF-uri în tab-uri noi"
            >
              <Plus size={13} strokeWidth={1.8} />
              <span>DXF</span>
            </button>
            <select
              className="tab-sample-select"
              value=""
              onChange={(e) => {
                handleAddSampleTab(e.target.value);
                e.target.value = '';
              }}
              title="Adaugă un exemplu FTC în tab nou"
            >
              <option value="" disabled>
                + Exemplu
              </option>
              {SAMPLE_PARTS.map((sp) => (
                <option key={sp.id} value={sp.id}>
                  {sp.label} ({sp.subtitle})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="tabbar-actions">
          {tabs.length > 1 && !syncAll && (
            <button
              className="batch-btn"
              onClick={handleApplyParamsToAll}
              title="Copiază setările tab-ului activ pe toate celelalte tab-uri deschise (Ctrl+Z anulează)"
            >
              <CopyCheck size={12} strokeWidth={1.6} />
              <span>Aplică pe toate</span>
            </button>
          )}
          <button
            className={`sync-toggle ${syncAll ? 'active' : ''}`}
            onClick={() => setSyncAll((v) => !v)}
            title={
              syncAll
                ? 'Sincronizare activă: orice schimbare se aplică tuturor tab-urilor'
                : 'Individual: schimbările se aplică doar tab-ului activ'
            }
          >
            {syncAll ? (
              <Link2 size={12} strokeWidth={1.8} />
            ) : (
              <Unlink2 size={12} strokeWidth={1.6} />
            )}
            <span>{syncAll ? `Toate (${tabs.length})` : 'Individual'}</span>
          </button>

          {tabs.length > 1 && (
            <>
              <span className="tb-sep" />
              <button
                className="batch-btn"
                onClick={handleExportAllDXF}
                title={`Descarcă toate cele ${tabs.length} DXF-uri cu pocket-uri`}
              >
                <FileCode2 size={11} strokeWidth={1.6} />
                <span>Toate DXF</span>
              </button>
              <button
                className="batch-btn"
                onClick={handleExportAllSTL}
                title={`Descarcă toate cele ${tabs.length} STL-uri cu pocket-uri`}
              >
                <Download size={11} strokeWidth={1.6} />
                <span>Toate STL</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Main Content */}
      <div className="workspace">
        {/* Left Parameter Inspector */}
        <aside
          className={`sidebar ${syncAll && tabs.length > 1 ? 'sync-active' : ''}`}
          style={{ width: `${sidebarWidth}px` }}
        >
          <div className="inspector-titlebar">
            <span>Parametri</span>
            <button
              className="reset-link"
              onClick={handleResetParams}
              title={
                syncAll
                  ? 'Resetează parametrii pe toate tab-urile'
                  : 'Resetează parametrii pentru tab-ul activ'
              }
            >
              <RotateCcw size={11} strokeWidth={1.6} />
              <span>Reset</span>
            </button>
          </div>

          {tabs.length > 1 && (
            <div className={`scope-box ${syncAll ? 'syncing' : ''}`}>
              <div className="scope-box-label">
                <span>
                  {syncAll
                    ? `Editezi toate (${tabs.length}) simultan`
                    : `Editezi doar: ${activeTab.label}`}
                </span>
              </div>
              <div className="scope-switch" role="group" aria-label="Aplică setările pe">
                <button
                  className={`scope-opt ${!syncAll ? 'active' : ''}`}
                  onClick={() => setSyncAll(false)}
                  title="Modificările se aplică doar piesei active"
                >
                  <Unlink2 size={12} strokeWidth={1.8} />
                  <span>Doar activ</span>
                </button>
                <button
                  className={`scope-opt ${syncAll ? 'active' : ''}`}
                  onClick={() => setSyncAll(true)}
                  title="Orice slider modificat actualizează toate tab-urile simultan"
                >
                  <Link2 size={12} strokeWidth={1.8} />
                  <span>Toate ({tabs.length})</span>
                </button>
              </div>
              {mismatchedCount > 0 && (
                <button
                  className="scope-align-btn"
                  onClick={handleApplyParamsToAll}
                  title="Copiază exact setările curente pe toate celelalte tab-uri pentru un aspect unitar (Ctrl+Z anulează)"
                >
                  <CopyCheck size={12} strokeWidth={1.8} />
                  <span>
                    Aliniază toate ({mismatchedCount}{' '}
                    {mismatchedCount === 1 ? 'diferită' : 'diferite'})
                  </span>
                </button>
              )}
            </div>
          )}

          <div className="section">
            <div className="section-header">
              <span>Model</span>
            </div>
            <div className="pattern-list">
              {PATTERNS.map((pt) => (
                <button
                  key={pt.id}
                  className={`pattern-row ${params.pattern === pt.id ? 'active' : ''}`}
                  onClick={() => updateParam('pattern', pt.id, false)}
                >
                  <span className="pattern-row-name">{pt.label}</span>
                  <span className="pattern-row-hint">{pt.desc}</span>
                </button>
              ))}
            </div>

            <div className="mode-toggle">
              <button
                className={`mode-btn ${params.mode === 'through' ? 'active' : ''}`}
                onClick={() => updateParam('mode', 'through', false)}
              >
                Through
              </button>
              <button
                className={`mode-btn ${params.mode === 'blind' ? 'active' : ''}`}
                onClick={() => updateParam('mode', 'blind', false)}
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
              onChange={(v, c) => updateParam('thickness', Math.max(0.2, v), c)}
            />
            <div className="chip-row">
              {THICKNESS_PRESETS.map((tp) => (
                <button
                  key={tp.label}
                  className={`chip ${Math.abs(params.thickness - tp.val) < 0.02 ? 'active' : ''}`}
                  onClick={() => updateParam('thickness', tp.val, false)}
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
                onChange={(v, c) => updateParam('pocketDepth', Math.max(0.1, v), c)}
              />
            )}

            <ParamSlider
              label="Margine perete"
              value={params.wallMargin}
              defaultValue={DEFAULT_PARAMS.wallMargin}
              min={1}
              max={20}
              step={0.5}
              onChange={(v, c) => updateParam('wallMargin', Math.max(0.5, v), c)}
            />

            <ParamSlider
              label="Margine găuri"
              value={params.holeMargin}
              defaultValue={DEFAULT_PARAMS.holeMargin}
              min={0.5}
              max={18}
              step={0.5}
              onChange={(v, c) => updateParam('holeMargin', Math.max(0, v), c)}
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
                  onChange={(v, c) => updateParam('ribWidth', Math.max(0.8, v), c)}
                />
                <ParamSlider
                  label="Dimensiune celulă"
                  value={params.cellSize}
                  defaultValue={DEFAULT_PARAMS.cellSize}
                  min={12}
                  max={90}
                  step={1}
                  onChange={(v, c) => updateParam('cellSize', Math.max(6, v), c)}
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
              onChange={(v, c) => updateParam('filletRadius', Math.max(0, v), c)}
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
                      onChange={(v, c) => updateParam('angleDeg', v, c)}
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
                              updateParam('offsetX', parseFloat(e.target.value) || 0, true)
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
                              updateParam('offsetY', parseFloat(e.target.value) || 0, true)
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
                  onChange={(v, c) => updateParam('minPocketArea', Math.max(0, v), c)}
                />

                <div className="param-row">
                  <span className="param-label">Unități intrare DXF</span>
                  <select
                    className="mat-select"
                    value={params.unitOverride}
                    onChange={(e) =>
                      updateParam('unitOverride', e.target.value as UnitOverride, false)
                    }
                  >
                    <option value="auto">
                      Auto (detectat:{' '}
                      {activePart.detectedUnit === 'unknown'
                        ? 'nespecificat'
                        : activePart.detectedUnit}
                      )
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
              onChange={(e) => updateParam('materialId', e.target.value, false)}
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

        {/* Sidebar ↔ Viewport Splitter */}
        <div
          className={`splitter ${activeSplitter === 'sidebar' ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionează panoul lateral"
          title="Trage pentru redimensionare · Dublu-click pentru reset"
          onPointerDown={startSidebarResize}
          onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        />

        {/* Central Viewport Area */}
        <main className="viewport-area" ref={viewportAreaRef}>
          {errorMsg && (
            <div className="error-banner" role="alert">
              <AlertTriangle size={15} strokeWidth={1.8} />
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
            <section
              className="viewport-pane"
              style={
                viewMode === 'split'
                  ? { flex: `0 0 ${splitRatio * 100}%` }
                  : undefined
              }
            >
              <Canvas2D
                part={activePart}
                result={result}
                params={params}
                theme={theme}
                resetSignal={resetSignal}
              />
            </section>
          )}

          {viewMode === 'split' && (
            <div
              className={`splitter ${activeSplitter === 'split' ? 'dragging' : ''}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Redimensionează panourile 2D și 3D"
              title="Trage pentru redimensionare · Dublu-click pentru 50/50"
              onPointerDown={startSplitResize}
              onDoubleClick={() => setSplitRatio(DEFAULT_SPLIT_RATIO)}
            />
          )}

          {(viewMode === '3d' || viewMode === 'split') && (
            <section className="viewport-pane">
              <Viewer3D
                part={activePart}
                result={result}
                params={params}
                theme={theme}
                resetSignal={resetSignal}
              />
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

        {allWarnings.length > 0 && (
          <button
            className={`warn-trigger ${!warningsDismissed ? 'open' : ''}`}
            onClick={() => setWarningsDismissed((v) => !v)}
            title="Afișează / ascunde atenționările"
          >
            <AlertTriangle size={12} strokeWidth={1.8} />
            <span>
              {allWarnings.length} {allWarnings.length === 1 ? 'atenționare' : 'atenționări'}
            </span>
          </button>
        )}
      </footer>

      {/* Persistent Red Corner Warning Overlay */}
      {allWarnings.length > 0 && !warningsDismissed && (
        <aside className="warn-corner" role="alert" aria-live="polite">
          <div className="warn-corner-head">
            <span className="warn-corner-title">
              <AlertTriangle size={13} strokeWidth={2} />
              <span>Atenționări ({allWarnings.length})</span>
            </span>
            <button
              className="warn-corner-close"
              onClick={() => setWarningsDismissed(true)}
              aria-label="Închide atenționările"
              title="Închide (poți redeschide din bara de jos)"
            >
              ×
            </button>
          </div>
          <ul className="warn-corner-list">
            {allWarnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </aside>
      )}

      {isDragging && (
        <div className="drop-overlay">
          <Upload size={40} />
          <span>Lasă fișierele DXF aici</span>
          <span className="drop-sub">
            Fiecare fișier se deschide automat într-un tab separat
          </span>
        </div>
      )}
    </div>
  );
}

export default App;
