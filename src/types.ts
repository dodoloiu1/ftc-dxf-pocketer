export interface Pt {
  x: number;
  y: number;
}

export type Loop = Pt[];

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface PartRegion {
  outer: Loop;
  holes: Loop[];
}

export interface ParsedPart {
  name: string;
  regions: PartRegion[];
  bbox: BBox;
  detectedUnit: 'mm' | 'in' | 'unknown';
  warnings: string[];
  entityCount: number;
}

export type PatternType = 'truss' | 'isogrid' | 'hex' | 'rect' | 'offset';
export type PocketMode = 'through' | 'blind';
export type UnitOverride = 'auto' | 'mm' | 'in';

export interface MaterialPreset {
  id: string;
  name: string;
  densityGcm3: number;
  colorHex: string;
  metalness: number;
  roughness: number;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  {
    id: 'alu6061',
    name: 'Aluminiu 6061',
    densityGcm3: 2.7,
    colorHex: '#b8c4d0',
    metalness: 0.78,
    roughness: 0.32,
  },
  {
    id: 'alu6082',
    name: 'Aluminiu 6082',
    densityGcm3: 2.7,
    colorHex: '#c4cdd6',
    metalness: 0.82,
    roughness: 0.28,
  },
  {
    id: 'polycarb',
    name: 'Policarbonat',
    densityGcm3: 1.2,
    colorHex: '#7cc4e8',
    metalness: 0.05,
    roughness: 0.22,
  },
  {
    id: 'delrin',
    name: 'Delrin / POM',
    densityGcm3: 1.41,
    colorHex: '#e8edf2',
    metalness: 0.04,
    roughness: 0.45,
  },
  {
    id: 'carbon',
    name: 'Carbon Fiber',
    densityGcm3: 1.6,
    colorHex: '#2f353d',
    metalness: 0.35,
    roughness: 0.42,
  },
  {
    id: 'pla',
    name: 'PLA (3D Print)',
    densityGcm3: 1.24,
    colorHex: '#e88b3d',
    metalness: 0.02,
    roughness: 0.55,
  },
  {
    id: 'petg',
    name: 'PETG (3D Print)',
    densityGcm3: 1.27,
    colorHex: '#4f9cf9',
    metalness: 0.02,
    roughness: 0.38,
  },
];

export type ThicknessUnit = 'mm' | 'in';

export interface PocketParams {
  pattern: PatternType;
  mode: PocketMode;
  thickness: number; // always stored internally in mm
  thicknessUnit: ThicknessUnit; // display/input unit for thickness
  pocketDepth: number; // mm (used when mode === 'blind')
  wallMargin: number; // mm from outer boundary
  holeMargin: number; // mm around holes
  ribWidth: number; // mm between pockets
  cellSize: number; // mm grid pitch
  filletRadius: number; // mm internal corner radius
  angleDeg: number; // degrees
  offsetX: number; // mm
  offsetY: number; // mm
  minPocketArea: number; // mm^2
  endmillDia: number; // mm (for CNC fillet validation, 0 = disabled)
  unitOverride: UnitOverride;
  materialId: string;
}

export const DEFAULT_PARAMS: PocketParams = {
  pattern: 'truss',
  mode: 'through',
  thickness: 4.0, // default 4 mm
  thicknessUnit: 'mm',
  pocketDepth: 2.0,
  wallMargin: 6.0,
  holeMargin: 5.5,
  ribWidth: 6.0,
  cellSize: 40.0,
  filletRadius: 3.5,
  angleDeg: 0,
  offsetX: 0,
  offsetY: 0,
  minPocketArea: 35,
  endmillDia: 3.175,
  unitOverride: 'auto',
  materialId: 'alu6082',
};

export interface EngineeringPreset {
  id: string;
  label: string;
  desc: string;
  patch: Partial<PocketParams>;
}

export const ENGINEERING_PRESETS: EngineeringPreset[] = [
  {
    id: 'cnc_std',
    label: 'CNC 1/8"',
    desc: 'Alu 6082 · freză 3.175 mm',
    patch: {
      materialId: 'alu6082',
      thickness: 3.175,
      thicknessUnit: 'in',
      mode: 'through',
      wallMargin: 6.0,
      holeMargin: 5.5,
      ribWidth: 6.0,
      cellSize: 40.0,
      filletRadius: 2.5,
      endmillDia: 3.175,
      minPocketArea: 35,
    },
  },
  {
    id: 'cnc_heavy',
    label: 'Heavy Duty',
    desc: 'Alu 6082 · 5 mm, nervuri 8 mm',
    patch: {
      materialId: 'alu6082',
      thickness: 5.0,
      thicknessUnit: 'mm',
      mode: 'through',
      wallMargin: 7.0,
      holeMargin: 7.0,
      ribWidth: 8.0,
      cellSize: 56.0,
      filletRadius: 4.0,
      endmillDia: 6.0,
      minPocketArea: 120,
    },
  },
  {
    id: 'laser',
    label: 'Laser / WJ',
    desc: 'Tăiere fină · 3 mm, fillet 1.5 mm',
    patch: {
      materialId: 'alu6061',
      thickness: 3.0,
      thicknessUnit: 'mm',
      mode: 'through',
      wallMargin: 4.5,
      holeMargin: 4.0,
      ribWidth: 4.0,
      cellSize: 34.0,
      filletRadius: 1.5,
      endmillDia: 0,
      minPocketArea: 20,
    },
  },
  {
    id: 'print3d',
    label: '3D Print',
    desc: 'PETG · 5 mm, pereți 4 mm',
    patch: {
      materialId: 'petg',
      thickness: 5.0,
      thicknessUnit: 'mm',
      mode: 'through',
      wallMargin: 4.0,
      holeMargin: 3.5,
      ribWidth: 3.5,
      cellSize: 28.0,
      filletRadius: 1.5,
      endmillDia: 0,
      minPocketArea: 18,
    },
  },
];

export interface KeepoutBox {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  shape?: DenseShape;
  points?: Pt[]; // closed polygon in world mm (for circle brush & lasso keepouts)
  hidden?: boolean;
}

export interface ManualRib {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number; // mm
  hidden?: boolean;
}

export type DenseShape = 'rect' | 'circle' | 'lasso';

export interface DenseZone {
  id: string;
  shape: DenseShape;
  points: Pt[]; // closed polygon in world mm (works uniformly for rect, circle, and lasso!)
  densityPct: number; // +10 .. +250 (% denser: thicker ribs & smaller cells)
  hidden?: boolean;
  // Legacy optional fields kept for migrating existing localStorage v2 tabs
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  factor?: number;
}

export interface PocketEdit {
  id: string;
  scale: number; // 0.3 .. 1.3 (1 = original)
  dx: number; // mm
  dy: number; // mm
  affectNeighbors: boolean;
  scalePivot?: Pt; // optional shared pivot for scaling a multi-selection as one object
}

export type CanvasTool = 'pan' | 'select' | 'exclude' | 'keepout' | 'rib' | 'dense';

export interface PocketStats {
  originalAreaMm2: number;
  pocketAreaMm2: number;
  finalTopAreaMm2: number;
  originalVolumeMm3: number;
  finalVolumeMm3: number;
  originalWeightG: number;
  finalWeightG: number;
  savedWeightG: number;
  savedPercent: number;
  pocketCount: number;
  cutLengthMm: number;
}

export interface PocketPolygon {
  id: string; // stable centroid-based key for click-to-exclude
  areaMm2: number;
  outer: Loop; // CCW outer boundary of material to remove
  islands: Loop[]; // CW solid bosses kept inside this pocket
}

export interface PocketResult {
  safeZones: PocketPolygon[]; // Allowed pocket region before pattern clipping (debug/overlay)
  pockets: PocketPolygon[]; // Active final rounded & filtered pocket regions
  excludedPockets: PocketPolygon[]; // Pockets manually disabled by user (solid material kept)
  solidAfter: PartRegion[]; // Exact remaining top-face solid (outer CCW, holes CW)
  stats: PocketStats;
  warnings: string[];
}
