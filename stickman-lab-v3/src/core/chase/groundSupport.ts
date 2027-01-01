import type { RouteTerrain } from '../movement/routePlanner';
import type { ChasePoint } from './chaseTypes';

type XZ = Pick<ChasePoint, 'x' | 'z'>;
type SupportFoot = { contact: boolean; fz: number; supportPolygon: readonly XZ[] };
const EPS = 1e-6;
const STANCE_RADIUS = 0.28;
export const distance = (a: XZ, b: XZ) => Math.hypot(b.x - a.x, b.z - a.z);
export const heading = (a: XZ, b: XZ) => Math.atan2(a.z - b.z, b.x - a.x);
export const wrapYaw = (yaw: number) => Math.atan2(Math.sin(yaw), Math.cos(yaw));
export const groundAt = (terrain: RouteTerrain, x: number, z: number) =>
  Math.max(terrain.waterLevel ?? -Infinity, terrain.heightAt(x, z));
export const pointAt = (terrain: RouteTerrain, x: number, z: number): ChasePoint =>
  ({ x, z, y: groundAt(terrain, x, z) });

/** 落点必须有容纳两只脚的平顶。岩石的顶面与其他地块遵循同一个高度规则。 */
export function canStand(terrain: RouteTerrain, p: ChasePoint, radius = STANCE_RADIUS): boolean {
  if (!Number.isFinite(p.y)) return false;
  for (const dx of [-radius, 0, radius]) for (const dz of [-radius, 0, radius]) {
    if (Math.abs(groundAt(terrain, p.x + dx, p.z + dz) - p.y) > EPS) return false;
  }
  return true;
}

/** 重组时不因身体越过台阶边缘就被送上高台。优先找原支撑层上最近的平坦点。 */
export function recoveryPoint(terrain: RouteTerrain, pos: XZ, height: number): ChasePoint {
  const origin = pointAt(terrain, pos.x, pos.z);
  if (canStand(terrain, origin) && Math.abs(origin.y - height) < EPS) return origin;
  let fallback = canStand(terrain, origin) ? origin : null;
  for (let ring = 1; ring <= 12; ring++) {
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8;
      const p = pointAt(terrain, pos.x + Math.cos(angle) * ring * 0.1, pos.z + Math.sin(angle) * ring * 0.1);
      if (!canStand(terrain, p)) continue;
      if (Math.abs(p.y - height) < EPS) return p;
      fallback ??= p;
    }
  }
  return fallback ?? origin;
}

/** 检查路径及身体两侧，不能因为两个端点等高就穿过高台或斜切拐角。 */
export function needsJump(terrain: RouteTerrain, a: ChasePoint, b: ChasePoint): boolean {
  const d = distance(a, b);
  const scale = 0.17 / Math.max(1e-6, d);
  // 斜跨两级台阶时，脚下仍可能是更低的一层。双脚站上中间层之前，近处高差
  // 必须从实测支撑层算。仅检查一个站距，不把远处多级可走台阶累加成高墙。
  const between = Math.abs(groundAt(terrain, a.x, a.z) - a.y) > EPS;
  const near = Math.min(1, 2 * STANCE_RADIUS / Math.max(1e-6, d));
  const dx = (b.z - a.z) * scale, dz = (a.x - b.x) * scale;
  for (const side of [0, 1, -1]) {
    const x = side * dx, z = side * dz;
    const start = { x: a.x + x, z: a.z + z };
    const end = { x: b.x + x, z: b.z + z };
    if (between && Math.abs(groundAt(terrain, start.x + (b.x - a.x) * near, start.z + (b.z - a.z) * near) - a.y)
      > terrain.stepHeight + EPS) return true;
    if (terrain.segmentBlocked(start, end).blocked
      || Math.abs(groundAt(terrain, start.x, start.z) - a.y) > terrain.stepHeight + EPS
      || Math.abs(groundAt(terrain, end.x, end.z) - b.y) > terrain.stepHeight + EPS) return true;
  }
  return false;
}

/** 局部伺服地板始终是 y=0。这里维护它在游戏世界的高度，供角色、战斗和相机共用。 */
export class GroundSupport {
  private height = 0;
  private airborneY: number | null = null;
  private lift: { delta: number; elapsed: number; duration: number } | null = null;

  get y(): number {
    const base = this.airborneY ?? this.height;
    if (!this.lift) return base;
    const u = this.lift.elapsed / this.lift.duration;
    return base - this.lift.delta * (1 - u * u * (3 - 2 * u));
  }
  get standingY(): number { return this.height; }

  reset(terrain: RouteTerrain, pos: XZ): void {
    this.height = groundAt(terrain, pos.x, pos.z);
    this.airborneY = null;
    this.lift = null;
  }

  /** 支撑层立即确定，角色、相机和发射点随同一条曲线升降。连续台阶从当前高度衔接。 */
  changeLevel(height: number, duration = 0.24): void {
    if (this.airborneY !== null || height === this.height || !Number.isFinite(height) || !(duration > 0)) return;
    this.lift = { delta: height - this.y, elapsed: 0, duration };
    this.height = height;
  }

  advance(dt: number): void {
    if (!this.lift || !(dt > 0)) return;
    this.lift.elapsed += dt;
    if (this.lift.elapsed + 1e-8 >= this.lift.duration) this.lift = null;
  }

  /** 腾空时只插值底面，抛物线的离地部分由物理骨架负责。 */
  flight(landingY: number, u: number): void {
    this.airborneY = this.height + (landingY - this.height) * u;
  }

  land(): void {
    if (this.airborneY !== null) this.height = this.airborneY;
    this.airborneY = null;
  }

  follow(terrain: RouteTerrain, pos: XZ, feet: readonly SupportFoot[]): void {
    if (this.airborneY !== null || feet.length !== 2) return;
    const h = groundAt(terrain, pos.x, pos.z);
    if (!Number.isFinite(h) || h === this.height || Math.abs(h - this.height) > terrain.stepHeight + EPS) return;
    for (const foot of feet) {
      if (!foot.contact || foot.fz <= 0 || foot.supportPolygon.length < 3) return;
      for (const p of foot.supportPolygon) {
        if (Math.abs(groundAt(terrain, p.x, p.z) - h) > EPS) return;
      }
    }
    this.changeLevel(h);
  }
}
