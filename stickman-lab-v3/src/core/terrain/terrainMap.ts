import { vnoise } from './terrainNoise';

/** v3 移动收敛地形：2m 格解析高度场（移植自游戏地形查询/遮挡/通行口径）。 */
export const TERRAIN_CELL = 2;
/** 世界米制，等于阈值也允许直接步行。 */
export const WALKABLE_STEP_HEIGHT = 0.6;
export type TerrainKind = 'flat' | 'slope' | 'plateau' | 'cliff';
export interface TerrainSample { x: number; z: number; h: number; slope: number; kind: TerrainKind; }
export interface TerrainPoint { x: number; y: number; z: number; }
export interface TerrainMapOptions {
  seed?: number; extent?: number;
  /** 高差阈值：> stepHeight 的地块需要跳跃；≤ stepHeight 当平地行走，高度自动抬升。 */
  stepHeight?: number;
  queryStep?: number;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));
const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / Math.max(1e-9, b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class TerrainMap {
  readonly seed: number;
  readonly extent: number;
  readonly cell:number = TERRAIN_CELL;
  readonly stepHeight: number;
  private readonly queryStep: number;

  constructor(opts: TerrainMapOptions = {}) {
    this.seed = opts.seed ?? 3009;
    this.extent = opts.extent ?? 96;
    this.stepHeight = opts.stepHeight ?? WALKABLE_STEP_HEIGHT;
    this.queryStep = opts.queryStep && opts.queryStep > 0 ? opts.queryStep : Infinity;
  }

  /** 解析高度场：原点平地 → 起伏丘陵 → 陡脊(x≈11) → 缓坡高原(21,12) → 急岩(-9,11) → 洼地(17,-10)。 */
  heightAt(x: number, z: number): number {
    const r0 = Math.hypot(x, z);
    const clearOrigin = smoothstep(5.5, 10.5, r0);
    if (clearOrigin <= 0) return 0;
    const base = (vnoise(x * 0.045, z * 0.045, this.seed) - 0.5) * 1.7;
    const rx = (x - 11) / 1.25, rz = z / 5.2;
    const ridge = 3.6 * Math.exp(-Math.pow(Math.abs(rx), 4)) * Math.exp(-Math.pow(Math.abs(rz), 6));
    const plateau = 2.0 * (1 - smoothstep(5, 14, Math.hypot(x - 21, z - 12)));
    const rock = 4.2 * (1 - smoothstep(1.2, 3.4, Math.hypot(x + 9, z - 11)));
    const dip = -1.3 * (1 - smoothstep(1.5, 6.5, Math.hypot(x - 17, z + 10)));
    return clearOrigin * (base + ridge + plateau + rock + dip);
  }

  slopeAt(x: number, z: number): number {
    const e = 0.35;
    const gx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const gz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return Math.hypot(gx, gz);
  }

  kindAt(x: number, z: number): TerrainKind {
    const h = this.heightAt(x, z), s = this.slopeAt(x, z);
    if (s > 0.9) return 'cliff';
    // 峰顶局部坡度可能接近 0；环向邻域仍陡峭则属于脊/岩体，不可步行。
    if (h > 1.1) {
      let ringMax = 0;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        ringMax = Math.max(ringMax, this.slopeAt(x + Math.cos(a) * 1.6, z + Math.sin(a) * 1.6));
      }
      if (ringMax > 0.85) return 'cliff';
      if (ringMax < 0.6) return 'plateau';
    }
    if (s > 0.16) return 'slope';
    return 'flat';
  }

  sample(x: number, z: number): TerrainSample {
    return { x, z, h: this.heightAt(x, z), slope: this.slopeAt(x, z), kind: this.kindAt(x, z) };
  }

  /** 真实 3D 视线（地形高度 + 净空）。 */
  lineOfSight(a: TerrainPoint, b: TerrainPoint, clearance = 0.15): { visible: boolean; hit?: TerrainPoint } {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-4) return { visible: true };
    const n = Math.max(2, Math.ceil(dist / Math.min(0.4, this.queryStep)));
    for (let i = 1; i < n; i++) {
      const u = i / n;
      const x = a.x + dx * u, z = a.z + dz * u, y = a.y + dy * u;
      if (this.heightAt(x, z) + clearance > y) return { visible: false, hit: { x, y, z } };
    }
    return { visible: true };
  }

  /**
   * 地块规则：局部高差 > stepHeight 视为台阶/地块，需要跳跃；其余当平地可走/冲刺，
   * 行走时高度按地面自动抬升（不再用坡度连续性否决缓坡）。
   */
  segmentBlocked(a: { x: number; z: number }, b: { x: number; z: number }): {
    blocked: boolean; needJump: boolean; maxRise: number; maxDrop: number; at?: { x: number; z: number; h: number };
    blockedDir?: 'up' | 'down';
  } {
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    if (dist < 1e-4) return { blocked: false, needJump: false, maxRise: 0, maxDrop: 0 };
    const n = Math.max(1, Math.ceil(dist / Math.min(0.25, this.queryStep)));
    let prev = this.heightAt(a.x, a.z);
    let maxRise = 0, maxDrop = 0;
    for (let i = 1; i <= n; i++) {
      const u = i / n;
      const x = a.x + (b.x - a.x) * u, z = a.z + (b.z - a.z) * u;
      const h = this.heightAt(x, z);
      const rise = h - prev;
      maxRise = Math.max(maxRise, rise); maxDrop = Math.max(maxDrop, -rise);
      if (rise > this.stepHeight + 1e-6) {
        return { blocked: true, needJump: true, maxRise, maxDrop, at: { x, z, h }, blockedDir: 'up' };
      }
      if (-rise > this.stepHeight + 1e-6) {
        return { blocked: true, needJump: true, maxRise, maxDrop, at: { x, z, h }, blockedDir: 'down' };
      }
      prev = h;
    }
    return { blocked: false, needJump: false, maxRise, maxDrop };
  }

  /** 角色位置查询：含地表高度、脚/身体离地高度、脚下地形类别。 */
  characterPose(x: number, z: number, bodyY?: number): {
    x: number; z: number; groundH: number; clearance: number;
    kind: TerrainKind; slope: number; sample: TerrainSample;
  } {
    const sample = this.sample(x, z);
    const clearance = Number.isFinite(bodyY) ? (bodyY as number) - sample.h : 0;
    return { x, z, groundH: sample.h, clearance, kind: sample.kind, slope: sample.slope, sample };
  }
}
