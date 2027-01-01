// ============================================================
// VoxelNetherSpace.ts —— 仿《我的世界》方块子空间（地狱传送门进出）
// ============================================================
// 玩家：主角（原贴图立绘）+ 自由移动/挖掘/放置方块；敌人：旧敌军名册素材 + 旧式索敌追击攻击逻辑。
// 返回：方块世界内走到紫色地狱传送门自动离开；大世界对应位置也有传送门进入。

import * as THREE from 'three';
import {SpaceFaceMask} from '../SpaceFaceMask';
import { ArenaSpaceBase, type ArenaTarget } from '../ArenaSpaceBase';
import type { SpaceHost, SpaceOpenOptions, SpaceEnemyDef } from '../SpaceTypes';
import { VoxelEnemyActor, type VoxelEnemyWorld } from './VoxelEnemyActor';
import { compositeFrameToCanvas } from '../../../fx/tex/ftxComposite';
import type { FtxAsset } from '../../../vendor/player/FtxAsset';
import './voxel.css';

const BLOCK = {
  AIR: 0, GRASS: 1, DIRT: 2, STONE: 3, LOG: 4, LEAVES: 5,
  PLANKS: 6, OBSIDIAN: 7, NETHERRACK: 8, GLOWSTONE: 9, PORTAL: 10,
} as const;
type BlockId = typeof BLOCK[keyof typeof BLOCK];

interface BlockInfo {
  id: BlockId;
  name: string;
  color: string;
  texture: (g: CanvasRenderingContext2D) => void;
}

const BLOCK_INFOS: BlockInfo[] = [
  { id: BLOCK.GRASS, name: '草方块', color: '#5f9c45', texture: g => { g.fillStyle = '#6da84e'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 40; i++) { g.fillStyle = Math.random() < 0.5 ? '#5b9342' : '#7ab85a'; g.fillRect((i * 7) % 16, (i * 11) % 16, 2, 2); } } },
  { id: BLOCK.DIRT, name: '泥土', color: '#7c5a3b', texture: g => { g.fillStyle = '#7b5839'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 36; i++) { g.fillStyle = i % 2 ? '#6c4c31' : '#8d6844'; g.fillRect((i * 5) % 16, (i * 9) % 16, 2, 2); } } },
  { id: BLOCK.STONE, name: '石头', color: '#7c8289', texture: g => { g.fillStyle = '#7c828a'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 30; i++) { g.fillStyle = i % 3 ? '#6d737b' : '#8e959d'; g.fillRect((i * 6) % 16, (i * 13) % 16, 3, 2); } } },
  { id: BLOCK.LOG, name: '原木', color: '#7a5a32', texture: g => { g.fillStyle = '#6f4f2c'; g.fillRect(0, 0, 16, 16); for (let x = 2; x < 16; x += 4) { g.fillStyle = '#8a6439'; g.fillRect(x, 0, 2, 16); } g.fillStyle = '#5a3e22'; g.fillRect(0, 3, 16, 1); g.fillRect(0, 11, 16, 1); } },
  { id: BLOCK.LEAVES, name: '树叶', color: '#3f7a37', texture: g => { g.fillStyle = '#3d7234'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 46; i++) { g.fillStyle = i % 3 === 0 ? '#2d5c27' : i % 3 === 1 ? '#56944a' : '#68a85a'; g.fillRect((i * 3) % 16, (i * 7) % 16, 2, 2); } } },
  { id: BLOCK.PLANKS, name: '木板', color: '#b58a52', texture: g => { g.fillStyle = '#b48a54'; g.fillRect(0, 0, 16, 16); g.fillStyle = '#97703f'; for (let y = 0; y < 16; y += 4) g.fillRect(0, y, 16, 1); g.fillRect(7, 0, 1, 4); g.fillRect(3, 4, 1, 4); g.fillRect(12, 4, 1, 4); g.fillRect(6, 8, 1, 4); g.fillRect(1, 12, 1, 4); g.fillRect(11, 12, 1, 4); } },
  { id: BLOCK.OBSIDIAN, name: '黑曜石', color: '#1e172c', texture: g => { g.fillStyle = '#1d1529'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 24; i++) { g.fillStyle = i % 2 ? '#332650' : '#120d1c'; g.fillRect((i * 5) % 16, (i * 7) % 16, 2, 2); } } },
  { id: BLOCK.NETHERRACK, name: '下界岩', color: '#6d2f2d', texture: g => { g.fillStyle = '#6b2e2c'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 36; i++) { g.fillStyle = i % 2 ? '#8a3a35' : '#4d1e20'; g.fillRect((i * 7) % 16, (i * 5) % 16, 2, 2); } } },
  { id: BLOCK.GLOWSTONE, name: '荧石', color: '#e8c65a', texture: g => { g.fillStyle = '#e6bd54'; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 24; i++) { g.fillStyle = i % 2 ? '#fff1a8' : '#c39235'; g.fillRect((i * 5) % 16, (i * 11) % 16, 3, 3); } } },
  { id: BLOCK.PORTAL, name: '地狱传送门', color: '#9b4dff', texture: g => { const gr = g.createLinearGradient(0, 0, 16, 16); gr.addColorStop(0, '#7a2dff'); gr.addColorStop(0.5, '#d36bff'); gr.addColorStop(1, '#5a1fd6'); g.fillStyle = gr; g.fillRect(0, 0, 16, 16); for (let i = 0; i < 18; i++) { g.fillStyle = '#f3d6ff88'; g.fillRect((i * 5) % 16, (i * 7) % 16, 2, 2); } } },
];

const BLOCK_ITEM_ID: Record<number, string> = {
  [BLOCK.GRASS]: 'voxel_grass',
  [BLOCK.DIRT]: 'voxel_dirt',
  [BLOCK.STONE]: 'voxel_stone',
  [BLOCK.LOG]: 'voxel_log',
  [BLOCK.LEAVES]: 'voxel_leaves',
  [BLOCK.PLANKS]: 'voxel_planks',
  [BLOCK.NETHERRACK]: 'voxel_netherrack',
  [BLOCK.GLOWSTONE]: 'voxel_glowstone',
};
export const VOXEL_BLOCK_ITEM_IDS: readonly string[] = Object.values(BLOCK_ITEM_ID);
const ITEM_BLOCK_ID: Record<string, number> = Object.fromEntries(
  Object.entries(BLOCK_ITEM_ID).map(([blockId, itemId]) => [itemId, Number(blockId)]),
);

const HOTBAR: BlockId[] = [
  BLOCK.GRASS, BLOCK.DIRT, BLOCK.STONE, BLOCK.LOG, BLOCK.LEAVES,
  BLOCK.PLANKS, BLOCK.NETHERRACK, BLOCK.OBSIDIAN, BLOCK.GLOWSTONE,
];

interface VoxelHit { ix: number; iy: number; iz: number; nx: number; ny: number; nz: number; dist: number; id: BlockId; }

const W = 28, H = 8, D = 28;
const HALF_X = W / 2, HALF_Z = D / 2;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const hash2 = (x: number, z: number): number => {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const SOLID: readonly boolean[] = [false, true, true, true, true, true, true, true, true, true, false];

class VoxelNetherSpace extends ArenaSpaceBase {
  readonly id = 'voxel_nether';
  readonly title = '方块下界 · 挖掘空间';
  private readonly grid = new Uint8Array(W * H * D);
  private readonly blockMeshes = new Map<BlockId, THREE.InstancedMesh>();
  private readonly counts: Record<number, number> = {};
  private readonly dummy = new THREE.Object3D();
  private highlight!: THREE.LineSegments;
  private selected = 0;
  private mineCooldown = 0;
  private mined = 0;
  private placed = 0;
  private defeatedEnemies = 0;
  private enemyActors: VoxelEnemyActor[] = [];
  private exitPortalCenter = new THREE.Vector3(0, 5.5, -9.5);
  private exiting = false;
  private protagonistSprite: THREE.Mesh | null = null;
  private faceMask:SpaceFaceMask|null=null;
  private protagonistTexDispose: (() => void) | null = null;
  private protagonistHeight = 2.3;
  private shadowSprite: THREE.Mesh | null = null;

  private hudMined!: HTMLElement;
  private hudPlaced!: HTMLElement;
  private hudEnemies!: HTMLElement;
  private hudPortal!: HTMLElement;
  private hotbarRoot: HTMLDivElement | null = null;
  private hotbarSlots: HTMLDivElement[] = [];

  constructor(opts: SpaceOpenOptions) {
    super(opts, {
      background: 0x150b1b,
      fog: 0x21101f,
      floorA: '#2a1c25', floorB: '#20141d',
      wall: 0x26182b, wallTrim: 0x9b4dff, accent: 0xc26bff,
      ambient: 0xe0b8d8, sun: 0xffd6a8,
    }, 'WASD 移动 · 左键挖方块/打敌人 · 右键放置 · 1-9 选方块 · 走进紫色传送门返回');
  }

  protected override readonly halfX = HALF_X;
  protected override readonly halfZ = HALF_Z;

  // ---------- 方块的读写 ----------
  private index(ix: number, iy: number, iz: number): number {
    return (iy * D + iz) * W + ix;
  }
  private inBounds(ix: number, iy: number, iz: number): boolean {
    return ix >= 0 && ix < W && iy >= 0 && iy < H && iz >= 0 && iz < D;
  }
  private getBlock(ix: number, iy: number, iz: number): number {
    if (!this.inBounds(ix, iy, iz)) return 0;
    return this.grid[this.index(ix, iy, iz)]!;
  }
  private setBlock(ix: number, iy: number, iz: number, id: number): void {
    if (!this.inBounds(ix, iy, iz)) return;
    this.grid[this.index(ix, iy, iz)] = id;
  }
  private cellFromWorld(x: number, z: number): { ix: number; iz: number } {
    return { ix: Math.floor(x + HALF_X), iz: Math.floor(z + HALF_Z) };
  }
  private columnTop(ix: number, iz: number): number {
    if (ix < 0 || ix >= W || iz < 0 || iz >= D) return 0;
    for (let iy = H - 1; iy >= 0; iy--) {
      const id = this.getBlock(ix, iy, iz);
      if (SOLID[id] === true) return iy + 1;
    }
    return 0;
  }
  /** 可站立地面高度：从底部连续实心柱顶（忽略悬空树叶/传送门横梁，避免走进传送门被顶到框顶）。 */
  private standTop(ix: number, iz: number): number {
    if (ix < 0 || ix >= W || iz < 0 || iz >= D) return 0;
    let iy = 0;
    while (iy < H && SOLID[this.getBlock(ix, iy, iz)] === true) iy++;
    return iy;
  }
  protected override groundHeightAt(x: number, z: number): number {
    const { ix, iz } = this.cellFromWorld(x, z);
    return this.standTop(ix, iz);
  }

  // ---------- 场景构建 ----------
  protected override buildEnvironment(): void {
    this.buildLights();
    this.generateWorld();
    this.buildBlockMeshes();
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.015, 1.015, 1.015));
    this.highlight = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0xfff2a8, transparent: true, opacity: 0.95, depthTest: false }));
    this.highlight.visible = false;
    this.highlight.renderOrder = 20;
    this.scene.add(this.highlight);
    const portalLight = new THREE.PointLight(0xb24dff, 22, 18, 2);
    portalLight.position.set(this.exitPortalCenter.x, this.exitPortalCenter.y + 0.5, this.exitPortalCenter.z + 1.2);
    this.scene.add(portalLight);
  }

  private generateWorld(): void {
    for (let iz = 0; iz < D; iz++) {
      for (let ix = 0; ix < W; ix++) {
        const wx = ix - HALF_X, wz = iz - HALF_Z;
        let h = 3 + Math.floor(1.35 + Math.sin(ix * 0.42) * 0.75 + Math.cos(iz * 0.36) * 0.7 + hash2(ix, iz) * 1.1);
        h = clamp(h, 2, 5);
        const nearSpawn = Math.abs(wx) <= 3 && wz >= 5 && wz <= 12;
        const nearPortal = Math.abs(wx) <= 3 && wz >= -13 && wz <= -6;
        if (nearSpawn || nearPortal) h = 4;
        for (let iy = 0; iy < h; iy++) {
          let id: number = BLOCK.STONE;
          if (iy === h - 1) id = nearPortal ? BLOCK.GRASS : (hash2(ix * 3, iz * 3) > 0.82 ? BLOCK.NETHERRACK : BLOCK.GRASS);
          else if (iy >= h - 3) id = hash2(ix + 7, iz + 13) > 0.86 ? BLOCK.NETHERRACK : BLOCK.DIRT;
          this.setBlock(ix, iy, iz, id);
        }
      }
    }
    // 树（避开出生点与传送门）
    for (let i = 0; i < 16; i++) {
      const wx = Math.round((hash2(i * 3.1, 9.7) * 2 - 1) * 10);
      const wz = Math.round((hash2(7.3, i * 2.7) * 2 - 1) * 10);
      if (Math.abs(wx) <= 4 || (Math.abs(wx) <= 3 && wz < -4)) continue;
      const { ix, iz } = this.cellFromWorld(wx, wz);
      const base = this.columnTop(ix, iz);
      if (base <= 0 || base + 5 > H) continue;
      for (let ly = 0; ly < 4; ly++) this.setBlock(ix, base + ly, iz, BLOCK.LOG);
      const cy = base + 4;
      for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) {
        if (dx === 0 && dz === 0) continue;
        if (Math.abs(dx) === 2 && Math.abs(dz) === 2 && hash2(dx + wx, dz + wz) < 0.5) continue;
        if (this.getBlock(ix + dx, cy, iz + dz) === 0) this.setBlock(ix + dx, cy, iz + dz, BLOCK.LEAVES);
      }
      if (this.getBlock(ix, cy + 1, iz) === 0) this.setBlock(ix, cy + 1, iz, BLOCK.LEAVES);
    }
    // 少量荧石/下界岩矿点
    for (let i = 0; i < 10; i++) {
      const ix = Math.floor(hash2(i * 5.2, 1.1) * W);
      const iz = Math.floor(hash2(2.4, i * 6.3) * D);
      const top = this.columnTop(ix, iz);
      if (top > 1 && top < H) this.setBlock(ix, top - 1, iz, i % 3 === 0 ? BLOCK.GLOWSTONE : BLOCK.NETHERRACK);
    }
    // 返回传送门：黑曜石框架 4×4（内部 2×3 紫门），面朝 +Z，位于 z=-9.5 附近。
    const baseY = 4;
    const pzCell = 4; // 世界 z = 4 - 14 = -10..-9
    for (let iy = baseY; iy <= baseY + 3; iy++) {
      this.setBlock(12, iy, pzCell, BLOCK.OBSIDIAN);
      this.setBlock(15, iy, pzCell, BLOCK.OBSIDIAN);
    }
    this.setBlock(13, baseY + 3, pzCell, BLOCK.OBSIDIAN);
    this.setBlock(14, baseY + 3, pzCell, BLOCK.OBSIDIAN);
    for (let iy = baseY; iy <= baseY + 2; iy++) {
      this.setBlock(13, iy, pzCell, BLOCK.PORTAL);
      this.setBlock(14, iy, pzCell, BLOCK.PORTAL);
    }
    this.exitPortalCenter.set(0, baseY + 1.45, -9.5);
    // 初始物品栏
    this.counts[BLOCK.GRASS] = 24;
    this.counts[BLOCK.DIRT] = 24;
    this.counts[BLOCK.STONE] = 32;
    this.counts[BLOCK.LOG] = 16;
    this.counts[BLOCK.LEAVES] = 16;
    this.counts[BLOCK.PLANKS] = 24;
    this.counts[BLOCK.NETHERRACK] = 16;
    this.counts[BLOCK.OBSIDIAN] = 8;
    this.counts[BLOCK.GLOWSTONE] = 12;
  }

  private buildBlockMeshes(): void {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const info of BLOCK_INFOS) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const g = canvas.getContext('2d')!;
      info.texture(g);
      const tex = new THREE.CanvasTexture(canvas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = info.id === BLOCK.PORTAL
        ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false, toneMapped: false })
        : new THREE.MeshLambertMaterial({ map: tex });
      const mesh = new THREE.InstancedMesh(geo, mat, W * H * D);
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.blockMeshes.set(info.id, mesh);
    }
    this.rebuildBlockMeshes();
  }

  private rebuildBlockMeshes(): void {
    const countMap = new Map<number, number>();
    for (let iy = 0; iy < H; iy++) for (let iz = 0; iz < D; iz++) for (let ix = 0; ix < W; ix++) {
      const id = this.getBlock(ix, iy, iz);
      if (id === 0) continue;
      const mesh = this.blockMeshes.get(id as BlockId);
      if (!mesh) continue;
      const n = countMap.get(id) ?? 0;
      if (n >= W * H * D) continue;
      this.dummy.position.set(ix - HALF_X + 0.5, iy + 0.5, iz - HALF_Z + 0.5);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(n, this.dummy.matrix);
      countMap.set(id, n + 1);
    }
    for (const [id, mesh] of this.blockMeshes) {
      mesh.count = countMap.get(id) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  protected override decoratePlayer(root: THREE.Group): void {
    const asset = this.opts.protagonistAsset ?? null;
    if (!asset) return;
    try {
      const canvas = compositeFrameToCanvas(asset as unknown as FtxAsset, 0, { alpha: 'continuous' });
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      const h = 2.35;
      const w = h * (canvas.width / Math.max(1, canvas.height));
      this.protagonistHeight = h;
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide, toneMapped: false });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1,1), mat);
      mesh.renderOrder = 6;
      this.scene.add(mesh);
      mesh.scale.set(w,h,1);
      this.protagonistSprite = mesh;
      this.faceMask=new SpaceFaceMask(this.scene,mesh,this.opts.session);
      this.protagonistTexDispose = () => { tex.dispose(); mat.dispose(); mesh.geometry.dispose(); };
      root.visible = false;
      this.shadowSprite = new THREE.Mesh(
        new THREE.CircleGeometry(0.55, 20),
        new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.4, depthWrite: false }),
      );
      this.shadowSprite.rotation.x = -Math.PI / 2;
      this.scene.add(this.shadowSprite);
    } catch (err) {
      console.warn('[方块空间] 主角素材贴图失败，使用占位角色', err);
    }
  }

  // ---------- 碰撞/地面 ----------
  protected override resolveCircle(pos: THREE.Vector3, radius: number): void {
    for (let pass = 0; pass < 2; pass++) {
      const ix0 = Math.floor(pos.x - radius + HALF_X), ix1 = Math.floor(pos.x + radius + HALF_X);
      const iz0 = Math.floor(pos.z - radius + HALF_Z), iz1 = Math.floor(pos.z + radius + HALF_Z);
      const y0 = Math.floor(pos.y + 0.04), y1 = Math.floor(pos.y + 1.68);
      for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
        let blocked = false;
        for (let iy = y0; iy <= y1; iy++) {
          if (!this.inBounds(ix, iy, iz)) continue;
          if (SOLID[this.getBlock(ix, iy, iz)] !== true) continue;
          // 一格台阶不挡路（交给地面高度抬升）；高墙/悬空块/传送门柱/树都挡
          if (iy + 1 <= pos.y + 1.05) continue;
          blocked = true; break;
        }
        if (!blocked) continue;
        const x0 = ix - HALF_X, x1 = x0 + 1, z0 = iz - HALF_Z, z1 = z0 + 1;
        const cx = clamp(pos.x, x0, x1), cz = clamp(pos.z, z0, z1);
        let dx = pos.x - cx, dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2), push = radius - d;
          pos.x += (dx / d) * push; pos.z += (dz / d) * push;
        } else {
          const l = pos.x - x0, r = x1 - pos.x, t = pos.z - z0, b = z1 - pos.z;
          const m = Math.min(l, r, t, b);
          if (m === l) pos.x = x0 - radius;
          else if (m === r) pos.x = x1 + radius;
          else if (m === t) pos.z = z0 - radius;
          else pos.z = z1 + radius;
        }
      }
    }
    pos.x = clamp(pos.x, -HALF_X + 0.55, HALF_X - 0.55);
    pos.z = clamp(pos.z, -HALF_Z + 0.55, HALF_Z - 0.55);
  }

  protected override isObstacle(x: number, z: number, radius: number): boolean {
    if (x < -HALF_X + radius || x > HALF_X - radius || z < -HALF_Z + radius || z > HALF_Z - radius) return true;
    const { ix, iz } = this.cellFromWorld(x, z);
    return this.standTop(ix, iz) > 0;
  }

  private isBlocked(x: number, z: number, feetY: number, radius: number): boolean {
    if (x < -HALF_X + radius || x > HALF_X - radius || z < -HALF_Z + radius || z > HALF_Z - radius) return true;
    const ix0 = Math.floor(x - radius + HALF_X), ix1 = Math.floor(x + radius + HALF_X);
    const iz0 = Math.floor(z - radius + HALF_Z), iz1 = Math.floor(z + radius + HALF_Z);
    const y0 = Math.floor(feetY + 0.04), y1 = Math.floor(feetY + 1.7);
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      for (let iy = y0; iy <= y1; iy++) {
        if (!this.inBounds(ix, iy, iz)) continue;
        if (SOLID[this.getBlock(ix, iy, iz)] !== true) continue;
        if (iy + 1 <= feetY + 1.05) continue;
        return true;
      }
    }
    return false;
  }

  protected override rayArenaDistance(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): number {
    const hit = this.traceBlock(origin, dir, maxDist);
    return hit ? hit.dist : maxDist;
  }

  // ---------- 目标/敌人 ----------
  protected createTargets(): ArenaTarget[] {
    const fallback: SpaceEnemyDef[] = [
      { id: 'voxel_melee', name: '下界巡逻兵', asset: null, hp: 45, attackPower: 6, attackType: 'melee', scale: 1 },
      { id: 'voxel_ranged', name: '下界射手', asset: null, hp: 35, attackPower: 7, attackType: 'ranged', scale: 0.95 },
    ];
    const defs: SpaceEnemyDef[] = (this.opts.enemies && this.opts.enemies.length > 0 ? this.opts.enemies : fallback).slice(0, 4);
    const world: VoxelEnemyWorld = {
      groundHeightAt: (x, z) => this.groundHeightAt(x, z),
      isBlocked: (x, z, feetY, radius) => this.isBlocked(x, z, feetY, radius),
      randomSpawn: () => {
        for (let k = 0; k < 24; k++) {
          const x = (Math.random() * 2 - 1) * (HALF_X - 2.2);
          const z = (Math.random() * 2 - 1) * (HALF_Z - 2.2);
          if (Math.hypot(x - this.playerPos.x, z - this.playerPos.z) < 5.5) continue;
          if (Math.hypot(x - this.exitPortalCenter.x, z - this.exitPortalCenter.z) < 4.5) continue;
          if (this.isBlocked(x, z, this.groundHeightAt(x, z) - 0.01, 0.5)) continue;
          return { x, z };
        }
        return { x: -6, z: 5 };
      },
    };
    const spawns = [[-7, 4], [7, 5], [-5, -4], [6, -3], [-9, -1], [9, 0]];
    const actors: VoxelEnemyActor[] = [];
    for (let i = 0; i < Math.min(5, spawns.length); i++) {
      const def = defs[i % defs.length]!;
      const [x, z] = spawns[i]! as [number, number];
      const actor = new VoxelEnemyActor(this.scene, world, def, x, z, i);
      actors.push(actor);
    }
    this.enemyActors = actors;
    return actors;
  }

  // ---------- 方块弹药 <-> 背包（有主世界系统时走 ItemManager，独立预览用本地计数） ----------
  private blockItemCount(id: number): number {
    const sys = this.opts.systems;
    if (sys) {
      const itemId = BLOCK_ITEM_ID[id];
      return itemId ? sys.getItemCount(itemId) : 0;
    }
    return this.counts[id] ?? 0;
  }
  private giveBlockItem(id: number, count: number): boolean {
    const sys = this.opts.systems;
    if (sys) {
      const itemId = BLOCK_ITEM_ID[id];
      if (!itemId) return false;
      return sys.grantItem(itemId, count);
    }
    this.counts[id] = (this.counts[id] ?? 0) + count;
    return true;
  }
  private takeBlockItem(id: number): boolean {
    const sys = this.opts.systems;
    if (sys) {
      const itemId = BLOCK_ITEM_ID[id];
      if (!itemId) return false;
      return sys.removeItem(itemId, 1);
    }
    if ((this.counts[id] ?? 0) <= 0) return false;
    this.counts[id] = (this.counts[id] ?? 1) - 1;
    return true;
  }
  private selectedBlockAmmo(): number | null {
    const sys = this.opts.systems;
    if (sys) {
      const itemId = sys.getSelectedItemId();
      return itemId ? (ITEM_BLOCK_ID[itemId] ?? null) : null;
    }
    return HOTBAR[this.selected] ?? null;
  }

  // ---------- HUD ----------
  protected buildHudPanels(hud: HTMLElement): void {
    const info = document.createElement('div');
    info.className = 'bf-panel bf-top-left';
    info.innerHTML = `
      <h4>方块下界 · 挖掘空间</h4>
      <div class="bf-kv"><span>已挖掘方块</span><b data-k="mined">0</b></div>
      <div class="bf-kv"><span>已放置方块</span><b data-k="placed">0</b></div>
      <div class="bf-kv"><span>已击败敌人</span><b data-k="enemies">0</b></div>
      <div class="bf-kv"><span>返回传送门</span><b data-k="portal">--</b></div>
    `;
    hud.appendChild(info);
    const help = document.createElement('div');
    help.className = 'bf-bottom-right';
    help.innerHTML = this.opts.systems
      ? 'WASD 移动 · 空格跳跃 · 鼠标视角 · Shift 冲刺 · Alt+滚轮缩放<br>左键：挖方块（进背包/快捷栏） / 瞄准敌人射击 · 右键：放置选中方块弹药<br>1-6 选快捷栏方块/道具 · 滚轮切换 · Tab 背包 · F 使用选中道具<br>走进紫色地狱传送门返回主世界'
      : 'WASD 移动 · 空格跳跃 · 鼠标视角 · Shift 冲刺<br>左键：挖方块 / 瞄准敌人射击 · 右键：放置当前方块<br>[ ] 选方块<br>走进紫色地狱传送门返回主世界';
    hud.appendChild(help);
    if (this.opts.systems) {
      // 方块作为特殊弹药存进行囊/快捷栏，由主世界快捷栏统一显示与 1~6 选择。
      const q = (k: string): HTMLElement => info.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
      this.hudMined = q('mined'); this.hudPlaced = q('placed'); this.hudEnemies = q('enemies'); this.hudPortal = q('portal');
      return;
    }
    const hotbar = document.createElement('div');
    hotbar.className = 'vf-hotbar';
    for (let i = 0; i < HOTBAR.length; i++) {
      const id = HOTBAR[i]!;
      const slot = document.createElement('div');
      slot.className = 'vf-slot';
      slot.dataset.slot = String(i);
      const blockInfo = BLOCK_INFOS.find(b => b.id === id)!;
      slot.innerHTML = `<i style="background:${blockInfo.color}"></i><span class="vf-key">${i + 1}</span><b class="vf-count">0</b><em>${blockInfo.name}</em>`;
      hotbar.appendChild(slot);
      this.hotbarSlots.push(slot);
    }
    hud.appendChild(hotbar);
    this.hotbarRoot = hotbar;
    const q = (k: string): HTMLElement => info.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
    this.hudMined = q('mined');
    this.hudPlaced = q('placed');
    this.hudEnemies = q('enemies');
    this.hudPortal = q('portal');
  }

  protected override updateHud(_dt: number): void {
    this.hudMined.textContent = String(this.mined);
    this.hudPlaced.textContent = String(this.placed);
    const dead = this.enemyActors.reduce((n, a) => n + (a.defeated ? 1 : 0), 0);
    this.defeatedEnemies = dead;
    this.hudEnemies.textContent = `${dead} / ${this.enemyActors.length}`;
    const pd = Math.hypot(this.playerPos.x - this.exitPortalCenter.x, this.playerPos.z - this.exitPortalCenter.z);
    this.hudPortal.textContent = `${pd.toFixed(1)}m`;
    if (this.hotbarRoot) {
      for (let i = 0; i < HOTBAR.length; i++) {
        const slot = this.hotbarSlots[i]!;
        const id = HOTBAR[i]!;
        slot.classList.toggle('selected', i === this.selected);
        const cnt = slot.querySelector<HTMLElement>('.vf-count');
        const n = this.counts[id] ?? 0;
        if (cnt) cnt.textContent = String(n);
        slot.classList.toggle('empty', n <= 0);
      }
    }
  }

  // ---------- 方块射线 / 挖掘 / 放置 ----------
  private traceBlock(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): VoxelHit | null {
    let x = Math.floor(origin.x + HALF_X);
    let y = Math.floor(origin.y);
    let z = Math.floor(origin.z + HALF_Z);
    const stepX = dir.x > 1e-7 ? 1 : dir.x < -1e-7 ? -1 : 0;
    const stepY = dir.y > 1e-7 ? 1 : dir.y < -1e-7 ? -1 : 0;
    const stepZ = dir.z > 1e-7 ? 1 : dir.z < -1e-7 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(1 / dir.x) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / dir.y) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(1 / dir.z) : Infinity;
    let tMaxX = stepX === 0 ? Infinity : ((stepX > 0 ? x + 1 : x) - (origin.x + HALF_X)) / dir.x;
    let tMaxY = stepY === 0 ? Infinity : ((stepY > 0 ? y + 1 : y) - origin.y) / dir.y;
    let tMaxZ = stepZ === 0 ? Infinity : ((stepZ > 0 ? z + 1 : z) - (origin.z + HALF_Z)) / dir.z;
    let nx = 0, ny = 0, nz = 0;
    let t = 0;
    for (let i = 0; i < 160 && t <= maxDist; i++) {
      if (this.inBounds(x, y, z)) {
        const id = this.getBlock(x, y, z) as BlockId;
        if (id !== BLOCK.AIR) return { ix: x, iy: y, iz: z, nx, ny, nz, dist: t, id };
      }
      if (tMaxX <= tMaxY && tMaxX <= tMaxZ) {
        t = tMaxX; tMaxX += tDeltaX; x += stepX; nx = -stepX; ny = 0; nz = 0;
      } else if (tMaxY <= tMaxZ) {
        t = tMaxY; tMaxY += tDeltaY; y += stepY; nx = 0; ny = -stepY; nz = 0;
      } else {
        t = tMaxZ; tMaxZ += tDeltaZ; z += stepZ; nx = 0; ny = 0; nz = -stepZ;
      }
      if (t > maxDist) break;
      if (y < 0 && dir.y < 0) break;
      if (y >= H && dir.y > 0) break;
    }
    return null;
  }

  private cameraRay(): { origin: THREE.Vector3; dir: THREE.Vector3 } {
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    return { origin: this.camera.position.clone(), dir };
  }

  private pickEnemy(): { dist: number; target: ArenaTarget } | null {
    const { origin, dir } = this.cameraRay();
    this.raycasterSet(origin, dir, 60);
    let best: { dist: number; target: ArenaTarget } | null = null;
    for (const target of this.targets) {
      if (!target.active) continue;
      const hit = target.hitTest(this.getRaycaster(), 60);
      if (hit && (!best || hit.distance < best.dist)) best = { dist: hit.distance, target };
    }
    return best;
  }

  private rayHelper = new THREE.Raycaster();
  private raycasterSet(o: THREE.Vector3, d: THREE.Vector3, far: number): void {
    this.rayHelper.set(o, d);
    this.rayHelper.far = far;
  }
  private getRaycaster(): THREE.Raycaster { return this.rayHelper; }

  private updateHighlight(hit: VoxelHit | null): void {
    if (!hit || hit.id === BLOCK.PORTAL) {
      this.highlight.visible = false;
      return;
    }
    this.highlight.visible = true;
    this.highlight.position.set(hit.ix - HALF_X + 0.5, hit.iy + 0.5, hit.iz - HALF_Z + 0.5);
  }

  protected override updateCombat(dt: number): void {
    this.score.step(dt);
    this.mineCooldown = Math.max(0, this.mineCooldown - dt);
    if (this.ended) return;
    const { origin, dir } = this.cameraRay();
    // 统一用屏幕中心准星（相机射线）；第三人称相机在身后，方块交互距离扩到 10.5 以覆盖 5m 身位+6m 手长
    const blockHit = this.traceBlock(origin, dir, 10.5);
    this.updateHighlight(blockHit);
    if (this.input.consumePlace()) this.placeBlock(blockHit);
    if (this.exiting) return;

    const enemy = this.pickEnemy();
    const enemyCloser = enemy && (!blockHit || enemy.dist < blockHit.dist);
    if (this.input.attackHeld) {
      if (enemyCloser && this.score.ready) {
        const stats = this.stats();
        if (this.score.fire(stats)) this.castPlayerShot(stats);
      } else if (blockHit && blockHit.id !== BLOCK.PORTAL && blockHit.dist <= 10.3 && this.mineCooldown <= 0) {
        this.mineBlock(blockHit);
        this.mineCooldown = blockHit.id === BLOCK.OBSIDIAN ? 0.45 : 0.15;
      }
    }
  }

  private mineBlock(hit: VoxelHit): void {
    if (hit.id === BLOCK.PORTAL || hit.id === BLOCK.OBSIDIAN || !SOLID[hit.id]) return;
    if (!this.giveBlockItem(hit.id, 1)) return;
    this.setBlock(hit.ix, hit.iy, hit.iz, BLOCK.AIR);
    this.mined++;
    this.rebuildBlockMeshes();
  }

  private placeBlock(hit: VoxelHit | null): void {
    if (!hit) return;
    const px = hit.ix + hit.nx, py = hit.iy + hit.ny, pz = hit.iz + hit.nz;
    if (!this.inBounds(px, py, pz)) return;
    if (this.getBlock(px, py, pz) !== BLOCK.AIR) return;
    const id = this.selectedBlockAmmo();
    if (id === null || id === undefined) return;
    if (this.blockItemCount(id) <= 0) return;
    // 不允许把方块放到玩家身体里
    const wx = px - HALF_X + 0.5, wz = pz - HALF_Z + 0.5;
    if (Math.abs(wx - this.playerPos.x) < 0.9 && Math.abs(wz - this.playerPos.z) < 0.9
      && py >= Math.floor(this.playerPos.y) && py <= Math.floor(this.playerPos.y + 1.8)) return;
    if (!this.takeBlockItem(id)) return;
    this.setBlock(px, py, pz, id);
    this.placed++;
    this.rebuildBlockMeshes();
  }

  // ---------- 每帧同步 ----------
  override mount(root: HTMLElement, host: SpaceHost, opts: SpaceOpenOptions): void {
    super.mount(root, host, opts);
    // 方块世界是持续生存战：主角生命提高，避免 5 个旧敌人围殴瞬间暴毙。
    this.playerMaxHp = 200;
    this.playerHp = 200;
    this.playerPos.set(0, this.groundHeightAt(0, 10), 10);
    this.playerRoot.position.set(0, this.playerPos.y, 10);
  }

  override update(dt: number): void {
    if (!this.opts.systems) {
      if (this.input.consumeKey('BracketLeft')) this.selected = (this.selected + HOTBAR.length - 1) % HOTBAR.length;
      if (this.input.consumeKey('BracketRight')) this.selected = (this.selected + 1) % HOTBAR.length;
    }
    super.update(dt);
    if (this.protagonistSprite) {
      this.protagonistSprite.position.set(this.playerPos.x, this.playerPos.y + this.protagonistHeight * 0.5, this.playerPos.z);
      this.protagonistSprite.quaternion.copy(this.camera.quaternion);
      this.faceMask?.update(dt,this.camera);
      if (this.shadowSprite) {
        this.shadowSprite.position.set(this.playerPos.x, this.playerPos.y + 0.035, this.playerPos.z);
        this.shadowSprite.visible = true;
      }
    }
    if (!this.exiting) {
      const pd = Math.hypot(this.playerPos.x - this.exitPortalCenter.x, this.playerPos.z - this.exitPortalCenter.z);
      if (pd < 1.15 && Math.abs(this.playerPos.y - (this.exitPortalCenter.y - 1.45)) < 2.2) {
        this.exiting = true;
        this.host.cancel();
      }
    }
  }

  override dispose(): void {
    this.protagonistTexDispose?.();
    this.protagonistTexDispose = null;
    this.faceMask?.dispose();this.faceMask=null;
    this.protagonistSprite?.removeFromParent();
    this.protagonistSprite = null;
    this.shadowSprite?.removeFromParent();
    this.shadowSprite = null;
    super.dispose();
  }
}

export function createVoxelNetherSpace(opts: SpaceOpenOptions): VoxelNetherSpace {
  return new VoxelNetherSpace(opts);
}

// 给外部测试/文档引用方块的只读常量（避免魔法数字）。
export const VOXEL_BLOCKS = BLOCK;
export const VOXEL_GRID = { W, H, D };
