// ============================================================
// VoxelWorld.ts —— 仿 Minecraft 方块世界数据 + 实例化渲染 + 射线/碰撞
// ============================================================
// 极简但完整：可挖掘/放置的方块网格、按暴露面重建的 InstancedMesh、像素风程序贴图、
// 下界传送门方块、AABB 行走碰撞和方块射线拾取。无工作台/无合成。

import * as THREE from 'three';

export const BLOCK = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  WOOD: 4,
  LEAVES: 5,
  PLANKS: 6,
  OBSIDIAN: 7,
  NETHERRACK: 8,
  GLOWSTONE: 9,
  PORTAL: 10,
} as const;

export type BlockId = (typeof BLOCK)[keyof typeof BLOCK];

export interface BlockInfo {
  id: BlockId;
  name: string;
  color: number;
  /** 能否被玩家挖掘并进入快捷栏。 */
  mineable: boolean;
  solid: boolean;
}

export const BLOCK_INFO: Record<number, BlockInfo> = {
  [BLOCK.GRASS]: { id: BLOCK.GRASS, name: '草方块', color: 0x5f9f44, mineable: true, solid: true },
  [BLOCK.DIRT]: { id: BLOCK.DIRT, name: '泥土', color: 0x7d5a3c, mineable: true, solid: true },
  [BLOCK.STONE]: { id: BLOCK.STONE, name: '石头', color: 0x7e8790, mineable: true, solid: true },
  [BLOCK.WOOD]: { id: BLOCK.WOOD, name: '原木', color: 0x6b4a2b, mineable: true, solid: true },
  [BLOCK.LEAVES]: { id: BLOCK.LEAVES, name: '树叶', color: 0x3c7a37, mineable: true, solid: true },
  [BLOCK.PLANKS]: { id: BLOCK.PLANKS, name: '木板', color: 0xb28853, mineable: true, solid: true },
  [BLOCK.OBSIDIAN]: { id: BLOCK.OBSIDIAN, name: '黑曜石', color: 0x241a33, mineable: false, solid: true },
  [BLOCK.NETHERRACK]: { id: BLOCK.NETHERRACK, name: '下界岩', color: 0x6e2a30, mineable: true, solid: true },
  [BLOCK.GLOWSTONE]: { id: BLOCK.GLOWSTONE, name: '萤石', color: 0xd8b45a, mineable: true, solid: true },
  [BLOCK.PORTAL]: { id: BLOCK.PORTAL, name: '传送门', color: 0x9b3dff, mineable: false, solid: false },
};

export interface BlockHit {
  x: number; y: number; z: number;
  nx: number; ny: number; nz: number;
  point: THREE.Vector3;
}

const hash3 = (x: number, y: number, z: number, seed: number): number => {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 144665) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
};

export class VoxelWorld {
  readonly sizeX = 36;
  readonly sizeZ = 36;
  readonly sizeY = 20;
  readonly groundTop = 3; // 地表方块 y（顶面 y+0.5=3.5）
  private readonly cells: Uint8Array;
  private mesh: THREE.InstancedMesh | null = null;
  private portalMesh: THREE.InstancedMesh | null = null;
  private coords: number[] = [];
  private readonly geo = new THREE.BoxGeometry(1, 1, 1);
  private readonly pixelTex: THREE.CanvasTexture;
  private readonly opaqueMat: THREE.MeshLambertMaterial;
  readonly portalMat: THREE.MeshBasicMaterial;
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpColor = new THREE.Color();
  readonly halfX = 18;
  readonly halfZ = 18;

  constructor(private readonly seed = 12345) {
    this.cells = new Uint8Array(this.sizeX * this.sizeY * this.sizeZ);
    this.pixelTex = this.makePixelTexture();
    this.opaqueMat = new THREE.MeshLambertMaterial({ map: this.pixelTex, vertexColors: true });
    this.portalMat = new THREE.MeshBasicMaterial({
      color: 0xb14dff, transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
    });
    this.generate();
  }

  private idx(x: number, y: number, z: number): number {
    const ix = x + 18, iz = z + 18;
    if (ix < 0 || ix >= this.sizeX || iz < 0 || iz >= this.sizeZ || y < 0 || y >= this.sizeY) return -1;
    return (y * this.sizeZ + iz) * this.sizeX + ix;
  }

  getBlock(x: number, y: number, z: number): number {
    const i = this.idx(x, y, z);
    return i < 0 ? BLOCK.AIR : this.cells[i]!;
  }

  setBlock(x: number, y: number, z: number, id: number): boolean {
    const i = this.idx(x, y, z);
    if (i < 0) return false;
    this.cells[i] = id;
    return true;
  }

  isSolid(x: number, y: number, z: number): boolean {
    const id = this.getBlock(x, y, z);
    return id !== BLOCK.AIR && !!BLOCK_INFO[id]?.solid;
  }

  /** 最高实心方块顶面高度（世界 y）。 */
  surfaceY(x: number, z: number): number {
    const bx = Math.round(x), bz = Math.round(z);
    for (let y = this.sizeY - 1; y >= 0; y--) {
      if (this.isSolid(bx, y, bz)) return y + 0.5;
    }
    return 0;
  }

  private makePixelTexture(): THREE.CanvasTexture {
    const n = 16;
    const c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d')!;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const v = 205 + Math.floor(hash3(x, y, 7, this.seed) * 50);
      g.fillStyle = `rgb(${v},${v},${v})`;
      g.fillRect(x, y, 1, 1);
    }
    // 像素颗粒边框，让方块面有 Minecraft 式的网格感
    g.fillStyle = 'rgba(0,0,0,0.10)';
    for (let i = 0; i < n; i++) { g.fillRect(i, 0, 1, 1); g.fillRect(i, n - 1, 1, 1); g.fillRect(0, i, 1, 1); g.fillRect(n - 1, i, 1, 1); }
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapNearestFilter;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private generate(): void {
    for (let z = -18; z <= 17; z++) {
      for (let x = -18; x <= 17; x++) {
        const flatten = Math.abs(x) <= 5 && z >= -6 && z <= 9;
        const n = hash3(Math.floor((x + 40) / 4), 0, Math.floor((z + 40) / 4), this.seed);
        const n2 = hash3(x, 3, z, this.seed + 99);
        const hill = Math.max(0, Math.round((n - 0.42) * 9 + (n2 - 0.5) * 2));
        const top = flatten ? this.groundTop : this.groundTop + hill;
        for (let y = 0; y <= top; y++) {
          const id = y === top ? (flatten ? BLOCK.GRASS : BLOCK.GRASS)
            : y >= top - 1 ? BLOCK.DIRT : BLOCK.STONE;
          this.setBlock(x, y, z, id);
        }
        // 树（避开出生/传送门平地）
        if (!flatten && n2 > 0.72 && Math.abs(x) < 16 && Math.abs(z) < 16 && top + 5 < this.sizeY) {
          const h = 3 + Math.floor(hash3(x, 9, z, this.seed) * 2);
          for (let t = 1; t <= h; t++) this.setBlock(x, top + t, z, BLOCK.WOOD);
          const cy = top + h + 1;
          for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) {
            if (Math.abs(dx) + Math.abs(dz) + Math.abs(dy) > 3) continue;
            if (dx === 0 && dz === 0 && dy <= 0) continue;
            if (hash3(x + dx, cy + dy, z + dz, this.seed + 5) < 0.12) continue;
            if (this.getBlock(x + dx, cy + dy, z + dz) === BLOCK.AIR) this.setBlock(x + dx, cy + dy, z + dz, BLOCK.LEAVES);
          }
        }
      }
    }
    // 出生点/传送门区域：下界岩地面 + 黑曜石框（内 2×3 传送门方块），z=6
    for (let x = -3; x <= 2; x++) for (let z = 4; z <= 8; z++) {
      if (this.isSolid(x, this.groundTop, z)) this.setBlock(x, this.groundTop, z, BLOCK.NETHERRACK);
    }
    for (let x = -3; x <= 2; x++) for (let z = 5; z <= 7; z++) this.setBlock(x, this.groundTop + 1, z, BLOCK.AIR);
    // 框：x=-2..1，y=3..7，z=6
    for (let y = 3; y <= 7; y++) {
      this.setBlock(-2, y, 6, BLOCK.OBSIDIAN);
      this.setBlock(1, y, 6, BLOCK.OBSIDIAN);
    }
    for (let x = -1; x <= 0; x++) {
      this.setBlock(x, 3, 6, BLOCK.OBSIDIAN);
      this.setBlock(x, 7, 6, BLOCK.OBSIDIAN);
    }
    for (let y = 4; y <= 6; y++) for (let x = -1; x <= 0; x++) this.setBlock(x, y, 6, BLOCK.PORTAL);
    // 一点萤石/下界岩点缀
    this.setBlock(-3, this.groundTop + 1, 6, BLOCK.GLOWSTONE);
    this.setBlock(2, this.groundTop + 1, 6, BLOCK.GLOWSTONE);
    this.setBlock(-3, this.groundTop + 1, 7, BLOCK.NETHERRACK);
    this.setBlock(2, this.groundTop + 1, 7, BLOCK.NETHERRACK);
  }

  /** 重建可见方块 InstancedMesh（只渲染暴露方块）。 */
  rebuild(scene: THREE.Scene): void {
    if (this.mesh) { scene.remove(this.mesh); this.mesh.dispose(); this.mesh = null; }
    if (this.portalMesh) { scene.remove(this.portalMesh); this.portalMesh.dispose(); this.portalMesh = null; }
    const coords: number[] = [];
    const portalCoords: number[] = [];
    const isOpaque = (id: number): boolean => id !== BLOCK.AIR && id !== BLOCK.PORTAL;
    for (let y = 0; y < this.sizeY; y++) {
      for (let z = -18; z <= 17; z++) {
        for (let x = -18; x <= 17; x++) {
          const id = this.getBlock(x, y, z);
          if (!isOpaque(id)) {
            if (id === BLOCK.PORTAL) portalCoords.push(x, y, z);
            continue;
          }
          const exposed =
            !isOpaque(this.getBlock(x + 1, y, z)) || !isOpaque(this.getBlock(x - 1, y, z))
            || !isOpaque(this.getBlock(x, y + 1, z)) || (y > 0 && !isOpaque(this.getBlock(x, y - 1, z)))
            || !isOpaque(this.getBlock(x, y, z + 1)) || !isOpaque(this.getBlock(x, y, z - 1));
          if (exposed) coords.push(x, y, z);
        }
      }
    }
    const mesh = new THREE.InstancedMesh(this.geo, this.opaqueMat, coords.length / 3);
    mesh.frustumCulled = false;
    let n = 0;
    for (let i = 0; i < coords.length; i += 3) {
      const x = coords[i]!, y = coords[i + 1]!, z = coords[i + 2]!;
      this.tmpMatrix.makeTranslation(x, y, z);
      mesh.setMatrixAt(n, this.tmpMatrix);
      const info = BLOCK_INFO[this.getBlock(x, y, z)]!;
      const shade = 0.88 + hash3(x, y, z, this.seed + 31) * 0.24;
      this.tmpColor.setHex(info.color).multiplyScalar(shade);
      mesh.setColorAt(n, this.tmpColor);
      n++;
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    scene.add(mesh);
    this.mesh = mesh;
    this.coords = coords;

    if (portalCoords.length) {
      const pm = new THREE.InstancedMesh(this.geo, this.portalMat, portalCoords.length / 3);
      pm.frustumCulled = false;
      for (let i = 0, k = 0; i < portalCoords.length; i += 3, k++) {
        this.tmpMatrix.makeTranslation(portalCoords[i]!, portalCoords[i + 1]!, portalCoords[i + 2]!);
        pm.setMatrixAt(k, this.tmpMatrix);
      }
      pm.instanceMatrix.needsUpdate = true;
      pm.computeBoundingSphere();
      scene.add(pm);
      this.portalMesh = pm;
    }
  }

  /** 射线拾取可见方块；返回方块坐标和命中面法线。 */
  raycast(raycaster: THREE.Raycaster): BlockHit | null {
    if (!this.mesh || !this.mesh.count) return null;
    const hits = raycaster.intersectObject(this.mesh, false);
    if (!hits.length) return null;
    const h = hits[0]!;
    const iid = h.instanceId ?? -1;
    if (iid < 0) return null;
    const x = this.coords[iid * 3]!, y = this.coords[iid * 3 + 1]!, z = this.coords[iid * 3 + 2]!;
    const normal = h.face ? h.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    return { x, y, z, nx: normal.x, ny: normal.y, nz: normal.z, point: h.point.clone() };
  }

  /** 玩家/敌人 AABB 是否撞到实心方块。 */
  collidesAABB(x: number, y: number, z: number, radius: number, height: number): boolean {
    const minBx = Math.ceil(x - radius - 0.5), maxBx = Math.floor(x + radius + 0.5);
    const minBz = Math.ceil(z - radius - 0.5), maxBz = Math.floor(z + radius + 0.5);
    const minBy = Math.floor(y - 0.5), maxBy = Math.floor(y + height + 0.5);
    for (let by = minBy; by <= maxBy; by++) {
      if (by + 0.5 <= y + 1e-4 || by - 0.5 >= y + height - 1e-4) continue;
      for (let bx = minBx; bx <= maxBx; bx++) {
        for (let bz = minBz; bz <= maxBz; bz++) {
          if (this.isSolid(bx, by, bz)) return true;
        }
      }
    }
    return false;
  }

  /** 传送门方块中心（返回内部区域）。 */
  isPortalArea(x: number, y: number, z: number): boolean {
    // 内部传送门方块中心 x∈[-1,0], y∈[4,6], z=6；玩家身体进入其前方/内部
    return x >= -1.65 && x <= 0.65 && z >= 5.25 && z <= 6.85 && y >= 3.5 && y <= 7.2;
  }

  dispose(): void {
    this.mesh?.dispose();
    this.portalMesh?.dispose();
    this.geo.dispose();
    this.pixelTex.dispose();
    this.opaqueMat.dispose();
    this.portalMat.dispose();
  }
}
