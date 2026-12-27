import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import type { Loop, ParsedPart, PocketParams, PocketResult } from '../types';
import { ensureCCW, ensureCW } from './math';

/** Write a closed LWPOLYLINE entity in AutoCAD R2000/R2010 DXF format */
function dxfLwPolyline(loop: Loop, layer: string, color: number): string {
  const lines: string[] = [
    '0',
    'LWPOLYLINE',
    '8',
    layer,
    '62',
    String(color),
    '90',
    String(loop.length),
    '70',
    '1', // closed
  ];
  for (const p of loop) {
    lines.push('10', p.x.toFixed(4), '20', p.y.toFixed(4));
  }
  return lines.join('\n');
}

/**
 * Generates an AutoCAD R2010-compatible DXF with cleanly separated layers:
 *  - OUTER (color 7 / white)
 *  - HOLES (color 4 / cyan)
 *  - POCKETS (color 30 / orange — includes pocket islands when present)
 */
export function buildPocketedDXF(part: ParsedPart, result: PocketResult): string {
  const entities: string[] = [];

  for (const region of part.regions) {
    entities.push(dxfLwPolyline(ensureCCW(region.outer), 'OUTER', 7));
    for (const h of region.holes) {
      entities.push(dxfLwPolyline(ensureCW(h), 'HOLES', 4));
    }
  }

  for (const pocket of result.pockets) {
    entities.push(dxfLwPolyline(ensureCCW(pocket.outer), 'POCKETS', 30));
    for (const island of pocket.islands) {
      entities.push(dxfLwPolyline(ensureCW(island), 'POCKETS', 30));
    }
  }

  const header = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1015',
    '9',
    '$INSUNITS',
    '70',
    '4', // millimeters
    '9',
    '$EXTMIN',
    '10',
    part.bbox.minX.toFixed(4),
    '20',
    part.bbox.minY.toFixed(4),
    '30',
    '0.0',
    '9',
    '$EXTMAX',
    '10',
    part.bbox.maxX.toFixed(4),
    '20',
    part.bbox.maxY.toFixed(4),
    '30',
    '0.0',
    '0',
    'ENDSEC',
  ].join('\n');

  const tables = [
    '0',
    'SECTION',
    '2',
    'TABLES',
    '0',
    'TABLE',
    '2',
    'LAYER',
    '70',
    '3',
    // OUTER
    '0',
    'LAYER',
    '2',
    'OUTER',
    '70',
    '0',
    '62',
    '7',
    '6',
    'CONTINUOUS',
    // HOLES
    '0',
    'LAYER',
    '2',
    'HOLES',
    '70',
    '0',
    '62',
    '4',
    '6',
    'CONTINUOUS',
    // POCKETS
    '0',
    'LAYER',
    '2',
    'POCKETS',
    '70',
    '0',
    '62',
    '30',
    '6',
    'CONTINUOUS',
    '0',
    'ENDTAB',
    '0',
    'ENDSEC',
  ].join('\n');

  const body = ['0', 'SECTION', '2', 'ENTITIES', ...entities, '0', 'ENDSEC', '0', 'EOF'].join(
    '\n'
  );

  return `${header}\n${tables}\n${body}\n`;
}

function cleanShapeLoop(raw: Loop, tol = 0.01): Loop {
  const out: Loop = [];
  for (const p of raw) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > tol) {
      out.push(p);
    }
  }
  while (
    out.length > 2 &&
    Math.hypot(out[out.length - 1].x - out[0].x, out[out.length - 1].y - out[0].y) <= tol
  ) {
    out.pop();
  }
  return out;
}

function loopToShape(outer: Loop, holes: Loop[]): THREE.Shape {
  const ccw = ensureCCW(cleanShapeLoop(outer));
  const shape = new THREE.Shape();
  shape.moveTo(ccw[0].x, ccw[0].y);
  for (let i = 1; i < ccw.length; i++) {
    shape.lineTo(ccw[i].x, ccw[i].y);
  }
  shape.closePath();

  for (const h of holes) {
    const cw = ensureCW(cleanShapeLoop(h));
    if (cw.length < 3) continue;
    const path = new THREE.Path();
    path.moveTo(cw[0].x, cw[0].y);
    for (let i = 1; i < cw.length; i++) {
      path.lineTo(cw[i].x, cw[i].y);
    }
    path.closePath();
    shape.holes.push(path);
  }
  return shape;
}

/**
 * Build a Three.js Group containing the exact 3D pocketed plate mesh(es).
 * Uses result.solidAfter (exact Clipper boolean ExPolygons), so islands/bosses
 * inside Full Pockets and all multi-region topologies extrude accurately.
 */
export function buildPocketed3DGroup(
  part: ParsedPart,
  result: PocketResult,
  params: PocketParams,
  material: THREE.Material
): THREE.Group {
  const group = new THREE.Group();
  const thickness = Math.max(0.2, params.thickness);
  const isThrough = params.mode === 'through' || params.pocketDepth >= thickness - 0.05;
  const pocketDepth = isThrough
    ? thickness
    : Math.max(0.1, Math.min(params.pocketDepth, thickness - 0.1));
  const floorThickness = isThrough ? 0 : thickness - pocketDepth;

  if (!isThrough) {
    // Solid floor skin with original holes only
    for (const region of part.regions) {
      const floorShape = loopToShape(region.outer, region.holes);
      const floorGeo = new THREE.ExtrudeGeometry(floorShape, {
        depth: floorThickness,
        bevelEnabled: false,
        curveSegments: 1,
      });
      const floorMesh = new THREE.Mesh(floorGeo, material);
      floorMesh.castShadow = true;
      floorMesh.receiveShadow = true;
      group.add(floorMesh);
    }
  }

  // Upper layer (or full plate if through): exact solid after subtracting pockets
  const zOffset = isThrough ? 0 : floorThickness;
  const extrudeDepth = isThrough ? thickness : pocketDepth;
  for (const reg of result.solidAfter) {
    const topShape = loopToShape(reg.outer, reg.holes);
    const topGeo = new THREE.ExtrudeGeometry(topShape, {
      depth: extrudeDepth,
      bevelEnabled: false,
      curveSegments: 1,
    });
    const topMesh = new THREE.Mesh(topGeo, material);
    topMesh.position.z = zOffset;
    topMesh.castShadow = true;
    topMesh.receiveShadow = true;
    group.add(topMesh);
  }

  // Center XY around origin (bottom face at Z=0)
  const cx = (part.bbox.minX + part.bbox.maxX) * 0.5;
  const cy = (part.bbox.minY + part.bbox.maxY) * 0.5;
  group.position.set(-cx, -cy, 0);

  return group;
}

/** Export the pocketed part as a binary STL ArrayBuffer (Z-up, units in mm) */
export function buildPocketedSTL(
  part: ParsedPart,
  result: PocketResult,
  params: PocketParams
): ArrayBuffer {
  const mat = new THREE.MeshStandardMaterial();
  const group = buildPocketed3DGroup(part, result, params, mat);
  group.updateMatrixWorld(true);
  const exporter = new STLExporter();
  const view = exporter.parse(group, { binary: true }) as DataView;

  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
    }
  });
  mat.dispose();

  const out = new Uint8Array(view.byteLength);
  out.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return out.buffer;
}

/** Export a clean 1:1 millimeter SVG (great for laser prep & engineering portfolio docs) */
export function buildPocketedSVG(part: ParsedPart, result: PocketResult): string {
  const { minX, maxY, width, height } = part.bbox;
  const pad = 4;
  const toPath = (loop: Loop) =>
    loop
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${(p.x - minX).toFixed(3)},${(maxY - p.y).toFixed(3)}`)
      .join(' ') + ' Z';

  const outerD = part.regions.map((r) => toPath(r.outer)).join(' ');
  const holesD = part.regions
    .flatMap((r) => r.holes.map((h) => toPath(h)))
    .join(' ');
  const pocketsD = result.pockets
    .flatMap((pk) => [toPath(pk.outer), ...pk.islands.map((isl) => toPath(isl))])
    .join(' ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${(width + pad * 2).toFixed(2)}mm" height="${(height + pad * 2).toFixed(2)}mm" viewBox="${-pad} ${-pad} ${(width + pad * 2).toFixed(3)} ${(height + pad * 2).toFixed(3)}">
  <g fill="none" stroke-width="0.25" fill-rule="evenodd">
    <path id="OUTER" d="${outerD}" stroke="#140b0c" />
    ${holesD ? `<path id="HOLES" d="${holesD}" stroke="#5a2c2e" />` : ''}
    ${pocketsD ? `<path id="POCKETS" d="${pocketsD}" stroke="#c2410c" />` : ''}
  </g>
</svg>
`;
}

export function downloadBlob(content: BlobPart, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
