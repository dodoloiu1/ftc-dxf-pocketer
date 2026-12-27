import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Box, Maximize2 } from 'lucide-react';
import {
  MATERIAL_PRESETS,
  type Loop,
  type ParsedPart,
  type PartRegion,
  type PocketParams,
  type PocketResult,
} from '../types';
import { buildPocketed3DGroup } from '../geometry/exporters';
import { RichTooltip } from './RichTooltip';

/**
 * Smooth vertex normals on curved vertical extruded side walls (preserving razor-sharp
 * flat top/bottom caps and sharp corner creases > creaseDeg) for studio CAD shading.
 */
function smoothSideWallNormals(geo: THREE.BufferGeometry, creaseDeg = 38): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  if (!pos || !norm) return;
  const cosLimit = Math.cos((creaseDeg * Math.PI) / 180);
  const keyOf = (i: number) =>
    `${Math.round(pos.getX(i) * 100)},${Math.round(pos.getY(i) * 100)},${Math.round(pos.getZ(i) * 100)}`;

  // Group side-wall vertex indices sharing the exact same 3D position
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(norm.getZ(i)) > 0.2) continue; // keep top/bottom caps perfectly flat
    const k = keyOf(i);
    const arr = buckets.get(k);
    if (arr) arr.push(i);
    else buckets.set(k, [i]);
  }

  const origNx = new Float32Array(pos.count);
  const origNy = new Float32Array(pos.count);
  const origNz = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    origNx[i] = norm.getX(i);
    origNy[i] = norm.getY(i);
    origNz[i] = norm.getZ(i);
  }

  for (const idxs of buckets.values()) {
    if (idxs.length < 2) continue;
    for (let a = 0; a < idxs.length; a++) {
      const ia = idxs[a];
      const nax = origNx[ia];
      const nay = origNy[ia];
      const naz = origNz[ia];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let b = 0; b < idxs.length; b++) {
        const ib = idxs[b];
        const dot = nax * origNx[ib] + nay * origNy[ib] + naz * origNz[ib];
        if (dot >= cosLimit) {
          sx += origNx[ib];
          sy += origNy[ib];
          sz += origNz[ib];
        }
      }
      const len = Math.hypot(sx, sy, sz);
      if (len > 1e-6) {
        norm.setXYZ(ia, sx / len, sy / len, sz / len);
      }
    }
  }
  norm.needsUpdate = true;
}

/**
 * Build crisp CAD feature-edge lines directly from exact 2D boundary loops.
 * Eliminates spurious horizontal triangulation/bridge-edge lines produced by
 * THREE.EdgesGeometry on coplanar Earcut-triangulated plates with many holes.
 */
function buildCleanCadEdgeGeometry(
  regions: PartRegion[],
  z0: number,
  z1: number,
  creaseDeg = 26
): THREE.BufferGeometry {
  const verts: number[] = [];
  const cosCrease = Math.cos((creaseDeg * Math.PI) / 180);

  const pushLoop = (loop: Loop) => {
    const n = loop.length;
    if (n < 3) return;
    for (let i = 0; i < n; i++) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      const prev = loop[(i - 1 + n) % n];
      // Bottom rim
      verts.push(a.x, a.y, z0, b.x, b.y, z0);
      // Top rim
      verts.push(a.x, a.y, z1, b.x, b.y, z1);
      // Vertical crease edge only at real sharp corners
      const d1x = a.x - prev.x;
      const d1y = a.y - prev.y;
      const d2x = b.x - a.x;
      const d2y = b.y - a.y;
      const l1 = Math.hypot(d1x, d1y);
      const l2 = Math.hypot(d2x, d2y);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const dot = (d1x * d2x + d1y * d2y) / (l1 * l2);
        if (dot < cosCrease) {
          verts.push(a.x, a.y, z0, a.x, a.y, z1);
        }
      }
    }
  };

  for (const reg of regions) {
    pushLoop(reg.outer);
    for (const h of reg.holes) pushLoop(h);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  return geo;
}

interface Viewer3DProps {
  part: ParsedPart;
  result: PocketResult;
  params: PocketParams;
  theme: 'dark' | 'light';
  resetSignal: number;
}

export const Viewer3D: React.FC<Viewer3DProps> = ({
  part,
  result,
  params,
  theme,
  resetSignal,
}) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const [wireframe, setWireframe] = useState(false);

  const sceneRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    partRoot: THREE.Group;
    grid: THREE.GridHelper;
  } | null>(null);

  // Initialize Three.js once
  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#09090a');

    const camera = new THREE.PerspectiveCamera(
      38,
      Math.max(1, el.clientWidth) / Math.max(1, el.clientHeight),
      0.5,
      5000
    );
    camera.position.set(160, 140, 210);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxDistance = 2000;
    controls.minDistance = 20;

    // Clean neutral studio lighting
    const hemi = new THREE.HemisphereLight('#f4f4f5', '#18181b', 0.95);
    scene.add(hemi);

    const key = new THREE.DirectionalLight('#ffffff', 1.65);
    key.position.set(180, 260, 220);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 10;
    key.shadow.camera.far = 900;
    const d = 220;
    key.shadow.camera.left = -d;
    key.shadow.camera.right = d;
    key.shadow.camera.top = d;
    key.shadow.camera.bottom = -d;
    key.shadow.bias = -0.0005;
    scene.add(key);

    const rim = new THREE.DirectionalLight('#f4f4f5', 0.5);
    rim.position.set(-200, 90, -180);
    scene.add(rim);

    const grid = new THREE.GridHelper(500, 50, '#2a2a2e', '#17171a');
    grid.position.y = -0.15;
    scene.add(grid);

    const partRoot = new THREE.Group();
    // Lay plate flat on XZ build plate (CAD Z-up -> Three.js Y-up)
    partRoot.rotation.x = -Math.PI * 0.5;
    scene.add(partRoot);

    sceneRef.current = { renderer, scene, camera, controls, partRoot, grid };

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 10 && height > 10) {
          camera.aspect = width / height;
          camera.updateProjectionMatrix();
          renderer.setSize(width, height);
        }
      }
    });
    ro.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
  }, []);

  const resetCamera = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const maxDim = Math.max(part.bbox.width, part.bbox.height, 40);
    ctx.camera.position.set(maxDim * 0.72, maxDim * 0.85, maxDim * 1.05);
    ctx.controls.target.set(0, params.thickness * 0.5, 0);
    ctx.controls.update();
  };

  const setTopView = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const maxDim = Math.max(part.bbox.width, part.bbox.height, 40);
    ctx.camera.position.set(0, maxDim * 1.45, 0.01);
    ctx.controls.target.set(0, params.thickness * 0.5, 0);
    ctx.controls.update();
  };

  // Refit camera when a different part loads or global Reset viewport is clicked
  const lastPartRef = useRef<ParsedPart | null>(null);
  useEffect(() => {
    if (lastPartRef.current !== part) {
      lastPartRef.current = part;
      resetCamera();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part]);

  const lastResetRef = useRef(resetSignal);
  useEffect(() => {
    if (resetSignal !== lastResetRef.current) {
      lastResetRef.current = resetSignal;
      resetCamera();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  // Sync background & grid colors with Dark / Light theme
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const isDark = theme === 'dark';
    ctx.scene.background = new THREE.Color(isDark ? '#0b0809' : '#faf8f8');
    ctx.scene.remove(ctx.grid);
    ctx.grid.geometry.dispose();
    const mats = Array.isArray(ctx.grid.material) ? ctx.grid.material : [ctx.grid.material];
    mats.forEach((m) => m.dispose());
    const nextGrid = new THREE.GridHelper(
      500,
      50,
      isDark ? '#423339' : '#cfc3c3',
      isDark ? '#1d1619' : '#ebe4e4'
    );
    nextGrid.position.y = -0.15;
    ctx.scene.add(nextGrid);
    ctx.grid = nextGrid;
  }, [theme]);

  // Rebuild pocketed 3D mesh when part / result / material / wireframe change
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    // Dispose old meshes
    while (ctx.partRoot.children.length > 0) {
      const child = ctx.partRoot.children[0];
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
      ctx.partRoot.remove(child);
    }

    const preset =
      MATERIAL_PRESETS.find((m) => m.id === params.materialId) ?? MATERIAL_PRESETS[0];
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(preset.colorHex),
      metalness: preset.metalness,
      roughness: preset.roughness,
      wireframe,
      transparent: preset.id === 'polycarb',
      opacity: preset.id === 'polycarb' ? 0.78 : 1,
    });

    const plateGroup = buildPocketed3DGroup(part, result, params, mat);

    // Smooth curved vertical fillet & hole normals while keeping flat faces & sharp corners crisp
    if (!wireframe) {
      plateGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          smoothSideWallNormals(obj.geometry, 38);
        }
      });
    }

    // Add crisp CAD feature edge outlines directly from exact 2D boundary loops
    // (avoids spurious Earcut bridge-edge seams drawn by THREE.EdgesGeometry!)
    if (!wireframe) {
      const edgeMat = new THREE.LineBasicMaterial({
        color: preset.id === 'carbon' ? '#64748b' : '#1e293b',
        transparent: true,
        opacity: 0.55,
      });
      const thickness = Math.max(0.2, params.thickness);
      const isThrough = params.mode === 'through' || params.pocketDepth >= thickness - 0.05;
      const pocketDepth = isThrough
        ? thickness
        : Math.max(0.1, Math.min(params.pocketDepth, thickness - 0.1));
      const floorThickness = isThrough ? 0 : thickness - pocketDepth;

      if (!isThrough) {
        const floorEdges = buildCleanCadEdgeGeometry(part.regions, 0, floorThickness, 26);
        plateGroup.add(new THREE.LineSegments(floorEdges, edgeMat));
      }
      const topEdges = buildCleanCadEdgeGeometry(
        result.solidAfter,
        floorThickness,
        isThrough ? thickness : floorThickness + pocketDepth,
        26
      );
      plateGroup.add(new THREE.LineSegments(topEdges, edgeMat));
    }

    ctx.partRoot.add(plateGroup);
  }, [part, result, params, wireframe]);

  return (
    <div className="viewport-inner">
      <div className="vp-header">
        <span className="vp-title">3D STL</span>
        <div className="vp-tools">
          <button
            className={`vp-btn ${wireframe ? 'active' : ''}`}
            onClick={() => setWireframe((v) => !v)}
            title="Comută wireframe"
          >
            <Box size={12} strokeWidth={1.6} />
            <span>Wireframe</span>
          </button>
          <RichTooltip
            title="Vedere de sus (Top)"
            preview="topview"
            body="Aliniază camera 3D perpendicular deasupra plăcii pentru inspecție rapidă a pocket-urilor."
          >
            <button
              className="vp-btn"
              onClick={setTopView}
            >
              <span>Top</span>
            </button>
          </RichTooltip>
          <button className="vp-btn" onClick={resetCamera} title="Resetează camera 3D">
            <Maximize2 size={12} strokeWidth={1.6} />
            <span>Reset 3D</span>
          </button>
        </div>
      </div>

      <div ref={mountRef} className="vp-stage" />

      <div className="vp-footer">
        <span className="legend-item">LMB: Rotire</span>
        <span className="legend-item">RMB: Pan</span>
        <span className="legend-item">Scroll: Zoom</span>
        <span className="cursor-readout">
          {params.thickness.toFixed(2)} mm  {params.mode === 'through' ? 'Through' : `Blind ${params.pocketDepth.toFixed(2)} mm`}
        </span>
      </div>
    </div>
  );
};
