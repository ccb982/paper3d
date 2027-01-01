import { distance, wrapYaw } from './groundSupport';
import type { DashPlayer } from './dashMotion';

type XZ = { x: number; z: number };
const saturate = (u: number) => Math.min(1, Math.max(0, u));
const smooth = (u: number) => saturate(u) ** 2 * (3 - 2 * saturate(u));
const turn = (a: number, b: number, step: number) =>
  a + Math.max(-step, Math.min(step, wrapYaw(b - a)));

/** 从玩家头顶掠过，再飞到视野前方。距离决定飞行时间和高度，终点始终来自本拍玩家观测。 */
export const FLY = { passHeight: 4.4, front: 4, descent: 1.35, topSpeed: 26 } as const;

export function flyoverTime(d: number): number {
  return Math.max(1.05, Math.min(2.5, 0.75 + d / 12), 1.55 * d / FLY.topSpeed);
}

/** 两段三次 Hermite 曲线共用飞越时的切线，附加起伏在交接处的位置和速度都归零。
 * 横向摆动作用于真实轨迹，俯仰与滚转由速度、转向推导。没有逐帧随机数。
 */
export class DashFlyover {
  readonly duration: number;
  private readonly origin: XZ;
  private readonly forward: XZ;
  private readonly tangent: XZ;
  private readonly length: number;
  private readonly side: number;
  private view: number;
  private player: XZ;
  private playerY: number;
  private direction: number;
  private previous: XZ;
  private previousY: number;
  private roll = 0;
  private pitch = 0;

  constructor(from: XZ, target: DashPlayer, private readonly launchY: number) {
    this.origin = this.previous = { x: from.x, z: from.z };
    this.previousY = launchY;
    this.player = { x: target.x, z: target.z };
    this.playerY = target.y;
    this.length = distance(from, target);
    this.duration = flyoverTime(this.length);
    this.direction = Math.atan2(target.z - from.z, target.x - from.x);
    this.forward = { x: Math.cos(this.direction), z: Math.sin(this.direction) };
    this.view = Math.atan2(target.viewZ, target.viewX);
    const bend = wrapYaw(this.view - this.direction);
    this.side = bend < 0 ? -1 : 1;
    const pass = this.direction + bend * 0.5;
    this.tangent = { x: Math.cos(pass) * 5, z: Math.sin(pass) * 5 };
  }

  sample(t: number, dt: number, target: DashPlayer, floor: (p: XZ) => number) {
    // 玩家传送不能把飞行中的海猫拖到另一端。普通跑动和转向则实时跟随。
    if (distance(this.player, target) > Math.max(0.35, dt * FLY.topSpeed)) return null;
    this.player = { x: target.x, z: target.z };
    this.playerY += Math.max(-12 * dt, Math.min(12 * dt, target.y - this.playerY));
    this.view = turn(this.view, Math.atan2(target.viewZ, target.viewX), 3.2 * dt);
    const ux = Math.cos(this.view), uz = Math.sin(this.view);
    const above = this.playerY + FLY.passHeight;
    let x: number, z: number, y: number;
    const u = saturate(t / this.duration);
    const v = saturate((t - this.duration) / FLY.descent);
    if (u < 1) {
      const s = smooth(u), b = this.duration * u * u * (u - 1);
      const envelope = Math.sin(Math.PI * u) ** 2;
      const weave = this.side * Math.min(3.2, 0.35 + this.length * 0.055) * envelope
        * (Math.sin(2 * Math.PI * u + 0.7) + 0.23 * Math.sin(4 * Math.PI * u));
      x = this.origin.x + (target.x - this.origin.x) * s + this.tangent.x * b - this.forward.z * weave;
      z = this.origin.z + (target.z - this.origin.z) * s + this.tangent.z * b + this.forward.x * weave;
      y = this.launchY + (above - this.launchY) * s + envelope * (
        Math.min(10, this.length * 0.17) + 0.32 * Math.sin(3 * Math.PI * u + 0.45));
    } else {
      const s = smooth(v), b = FLY.descent * v * (1 - v) ** 2;
      const sway = this.side * 0.35 * Math.sin(Math.PI * v) ** 2;
      x = target.x + this.tangent.x * b + ux * FLY.front * s - uz * sway;
      z = target.z + this.tangent.z * b + uz * FLY.front * s + ux * sway;
      y = above - FLY.passHeight * s + 0.16 * Math.sin(2 * Math.PI * v) * Math.sin(Math.PI * v);
    }

    const p = { x, z };
    const ground = floor(p);
    if (ground > y + 0.6) return null;
    const vx = (x - this.previous.x) / dt, vz = (z - this.previous.z) / dt;
    const speed = Math.hypot(vx, vz);
    const dir = speed > 0.3 ? Math.atan2(vz, vx) : this.direction;
    const omega = wrapYaw(dir - this.direction) / dt;
    const blend = 1 - Math.exp(-dt * 8);
    const bank = Math.atan2(omega * speed, 9.81) * 0.34;
    this.roll += (bank - this.roll) * blend;
    this.pitch += (0.32 * Math.atan2((y - this.previousY) / dt, speed + 1) - this.pitch) * blend;
    this.previous = p;
    this.previousY = y;
    this.direction = dir;
    const weight = smooth((y - ground) / 1.6) * (1 - smooth((v - 0.55) / 0.4));
    return { x, z, y, speed, direction: -dir, descent: v, roll: weight * this.roll, pitch: weight * this.pitch };
  }
}
