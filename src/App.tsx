import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Color3,
  Color4,
  DynamicTexture,
  Engine,
  FreeCamera,
  HemisphericLight,
  ImageProcessingConfiguration,
  Mesh,
  MeshBuilder,
  PBRMaterial,
  PointLight,
  Scene,
  ShadowGenerator,
  SpotLight,
  TransformNode,
  Vector3,
} from '@babylonjs/core';

interface InputVector {
  x: number;
  y: number;
}

interface JoystickPosition {
  x: number;
  y: number;
}

// 1 Babylon unit = 1 metre
const EYE_HEIGHT = 1.65;
const MOVE_SPEED = 2.0;
const DEAD_ZONE = 0.12;
const ROOM_W = 7.5;
const ROOM_L = 9;
const ROOM_H = 2.8;

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

// ---------- reusable helpers: every new room must go through these ----------

function makeTexture(scene: Scene, name: string, draw: (ctx: CanvasRenderingContext2D) => void): DynamicTexture {
  const result = new DynamicTexture(name, { width: 256, height: 256 }, scene, true);
  const ctx = result.getContext() as unknown as CanvasRenderingContext2D;
  draw(ctx);
  result.update();
  return result;
}

function makeMaterial(scene: Scene, name: string, color: Color3, roughness = 0.8, metallic = 0, albedoTexture?: DynamicTexture): PBRMaterial {
  const material = new PBRMaterial(name, scene);
  material.usePhysicalLightFalloff = false;
  material.maxSimultaneousLights = 8;
  material.metallic = metallic;
  material.roughness = roughness;
  if (albedoTexture) {
    material.albedoTexture = albedoTexture;
    material.albedoColor = Color3.White();
  } else {
    material.albedoColor = color;
  }
  return material;
}

function makeTiled(scene: Scene, name: string, texture: DynamicTexture, uTiles: number, vTiles: number, rough: number): PBRMaterial {
  const tiled = texture.clone();
  tiled.uScale = uTiles;
  tiled.vScale = vTiles;
  const material = makeMaterial(scene, name, Color3.White(), rough, 0, tiled);
  material.backFaceCulling = false;
  material.twoSidedLighting = true;
  return material;
}

function woodTexture(scene: Scene, name: string, base: string, grain: string): DynamicTexture {
  return makeTexture(scene, name, (ctx) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = grain;
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = 2;
    for (let y = 6; y < 256; y += 14) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(80, y + 5, 170, y - 5, 256, y + 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  });
}

interface MeshKit {
  part: (parent: TransformNode, name: string, w: number, h: number, d: number, x: number, y: number, z: number, material: PBRMaterial) => Mesh;
  round: (parent: TransformNode, name: string, diameter: number, height: number, x: number, y: number, z: number, material: PBRMaterial, tessellation?: number) => Mesh;
  blob: (parent: TransformNode, name: string, sx: number, sy: number, sz: number, x: number, y: number, z: number, material: PBRMaterial) => Mesh;
  collider: (parent: TransformNode, name: string, w: number, h: number, d: number, x: number, y: number, z: number) => void;
  legs: (parent: TransformNode, name: string, w: number, d: number, size: number, height: number, material: PBRMaterial) => void;
}

function createMeshKit(scene: Scene, casters: Mesh[]): MeshKit {
  const decorate = (mesh: Mesh, parent: TransformNode, material: PBRMaterial, cast = true): Mesh => {
    mesh.parent = parent;
    mesh.material = material;
    mesh.receiveShadows = true;
    if (cast) casters.push(mesh);
    return mesh;
  };
  const part = (parent: TransformNode, name: string, w: number, h: number, d: number, x: number, y: number, z: number, material: PBRMaterial): Mesh => {
    const mesh = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
    mesh.position.set(x, y, z);
    return decorate(mesh, parent, material);
  };
  const round = (parent: TransformNode, name: string, diameter: number, height: number, x: number, y: number, z: number, material: PBRMaterial, tessellation = 12): Mesh => {
    const mesh = MeshBuilder.CreateCylinder(name, { diameter, height, tessellation }, scene);
    mesh.position.set(x, y, z);
    return decorate(mesh, parent, material);
  };
  const blob = (parent: TransformNode, name: string, sx: number, sy: number, sz: number, x: number, y: number, z: number, material: PBRMaterial): Mesh => {
    const mesh = MeshBuilder.CreateSphere(name, { diameter: 1, segments: 8 }, scene);
    mesh.scaling.set(sx, sy, sz);
    mesh.position.set(x, y, z);
    return decorate(mesh, parent, material);
  };
  const collider = (parent: TransformNode, name: string, w: number, h: number, d: number, x: number, y: number, z: number): void => {
    const box = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
    box.position.set(x, y, z);
    box.parent = parent;
    box.isVisible = false;
    box.isPickable = false;
    box.checkCollisions = true;
  };
  const legs = (parent: TransformNode, name: string, w: number, d: number, size: number, height: number, material: PBRMaterial): void => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(parent, `${name}-leg-${sx}-${sz}`, size, height, size, sx * (w / 2 - size / 2), height / 2, sz * (d / 2 - size / 2), material);
  };
  return { part, round, blob, collider, legs };
}

export interface RoomShell {
  halfW: number;
  halfL: number;
  height: number;
  wood: PBRMaterial;
  darkWood: PBRMaterial;
  trimWood: PBRMaterial;
  brass: PBRMaterial;
}

// Builds the room shell: wallpaper walls (one tile per metre, subtle stains),
// wooden plank floor at real scale, invisible colliders, skirting and crown trim.
function createRoom(scene: Scene, kit: MeshKit, width: number, length: number, height: number): RoomShell {
  const halfW = width / 2;
  const halfL = length / 2;

  const wallTexture = makeTexture(scene, 'wallpaper', (ctx) => {
    ctx.fillStyle = '#5f5a4c';
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = '#69634f';
    for (let x = 0; x < 256; x += 32) ctx.fillRect(x, 0, 16, 256);
    ctx.fillStyle = '#4e4a3e';
    for (let x = 8; x < 256; x += 32) for (let y = 8; y < 256; y += 32) ctx.fillRect(x + 6, y + 6, 4, 4);
    for (let i = 0; i < 5; i += 1) {
      const x = Math.random() * 256;
      const y = Math.random() * 256;
      const stain = ctx.createRadialGradient(x, y, 2, x, y, 30 + Math.random() * 30);
      stain.addColorStop(0, 'rgba(30,24,16,0.28)');
      stain.addColorStop(1, 'rgba(30,24,16,0)');
      ctx.fillStyle = stain;
      ctx.fillRect(0, 0, 256, 256);
    }
  });
  const floorTexture = makeTexture(scene, 'floor planks', (ctx) => {
    const tones = ['#4a2a16', '#3f2412', '#53301a', '#442614'];
    for (let plank = 0; plank < 4; plank += 1) {
      ctx.fillStyle = tones[plank % tones.length];
      ctx.fillRect(0, plank * 64, 256, 64);
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(0, plank * 64, 256, 2);
      ctx.fillRect((plank * 97) % 256, plank * 64, 2, 64);
      ctx.strokeStyle = 'rgba(20,10,4,0.3)';
      ctx.lineWidth = 1;
      for (let line = 8; line < 64; line += 11) {
        ctx.beginPath();
        ctx.moveTo(0, plank * 64 + line);
        ctx.lineTo(256, plank * 64 + line + 2);
        ctx.stroke();
      }
    }
  });

  const wallMaterialX = makeTiled(scene, 'wallpaper-x', wallTexture, width, height, 0.95);
  const wallMaterialZ = makeTiled(scene, 'wallpaper-z', wallTexture, length, height, 0.95);
  const floorMaterial = makeTiled(scene, 'wood-floor', floorTexture, width, length, 0.5);
  const ceilingMaterial = makeMaterial(scene, 'ceiling plaster', new Color3(0.3, 0.29, 0.26), 0.97, 0);
  ceilingMaterial.backFaceCulling = false;
  ceilingMaterial.twoSidedLighting = true;

  const plane = (name: string, w: number, h: number, x: number, y: number, z: number, rx: number, ry: number, material: PBRMaterial): void => {
    const mesh = MeshBuilder.CreatePlane(name, { width: w, height: h }, scene);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, ry, 0);
    mesh.material = material;
    mesh.receiveShadows = true;
  };
  plane('floor', width, length, 0, 0, 0, Math.PI / 2, 0, floorMaterial);
  plane('ceiling', width, length, 0, height, 0, -Math.PI / 2, 0, ceilingMaterial);
  plane('wall-back', width, height, 0, height / 2, halfL, 0, 0, wallMaterialX);
  plane('wall-front', width, height, 0, height / 2, -halfL, 0, Math.PI, wallMaterialX);
  plane('wall-left', length, height, -halfW, height / 2, 0, 0, -Math.PI / 2, wallMaterialZ);
  plane('wall-right', length, height, halfW, height / 2, 0, 0, Math.PI / 2, wallMaterialZ);

  const shell = new TransformNode('room-colliders', scene);
  kit.collider(shell, 'collider-floor', width + 2, 1, length + 2, 0, -0.5, 0);
  kit.collider(shell, 'collider-ceiling', width + 2, 1, length + 2, 0, height + 0.5, 0);
  kit.collider(shell, 'collider-back', width + 2, height + 2, 1, 0, height / 2, halfL + 0.5);
  kit.collider(shell, 'collider-front', width + 2, height + 2, 1, 0, height / 2, -halfL - 0.5);
  kit.collider(shell, 'collider-left', 1, height + 2, length + 2, -halfW - 0.5, height / 2, 0);
  kit.collider(shell, 'collider-right', 1, height + 2, length + 2, halfW + 0.5, height / 2, 0);

  const wood = makeMaterial(scene, 'walnut', Color3.White(), 0.55, 0.05, woodTexture(scene, 'walnut grain', '#3a2013', '#6b3a1d'));
  const darkWood = makeMaterial(scene, 'aged oak', Color3.White(), 0.6, 0.03, woodTexture(scene, 'oak grain', '#2a170d', '#4d2a14'));
  const trimWood = makeMaterial(scene, 'painted trim', new Color3(0.36, 0.33, 0.28), 0.7, 0);
  const brass = makeMaterial(scene, 'aged brass', new Color3(0.4, 0.26, 0.09), 0.35, 0.7);

  // skirting boards and crown trim, offset 0.025 m from each wall
  const trim = new TransformNode('room-trim', scene);
  for (const [label, along, x, z, yaw] of [
    ['back', width, 0, halfL - 0.025, 0],
    ['front', width, 0, -halfL + 0.025, 0],
    ['left', length, -halfW + 0.025, 0, Math.PI / 2],
    ['right', length, halfW - 0.025, 0, Math.PI / 2],
  ] as const) {
    const skirting = kit.part(trim, `skirting-board-${label}`, along - 0.06, 0.12, 0.03, x, 0.06, z, trimWood);
    skirting.rotation.y = yaw;
    const crown = kit.part(trim, `crown-trim-${label}`, along - 0.06, 0.06, 0.03, x, height - 0.04, z, trimWood);
    crown.rotation.y = yaw;
  }

  return { halfW, halfL, height, wood, darkWood, trimWood, brass };
}

// Every furniture piece is a TransformNode whose origin sits on the floor (y = 0).
function addFurniture(scene: Scene, list: TransformNode[], name: string, x: number, z: number, yaw: number, build: (node: TransformNode) => void): TransformNode {
  const node = new TransformNode(name, scene);
  node.position.set(x, 0, z);
  node.rotation.y = yaw;
  build(node);
  list.push(node);
  return node;
}

// Shifts each piece so its lowest point is exactly at y = 0, then warns if it pokes into a wall.
function groundFurniture(list: TransformNode[], halfW: number, halfL: number): void {
  for (const node of list) {
    node.computeWorldMatrix(true);
    node.getChildMeshes().forEach((mesh) => mesh.computeWorldMatrix(true));
    const bounds = node.getHierarchyBoundingVectors(true);
    node.position.y -= bounds.min.y;
    node.computeWorldMatrix(true);
    const final = node.getHierarchyBoundingVectors(true);
    if (final.min.x < -halfW - 0.001 || final.max.x > halfW + 0.001 || final.min.z < -halfL - 0.001 || final.max.z > halfL + 0.001) {
      console.warn(`${node.name} intersects a wall`);
    }
  }
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const movementRef = useRef<InputVector>({ x: 0, y: 0 });
  const keysRef = useRef<Set<string>>(new Set());
  const [joystick, setJoystick] = useState<JoystickPosition>({ x: 0, y: 0 });
  const [started, setStarted] = useState(false);
  const joystickActiveRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const engine = new Engine(canvas, true, { antialias: true, preserveDrawingBuffer: false, stencil: true });
    engine.setHardwareScalingLevel(Math.min(window.devicePixelRatio, 1.5));

    const scene = new Scene(engine);
    scene.clearColor = new Color4(0.02, 0.03, 0.04, 1);
    scene.collisionsEnabled = true;
    scene.fogMode = Scene.FOGMODE_EXP2;
    scene.fogDensity = 0.02;
    scene.fogColor = new Color3(0.05, 0.07, 0.09);
    const imageProcessing = scene.imageProcessingConfiguration;
    imageProcessing.toneMappingEnabled = true;
    imageProcessing.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES;
    imageProcessing.exposure = 1.4;
    imageProcessing.contrast = 1.15;

    // Room interior: x -2.5..2.5, z -3..3, y 0..2.8
    const casters: Mesh[] = [];
    const kit = createMeshKit(scene, casters);
    const room = createRoom(scene, kit, ROOM_W, ROOM_L, ROOM_H);
    const { halfW, halfL, wood, darkWood, trimWood, brass } = room;

    const camera = new FreeCamera('player-camera', new Vector3(0, EYE_HEIGHT, -3.4), scene);
    camera.minZ = 0.05;
    camera.maxZ = 40;
    camera.fov = 1.1;
    camera.inertia = 0;
    camera.checkCollisions = true;
    camera.applyGravity = false;
    camera.ellipsoid = new Vector3(0.3, 0.8, 0.3);
    camera.ellipsoidOffset = new Vector3(0, 0.8, 0);
    camera.rotation = new Vector3(0, 0, 0);

    // ---------- furniture materials ----------
    const cloth = makeMaterial(scene, 'burgundy cloth', new Color3(0.26, 0.04, 0.05), 0.95, 0);
    const fabric = makeMaterial(scene, 'faded upholstery', new Color3(0.34, 0.25, 0.17), 0.97, 0);
    const linen = makeMaterial(scene, 'bed linen', new Color3(0.5, 0.47, 0.42), 0.97, 0);
    const curtainCloth = makeMaterial(scene, 'curtain cloth', new Color3(0.2, 0.07, 0.07), 0.97, 0);
    const rugMaterial = makeMaterial(scene, 'old rug', Color3.White(), 0.98, 0, makeTexture(scene, 'rug weave', (ctx) => {
      ctx.fillStyle = '#4a1612';
      ctx.fillRect(0, 0, 256, 256);
      ctx.strokeStyle = '#a06a3a';
      ctx.lineWidth = 6;
      ctx.strokeRect(16, 16, 224, 224);
      ctx.strokeStyle = '#2a0b09';
      ctx.lineWidth = 3;
      ctx.strokeRect(40, 40, 176, 176);
    }));
    const paperMaterial = makeMaterial(scene, 'aged paper', new Color3(0.5, 0.42, 0.3), 0.9, 0);
    const bookMaterials = [cloth, makeMaterial(scene, 'green book', new Color3(0.08, 0.2, 0.12), 0.9, 0), makeMaterial(scene, 'tan book', new Color3(0.4, 0.3, 0.18), 0.9, 0), makeMaterial(scene, 'navy book', new Color3(0.07, 0.1, 0.22), 0.9, 0)];
    const doorWood = makeMaterial(scene, 'door wood', Color3.White(), 0.6, 0.02, woodTexture(scene, 'door grain', '#35200f', '#573018'));
    const glassMaterial = makeMaterial(scene, 'night window', new Color3(0.04, 0.07, 0.12), 0.15, 0.2);
    glassMaterial.emissiveColor = new Color3(0.06, 0.1, 0.18);
    const shadeMaterial = makeMaterial(scene, 'lamp shade', new Color3(0.6, 0.42, 0.22), 0.95, 0);
    shadeMaterial.emissiveColor = new Color3(0.55, 0.3, 0.1);
    const bulbMaterial = makeMaterial(scene, 'bulb glow', new Color3(1, 0.7, 0.35), 0.5, 0);
    bulbMaterial.emissiveColor = new Color3(1, 0.62, 0.25);
    const paintingMaterials = [
      makeMaterial(scene, 'painting night', Color3.White(), 0.9, 0, makeTexture(scene, 'painting night art', (ctx) => {
        const sky = ctx.createLinearGradient(0, 0, 0, 256);
        sky.addColorStop(0, '#6a7f95');
        sky.addColorStop(0.6, '#8b8a78');
        sky.addColorStop(1, '#3a4636');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, 256, 256);
        ctx.fillStyle = '#2d3a2c';
        ctx.beginPath();
        ctx.moveTo(0, 190);
        ctx.lineTo(90, 140);
        ctx.lineTo(180, 200);
        ctx.lineTo(256, 160);
        ctx.lineTo(256, 256);
        ctx.lineTo(0, 256);
        ctx.fill();
      })),
      makeMaterial(scene, 'painting portrait', Color3.White(), 0.9, 0, makeTexture(scene, 'painting portrait art', (ctx) => {
        ctx.fillStyle = '#7a6a50';
        ctx.fillRect(0, 0, 256, 256);
        ctx.fillStyle = '#3b2c20';
        ctx.beginPath();
        ctx.ellipse(128, 110, 46, 60, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#2a2018';
        ctx.fillRect(70, 170, 116, 90);
      })),
    ];

    // ---------- furniture (every root grounded at y = 0 by groundFurniture) ----------
    const pieces: TransformNode[] = [];

    // Double bed 1.6 x 2.0 m, headboard against the back wall
    addFurniture(scene, pieces, 'bed', -1.2, halfL - 1.05, 0, (bed) => {
      kit.legs(bed, 'bed', 1.6, 2.0, 0.08, 0.15, darkWood);
      kit.part(bed, 'bed-frame', 1.6, 0.2, 1.94, 0, 0.25, -0.03, darkWood);
      kit.part(bed, 'bed-headboard', 1.6, 1.05, 0.06, 0, 0.525, 0.97, wood);
      kit.part(bed, 'bed-footboard', 1.6, 0.45, 0.06, 0, 0.225, -0.97, wood);
      kit.part(bed, 'bed-mattress', 1.5, 0.2, 1.88, 0, 0.45, -0.03, linen);
      kit.blob(bed, 'bed-pillow-left', 0.6, 0.18, 0.38, -0.37, 0.63, 0.7, linen);
      kit.blob(bed, 'bed-pillow-right', 0.6, 0.18, 0.38, 0.37, 0.63, 0.7, linen);
      kit.part(bed, 'bed-blanket', 1.56, 0.06, 1.1, 0, 0.585, -0.35, cloth);
      const blanketFold = kit.round(bed, 'bed-blanket-fold', 0.1, 1.56, 0, 0.62, 0.22, cloth);
      blanketFold.rotation.z = Math.PI / 2;
      kit.collider(bed, 'bed-collider', 1.6, 0.55, 2.0, 0, 0.275, 0);
    });

    // Nightstand 0.5 x 0.4 x 0.55 with a small lamp
    addFurniture(scene, pieces, 'nightstand', -0.15, halfL - 0.25, 0, (nightstand) => {
      kit.legs(nightstand, 'nightstand', 0.5, 0.4, 0.05, 0.1, darkWood);
      kit.part(nightstand, 'nightstand-body', 0.48, 0.38, 0.38, 0, 0.29, 0, wood);
      kit.part(nightstand, 'nightstand-top', 0.52, 0.03, 0.42, 0, 0.535, 0, darkWood);
      kit.part(nightstand, 'nightstand-drawer', 0.38, 0.14, 0.02, 0, 0.36, -0.2, darkWood);
      kit.round(nightstand, 'nightstand-knob', 0.04, 0.03, 0, 0.36, -0.225, brass).rotation.x = Math.PI / 2;
      kit.round(nightstand, 'bedside-lamp-base', 0.12, 0.12, 0, 0.61, 0, brass);
      kit.round(nightstand, 'bedside-lamp-shade', 0.16, 0.2, 0, 0.77, 0, shadeMaterial);
      kit.collider(nightstand, 'nightstand-collider', 0.5, 0.55, 0.4, 0, 0.275, 0);
    });

    // Wardrobe 1.2 x 0.6 x 2.0 against the left wall
    addFurniture(scene, pieces, 'wardrobe', -halfW + 0.35, -2.2, -Math.PI / 2, (wardrobe) => {
      kit.legs(wardrobe, 'wardrobe', 1.2, 0.6, 0.06, 0.08, darkWood);
      kit.part(wardrobe, 'wardrobe-body', 1.2, 1.86, 0.56, 0, 1.01, 0.02, darkWood);
      kit.part(wardrobe, 'wardrobe-cornice', 1.26, 0.06, 0.62, 0, 1.97, 0, wood);
      for (const sx of [-1, 1]) {
        kit.part(wardrobe, `wardrobe-door-${sx}`, 0.57, 1.7, 0.02, sx * 0.29, 1.0, -0.27, wood);
        kit.part(wardrobe, `wardrobe-handle-${sx}`, 0.02, 0.16, 0.02, sx * 0.05, 1.0, -0.295, brass);
      }
      kit.collider(wardrobe, 'wardrobe-collider', 1.2, 2.0, 0.6, 0, 1.0, 0);
    });

    // Dresser 1.0 x 0.5 x 0.85 against the front wall
    addFurniture(scene, pieces, 'dresser', -0.9, -halfL + 0.3, Math.PI, (dresser) => {
      kit.legs(dresser, 'dresser', 1.0, 0.5, 0.06, 0.1, darkWood);
      kit.part(dresser, 'dresser-body', 1.0, 0.7, 0.48, 0, 0.45, 0.01, darkWood);
      kit.part(dresser, 'dresser-top', 1.04, 0.05, 0.52, 0, 0.825, 0, wood);
      for (let drawer = 0; drawer < 3; drawer += 1) {
        const y = 0.22 + drawer * 0.23;
        kit.part(dresser, `dresser-drawer-${drawer}`, 0.9, 0.2, 0.02, 0, y, -0.25, wood);
        kit.part(dresser, `dresser-pull-${drawer}`, 0.14, 0.02, 0.02, 0, y, -0.27, brass);
      }
      kit.collider(dresser, 'dresser-collider', 1.0, 0.85, 0.5, 0, 0.425, 0);
    });

    // Bookcase 0.9 x 0.3 x 1.9 against the left wall
    addFurniture(scene, pieces, 'bookcase', -halfW + 0.2, 0.2, -Math.PI / 2, (bookcase) => {
      for (const sx of [-1, 1]) kit.part(bookcase, `bookcase-side-${sx}`, 0.03, 1.9, 0.3, sx * 0.435, 0.95, 0, darkWood);
      kit.part(bookcase, 'bookcase-back', 0.84, 1.9, 0.015, 0, 0.95, 0.14, darkWood);
      for (let shelf = 0; shelf < 6; shelf += 1) kit.part(bookcase, `bookcase-shelf-${shelf}`, 0.84, 0.03, 0.28, 0, 0.02 + shelf * 0.37, 0, wood);
      for (let shelf = 0; shelf < 5; shelf += 1) {
        for (let book = 0; book < 6; book += 1) {
          const height = 0.22 + ((book * 7 + shelf * 3) % 4) * 0.03;
          kit.part(bookcase, `book-${shelf}-${book}`, 0.05, height, 0.18, -0.34 + book * 0.075, 0.035 + shelf * 0.37 + height / 2, 0.02, bookMaterials[(book + shelf) % bookMaterials.length]);
        }
      }
      kit.collider(bookcase, 'bookcase-collider', 0.9, 1.9, 0.3, 0, 0.95, 0);
    });

    // Sofa 2.0 x 0.9 m against the right wall: seat 0.45, back 0.85, arms 0.6
    addFurniture(scene, pieces, 'sofa', halfW - 0.5, 0.3, Math.PI / 2, (sofa) => {
      kit.legs(sofa, 'sofa', 1.96, 0.9, 0.06, 0.1, darkWood);
      kit.part(sofa, 'sofa-base', 1.96, 0.15, 0.9, 0, 0.175, 0, fabric);
      kit.part(sofa, 'sofa-back-frame', 1.96, 0.55, 0.18, 0, 0.575, 0.36, fabric);
      for (const sx of [-1, 0, 1]) {
        kit.blob(sofa, `sofa-seat-cushion-${sx}`, 0.52, 0.1, 0.68, sx * 0.52, 0.35, -0.08, fabric);
        kit.blob(sofa, `sofa-back-cushion-${sx}`, 0.56, 0.4, 0.16, sx * 0.52, 0.62, 0.22, fabric);
      }
      for (const sx of [-1, 1]) kit.part(sofa, `sofa-arm-${sx}`, 0.2, 0.3, 0.9, sx * 0.88, 0.45, 0, fabric);
      kit.collider(sofa, 'sofa-collider', 2.0, 0.85, 0.9, 0, 0.425, 0);
    });

    // Armchair (seat 0.45) in the back-right corner
    addFurniture(scene, pieces, 'armchair', halfW - 0.45, halfL - 0.45, 0, (armchair) => {
      kit.legs(armchair, 'armchair', 0.8, 0.8, 0.05, 0.1, darkWood);
      kit.part(armchair, 'armchair-base', 0.8, 0.15, 0.8, 0, 0.175, 0, cloth);
      kit.blob(armchair, 'armchair-seat-cushion', 0.5, 0.14, 0.56, 0, 0.38, -0.04, cloth);
      kit.part(armchair, 'armchair-back', 0.8, 0.5, 0.15, 0, 0.6, 0.325, cloth);
      for (const sx of [-1, 1]) kit.part(armchair, `armchair-arm-${sx}`, 0.14, 0.3, 0.8, sx * 0.33, 0.45, 0, cloth);
      kit.collider(armchair, 'armchair-collider', 0.8, 0.85, 0.8, 0, 0.425, 0);
    });

    // Wooden chair (seat 0.45, back 0.9)
    addFurniture(scene, pieces, 'wooden-chair', 0.35, -halfL + 0.25, Math.PI, (chair) => {
      kit.legs(chair, 'chair', 0.4, 0.4, 0.04, 0.43, wood);
      kit.part(chair, 'chair-seat', 0.4, 0.04, 0.4, 0, 0.43, 0, wood);
      for (const sx of [-1, 1]) kit.part(chair, `chair-back-post-${sx}`, 0.04, 0.45, 0.04, sx * 0.18, 0.675, 0.18, wood);
      for (const y of [0.62, 0.8]) kit.part(chair, `chair-back-slat-${y}`, 0.32, 0.08, 0.02, 0, y, 0.18, wood);
      kit.collider(chair, 'chair-collider', 0.4, 0.9, 0.4, 0, 0.45, 0);
    });

    // Round side table 0.9 high
    addFurniture(scene, pieces, 'round-table', 0.2, -0.4, 0, (table) => {
      kit.round(table, 'table-foot', 0.4, 0.03, 0, 0.015, 0, darkWood, 16);
      kit.round(table, 'table-post', 0.08, 0.84, 0, 0.42, 0, darkWood);
      kit.round(table, 'table-top', 0.8, 0.04, 0, 0.88, 0, wood, 20);
      kit.part(table, 'table-book', 0.2, 0.03, 0.28, 0.1, 0.915, 0.05, paperMaterial).rotation.y = 0.3;
      kit.collider(table, 'table-collider', 0.8, 0.9, 0.8, 0, 0.45, 0);
    });

    // Rug (flat, no collider)
    addFurniture(scene, pieces, 'rug', 0.2, -0.2, 0, (rug) => {
      kit.part(rug, 'rug-mat', 1.8, 0.01, 2.4, 0, 0.005, 0, rugMaterial);
    });

    groundFurniture(pieces, halfW, halfL);

    // ---------- wall items (only real objects, offset >= 0.01 m from the wall) ----------
    const wallItem = (name: string, x: number, y: number, z: number, yaw: number): TransformNode => {
      const node = new TransformNode(name, scene);
      node.position.set(x, y, z);
      node.rotation.y = yaw; // local +z points into the room
      return node;
    };
    const wallYaw = { back: Math.PI, front: 0, left: Math.PI / 2, right: -Math.PI / 2 };

    const addPicture = (name: string, x: number, z: number, yaw: number, material: PBRMaterial): void => {
      const node = wallItem(name, x, 1.5, z, yaw);
      kit.part(node, `${name}-frame-top`, 0.6, 0.03, 0.03, 0, 0.21, 0.025, wood);
      kit.part(node, `${name}-frame-bottom`, 0.6, 0.03, 0.03, 0, -0.21, 0.025, wood);
      kit.part(node, `${name}-frame-left`, 0.03, 0.45, 0.03, -0.285, 0, 0.025, wood);
      kit.part(node, `${name}-frame-right`, 0.03, 0.45, 0.03, 0.285, 0, 0.025, wood);
      const picture = MeshBuilder.CreatePlane(`${name}-picture`, { width: 0.54, height: 0.39 }, scene);
      picture.position.set(0, 0, 0.022);
      picture.rotation.y = Math.PI;
      picture.parent = node;
      picture.material = material;
      picture.receiveShadows = true;
    };
    addPicture('picture-front', -0.9, -halfL, wallYaw.front, paintingMaterials[0]);
    addPicture('picture-right', halfW, 0.3, wallYaw.right, paintingMaterials[1]);
    addPicture('picture-left', -halfW, 1.9, wallYaw.left, paintingMaterials[0]);

    const addWallLamp = (name: string, x: number, z: number, yaw: number): void => {
      const node = wallItem(name, x, 1.7, z, yaw);
      kit.round(node, `${name}-arm`, 0.025, 0.1, 0, 0, 0.06, brass).rotation.x = Math.PI / 2;
      kit.round(node, `${name}-shade`, 0.1, 0.18, 0, 0, 0.17, shadeMaterial);
    };
    addWallLamp('wall-lamp-right', halfW, 1.4, wallYaw.right);
    addWallLamp('wall-lamp-left', -halfW, -0.6, wallYaw.left);

    const door = wallItem('door', halfW, 0, -2.0, wallYaw.right);
    kit.part(door, 'door-slab', 0.9, 2.05, 0.03, 0, 1.025, 0.03, doorWood);
    kit.part(door, 'door-frame-top', 1.0, 0.06, 0.05, 0, 2.08, 0.025, darkWood);
    for (const sx of [-1, 1]) kit.part(door, `door-frame-side-${sx}`, 0.06, 2.1, 0.05, sx * 0.48, 1.05, 0.025, darkWood);
    kit.part(door, 'door-handle', 0.1, 0.025, 0.04, 0.35, 1.0, 0.065, brass);

    const windowNode = wallItem('window', 0.9, 0, halfL, wallYaw.back);
    const glass = MeshBuilder.CreatePlane('window-glass', { width: 1.2, height: 1.3 }, scene);
    glass.position.set(0, 1.55, 0.012);
    glass.rotation.y = Math.PI;
    glass.parent = windowNode;
    glass.material = glassMaterial;
    glass.receiveShadows = true;
    kit.part(windowNode, 'window-frame-top', 1.3, 0.05, 0.04, 0, 2.225, 0.03, wood);
    kit.part(windowNode, 'window-frame-bottom', 1.3, 0.05, 0.04, 0, 0.875, 0.03, wood);
    for (const sx of [-1, 1]) kit.part(windowNode, `window-frame-side-${sx}`, 0.05, 1.4, 0.04, sx * 0.625, 1.55, 0.03, wood);
    kit.part(windowNode, 'window-bar-vertical', 0.03, 1.3, 0.03, 0, 1.55, 0.03, wood);
    kit.part(windowNode, 'window-bar-horizontal', 1.2, 0.03, 0.03, 0, 1.55, 0.03, wood);
    kit.part(windowNode, 'window-sill', 1.4, 0.04, 0.12, 0, 0.88, 0.07, trimWood);
    kit.round(windowNode, 'curtain-rod', 0.03, 2.0, 0, 2.4, 0.08, brass).rotation.z = Math.PI / 2;
    for (const sx of [-1, 1]) kit.part(windowNode, `curtain-${sx}`, 0.3, 2.0, 0.05, sx * 0.78, 1.38, 0.07, curtainCloth);

    // ceiling pendant lamp
    const pendant = new TransformNode('ceiling-lamp', scene);
    pendant.position.set(0, 0, 0);
    kit.round(pendant, 'ceiling-lamp-cord', 0.012, 0.45, 0, ROOM_H - 0.225, 0, brass, 6);
    kit.round(pendant, 'ceiling-lamp-shade', 0.3, 0.12, 0, 2.31, 0, shadeMaterial, 12);
    kit.blob(pendant, 'ceiling-lamp-bulb', 0.08, 0.08, 0.08, 0, 2.22, 0, bulbMaterial);

    // ---------- lights (4 real lights) ----------
    const ambient = new HemisphericLight('cool ambient', new Vector3(0, 1, 0), scene);
    ambient.intensity = 0.5;
    ambient.diffuse = new Color3(0.45, 0.55, 0.65);
    ambient.groundColor = new Color3(0.12, 0.1, 0.1);

    const ceilingLight = new PointLight('ceiling-lamp-light', new Vector3(0, 2.2, 0), scene);
    ceilingLight.diffuse = new Color3(1, 0.62, 0.32);
    ceilingLight.specular = new Color3(0.4, 0.25, 0.12);
    ceilingLight.intensity = 0.9;
    ceilingLight.range = 10;

    const moonLight = new SpotLight('moonlight', new Vector3(0.9, 1.8, halfL - 0.1), new Vector3(-0.25, -0.45, -1), 1.6, 2, scene);
    moonLight.diffuse = new Color3(0.4, 0.55, 0.85);
    moonLight.specular = new Color3(0.2, 0.3, 0.45);
    moonLight.intensity = 1.1;
    moonLight.range = 12;

    const bedsideLight = new PointLight('bedside-lamp-light', new Vector3(-0.1, 0.85, halfL - 0.3), scene);
    bedsideLight.diffuse = new Color3(1, 0.6, 0.28);
    bedsideLight.intensity = 0.35;
    bedsideLight.range = 3;

    const shadows = new ShadowGenerator(1024, moonLight);
    shadows.usePercentageCloserFiltering = true;
    shadows.filteringQuality = ShadowGenerator.QUALITY_LOW;
    shadows.bias = 0.0005;
    casters.forEach((mesh) => shadows.addShadowCaster(mesh));

    const flickerLights: Array<{ light: PointLight; base: number }> = [
      { light: ceilingLight, base: 0.9 },
      { light: bedsideLight, base: 0.35 },
    ];

    // ---------- input ----------
    const pointerState = { id: -1, x: 0, y: 0 };
    const onPointerDown = (event: PointerEvent): void => {
      if (event.clientX <= window.innerWidth * 0.5) return;
      pointerState.id = event.pointerId;
      pointerState.x = event.clientX;
      pointerState.y = event.clientY;
      canvas.setPointerCapture(event.pointerId);
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (event.pointerId !== pointerState.id) return;
      const deltaX = event.clientX - pointerState.x;
      const deltaY = event.clientY - pointerState.y;
      pointerState.x = event.clientX;
      pointerState.y = event.clientY;
      camera.rotation.y += deltaX * 0.006;
      camera.rotation.x = clamp(camera.rotation.x + deltaY * 0.005, -1.2, 1.2);
    };
    const clearPointer = (event: PointerEvent): void => {
      if (event.pointerId === pointerState.id) pointerState.id = -1;
    };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', clearPointer);
    canvas.addEventListener('pointercancel', clearPointer);

    const onKeyDown = (event: KeyboardEvent): void => {
      keysRef.current.add(event.key.toLowerCase());
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      keysRef.current.delete(event.key.toLowerCase());
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    // ---------- loop ----------
    let lastTime = performance.now();
    let elapsed = 0;
    let velocityX = 0;
    let velocityZ = 0;
    engine.runRenderLoop(() => {
      const now = performance.now();
      const delta = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;
      elapsed += delta;

      const keys = keysRef.current;
      const keyboardX = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0);
      const keyboardY = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0);
      const inputX = clamp(movementRef.current.x + keyboardX, -1, 1);
      const inputY = clamp(movementRef.current.y + keyboardY, -1, 1);
      const magnitude = Math.min(1, Math.hypot(inputX, inputY));
      const strength = magnitude < DEAD_ZONE ? 0 : (magnitude - DEAD_ZONE) / (1 - DEAD_ZONE);
      const speed = MOVE_SPEED * Math.pow(strength, 1.1);
      const yaw = camera.rotation.y;
      let targetX = 0;
      let targetZ = 0;
      if (strength > 0) {
        const dirX = inputX / magnitude;
        const dirY = inputY / magnitude;
        targetX = (Math.sin(yaw) * dirY + Math.cos(yaw) * dirX) * speed;
        targetZ = (Math.cos(yaw) * dirY - Math.sin(yaw) * dirX) * speed;
      }
      const blend = 1 - Math.exp(-delta * 12);
      velocityX += (targetX - velocityX) * blend;
      velocityZ += (targetZ - velocityZ) * blend;
      camera.cameraDirection.set(velocityX * delta, 0, velocityZ * delta);
      camera.position.y = EYE_HEIGHT;

      // smooth slow flicker: two low-frequency sines, +-5%, no per-frame randomness
      const wobble = Math.sin(elapsed * Math.PI * 2 * 0.7) * 0.6 + Math.sin(elapsed * Math.PI * 2 * 1.9 + 1.7) * 0.4;
      for (const entry of flickerLights) entry.light.intensity = entry.base * (1 + 0.05 * wobble);
      scene.render();
    });

    const resize = (): void => engine.resize();
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', clearPointer);
      canvas.removeEventListener('pointercancel', clearPointer);
      engine.dispose();
    };
  }, []);

  const updateJoystick = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const radius = bounds.width * 0.32;
    const centerX = bounds.left + bounds.width / 2;
    const centerY = bounds.top + bounds.height / 2;
    const x = event.clientX - centerX;
    const y = event.clientY - centerY;
    const distance = Math.hypot(x, y);
    const scale = distance > radius ? radius / distance : 1;
    const next = { x: x * scale, y: y * scale };
    movementRef.current = { x: next.x / radius, y: -next.y / radius };
    setJoystick(next);
  };

  const resetJoystick = (): void => {
    joystickActiveRef.current = false;
    movementRef.current = { x: 0, y: 0 };
    setJoystick({ x: 0, y: 0 });
  };

  const enterGame = async (): Promise<void> => {
    try {
      await document.documentElement.requestFullscreen?.();
      const orientation = screen.orientation as ScreenOrientation & { lock?: (orientation: string) => Promise<void> };
      await orientation.lock?.('landscape');
    } catch {
      // Browsers can deny fullscreen or orientation until a later gesture.
    }
    setStarted(true);
  };

  return (
    <main className="game-shell">
      <canvas ref={canvasRef} className="game-canvas" aria-label="Haunted bedroom game view" />
      <div className="vignette" style={{ background: 'radial-gradient(ellipse at center, transparent 55%, rgba(0, 0, 0, 0.2) 80%, rgba(0, 0, 0, 0.4) 100%)' }} />
      <div className="hud" aria-hidden="true">
        <div className="hud-brand">THE NIGHT HOUSE <span>/</span> ROOM 03</div>
        <div className="hud-status"><i /> LIVE EXPLORATION</div>
      </div>
      <div className="look-hint" aria-hidden="true">DRAG RIGHT SIDE TO LOOK</div>
      <div
        className={`joystick ${joystickActiveRef.current ? 'is-active' : ''}`}
        onPointerDown={(event) => {
          event.stopPropagation();
          joystickActiveRef.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          updateJoystick(event);
        }}
        onPointerMove={(event) => {
          event.stopPropagation();
          if (joystickActiveRef.current) updateJoystick(event);
        }}
        onPointerUp={(event) => {
          event.stopPropagation();
          resetJoystick();
        }}
        onPointerCancel={resetJoystick}
        onLostPointerCapture={resetJoystick}
      >
        <div className="joystick-ring" />
        <div className="joystick-thumb" style={{ transform: `translate(calc(-50% + ${joystick.x}px), calc(-50% + ${joystick.y}px))` }} />
        <div className="joystick-label">RUN</div>
      </div>
      <div className="movement-hint" aria-hidden="true">MOVE</div>
      {!started && (
        <section className="intro-card">
          <div className="eyebrow">A QUIET ROOM · 02:17 AM</div>
          <h1>Something is still awake.</h1>
          <p>Explore the bedroom. Keep moving. The house remembers every sound.</p>
          <button type="button" onClick={enterGame}>Enter the room</button>
          <div className="intro-controls"><span>W A S D / joystick</span><span>drag right side to look</span></div>
        </section>
      )}
      <div className="orientation-note">Rotate your phone to landscape to enter the room.</div>
    </main>
  );
}

export default App;
