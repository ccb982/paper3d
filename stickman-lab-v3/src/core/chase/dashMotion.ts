import { distance, heading, wrapYaw } from './groundSupport';

export type DashPhase = 'crouch' | 'charge' | 'approach' | 'aim' | 'strike' | 'brake' | 'settle' | 'ended';
export interface DashPlayer { x: number; z: number; vx: number; vz: number }
type XZ = { x: number; z: number };

// 招式时间都用仿真秒。前摇和最后的停顿给玩家留出不同的反应窗口。
export const DASH = {
  windup: 2, crouch: 1.56, hover: 0.26, low: 0.11,
  approachSpeed: 7.5, approachTime: 1.5, standOff: 1.95, runUp: 3.3,
  aim: 0.33, strikeSpeed: 14, brake: 0.58,
} as const;
const sat = (u: number) => Math.max(0, Math.min(1, u));
const smooth = (u: number) => sat(u) ** 2 * (3 - 2 * sat(u));

/** 冲刺只接收本拍玩家观测和前方通行检查，完全不知道队列、拦截点和跳跃落点。
 * 悬浮蓄力 → 有空间则贴地接近 → 面前亮招 → 锁方向加速撞击 → 未命中才刹停。
 */
export class DashMotion {
  phase: DashPhase = 'crouch';
  time = 0;
  elapsed = 0;
  x: number;
  z: number;
  yaw: number;
  speed = 0;
  load = 0;
  lift = 0;
  thrust = 0;
  private strikeLength = 0;
  private strikeTime = 0;
  private brakeLift = 0;
  private brakeLoad = 0;
  private brakeThrust = 0;

  constructor(origin: XZ, yaw: number) {
    this.x = origin.x;
    this.z = origin.z;
    this.yaw = yaw;
  }

  get attacking(): boolean { return this.phase === 'approach' || this.phase === 'strike'; }

  /** 仅供地面预警使用，不是运动目标。最后一撞的方向、距离及剩余时间由技能自己保存。 */
  get warning() {
    const locked = this.phase === 'aim' || this.phase === 'strike';
    const remaining = this.phase === 'strike' ? this.strikeLength * (1 - smooth(this.time / this.strikeTime)) : this.strikeLength;
    const progress = this.phase === 'aim' ? this.time / DASH.aim : this.elapsed / DASH.windup;
    return { locked, progress: sat(progress), distance: remaining };
  }

  private enter(phase: DashPhase): void {
    this.phase = phase;
    this.time = 0;
    if (phase === 'brake') {
      this.brakeLift = this.lift;
      this.brakeLoad = this.load;
      this.brakeThrust = this.thrust;
    }
  }

  private turn(target: XZ, dt: number): number {
    const delta = wrapYaw(heading(this, target) - this.yaw);
    const limit = 7.5 * dt;
    this.yaw = wrapYaw(this.yaw + Math.max(-limit, Math.min(limit, delta)));
    return delta;
  }

  private lockStrike(target: DashPlayer): void {
    // 只在最后一次亮招时预瞄。锁定后玩家横向闪避，海猫不会在撞击途中拐弯。
    const v = Math.hypot(target.vx, target.vz);
    const t = Math.min(0.35, 0.55 / Math.max(0.01, v));
    const aim = { x: target.x + target.vx * t, z: target.z + target.vz * t };
    const d = distance(this, aim);
    if (d > 0.08) this.yaw = wrapYaw(this.yaw + Math.max(-0.28, Math.min(0.28, wrapYaw(heading(this, aim) - this.yaw))));
    this.strikeLength = Math.max(1.45, Math.min(4.5, d + 0.95));
    this.strikeTime = Math.max(0.28, this.strikeLength * 1.5 / DASH.strikeSpeed);
    this.speed = 0;
    this.enter('aim');
  }

  step(dt: number, target: DashPlayer | null, clear: (from: XZ, next: XZ) => boolean): void {
    this.elapsed += dt;
    this.time += dt;
    if (!target && this.phase !== 'strike' && this.phase !== 'brake' && this.phase !== 'settle' && this.phase !== 'ended') {
      this.enter('brake');
    }
    if (this.phase === 'crouch' || this.phase === 'charge') {
      if (!target) return;
      const d = distance(this, target);
      const error = d > 0.08 ? this.turn(target, dt) : 0;
      // 腿的垂直缩短量近似随屈曲角平方增长。同步抬脚，避免先把直立身体抬高。
      const u = sat(this.elapsed / DASH.crouch);
      this.load = smooth(u) ** 0.65;
      this.lift = DASH.hover * this.load ** 2;
      if (this.elapsed >= DASH.crouch && this.phase === 'crouch') this.enter('charge');
      if (this.elapsed >= DASH.windup && Math.abs(error) < 0.09) {
        if (d >= DASH.runUp) this.enter('approach');
        else this.lockStrike(target);
      } else if (this.elapsed >= DASH.windup + 0.6) this.enter('brake');
      return;
    }

    let travel = 0;
    if (this.phase === 'approach' && target) {
      const d = distance(this, target);
      const error = this.turn(target, dt);
      this.lift = DASH.hover + (DASH.low - DASH.hover) * smooth(this.time / 0.24);
      const remaining = Math.max(0, d - DASH.standOff);
      if ((remaining < 0.05 && Math.abs(error) < 0.10) || this.time >= DASH.approachTime) {
        if (d <= DASH.runUp + 0.5 && Math.abs(error) < 0.2) this.lockStrike(target);
        else this.enter('brake');
        return;
      }
      const wanted = Math.min(DASH.approachSpeed, Math.sqrt(2 * 28 * remaining)) * Math.max(0, Math.cos(error));
      this.speed += Math.max(-32 * dt, Math.min(30 * dt, wanted - this.speed));
      travel = Math.min(remaining, this.speed * dt);
    } else if (this.phase === 'aim') {
      this.lift += (DASH.low - this.lift) * Math.min(1, dt * 20);
      if (this.time >= DASH.aim) this.enter('strike');
    } else if (this.phase === 'strike') {
      const u = sat(this.time / this.strikeTime);
      travel = this.strikeLength * (smooth(u) - smooth((this.time - dt) / this.strikeTime));
      this.speed = travel / dt;
      this.thrust = smooth(u * 2);
      this.lift = DASH.low;
      if (u >= 1) this.enter('brake');
    } else if (this.phase === 'brake') {
      const u = sat(this.time / DASH.brake);
      this.speed = 0;
      this.thrust = this.brakeThrust * (1 - smooth(u * 2.5));
      this.load = this.brakeLoad * (1 - smooth(u));
      this.lift = this.brakeLift * (1 - smooth((u - 0.36) / 0.64));
      if (u >= 1) this.enter('settle');
    }
    if (travel <= 0) return;
    const next = { x: this.x + travel * Math.cos(this.yaw), z: this.z - travel * Math.sin(this.yaw) };
    if (!clear(this, next)) {
      this.speed = 0;
      this.enter('brake');
      return;
    }
    this.x = next.x;
    this.z = next.z;
  }
}
