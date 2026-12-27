import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  CopyCheck,
  Download,
  FileCode2,
  FileImage,
  HelpCircle,
  Link2,
  Monitor,
  Moon,
  Play,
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
  DEFAULT_TOPO_CONFIG,
  ENGINEERING_PRESETS,
  MATERIAL_PRESETS,
  type CanvasTool,
  type DenseZone,
  type KeepoutBox,
  type ManualRib,
  type ParsedPart,
  type PatternType,
  type PocketEdit,
  type PocketParams,
  type TopoCombineMode,
  type TopoConfig,
  type TopoInfillPattern,
  type TopoLoadCase,
  type TopoOverlayMode,
  type TopoResultData,
  type UnitOverride,
} from './types';
import type { TopoWorkerRequest, TopoWorkerResponse } from './geometry/topologyWorker';
import { parseDxfString } from './geometry/dxfParser';
import { SAMPLE_PARTS } from './geometry/samples';
import { computePockets } from './geometry/pocketEngine';
import {
  buildPocketedDXF,
  buildPocketedSTL,
  buildPocketedSVG,
  downloadBlob,
} from './geometry/exporters';
import { Canvas2D } from './components/Canvas2D';
import { Viewer3D } from './components/Viewer3D';
import { TutorialOverlay } from './components/TutorialOverlay';
import { HelpPanel } from './components/HelpPanel';
import { LayersPanel } from './components/LayersPanel';
import { RichTooltip } from './components/RichTooltip';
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
  sampleId: string | null;
  rawDxf: RawDxfData | null;
  params: PocketParams;
  keepouts: KeepoutBox[];
  excludedIds: string[];
  ribs: ManualRib[];
  denseZones: DenseZone[];
  pocketEdits: PocketEdit[];
  topoConfig?: TopoConfig;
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
const TOUR_DONE_KEY = 'ilc-pocketer-tour-done-v1';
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
  { id: 'topology', label: 'Topology Opt', desc: 'FEM real' },
];

const TOPO_LOAD_CASES: Array<{ id: TopoLoadCase; label: string; desc: string }> = [
  { id: 'bending', label: 'Încovoiere', desc: 'Braț / consolă: fixează un capăt, apasă pe celălalt' },
  { id: 'tension', label: 'Tracțiune', desc: 'Întindere / compresiune de-a lungul axei lungi' },
  { id: 'shear', label: 'Forfecare', desc: 'Încărcare diagonală / torsiune' },
  { id: 'hub', label: 'Butuc / Hub', desc: 'Fixează șuruburile perimetrale, încarcă gaura centrală' },
];

const THICKNESS_PRESETS_MM = [
  { label: '2 mm', val: 2.0 },
  { label: '3 mm', val: 3.0 },
  { label: '4 mm', val: 4.0 },
  { label: '5 mm', val: 5.0 },
];

const THICKNESS_PRESETS_IN = [
  { label: '1/16"', val: 1.5875 },
  { label: '1/8"', val: 3.175 },
  { label: '3/16"', val: 4.7625 },
  { label: '1/4"', val: 6.35 },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeSampleTab(sampleId: string, params: PocketParams = DEFAULT_PARAMS): WorkspaceTab {
  const sp = SAMPLE_PARTS.find((s) => s.id === sampleId) ?? SAMPLE_PARTS[0];
  return {
    id: makeId('tab'),
    label: sp.label,
    sampleId: sp.id,
    rawDxf: null,
    params: { ...params },
    keepouts: [],
    excludedIds: [],
    ribs: [],
    denseZones: [],
    pocketEdits: [],
  };
}

function cloneSnapshot(s: WorkspaceSnapshot): WorkspaceSnapshot {
  return {
    activeTabId: s.activeTabId,
    tabs: s.tabs.map((t) => ({
      ...t,
      params: { ...t.params },
      keepouts: t.keepouts.map((k) => ({ ...k })),
      excludedIds: [...t.excludedIds],
      ribs: t.ribs.map((r) => ({ ...r })),
      denseZones: t.denseZones.map((d) => ({ ...d })),
      pocketEdits: t.pocketEdits.map((pe) => ({ ...pe })),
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
    if (!rawV2) return fallback;
    const data = JSON.parse(rawV2) as Partial<PersistedState>;
    const validTabs: WorkspaceTab[] = [];
    if (Array.isArray(data.tabs)) {
      for (const t of data.tabs) {
        if (!t || typeof t.id !== 'string') continue;
        const params: PocketParams = { ...DEFAULT_PARAMS, ...(t.params ?? {}) };
        const keepouts = Array.isArray(t.keepouts) ? t.keepouts : [];
        const excludedIds = Array.isArray(t.excludedIds) ? t.excludedIds : [];
        const ribs = Array.isArray(t.ribs) ? t.ribs : [];
        const denseZones = Array.isArray(t.denseZones) ? t.denseZones : [];
        const pocketEdits = Array.isArray(t.pocketEdits) ? t.pocketEdits : [];
        if (t.rawDxf && typeof t.rawDxf.text === 'string' && typeof t.rawDxf.name === 'string') {
          validTabs.push({
            id: t.id,
            label: typeof t.label === 'string' ? t.label : t.rawDxf.name,
            sampleId: null,
            rawDxf: { text: t.rawDxf.text, name: t.rawDxf.name },
            params,
            keepouts,
            excludedIds,
            ribs,
            denseZones,
            pocketEdits,
          });
        } else {
          const sp = SAMPLE_PARTS.find((s) => s.id === t.sampleId) ?? SAMPLE_PARTS[0];
          validTabs.push({
            id: t.id,
            label: typeof t.label === 'string' ? t.label : sp.label,
            sampleId: sp.id,
            rawDxf: null,
            params,
            keepouts,
            excludedIds,
            ribs,
            denseZones,
            pocketEdits,
          });
        }
      }
    }

    if (validTabs.length === 0) validTabs.push(defaultTab);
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
  } catch {
    return fallback;
  }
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
      return {
        part: SAMPLE_PARTS[0].build(),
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

function detectMobileDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const mobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(ua);
  const narrow = window.innerWidth < 860;
  const touchTablet =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    window.innerWidth <= 1024;
  return mobileUA || narrow || touchTablet;
}

export function App() {
  const [isMobile, setIsMobile] = useState<boolean>(() => detectMobileDevice());
  const [linkCopied, setLinkCopied] = useState(false);

  useEffect(() => {
    const onResize = () => setIsMobile(detectMobileDevice());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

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
  const [canvasTool, setCanvasTool] = useState<CanvasTool>('pan');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(initial.showAdvanced);
  const [sidebarWidth, setSidebarWidth] = useState<number>(initial.sidebarWidth);
  const [splitRatio, setSplitRatio] = useState<number>(initial.splitRatio);
  const [activeSplitter, setActiveSplitter] = useState<'sidebar' | 'split' | null>(null);
  const [resetSignal, setResetSignal] = useState<number>(0);
  const viewportAreaRef = useRef<HTMLElement>(null);

  const [tourOpen, setTourOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(TOUR_DONE_KEY) !== '1';
    } catch {
      return false;
    }
  });
  const [helpOpen, setHelpOpen] = useState<boolean>(false);
  const [sidebarTab, setSidebarTab] = useState<'params' | 'layers'>('params');
  const [activeLayerId, setActiveLayerId] = useState<string | null>(null);
  const [topoResults, setTopoResults] = useState<Record<string, TopoResultData>>({});
  const [topoProgress, setTopoProgress] = useState<{
    tabId: string;
    iter: number;
    total: number;
  } | null>(null);
  const [topoError, setTopoError] = useState<string | null>(null);
  const topoWorkerRef = useRef<Worker | null>(null);
  const topoReqIdRef = useRef<number>(0);
  const topoReqTabRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    return () => {
      topoWorkerRef.current?.terminate();
      topoWorkerRef.current = null;
    };
  }, []);

  const [warningsDismissed, setWarningsDismissed] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const closeTour = useCallback(() => {
    setTourOpen(false);
    try {
      window.localStorage.setItem(TOUR_DONE_KEY, '1');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Undo / Redo history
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

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          (target.tagName === 'INPUT' &&
            ((target as HTMLInputElement).type === 'text' ||
              (target as HTMLInputElement).type === 'number')));

      if (e.ctrlKey || e.metaKey) {
        if (e.altKey || (isTextInput && target?.tagName !== 'INPUT')) return;
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) {
          e.preventDefault();
          handleUndo();
        } else if ((k === 'z' && e.shiftKey) || k === 'y') {
          e.preventDefault();
          handleRedo();
        }
        return;
      }

      if (isTextInput || tourOpen) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeLayerId) {
          const curr = currentSnapRef.current;
          const tab = curr.tabs.find((t) => t.id === curr.activeTabId);
          if (tab) {
            if (tab.ribs.some((r) => r.id === activeLayerId)) {
              e.preventDefault();
              setActiveLayerId(null);
              commitSnapshot({
                activeTabId: curr.activeTabId,
                tabs: curr.tabs.map((t) =>
                  t.id === curr.activeTabId
                    ? { ...t, ribs: t.ribs.filter((r) => r.id !== activeLayerId) }
                    : t
                ),
              });
              return;
            }
            if (tab.keepouts.some((ko) => ko.id === activeLayerId)) {
              e.preventDefault();
              setActiveLayerId(null);
              commitSnapshot({
                activeTabId: curr.activeTabId,
                tabs: curr.tabs.map((t) =>
                  t.id === curr.activeTabId
                    ? { ...t, keepouts: t.keepouts.filter((ko) => ko.id !== activeLayerId) }
                    : t
                ),
              });
              return;
            }
            if (tab.denseZones.some((d) => d.id === activeLayerId)) {
              e.preventDefault();
              setActiveLayerId(null);
              commitSnapshot({
                activeTabId: curr.activeTabId,
                tabs: curr.tabs.map((t) =>
                  t.id === curr.activeTabId
                    ? { ...t, denseZones: t.denseZones.filter((d) => d.id !== activeLayerId) }
                    : t
                ),
              });
              return;
            }
          }
        }
        return;
      }
      if (k === 'v') setCanvasTool('pan');
      else if (k === 's') setCanvasTool('select');
      else if (k === 'x') setCanvasTool('exclude');
      else if (k === 'k') setCanvasTool('keepout');
      else if (k === 'r') setCanvasTool('rib');
      else if (k === 'd') setCanvasTool('dense');
      else if (k === 'f') setResetSignal((n) => n + 1);
      else if (k === 'escape') {
        setActiveLayerId(null);
        setCanvasTool('pan');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, tourOpen, activeLayerId, commitSnapshot]);

  // Persist everything to localStorage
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

  const parsedCacheRef = useRef<
    Map<string, { key: string; out: { part: ParsedPart; error: string | null } }>
  >(new Map());

  const activeParsed = useMemo(() => {
    const cacheKey = `${activeTab.id}|${activeTab.sampleId ?? ''}|${activeTab.rawDxf?.name ?? ''}|${activeTab.rawDxf?.text.length ?? 0}|${activeTab.params.unitOverride}`;
    const hit = parsedCacheRef.current.get(activeTab.id);
    if (hit && hit.key === cacheKey) return hit.out;
    const out = buildPartForTab(activeTab);
    parsedCacheRef.current.set(activeTab.id, { key: cacheKey, out });
    return out;
  }, [activeTab]);

  const activePart = activeParsed.part;
  const activeTopoConfig: TopoConfig = useMemo(
    () => ({ ...DEFAULT_TOPO_CONFIG, ...(activeTab.topoConfig ?? {}) }),
    [activeTab.topoConfig]
  );
  const activeTopoResult = topoResults[activeTab.id] ?? null;

  const activeMaterial =
    MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];

  const topoKey = useMemo(
    () =>
      `${activeTab.id}|${activePart.entityCount}|${activePart.bbox.width.toFixed(1)}x${activePart.bbox.height.toFixed(1)}|${params.thickness.toFixed(2)}|${params.wallMargin}|${params.holeMargin}|${params.materialId}|${activeTopoConfig.loadCase}|${activeTopoConfig.volFrac}|${activeTopoConfig.meshRes}|${activeTopoConfig.forceN}|${activeTopoConfig.forceAngleDeg}|${activeTab.keepouts.filter((k) => !k.hidden).length}|${activeTab.ribs.filter((r) => !r.hidden).length}`,
    [
      activeTab.id,
      activeTab.keepouts,
      activeTab.ribs,
      activePart.entityCount,
      activePart.bbox.width,
      activePart.bbox.height,
      params.thickness,
      params.wallMargin,
      params.holeMargin,
      params.materialId,
      activeTopoConfig.loadCase,
      activeTopoConfig.volFrac,
      activeTopoConfig.meshRes,
      activeTopoConfig.forceN,
      activeTopoConfig.forceAngleDeg,
    ]
  );

  const runTopoForActive = useCallback(() => {
    setTopoError(null);
    if (!topoWorkerRef.current) {
      topoWorkerRef.current = new Worker(
        new URL('./geometry/topologyWorker.ts', import.meta.url),
        { type: 'module' }
      );
      topoWorkerRef.current.onmessage = (ev: MessageEvent<TopoWorkerResponse>) => {
        const msg = ev.data;
        const tabId = topoReqTabRef.current.get(msg.id);
        if (!tabId) return;
        if (msg.type === 'progress') {
          setTopoProgress({ tabId, iter: msg.iter, total: msg.total });
        } else if (msg.type === 'done') {
          setTopoResults((prev) => ({ ...prev, [tabId]: msg.data }));
          setTopoProgress((p) => (p?.tabId === tabId ? null : p));
          topoReqTabRef.current.delete(msg.id);
        } else if (msg.type === 'error') {
          setTopoError(msg.message);
          setTopoProgress((p) => (p?.tabId === tabId ? null : p));
          topoReqTabRef.current.delete(msg.id);
        }
      };
    }
    // Cancel previous in-flight request for this same tab by terminating/replacing if busy
    const id = ++topoReqIdRef.current;
    topoReqTabRef.current.set(id, activeTab.id);
    setTopoProgress({ tabId: activeTab.id, iter: 0, total: activeTopoConfig.meshRes >= 54 ? 22 : activeTopoConfig.meshRes >= 44 ? 26 : 28 });
    const req: TopoWorkerRequest = {
      id,
      input: {
        key: topoKey,
        part: activePart,
        params,
        material: activeMaterial,
        config: activeTopoConfig,
        keepouts: activeTab.keepouts,
        ribs: activeTab.ribs,
      },
    };
    topoWorkerRef.current.postMessage(req);
  }, [activeTab.id, activeTab.keepouts, activeTab.ribs, activePart, params, activeMaterial, activeTopoConfig, topoKey]);

  // Auto-run FEM once when user switches a tab to Topology Opt with no result yet
  useEffect(() => {
    if (params.pattern !== 'topology') return;
    if (topoResults[activeTab.id]?.key === topoKey) return;
    if (topoProgress?.tabId === activeTab.id) return;
    if (topoResults[activeTab.id]) return; // don't auto-recompute on every slider tick after initial solve!
    runTopoForActive();
  }, [params.pattern, activeTab.id, topoKey, topoResults, topoProgress, runTopoForActive]);

  const updateTopoConfig = (patch: Partial<TopoConfig>) => {
    const curr = currentSnapRef.current;
    setTabs(
      curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, topoConfig: { ...DEFAULT_TOPO_CONFIG, ...(t.topoConfig ?? {}), ...patch } }
          : t
      )
    );
  };

  const result = useMemo(
    () =>
      computePockets(activePart, params, {
        keepouts: activeTab.keepouts,
        excludedIds: activeTab.excludedIds,
        ribs: activeTab.ribs,
        denseZones: activeTab.denseZones,
        pocketEdits: activeTab.pocketEdits,
        topoVoidLoops: activeTopoResult?.voidLoops,
        topoData: activeTopoResult,
        topoConfig: activeTopoConfig,
      }),
    [
      activePart,
      params,
      activeTab.keepouts,
      activeTab.excludedIds,
      activeTab.ribs,
      activeTab.denseZones,
      activeTab.pocketEdits,
      activeTopoResult,
      activeTopoConfig,
    ]
  );

  const allWarnings = useMemo(() => {
    const list = [...activePart.warnings, ...result.warnings];
    if (activeParsed.error) list.unshift(activeParsed.error);
    if (topoError) list.unshift(`FEM: ${topoError}`);
    return list;
  }, [activePart.warnings, result.warnings, activeParsed.error, topoError]);

  const styleSignature = (p: PocketParams) =>
    `${p.pattern}|${p.mode}|${p.thickness}|${p.pocketDepth}|${p.wallMargin}|${p.holeMargin}|${p.ribWidth}|${p.cellSize}|${p.filletRadius}|${p.angleDeg}|${p.materialId}`;
  const activeStyleSig = useMemo(() => styleSignature(params), [params]);
  const mismatchedCount = useMemo(
    () =>
      tabs.filter((t) => t.id !== activeTab.id && styleSignature(t.params) !== activeStyleSig)
        .length,
    [tabs, activeTab.id, activeStyleSig]
  );

  const updateParam = <K extends keyof PocketParams>(
    key: K,
    val: PocketParams[K],
    coalesce = true
  ) => {
    const curr = currentSnapRef.current;
    const targetTabs = syncAll
      ? curr.tabs.map((t) => ({ ...t, params: { ...t.params, [key]: val } }))
      : curr.tabs.map((t) =>
          t.id === curr.activeTabId ? { ...t, params: { ...t.params, [key]: val } } : t
        );
    commitSnapshot(
      { tabs: targetTabs, activeTabId: curr.activeTabId },
      coalesce ? `${syncAll ? 'ALL' : curr.activeTabId}:${String(key)}` : undefined
    );
  };

  const applyPreset = (patch: Partial<PocketParams>) => {
    const curr = currentSnapRef.current;
    const targetTabs = syncAll
      ? curr.tabs.map((t) => ({ ...t, params: { ...t.params, ...patch } }))
      : curr.tabs.map((t) =>
          t.id === curr.activeTabId ? { ...t, params: { ...t.params, ...patch } } : t
        );
    commitSnapshot({ tabs: targetTabs, activeTabId: curr.activeTabId });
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

  // Manual 2D editing (per-tab keepouts, ribs, dense zones & excluded pockets, undoable!)
  const handleAddKeepout = (box: Omit<KeepoutBox, 'id'>) => {
    const curr = currentSnapRef.current;
    const item: KeepoutBox = { id: makeId('ko'), ...box };
    setActiveLayerId(item.id);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId ? { ...t, keepouts: [...t.keepouts, item] } : t
      ),
    });
  };

  const handleAddRib = (rib: Omit<ManualRib, 'id'>) => {
    const curr = currentSnapRef.current;
    const item: ManualRib = { id: makeId('rib'), ...rib };
    setActiveLayerId(item.id);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId ? { ...t, ribs: [...t.ribs, item] } : t
      ),
    });
  };

  const handleAddDenseZone = (zone: Omit<DenseZone, 'id'>) => {
    const curr = currentSnapRef.current;
    const item: DenseZone = { id: makeId('dz'), ...zone };
    setActiveLayerId(item.id);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId ? { ...t, denseZones: [...t.denseZones, item] } : t
      ),
    });
  };

  const handleRemoveRib = (id: string) => {
    const curr = currentSnapRef.current;
    if (activeLayerId === id) setActiveLayerId(null);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId ? { ...t, ribs: t.ribs.filter((r) => r.id !== id) } : t
      ),
    });
  };

  const handleUpdateRib = (rib: ManualRib, coalesce = false) => {
    const curr = currentSnapRef.current;
    commitSnapshot(
      {
        activeTabId: curr.activeTabId,
        tabs: curr.tabs.map((t) =>
          t.id === curr.activeTabId
            ? { ...t, ribs: t.ribs.map((r) => (r.id === rib.id ? rib : r)) }
            : t
        ),
      },
      coalesce ? `rib:${rib.id}` : undefined
    );
  };

  const handleUpdateDenseZone = (dz: DenseZone, coalesce = false) => {
    const curr = currentSnapRef.current;
    commitSnapshot(
      {
        activeTabId: curr.activeTabId,
        tabs: curr.tabs.map((t) =>
          t.id === curr.activeTabId
            ? { ...t, denseZones: t.denseZones.map((d) => (d.id === dz.id ? dz : d)) }
            : t
        ),
      },
      coalesce ? `dz:${dz.id}` : undefined
    );
  };

  const handleToggleKeepoutHidden = (id: string) => {
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? {
              ...t,
              keepouts: t.keepouts.map((k) =>
                k.id === id ? { ...k, hidden: !k.hidden } : k
              ),
            }
          : t
      ),
    });
  };

  const handleRestoreExcluded = (id: string) => {
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, excludedIds: t.excludedIds.filter((ex) => ex !== id) }
          : t
      ),
    });
  };

  const handleRemoveKeepout = (id: string) => {
    const curr = currentSnapRef.current;
    if (activeLayerId === id) setActiveLayerId(null);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, keepouts: t.keepouts.filter((k) => k.id !== id) }
          : t
      ),
    });
  };

  const handleRemoveDenseZone = (id: string) => {
    const curr = currentSnapRef.current;
    if (activeLayerId === id) setActiveLayerId(null);
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, denseZones: t.denseZones.filter((d) => d.id !== id) }
          : t
      ),
    });
  };

  const handleToggleExcludePocket = (pocketId: string) => {
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) => {
        if (t.id !== curr.activeTabId) return t;
        const exists = t.excludedIds.includes(pocketId);
        return {
          ...t,
          excludedIds: exists
            ? t.excludedIds.filter((id) => id !== pocketId)
            : [...t.excludedIds, pocketId],
        };
      }),
    });
  };

  const handleUpsertPocketEdits = (edits: PocketEdit[], coalesceKey?: string) => {
    const curr = currentSnapRef.current;
    commitSnapshot(
      {
        activeTabId: curr.activeTabId,
        tabs: curr.tabs.map((t) => {
          if (t.id !== curr.activeTabId) return t;
          const map = new Map(t.pocketEdits.map((p) => [p.id, p]));
          for (const ed of edits) map.set(ed.id, ed);
          return { ...t, pocketEdits: Array.from(map.values()) };
        }),
      },
      coalesceKey
    );
  };

  const handleResetPocketEdits = (ids: string[]) => {
    const dropSet = new Set(ids);
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, pocketEdits: t.pocketEdits.filter((p) => !dropSet.has(p.id)) }
          : t
      ),
    });
  };

  const handleExcludePockets = (ids: string[]) => {
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, excludedIds: Array.from(new Set([...t.excludedIds, ...ids])) }
          : t
      ),
    });
  };

  const handleClearManualEdits = () => {
    const curr = currentSnapRef.current;
    commitSnapshot({
      activeTabId: curr.activeTabId,
      tabs: curr.tabs.map((t) =>
        t.id === curr.activeTabId
          ? { ...t, keepouts: [], excludedIds: [], ribs: [], denseZones: [], pocketEdits: [] }
          : t
      ),
    });
  };

  const handleResetViewport = () => {
    setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    setSplitRatio(DEFAULT_SPLIT_RATIO);
    setViewMode('split');
    setCanvasTool('pan');
    setResetSignal((n) => n + 1);
  };

  // Multi-file DXF upload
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
          id: makeId('tab'),
          label: file.name.replace(/\.dxf$/i, ''),
          sampleId: null,
          rawDxf: { text, name: file.name },
          params: { ...baseParams },
          keepouts: [],
          excludedIds: [],
          ribs: [],
          denseZones: [],
          pocketEdits: [],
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
    setErrorMsg(errors.length > 0 ? errors.join(' | ') : null);
  };

  const handleAddSampleTab = (sampleId: string) => {
    if (!sampleId) return;
    const curr = currentSnapRef.current;
    const baseParams =
      curr.tabs.find((t) => t.id === curr.activeTabId)?.params ?? DEFAULT_PARAMS;
    const newTab = makeSampleTab(sampleId, syncAll ? baseParams : DEFAULT_PARAMS);
    commitSnapshot({ tabs: [...curr.tabs, newTab], activeTabId: newTab.id });
  };

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const curr = currentSnapRef.current;
    if (curr.tabs.length <= 1) {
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

  // Exports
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

  const handleExportSVG = () => {
    const svg = buildPocketedSVG(activePart, result);
    downloadBlob(svg, `${activePart.name}_pocketed.svg`, 'image/svg+xml');
  };

  const handleExportAllDXF = () => {
    tabs.forEach((t, idx) => {
      const { part } = buildPartForTab(t);
      const res = computePockets(part, t.params, {
        keepouts: t.keepouts,
        excludedIds: t.excludedIds,
        ribs: t.ribs,
        denseZones: t.denseZones,
        pocketEdits: t.pocketEdits,
      });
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
        const res = computePockets(part, t.params, {
          keepouts: t.keepouts,
          excludedIds: t.excludedIds,
          ribs: t.ribs,
          denseZones: t.denseZones,
          pocketEdits: t.pocketEdits,
        });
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

  // Splitters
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
    if (e.dataTransfer.files?.length) void loadDxfFiles(e.dataTransfer.files);
  };

  const s = result.stats;
  const layerCount =
    activeTab.ribs.length +
    activeTab.denseZones.length +
    activeTab.keepouts.length +
    activeTab.pocketEdits.length +
    activeTab.excludedIds.length;
  const hasManualEdits = layerCount > 0;

  if (isMobile) {
    const copyUrl = async () => {
      try {
        await navigator.clipboard.writeText(window.location.href);
        setLinkCopied(true);
        window.setTimeout(() => setLinkCopied(false), 2000);
      } catch {
        // ignore clipboard failure
      }
    };
    return (
      <div className="mobile-gate" role="alert">
        <div className="mobile-gate-card">
          <div className="mobile-gate-brand">
            <img
              src="./ilc-logo.png"
              alt="ILC Robotix"
              className="mobile-gate-logo"
              width={36}
              height={36}
            />
            <div className="mobile-gate-brand-text">
              <div className="mobile-gate-brand-name">ILC Robotix</div>
              <div className="mobile-gate-brand-sub">STL Pocketer</div>
            </div>
          </div>

          <Monitor size={36} strokeWidth={1.5} className="mobile-gate-icon" />

          <h1 className="mobile-gate-title">
            Aplicația nu funcționează pe telefon sau dispozitive mobile
          </h1>
          <p className="mobile-gate-body">
            Pentru editare DXF precisă, previzualizare 3D și export STL, deschide link-ul pe un laptop sau PC desktop.
          </p>

          <button className="btn btn-primary" onClick={() => void copyUrl()}>
            {linkCopied ? (
              <>
                <Check size={14} strokeWidth={2} />
                <span>Link copiat</span>
              </>
            ) : (
              <>
                <Copy size={14} strokeWidth={1.8} />
                <span>Copiază link-ul</span>
              </>
            )}
          </button>

          <div className="mobile-gate-note">Recomandat: desktop ≥ 860 px</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="app-shell"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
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

          <button
            className="btn"
            data-tour="upload"
            onClick={() => fileInputRef.current?.click()}
          >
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
            title="Resetează panourile (50/50, sidebar) și camerele 2D/3D (F)"
          >
            <RefreshCcw size={13} strokeWidth={1.6} />
            <span>Reset viewport</span>
          </button>
        </div>

        <div className="topbar-right" data-tour="export">
          <button
            className={`btn btn-icon btn-quiet ${helpOpen ? 'active' : ''}`}
            data-tour="help"
            onClick={() => setHelpOpen((v) => !v)}
            title="Deschide panoul de ajutor și documentație"
            aria-label="Ajutor"
          >
            <HelpCircle size={15} strokeWidth={1.6} />
          </button>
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

          <RichTooltip
            title="Export SVG 1:1"
            preview="svg"
            body="Descarcă desenul vector 1:1 în milimetri pentru portofoliu, laser sau verificare grafică."
          >
            <button className="btn" onClick={handleExportSVG}>
              <FileImage size={14} strokeWidth={1.6} />
              <span>Export SVG</span>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Export DXF"
            preview="dxf"
            body="Descarcă fișierul DXF pe layere separate (OUTER, HOLES, POCKETS) gata pentru CNC / laser."
          >
            <button className="btn" onClick={handleExportDXF}>
              <FileCode2 size={14} strokeWidth={1.6} />
              <span>Export DXF</span>
            </button>
          </RichTooltip>
          <RichTooltip
            title="Export STL"
            preview="stl"
            body="Descarcă modelul 3D binar în milimetri (Through sau Blind) pentru printare 3D sau previzualizare."
          >
            <button className="btn btn-primary" onClick={handleExportSTL}>
              <Download size={14} strokeWidth={1.6} />
              <span>Export STL</span>
            </button>
          </RichTooltip>
        </div>
      </header>

      {/* Multi-File Document Tab Bar */}
      <div className="tabbar" data-tour="tabs">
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
                  setActiveLayerId(null);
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
              title="Copiază setările tab-ului activ pe toate celelalte tab-uri"
            >
              <CopyCheck size={12} strokeWidth={1.6} />
              <span>Aplică pe toate</span>
            </button>
          )}
          <RichTooltip
            title="Sincronizare tab-uri"
            preview="sync"
            body="Când e activ (Toate), orice modificare de parametri se aplică simultan pe toate plăcile deschise."
          >
            <button
              className={`sync-toggle ${syncAll ? 'active' : ''}`}
              onClick={() => setSyncAll((v) => !v)}
            >
              {syncAll ? (
                <Link2 size={12} strokeWidth={1.8} />
              ) : (
                <Unlink2 size={12} strokeWidth={1.6} />
              )}
              <span>{syncAll ? `Toate (${tabs.length})` : 'Individual'}</span>
            </button>
          </RichTooltip>

          {tabs.length > 1 && (
            <>
              <span className="tb-sep" />
              <button
                className="batch-btn"
                onClick={handleExportAllDXF}
                title={`Descarcă toate cele ${tabs.length} DXF-uri`}
              >
                <FileCode2 size={11} strokeWidth={1.6} />
                <span>Toate DXF</span>
              </button>
              <button
                className="batch-btn"
                onClick={handleExportAllSTL}
                title={`Descarcă toate cele ${tabs.length} STL-uri`}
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
        <aside
          className={`sidebar ${syncAll && tabs.length > 1 ? 'sync-active' : ''}`}
          style={{ width: `${sidebarWidth}px` }}
          data-tour="inspector"
        >
          <div className="sidebar-tabs" role="tablist" aria-label="Inspector">
            <button
              role="tab"
              aria-selected={sidebarTab === 'params'}
              className={`sidebar-tab ${sidebarTab === 'params' ? 'active' : ''}`}
              onClick={() => setSidebarTab('params')}
            >
              Parametri
            </button>
            <button
              role="tab"
              aria-selected={sidebarTab === 'layers'}
              className={`sidebar-tab ${sidebarTab === 'layers' ? 'active' : ''}`}
              onClick={() => setSidebarTab('layers')}
            >
              <span>Layers</span>
              {layerCount > 0 && <span className="layers-badge">{layerCount}</span>}
            </button>
          </div>

          {sidebarTab === 'layers' ? (
            <LayersPanel
              ribs={activeTab.ribs}
              denseZones={activeTab.denseZones}
              keepouts={activeTab.keepouts}
              pocketEdits={activeTab.pocketEdits}
              excludedIds={activeTab.excludedIds}
              activeLayerId={activeLayerId}
              onSelectLayer={setActiveLayerId}
              onUpdateRib={handleUpdateRib}
              onUpdateDenseZone={handleUpdateDenseZone}
              onToggleKeepoutHidden={handleToggleKeepoutHidden}
              onRemoveRib={handleRemoveRib}
              onRemoveDenseZone={handleRemoveDenseZone}
              onRemoveKeepout={handleRemoveKeepout}
              onUpsertPocketEdits={handleUpsertPocketEdits}
              onResetPocketEdits={handleResetPocketEdits}
              onRestoreExcluded={handleRestoreExcluded}
              onClearAll={() => {
                setActiveLayerId(null);
                handleClearManualEdits();
              }}
            />
          ) : (
            <>
              <div className="inspector-titlebar">
                <span>Setări placă</span>
                <button
                  className="reset-link"
                  onClick={handleResetParams}
                  title="Resetează parametrii"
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
                >
                  <Unlink2 size={12} strokeWidth={1.8} />
                  <span>Doar activ</span>
                </button>
                <button
                  className={`scope-opt ${syncAll ? 'active' : ''}`}
                  onClick={() => setSyncAll(true)}
                >
                  <Link2 size={12} strokeWidth={1.8} />
                  <span>Toate ({tabs.length})</span>
                </button>
              </div>
              {mismatchedCount > 0 && (
                <button
                  className="scope-align-btn"
                  onClick={handleApplyParamsToAll}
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
              <span>Preset rapid</span>
            </div>
            <div className="preset-grid">
              {ENGINEERING_PRESETS.map((pr) => {
                const isActive = (
                  Object.entries(pr.patch) as Array<[keyof PocketParams, PocketParams[keyof PocketParams]]>
                ).every(([k, v]) =>
                  typeof v === 'number' && typeof params[k] === 'number'
                    ? Math.abs((params[k] as number) - v) < 0.03
                    : params[k] === v
                );
                return (
                  <button
                    key={pr.id}
                    className={`preset-btn ${isActive ? 'active' : ''}`}
                    onClick={() => applyPreset(pr.patch)}
                    title={pr.desc}
                  >
                    {pr.label}
                  </button>
                );
              })}
            </div>
          </div>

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

          {params.pattern === 'topology' && (
            <div className="section topo-panel">
              <div className="section-header">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Activity size={12} strokeWidth={1.8} />
                  <span>Analiză topologică (FEM)</span>
                </span>
                {activeTopoResult && activeTopoResult.key !== topoKey && (
                  <span className="topo-stale-tag">Depășit</span>
                )}
              </div>

              <div className="param-row">
                <span className="param-label">Mod generare</span>
                <div className="topo-seg">
                  {([
                    { v: 'combined' as TopoCombineMode, l: 'Combinat' },
                    { v: 'graded' as TopoCombineMode, l: 'Grilă stres' },
                    { v: 'organic' as TopoCombineMode, l: 'Organic' },
                  ]).map((opt) => (
                    <button
                      key={opt.v}
                      className={`topo-seg-btn ${activeTopoConfig.combineMode === opt.v ? 'active' : ''}`}
                      onClick={() => updateTopoConfig({ combineMode: opt.v })}
                      title={
                        opt.v === 'combined'
                          ? 'Decupează zonele cu stres mic și umple structura principală cu pocket-uri adaptate la stres'
                          : opt.v === 'graded'
                            ? 'Pocketing pe toată placa, cu nervuri groase pe drumurile de stres mare'
                            : 'Decupare pură SIMP fără grilă interioară'
                      }
                    >
                      {opt.l}
                    </button>
                  ))}
                </div>
              </div>

              {activeTopoConfig.combineMode !== 'organic' && (
                <div className="param-row">
                  <span className="param-label">Model pocketing</span>
                  <div className="chip-row">
                    {([
                      { v: 'isogrid' as TopoInfillPattern, l: 'Isogrid' },
                      { v: 'truss' as TopoInfillPattern, l: 'Truss' },
                      { v: 'hex' as TopoInfillPattern, l: 'Hex' },
                      { v: 'rect' as TopoInfillPattern, l: 'Rect' },
                    ]).map((opt) => (
                      <button
                        key={opt.v}
                        className={`chip ${activeTopoConfig.infillPattern === opt.v ? 'active' : ''}`}
                        onClick={() => updateTopoConfig({ infillPattern: opt.v })}
                      >
                        {opt.l}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {activeTopoConfig.combineMode === 'combined' && (
                <div className="param-row">
                  <span className="param-label">Zone cu stres mic</span>
                  <div className="mode-toggle">
                    <button
                      className={`mode-btn ${activeTopoConfig.lowStressCutout ? 'active' : ''}`}
                      onClick={() => updateTopoConfig({ lowStressCutout: true })}
                    >
                      Decupat gol
                    </button>
                    <button
                      className={`mode-btn ${!activeTopoConfig.lowStressCutout ? 'active' : ''}`}
                      onClick={() => updateTopoConfig({ lowStressCutout: false })}
                    >
                      Păstrează + grilă
                    </button>
                  </div>
                </div>
              )}

              <div className="preset-grid">
                {TOPO_LOAD_CASES.map((lc) => (
                  <button
                    key={lc.id}
                    className={`preset-btn ${activeTopoConfig.loadCase === lc.id ? 'active' : ''}`}
                    title={lc.desc}
                    onClick={() => updateTopoConfig({ loadCase: lc.id })}
                  >
                    {lc.label}
                  </button>
                ))}
              </div>

              <ParamSlider
                label="Volum solid țintă"
                value={Math.round(activeTopoConfig.volFrac * 100)}
                defaultValue={Math.round(DEFAULT_TOPO_CONFIG.volFrac * 100)}
                min={25}
                max={80}
                step={2}
                unit="%"
                onChange={(v) => updateTopoConfig({ volFrac: Math.max(0.25, Math.min(0.8, v / 100)) })}
              />

              <div className="two-col">
                <div className="param-row">
                  <span className="param-label">Forță</span>
                  <span className="param-input-wrap" style={{ width: '100%' }}>
                    <input
                      className="param-num"
                      style={{ flex: 1 }}
                      type="number"
                      step={50}
                      min={1}
                      value={activeTopoConfig.forceN}
                      onChange={(e) =>
                        updateTopoConfig({ forceN: Math.max(1, parseFloat(e.target.value) || 1) })
                      }
                    />
                    <span className="param-unit">N</span>
                  </span>
                </div>
                <div className="param-row">
                  <span className="param-label">Unghi</span>
                  <span className="param-input-wrap" style={{ width: '100%' }}>
                    <input
                      className="param-num"
                      style={{ flex: 1 }}
                      type="number"
                      step={15}
                      value={activeTopoConfig.forceAngleDeg}
                      onChange={(e) =>
                        updateTopoConfig({ forceAngleDeg: parseFloat(e.target.value) || 0 })
                      }
                    />
                    <span className="param-unit">°</span>
                  </span>
                </div>
              </div>

              <div className="param-row">
                <span className="param-label">Rezoluție mesh</span>
                <div className="topo-seg">
                  {([
                    { v: 34 as const, l: 'Rapid' },
                    { v: 44 as const, l: 'Mediu' },
                    { v: 54 as const, l: 'Fin' },
                  ]).map((opt) => (
                    <button
                      key={opt.v}
                      className={`topo-seg-btn ${activeTopoConfig.meshRes === opt.v ? 'active' : ''}`}
                      onClick={() => updateTopoConfig({ meshRes: opt.v })}
                    >
                      {opt.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="param-row">
                <span className="param-label">Overlay 2D</span>
                <div className="topo-seg">
                  {([
                    { v: 'none' as TopoOverlayMode, l: 'Pockets' },
                    { v: 'density' as TopoOverlayMode, l: 'Densitate' },
                    { v: 'stress' as TopoOverlayMode, l: 'Stres vM' },
                  ]).map((opt) => (
                    <button
                      key={opt.v}
                      className={`topo-seg-btn ${activeTopoConfig.overlay === opt.v ? 'active' : ''}`}
                      onClick={() => updateTopoConfig({ overlay: opt.v })}
                    >
                      {opt.l}
                    </button>
                  ))}
                </div>
              </div>

              <button
                className="btn btn-primary topo-run-btn"
                onClick={runTopoForActive}
                disabled={topoProgress?.tabId === activeTab.id}
              >
                <Play size={12} strokeWidth={2} />
                <span>
                  {topoProgress?.tabId === activeTab.id
                    ? `Calculez FEM… ${topoProgress.iter}/${topoProgress.total}`
                    : activeTopoResult
                      ? 'Recalculează FEM'
                      : 'Rulează analiza FEM'}
                </span>
              </button>

              {topoProgress?.tabId === activeTab.id && (
                <div className="topo-prog-track">
                  <div
                    className="topo-prog-fill"
                    style={{
                      width: `${Math.min(100, Math.round((topoProgress.iter / Math.max(1, topoProgress.total)) * 100))}%`,
                    }}
                  />
                </div>
              )}

              {activeTopoResult && (
                <div className="topo-metrics">
                  <div>
                    <span>Rigiditate</span>
                    <strong>{(activeTopoResult.stiffnessRatio * 100).toFixed(1)}%</strong>
                  </div>
                  <div>
                    <span>Deplasare max</span>
                    <strong>{activeTopoResult.maxDispMm.toFixed(3)} mm</strong>
                  </div>
                  <div>
                    <span>Stres vM max</span>
                    <strong>{activeTopoResult.maxStressMpa.toFixed(1)} MPa</strong>
                  </div>
                  <div>
                    <span>Factor siguranță</span>
                    <strong
                      className={
                        activeTopoResult.safetyFactor >= 2
                          ? 'sf-ok'
                          : activeTopoResult.safetyFactor >= 1.2
                            ? 'sf-warn'
                            : 'sf-bad'
                      }
                    >
                      {activeTopoResult.safetyFactor >= 50
                        ? '>50×'
                        : `${activeTopoResult.safetyFactor.toFixed(2)}×`}
                    </strong>
                  </div>
                  <div className="topo-metrics-foot">
                    <span>
                      {activeTopoResult.nx}×{activeTopoResult.ny} elem · {activeTopoResult.iterations} iter ·{' '}
                      {(activeTopoResult.elapsedMs / 1000).toFixed(1)} s
                    </span>
                    <span className="topo-bc-legend">
                      <i className="bc-fix" /> Fix <i className="bc-load" /> Forță
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="section">
            <div className="section-header">
              <span>Dimensiuni</span>
              <div className="unit-mini-switch" role="group" aria-label="Unitate grosime">
                <button
                  className={`unit-mini-btn ${params.thicknessUnit !== 'in' ? 'active' : ''}`}
                  onClick={() => updateParam('thicknessUnit', 'mm', false)}
                  title="Grosime în milimetri"
                >
                  mm
                </button>
                <button
                  className={`unit-mini-btn ${params.thicknessUnit === 'in' ? 'active' : ''}`}
                  onClick={() => updateParam('thicknessUnit', 'in', false)}
                  title="Grosime în inch"
                >
                  in
                </button>
              </div>
            </div>

            {params.thicknessUnit === 'in' ? (
              <ParamSlider
                label="Grosime placă (STL)"
                value={Number((params.thickness / 25.4).toFixed(4))}
                defaultValue={Number((DEFAULT_PARAMS.thickness / 25.4).toFixed(4))}
                min={0.04}
                max={0.6}
                step={0.005}
                unit="in"
                onChange={(v, c) => updateParam('thickness', Math.max(0.2, v * 25.4), c)}
              />
            ) : (
              <ParamSlider
                label="Grosime placă (STL)"
                value={params.thickness}
                defaultValue={DEFAULT_PARAMS.thickness}
                min={1}
                max={15}
                step={0.1}
                unit="mm"
                onChange={(v, c) => updateParam('thickness', Math.max(0.2, v), c)}
              />
            )}
            <div className="chip-row">
              {(params.thicknessUnit === 'in'
                ? THICKNESS_PRESETS_IN
                : THICKNESS_PRESETS_MM
              ).map((tp) => (
                <button
                  key={tp.label}
                  className={`chip ${Math.abs(params.thickness - tp.val) < 0.03 ? 'active' : ''}`}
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

            {params.pattern !== 'offset' &&
              !(params.pattern === 'topology' && activeTopoConfig.combineMode === 'organic') && (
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
                <ParamSlider
                  label="Diametru freză CNC"
                  value={params.endmillDia}
                  defaultValue={DEFAULT_PARAMS.endmillDia}
                  min={0}
                  max={12}
                  step={0.125}
                  onChange={(v, c) => updateParam('endmillDia', Math.max(0, v), c)}
                />

                {params.pattern !== 'offset' &&
              !(params.pattern === 'topology' && activeTopoConfig.combineMode === 'organic') && (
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
            </>
          )}
        </aside>

        <div
          className={`splitter ${activeSplitter === 'sidebar' ? 'dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Redimensionează panoul lateral"
          title="Trage pentru redimensionare · Dublu-click pentru reset"
          onPointerDown={startSidebarResize}
          onDoubleClick={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
        />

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
                tool={canvasTool}
                onToolChange={setCanvasTool}
                keepouts={activeTab.keepouts}
                ribs={activeTab.ribs}
                denseZones={activeTab.denseZones}
                pocketEdits={activeTab.pocketEdits}
                activeLayerId={activeLayerId}
                onSelectLayer={setActiveLayerId}
                onAddKeepout={handleAddKeepout}
                onAddRib={handleAddRib}
                onAddDenseZone={handleAddDenseZone}
                onUpdateRib={handleUpdateRib}
                onUpdateDenseZone={handleUpdateDenseZone}
                onToggleKeepoutHidden={handleToggleKeepoutHidden}
                onUpsertPocketEdits={handleUpsertPocketEdits}
                onResetPocketEdits={handleResetPocketEdits}
                onExcludePockets={handleExcludePockets}
                onRemoveRib={handleRemoveRib}
                onRemoveKeepout={handleRemoveKeepout}
                onRemoveDenseZone={handleRemoveDenseZone}
                onClearManualEdits={handleClearManualEdits}
                onToggleExcludePocket={handleToggleExcludePocket}
                hasManualEdits={hasManualEdits}
                topoResult={activeTopoResult}
                topoOverlay={activeTopoConfig.overlay}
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

        <HelpPanel
          open={helpOpen}
          onClose={() => setHelpOpen(false)}
          onStartTour={() => {
            setHelpOpen(false);
            setTourOpen(true);
          }}
        />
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
            <span className="stat-k">Tăiere CNC</span>
            <span className="stat-v">{(s.cutLengthMm / 1000).toFixed(2)} m</span>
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

      <TutorialOverlay
        open={tourOpen}
        onClose={closeTour}
        onOpenHelp={() => setHelpOpen(true)}
      />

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
