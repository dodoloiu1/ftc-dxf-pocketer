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

export interface PocketParams {
  pattern: PatternType;
  mode: PocketMode;
  thickness: number; // mm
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
  unitOverride: UnitOverride;
  materialId: string;
}

export const DEFAULT_PARAMS: PocketParams = {
  pattern: 'truss',
  mode: 'through',
  thickness: 3.175, // 1/8" FTC standard aluminum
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
  unitOverride: 'auto',
  materialId: 'alu6061',
};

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
}

export interface PocketPolygon {
  outer: Loop; // CCW outer boundary of material to remove
  islands: Loop[]; // CW solid bosses kept inside this pocket
}

export interface PocketResult {
  safeZones: PocketPolygon[]; // Allowed pocket region before pattern clipping (debug/overlay)
  pockets: PocketPolygon[]; // Final rounded & filtered pocket regions
  solidAfter: PartRegion[]; // Exact remaining top-face solid (outer CCW, holes CW)
  stats: PocketStats;
  warnings: string[];
}
