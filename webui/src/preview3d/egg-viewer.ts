/**
 * Lazy-loaded Three.js 3D Viewport:
 * - Step 1 (Projection): Direct drag-to-rotate the egg/ball itself (not inverted camera orbit).
 * - Step 2 (Virtual Eggbot Simulator): Full 3D Eggbot rig (headstock chuck, tailstock,
 *   rotating egg, swinging pen arm, radial pen-head servo) with physical pen-tip
 *   intersection ink stamping.
 */

import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import {
  surfacePoint3D,
  type ObjectDimensions,
} from '../geometry/egg-surface.js';
import {
  createMachineGeometryPreset,
  type MachineGeometry,
} from '../profiles/machine-settings.js';
import type { ProjectedStroke } from '../processing/pipeline.js';
import {
  computeTipContact,
  type InkSegment,
} from '../simulator/virtual-eggbot.js';
import {
  TEX_W,
  TEX_H,
  lonLatToTex,
  mmToTexPx,
  isSeamJump,
} from '../simulator/ink-renderer.js';

export interface EggViewer3D {
  setDimensions: (dims: ObjectDimensions, geo?: MachineGeometry) => void;
  renderProjection: (strokes: readonly ProjectedStroke[]) => void;
  renderSimulation: (
    segments: readonly InkSegment[],
    penLonDeg: number,
    penLatDeg: number,
    penDown: boolean,
    penColor?: string,
    penTipWidthMm?: number,
  ) => void;
  captureSnapshotDataUrl: () => string;
  captureTextureDataUrl: () => string;
  resize: () => void;
  dispose: () => void;
}

const DEG_TO_RAD = Math.PI / 180;

function buildEggGeometry(dims: ObjectDimensions): THREE.BufferGeometry {
  const segLon = 72;
  const segLat = 48;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segLat; iy++) {
    const v = iy / segLat;
    const latDeg = 90 - v * 180;
    for (let ix = 0; ix <= segLon; ix++) {
      const u = ix / segLon;
      const lonDeg = -180 + u * 360;
      const p = surfacePoint3D(dims, lonDeg, latDeg);
      positions.push(p.x, p.y, p.z);
      uvs.push(u, 1 - v);
    }
  }

  for (let iy = 0; iy < segLat; iy++) {
    for (let ix = 0; ix < segLon; ix++) {
      const a = iy * (segLon + 1) + ix;
      const b = a + segLon + 1;
      // Outward-facing CCW winding: (a -> b) x (a -> a+1) points along +r
      indices.push(a, b, a + 1);
      indices.push(b, b + 1, a + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export function createEggViewer3D(container: HTMLElement): EggViewer3D {
  const scene = new THREE.Scene();

  const width = Math.max(200, container.clientWidth);
  const height = Math.max(200, container.clientHeight);
  const camera = new THREE.PerspectiveCamera(36, width / height, 0.5, 1000);
  let camDistance = 125;
  camera.position.set(0, 26, camDistance);
  camera.lookAt(0, 0, 0);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
  renderer.domElement.style.touchAction = 'none';
  renderer.domElement.style.cursor = 'grab';
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  // Lighting
  scene.add(new THREE.AmbientLight(0xffffff, 0.74));
  const keyLight = new THREE.DirectionalLight(0xffffff, 0.95);
  keyLight.position.set(60, 90, 90);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.35);
  rimLight.position.set(-70, -30, -60);
  scene.add(rimLight);

  // Root inspection pivot (drag rotates the entire assembly cleanly as a turntable)
  const stageGroup = new THREE.Group();
  stageGroup.rotation.order = 'YXZ';
  scene.add(stageGroup);

  // Canvas texture for crisp projection & physical nib ink rendering
  const canvas = document.createElement('canvas');
  canvas.width = TEX_W;
  canvas.height = TEX_H;
  const ctx = canvas.getContext('2d')!;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;

  let currentGeo: MachineGeometry = createMachineGeometryPreset('herbert-b1');

  let currentDims: ObjectDimensions = {
    preset: 'chicken',
    heightMm: 57,
    equatorDiameterMm: 43,
    asymmetry: 0.15,
    minLatDeg: -55,
    maxLatDeg: 55,
  };

  // Egg mesh (local Y = pole-to-pole, local +X = lon 0)
  const eggMat = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.55,
    metalness: 0.04,
  });
  const eggMesh = new THREE.Mesh(buildEggGeometry(currentDims), eggMat);

  // Spindle group holds egg horizontally in simulator mode (rotates around X)
  const spindleGroup = new THREE.Group();
  // Rotate egg so surfacePoint3D(lon, lat) maps to (+(H/2)*sin(lat), +r*cos(lon), +r*sin(lon)):
  // Rx(180°) * Rz(-90°) puts pointed end (+Y) at +X and lon=0 at +Y (directly under pen nib).
  eggMesh.quaternion.multiplyQuaternions(
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2),
  );
  const eggHolder = new THREE.Group();
  eggHolder.add(eggMesh);
  spindleGroup.add(eggHolder);
  stageGroup.add(spindleGroup);

  // ── Virtual Eggbot Mechanical Rig ────────────────────────────────────────
  const rigGroup = new THREE.Group();
  rigGroup.visible = false;
  stageGroup.add(rigGroup);

  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.45,
    metalness: 0.65,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.6,
    metalness: 0.3,
  });
  const chuckMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.4,
    metalness: 0.5,
  });

  // Base C-frame chassis (matches STLs/herbert_b1/images/EggBot_02.jpg)
  const basePlate = new THREE.Mesh(new THREE.BoxGeometry(110, 8, 22), accentMat);
  basePlate.position.set(0, -14, -26);
  rigGroup.add(basePlate);

  // Left wing (Egg rotation stepper + chuck)
  const headstockPost = new THREE.Mesh(new THREE.BoxGeometry(10, 24, 34), metalMat);
  headstockPost.position.set(-48, -6, -10);
  rigGroup.add(headstockPost);

  const chuckCup = new THREE.Mesh(new THREE.CylinderGeometry(7, 5, 8, 24), chuckMat);
  chuckCup.rotation.z = Math.PI / 2;
  rigGroup.add(chuckCup);

  // Right wing (Threaded screw + spring-loaded bearing cup)
  const tailstockPost = new THREE.Mesh(new THREE.BoxGeometry(10, 24, 34), metalMat);
  tailstockPost.position.set(48, -6, -10);
  rigGroup.add(tailstockPost);

  const tailCup = new THREE.Mesh(new THREE.CylinderGeometry(5, 7, 8, 24), chuckMat);
  tailCup.rotation.z = Math.PI / 2;
  rigGroup.add(tailCup);

  const tailScrew = new THREE.Mesh(new THREE.CylinderGeometry(4, 4, 24, 16), metalMat);
  tailScrew.rotation.z = Math.PI / 2;
  rigGroup.add(tailScrew);

  // Rear pen-arm stepper motor housing (shaft points +Z toward the egg)
  const armMotorBody = new THREE.Mesh(new THREE.BoxGeometry(22, 22, 18), accentMat);
  armMotorBody.position.set(0, -4, -38);
  rigGroup.add(armMotorBody);

  // 2-Part Hinged Pen Holder:
  // Part 1: Motor attachment bracket (pivots around Z-axis on the rear motor shaft)
  const motorBracketPivot = new THREE.Group();
  const pivotPos = new THREE.Vector3(0, -4, -22);
  motorBracketPivot.position.copy(pivotPos);
  rigGroup.add(motorBracketPivot);

  const motorBracketMesh = new THREE.Mesh(
    new THREE.BoxGeometry(12, 34, 12),
    new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.4 }),
  );
  motorBracketMesh.position.set(0, 17, 0);
  motorBracketPivot.add(motorBracketMesh);

  // Hinge knuckle at top of motorBracketMesh
  const hingeKnuckle = new THREE.Mesh(
    new THREE.CylinderGeometry(2.5, 2.5, 14, 16),
    chuckMat,
  );
  hingeKnuckle.rotation.z = Math.PI / 2;
  hingeKnuckle.position.set(0, 34, 0);
  motorBracketPivot.add(hingeKnuckle);

  // Part 2: Hinged top pen arm (pivots around X at the hinge knuckle, reaches forward +Z over the egg)
  const topArmHinge = new THREE.Group();
  topArmHinge.position.set(0, 34, 0);
  motorBracketPivot.add(topArmHinge);

  const topArmMesh = new THREE.Mesh(
    new THREE.BoxGeometry(11, 5, 30),
    new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.4 }),
  );
  topArmMesh.position.set(0, 0, 14);
  topArmHinge.add(topArmMesh);

  // Pen clamp collar + barrel + physical nib cone mounted at the front of topArmHinge
  const penHead = new THREE.Group();
  penHead.position.set(0, -2, 22);
  topArmHinge.add(penHead);

  const penCollar = new THREE.Mesh(
    new THREE.CylinderGeometry(3.2, 3.2, 5, 20),
    chuckMat,
  );
  penCollar.position.y = 2;
  penHead.add(penCollar);

  const penBarrelMat = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.35,
  });
  const penBarrel = new THREE.Mesh(
    new THREE.CylinderGeometry(1.6, 2.0, 32, 20),
    penBarrelMat,
  );
  penBarrel.position.y = 8;
  penHead.add(penBarrel);

  const penNibMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6 });
  const penNib = new THREE.Mesh(new THREE.ConeGeometry(1.4, 5, 20), penNibMat);
  penNib.rotation.x = Math.PI; // Tip points downward (-Y) toward top of egg
  penNib.position.y = -10.5; // Tip at y = -13 in penHead local space
  penHead.add(penNib);

  function updateRigPositions(): void {
    const halfH = currentDims.heightMm / 2;

    // Scale chuck & tailstock cups to physical MachineGeometry diameters (base mesh radius ~6mm)
    const chuckScale = Math.max(0.5, currentGeo.chuckDiameterMm / 12);
    const tailScale = Math.max(0.5, currentGeo.tailstockDiameterMm / 12);
    chuckCup.scale.set(1, chuckScale, chuckScale);
    tailCup.scale.set(1, tailScale, tailScale);

    headstockPost.position.set(-(halfH + 14), -6, -10);
    tailstockPost.position.set(halfH + 14, -6, -10);
    chuckCup.position.set(-(halfH + 2), 0, 0);
    tailCup.position.set(halfH + 2, 0, 0);
    tailScrew.position.set(halfH + 14, 0, 0);
    basePlate.scale.x = Math.max(1, (currentDims.heightMm + 48) / 110);
    const armScale = Math.max(0.5, currentGeo.armLengthMm / 72.5);
    const pivotScale = Math.max(0.5, currentGeo.pivotHeightMm / 80);
    motorBracketPivot.position.set(0, -14 * pivotScale, -22 * armScale);
    topArmHinge.scale.set(1, 1, armScale);
  }
  updateRigPositions();

  // ── Optional Real STL Rig (STLs/herbert_b1/files) ────────────────────────
  const stlGroup = new THREE.Group();
  stlGroup.visible = false;
  // Map CAD (Z-up, +Y rear spine, X spindle) -> Three.js (Y-up, -Z rear spine, X spindle)
  stlGroup.rotation.x = -Math.PI / 2;
  stageGroup.add(stlGroup);

  let stlLoaded = false;
  let stlLoading = false;
  let stlMotorPivot: THREE.Group | null = null;
  let stlTopHinge: THREE.Group | null = null;
  let stlLeftEggMesh: THREE.Mesh | null = null;
  let stlRightCup: THREE.Mesh | null = null;
  let stlRightScrew: THREE.Mesh | null = null;
  let stlPenNibMat: THREE.MeshStandardMaterial | null = null;
  let stlPenNib: THREE.Mesh | null = null;
  let lastSimState: {
    penLonDeg: number;
    penLatDeg: number;
    penDown: boolean;
    penColor: string;
    penTipWidthMm: number;
  } | null = null;

  // Center the egg at X = 0 directly under the pen-arm motor pivot so lat = 0° (home) is 90° vertical.
  function getEggCenterX(): number {
    return 0;
  }

  function ensureStlRigLoaded(): void {
    if (stlLoaded || stlLoading || currentGeo.preset !== 'herbert-b1') return;
    stlLoading = true;
    const loader = new STLLoader();
    const baseUrl = './models/herbert_b1';
    const plaBlue = new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.45 });
    const plaLightBlue = new THREE.MeshStandardMaterial({ color: 0x60a5fa, roughness: 0.45 });
    const plaGrey = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });

    const loadOne = (name: string) =>
      new Promise<THREE.BufferGeometry>((resolve, reject) => {
        loader.load(`${baseUrl}/${name}`, resolve, undefined, reject);
      });

    void Promise.all([
      loadOne('base.stl'),
      loadOne('leftside_motor_contact.stl'),
      loadOne('leftside_egg_contact.stl'),
      loadOne('rightside_egg_contact.stl'),
      loadOne('rightside_distance_fastener.stl'),
      loadOne('rightside_screw.stl'),
      loadOne('penholder_motor_attachement.stl'),
      loadOne('penholder_pen_piece_top.stl'),
    ])
      .then(([baseGeo, leftMotorGeo, leftEggGeo, rightGeo, fastGeo, screwGeo, motorAttGeo, topPieceGeo]) => {
        if (disposed) return;
        const baseMesh = new THREE.Mesh(baseGeo, plaBlue);
        // Shift base.stl so its spindle axis (Y=-55, Z=0 in raw STL) sits at (0, 0, 0)
        baseMesh.position.set(0, 55, 0);
        stlGroup.add(baseMesh);

        // Fixed left side: motor coupler + egg contact cup
        const leftMotorMesh = new THREE.Mesh(leftMotorGeo, plaGrey);
        leftMotorMesh.position.set(-72, 0, 0);
        stlGroup.add(leftMotorMesh);

        const eggLeftX = -currentDims.heightMm / 2;
        stlLeftEggMesh = new THREE.Mesh(leftEggGeo, plaGrey);
        stlLeftEggMesh.position.set(eggLeftX - 40, 0, 0);
        stlGroup.add(stlLeftEggMesh);

        const eggRightX = currentDims.heightMm / 2;

        stlRightCup = new THREE.Mesh(rightGeo, plaGrey);
        stlRightCup.rotation.y = Math.PI; // Wide cup faces -X (toward the egg)
        stlRightCup.position.set(eggRightX + 44, 0, 0);
        stlGroup.add(stlRightCup);

        const fastMesh = new THREE.Mesh(fastGeo, plaGrey);
        fastMesh.rotation.y = Math.PI / 2;
        fastMesh.position.set(103, 0, 0); // Outside right wing on the screw
        stlGroup.add(fastMesh);

        stlRightScrew = new THREE.Mesh(screwGeo, plaGrey);
        stlRightScrew.position.set(eggRightX + 12, 0, 0);
        stlGroup.add(stlRightScrew);

        // Pen-arm stepper motor bracket pivoted around CAD Y-axis at rear wall (Y = +53.5)
        stlMotorPivot = new THREE.Group();
        stlMotorPivot.position.set(0, 53.5, 0);
        stlGroup.add(stlMotorPivot);

        const attMesh = new THREE.Mesh(motorAttGeo, plaLightBlue);
        attMesh.rotation.x = Math.PI / 2;
        stlMotorPivot.add(attMesh);

        // Top hinged pen piece at top knuckle (Z = 53 in CAD)
        stlTopHinge = new THREE.Group();
        stlTopHinge.position.set(0, 0, 53);
        stlMotorPivot.add(stlTopHinge);

        const topMesh = new THREE.Mesh(topPieceGeo, plaLightBlue);
        topMesh.rotation.z = -Math.PI / 2; // Align 73mm arm forward along CAD -Y (toward egg at Y=0)
        topMesh.position.set(0, -28, 0);
        stlTopHinge.add(topMesh);

        // Pen barrel + tapered collar + visible nib cone mounted through front hole of topPiece
        const penGroup = new THREE.Group();
        penGroup.position.set(0, -53.5, -28);
        stlTopHinge.add(penGroup);

        const barrel = new THREE.Mesh(
          new THREE.CylinderGeometry(3.0, 2.4, 54, 20),
          new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.35 }),
        );
        barrel.rotation.x = Math.PI / 2;
        barrel.position.z = 34; // spans z = [7, 61] above the nib
        penGroup.add(barrel);

        const nibCollar = new THREE.Mesh(
          new THREE.CylinderGeometry(2.2, 1.3, 3.5, 20),
          plaGrey,
        );
        nibCollar.rotation.x = Math.PI / 2;
        nibCollar.position.z = 5.5; // spans z = [3.75, 7.25]
        penGroup.add(nibCollar);

        stlPenNibMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.3 });
        stlPenNib = new THREE.Mesh(new THREE.ConeGeometry(1.3, 4.5, 20), stlPenNibMat);
        stlPenNib.rotation.x = -Math.PI / 2; // tip at z = 0 pointing -Z onto egg
        stlPenNib.position.z = 2.25;
        penGroup.add(stlPenNib);

        stlLoaded = true;
        // Show real STLs only when in simulator mode and herbert-b1 preset is active
        const useStl = currentMode === 'simulator' && currentGeo.preset === 'herbert-b1';
        rigGroup.visible = currentMode === 'simulator' && !useStl;
        stlGroup.visible = useStl;
        if (lastSimState) {
          applyStlRigState(
            lastSimState.penLonDeg,
            lastSimState.penLatDeg,
            lastSimState.penDown,
            lastSimState.penColor,
            lastSimState.penTipWidthMm,
          );
        }
      })
      .catch(() => {
        // Keep parametric fallback rig if STLs are unavailable
      })
      .finally(() => {
        stlLoading = false;
      });
  }

  function applyStlRigState(
    penLonDeg: number,
    penLatDeg: number,
    penDown: boolean,
    penColor: string,
    penTipWidthMm: number,
  ): void {
    if (!stlLoaded || !stlMotorPivot || !stlTopHinge) return;
    const eggCenterX = getEggCenterX();
    const eggLeftX = eggCenterX - currentDims.heightMm / 2;
    const eggRightX = eggCenterX + currentDims.heightMm / 2;
    const latRad = penLatDeg * DEG_TO_RAD;
    const surfaceX = eggCenterX + (currentDims.heightMm / 2) * Math.sin(latRad);
    const contact = computeTipContact(currentDims, penLatDeg, penDown, penTipWidthMm);
    const targetTipY = contact.tipRadiusMm;
    const activeWidth = contact.inContact ? contact.effectiveWidthMm : penTipWidthMm;
    const tipScale = Math.max(0.6, Math.min(2.6, activeWidth / 0.5));

    if (stlLeftEggMesh) {
      stlLeftEggMesh.position.x = eggLeftX - 40;
      stlLeftEggMesh.rotation.x = penLonDeg * DEG_TO_RAD;
    }
    const stlSwingY = Math.asin(Math.max(-0.9, Math.min(0.9, surfaceX / 53)));
    stlMotorPivot.rotation.set(0, stlSwingY, 0);
    const hingeZ = 53 * Math.cos(stlSwingY);
    const stlDz = targetTipY - (hingeZ - 28);
    stlTopHinge.rotation.set(-Math.atan2(stlDz, 53.5), 0, 0);
    if (stlRightCup) stlRightCup.position.x = eggRightX + 44;
    if (stlRightScrew) stlRightScrew.position.x = eggRightX + 18;
    if (stlPenNibMat) stlPenNibMat.color.set(contact.inContact ? penColor : '#94a3b8');
    if (stlPenNib) stlPenNib.scale.set(tipScale, 1, tipScale);
  }

  let currentMode: 'projection' | 'simulator' | null = null;

  function applyCameraDistance(): void {
    camera.position.set(0, 32 * (camDistance / 125), camDistance);
    camera.lookAt(0, 0, 0);
  }
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const onPointerDown = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    renderer.domElement.setPointerCapture(e.pointerId);
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    stageGroup.rotation.y -= dx * 0.008;
    stageGroup.rotation.x = Math.max(
      -Math.PI / 2.2,
      Math.min(Math.PI / 2.2, stageGroup.rotation.x - dy * 0.008),
    );
  };

  const onPointerUp = (e: PointerEvent) => {
    dragging = false;
    try {
      renderer.domElement.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if not captured
    }
    renderer.domElement.style.cursor = 'grab';
  };

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    camDistance = Math.max(55, Math.min(340, camDistance + e.deltaY * 0.1));
    applyCameraDistance();
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointercancel', onPointerUp);
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

  // ── Texture Drawing ──────────────────────────────────────────────────────
  function clearShellTexture(): void {
    ctx.fillStyle = '#f6f1e7';
    ctx.fillRect(0, 0, TEX_W, TEX_H);

    ctx.strokeStyle = 'rgba(100, 116, 139, 0.14)';
    ctx.lineWidth = 1.5;
    for (let lon = -180; lon <= 180; lon += 30) {
      const x = ((lon + 180) / 360) * TEX_W;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, TEX_H);
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const y = ((90 - lat) / 180) * TEX_H;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(TEX_W, y);
      ctx.stroke();
    }

    ctx.strokeStyle = 'rgba(245, 158, 11, 0.45)';
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 2;
    for (const bound of [currentDims.minLatDeg, currentDims.maxLatDeg]) {
      const y = ((90 - bound) / 180) * TEX_H;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(TEX_W, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  function drawPhysicalInkSegment(
    lon1: number,
    lat1: number,
    lon2: number,
    lat2: number,
    color: string,
    widthPx: number,
  ): void {
    const p1 = lonLatToTex(lon1, lat1);
    const p2 = lonLatToTex(lon2, lat2);
    if (isSeamJump(p1.x, p2.x)) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = widthPx;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }

  clearShellTexture();
  texture.needsUpdate = true;

  let rafId = 0;
  let disposed = false;
  const animate = () => {
    if (disposed) return;
    rafId = requestAnimationFrame(animate);
    renderer.render(scene, camera);
  };
  animate();

  return {
    setDimensions(dims: ObjectDimensions, geo?: MachineGeometry): void {
      currentDims = { ...dims };
      if (geo) currentGeo = { ...geo };
      eggMesh.geometry.dispose();
      eggMesh.geometry = buildEggGeometry(currentDims);
      updateRigPositions();
      if (currentMode === 'simulator') {
        ensureStlRigLoaded();
        const useStl = stlLoaded && currentGeo.preset === 'herbert-b1';
        rigGroup.visible = !useStl;
        stlGroup.visible = useStl;
      }
    },

    renderProjection(strokes: readonly ProjectedStroke[]): void {
      if (currentMode !== 'projection') {
        currentMode = 'projection';
        camDistance = 115;
        stageGroup.rotation.set(0, 0, 0);
        applyCameraDistance();
      }
      rigGroup.visible = false;
      stlGroup.visible = false;
      // Center egg upright with lon=0 facing the camera (+Z) for Step 1 inspection
      spindleGroup.position.set(0, 0, 0);
      eggHolder.rotation.set(0, 0, 0);
      spindleGroup.rotation.set(Math.PI / 2, 0, Math.PI / 2);

      clearShellTexture();
      for (const stroke of strokes) {
        const px = mmToTexPx(stroke.pen.tipWidthMm, currentDims);
        for (let i = 1; i < stroke.points.length; i++) {
          const a = stroke.points[i - 1];
          const b = stroke.points[i];
          drawPhysicalInkSegment(a.lonDeg, a.latDeg, b.lonDeg, b.latDeg, stroke.pen.color, px);
        }
      }
      texture.needsUpdate = true;
    },

    renderSimulation(
      segments: readonly InkSegment[],
      penLonDeg: number,
      penLatDeg: number,
      penDown: boolean,
      penColor = '#3b82f6',
      penTipWidthMm = 0.4,
    ): void {
      if (currentMode !== 'simulator') {
        currentMode = 'simulator';
        camDistance = 230;
        stageGroup.rotation.set(0.38, -0.35, 0);
        applyCameraDistance();
      }
      lastSimState = { penLonDeg, penLatDeg, penDown, penColor, penTipWidthMm };
      ensureStlRigLoaded();
      const useStl = stlLoaded && currentGeo.preset === 'herbert-b1';
      rigGroup.visible = !useStl;
      stlGroup.visible = useStl;
      const eggCenterX = stlLoaded ? getEggCenterX() : 0;
      // Horizontal spindle in Step 2 Eggbot machine rig (egg clamped along X)
      spindleGroup.position.set(eggCenterX, 0, 0);
      spindleGroup.rotation.set(0, 0, 0);
      // Spin the egg around the X-axis so penLonDeg is at the top (+Y) under the pen
      eggHolder.rotation.x = -penLonDeg * DEG_TO_RAD;

      // Rotate motorBracketPivot around Z (rear stepper shaft) to position pen over surfaceX
      const latRad = penLatDeg * DEG_TO_RAD;
      const surfaceX = eggCenterX + (currentDims.heightMm / 2) * Math.sin(latRad);
      const contact = computeTipContact(currentDims, penLatDeg, penDown, penTipWidthMm);
      const targetTipY = contact.tipRadiusMm;

      // Motor 2 shaft angle swings the vertical bracket left/right along X
      const bracketArmR = 34; // height from motor shaft to top hinge knuckle
      const swingZ = -Math.asin(Math.max(-0.9, Math.min(0.9, surfaceX / bracketArmR)));
      motorBracketPivot.rotation.set(0, 0, swingZ);

      // Hinged top pen arm pitches up/down around X so the nib tip meets targetTipY
      const hingeY = pivotPos.y + bracketArmR * Math.cos(swingZ);
      const dy = targetTipY - (hingeY - 15);
      const pitchX = -Math.atan2(dy, 22);
      topArmHinge.rotation.set(pitchX, 0, 0);

      const activeWidth = contact.inContact ? contact.effectiveWidthMm : penTipWidthMm;
      penNibMat.color.set(contact.inContact ? penColor : '#94a3b8');
      const tipScale = Math.max(0.6, Math.min(2.6, activeWidth / 0.5));
      penNib.scale.set(tipScale, 1, tipScale);

      applyStlRigState(penLonDeg, penLatDeg, penDown, penColor, penTipWidthMm);

      clearShellTexture();
      for (const seg of segments) {
        drawPhysicalInkSegment(
          seg.fromLonDeg,
          seg.fromLatDeg,
          seg.toLonDeg,
          seg.toLatDeg,
          seg.color,
          mmToTexPx(seg.tipWidthMm, currentDims),
        );
      }
      texture.needsUpdate = true;
    },

    captureSnapshotDataUrl(): string {
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    },

    captureTextureDataUrl(): string {
      return canvas.toDataURL('image/png');
    },

    resize(): void {
      const w = Math.max(200, container.clientWidth);
      const h = Math.max(200, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    },

    dispose(): void {
      disposed = true;
      cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      eggMesh.geometry.dispose();
      eggMat.dispose();
      penNibMat.dispose();
      texture.dispose();
      renderer.dispose();
    },
  };
}
