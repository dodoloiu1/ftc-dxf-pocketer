import type { Loop, ParsedPart, PartRegion } from '../types';
import { circleLoop, computeBBox, ensureCCW, ensureCW, roundedRectLoop } from './math';

export interface SampleDef {
  id: string;
  label: string;
  subtitle: string;
  build: () => ParsedPart;
}

function makePart(name: string, regions: PartRegion[]): ParsedPart {
  return {
    name,
    regions,
    bbox: computeBBox(regions.map((r) => r.outer)),
    detectedUnit: 'mm',
    warnings: [],
    entityCount: regions.reduce((sum, r) => sum + 1 + r.holes.length, 0),
  };
}

/** Realistic FTC elevator / linear slide mounting plate (220 x 96 mm) */
function buildElevatorPlate(): ParsedPart {
  const outer = ensureCCW(roundedRectLoop(0, 0, 220, 96, 10, 10));
  const holes: Loop[] = [
    // Two 14mm flanged bearing bores (common FTC 8mm REX/hex bearing OD = 14 or 16mm)
    ensureCW(circleLoop(32, 48, 8, 40)),
    ensureCW(circleLoop(188, 48, 8, 40)),
    // Center shaft bore
    ensureCW(circleLoop(110, 48, 11, 44)),
  ];

  // goBILDA-style M4 bolt pattern around center bore (radius 16mm, 4x)
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    holes.push(ensureCW(circleLoop(110 + 17 * Math.cos(a), 48 + 17 * Math.sin(a), 2.15, 24)));
  }

  // 8mm grid mounting holes along left & right edges
  for (const x of [14, 50, 170, 206]) {
    for (const y of [14, 82]) {
      holes.push(ensureCW(circleLoop(x, y, 2.15, 24)));
    }
  }
  // Top & bottom mid mount holes
  for (const x of [86, 110, 134]) {
    holes.push(ensureCW(circleLoop(x, 12, 2.15, 24)));
    holes.push(ensureCW(circleLoop(x, 84, 2.15, 24)));
  }

  return makePart('FTC_Elevator_Plate', [{ outer, holes }]);
}

/** L-shaped FTC Drivetrain Corner Gusset (180 x 140 mm) */
function buildDrivetrainGusset(): ParsedPart {
  const pts: Loop = [
    { x: 0, y: 8 },
    { x: 8, y: 0 },
    { x: 172, y: 0 },
    { x: 180, y: 8 },
    { x: 180, y: 54 },
    { x: 172, y: 62 },
    { x: 76, y: 62 },
    { x: 64, y: 74 },
    { x: 64, y: 132 },
    { x: 56, y: 140 },
    { x: 8, y: 140 },
    { x: 0, y: 132 },
  ];
  const outer = ensureCCW(pts);
  const holes: Loop[] = [];

  // Bottom rail 16mm pitch pattern (goBILDA compatible)
  for (let i = 0; i < 6; i++) {
    const x = 16 + i * 32;
    holes.push(ensureCW(circleLoop(x, 14, 2.15, 24)));
    holes.push(ensureCW(circleLoop(x, 48, 2.15, 24)));
  }
  // Vertical leg pattern
  for (const y of [80, 104, 128]) {
    holes.push(ensureCW(circleLoop(16, y, 2.15, 24)));
    holes.push(ensureCW(circleLoop(48, y, 2.15, 24)));
  }
  // Pivot bearing in corner
  holes.push(ensureCW(circleLoop(32, 31, 7, 36)));

  return makePart('FTC_Drivetrain_Gusset', [{ outer, holes }]);
}

/** Tapered FTC Intake / Outtake Pivot Arm (260 x 72 mm) */
function buildIntakeArm(): ParsedPart {
  const pts: Loop = [];
  const rLeft = 36;
  const rRight = 22;
  const cx1 = 36;
  const cy1 = 36;
  const cx2 = 238;
  const cy2 = 36;
  // Left semicircle
  for (let i = 0; i <= 20; i++) {
    const a = Math.PI * 0.5 + (Math.PI * i) / 20;
    pts.push({ x: cx1 + rLeft * Math.cos(a), y: cy1 + rLeft * Math.sin(a) });
  }
  // Right semicircle
  for (let i = 0; i <= 16; i++) {
    const a = -Math.PI * 0.5 + (Math.PI * i) / 16;
    pts.push({ x: cx2 + rRight * Math.cos(a), y: cy2 + rRight * Math.sin(a) });
  }

  const outer = ensureCCW(pts);
  const holes: Loop[] = [
    // Main pivot bearing (16mm OD)
    ensureCW(circleLoop(cx1, cy1, 8, 40)),
    // Tip roller bearing
    ensureCW(circleLoop(cx2, cy2, 7, 36)),
  ];

  // Servo horn / hub pattern around pivot
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    holes.push(ensureCW(circleLoop(cx1 + 18 * Math.cos(a), cy1 + 18 * Math.sin(a), 2.15, 20)));
  }
  // Tip mount holes
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    holes.push(ensureCW(circleLoop(cx2 + 13 * Math.cos(a), cy2 + 13 * Math.sin(a), 2.0, 20)));
  }

  return makePart('FTC_Intake_Arm', [{ outer, holes }]);
}

/** FTC Top Chassis Plate with large center turret bore & bolt pattern (268 x 323 mm) */
function buildTopChassisPlate(): ParsedPart {
  // T-shaped top deck plate
  const outer = ensureCCW([
    { x: 0, y: 0 },
    { x: 268, y: 0 },
    { x: 268, y: 286 },
    { x: 180, y: 286 },
    { x: 180, y: 323 },
    { x: 88, y: 323 },
    { x: 88, y: 286 },
    { x: 0, y: 286 },
  ]);

  const holes: Loop[] = [
    // Large central turret / intake bore (90 mm diameter)
    ensureCW(circleLoop(134, 143, 45, 56)),
  ];

  // 4x corner mount bolts around central bore (67 mm offset)
  for (const dx of [-67, 67]) {
    for (const dy of [-67, 67]) {
      holes.push(ensureCW(circleLoop(134 + dx, 143 + dy, 2.55, 24)));
    }
  }
  // Left & right chassis side rail holes (pairs at bottom and top)
  for (const x of [12, 256]) {
    for (const y of [5.5, 37.5, 248.5, 280.5]) {
      holes.push(ensureCW(circleLoop(x, y, 2.1, 20)));
    }
  }
  // Top deck tab holes
  for (const x of [118, 134, 150]) {
    holes.push(ensureCW(circleLoop(x, 295.4, 2.1, 20)));
  }
  holes.push(ensureCW(circleLoop(94, 316, 2.1, 20)));
  holes.push(ensureCW(circleLoop(174, 316, 2.1, 20)));

  return makePart('FTC_Top_Plate', [{ outer, holes }]);
}

export const SAMPLE_PARTS: SampleDef[] = [
  {
    id: 'topplate',
    label: 'Placă Top Șasiu',
    subtitle: '268 × 323 mm · gaură Ø90 + M4',
    build: buildTopChassisPlate,
  },
  {
    id: 'elevator',
    label: 'Placă Elevator',
    subtitle: '220 × 96 mm · rulmenți + M4',
    build: buildElevatorPlate,
  },
  {
    id: 'gusset',
    label: 'Gusset Șasiu (L)',
    subtitle: '180 × 140 mm · tip goBILDA',
    build: buildDrivetrainGusset,
  },
  {
    id: 'arm',
    label: 'Braț Intake',
    subtitle: '260 × 72 mm · pivot conic',
    build: buildIntakeArm,
  },
];
