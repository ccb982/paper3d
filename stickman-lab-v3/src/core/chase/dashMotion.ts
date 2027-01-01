import { distance, heading, wrapYaw } from './groundSupport';
import { DashFlyover, FLY } from './dashFlyover';

export type DashPhase = 'crouch' | 'charge' | 'approach' | 'aim' | 'strike' | 'brake' | 'settle' | 'ended';
export interface DashPlayer {
  x: number; z: number; y: number; vx: number; vz: number;
  /** 玩家视线在地面的单位投影，可以独立于移动方向。 */
  viewX: number; viewZ: number;
}
type Clear = (from: XZ, next: XZ) => boolean;
type XZ = { x: number; z: number };

// 招式时间都用仿真秒。前摇和最后的停顿给玩家留出不同的反应窗口。
export const DASH = {
  windup: 2, crouch: 1.56, hover: 0.26, low: 0.11,
  standOff: FLY.front, viewAngle: Math.PI / 8,
  show: 0.35, aim: 0.65, strikeSpeed: 14, brake: 0.58,
} as const;
const sat = (u: number) => Math.max(0, Math.min(1, u));
const smooth = (u: number) => sat(u) ** 2 * (3 - 2 * sat(u));

/** 冲刺只接收本拍玩家观测和前方通行检查，完全不知道队列、拦截点和跳跃落点。
 * 悬浮蓄力 → 飞过头顶降至玩家视野内 → 保持可见 → 锁方向预警 → 直线撞击 → 未命中才刹停。
 */
export class DashMotion {
  phase: DashPhase = 'crouch';
  time = 0;
  elapsed = 0;
  travelled = 0;
  x: number;
  z: number;
  yaw: number;
  speed = 0;
  load = 0;
  lift = 0;
  thrust = 0;
  visibleTime = 0;
  stage: 'flyover' | 'front' | 'show' = 'flyover';
  roll = 0;
  pitch = 0;
  private curve: DashFlyover | null = null;
  private strikeLength = 0;
  private strikeTime = 0;
  private brakeLift = 0;
  private brakeLoad = 0;
  private brakeThrust = 0;
  private brakeRoll = 0;
  private brakePitch = 0;
  private brakeDuration: number = DASH.brake;

  private tracked: DashPlayer | null = null;
  private lastObservation: XZ | null = null;

  constructor(origin: XZ, yaw: number, private readonly gameTracking=false) {
    this.x = origin.x;
    this.z = origin.z;
    this.yaw = yaw;
  }

  get attacking(): boolean { return this.phase === 'strike'; }

  /** 仅供地面预警使用，不是运动目标。最后一撞的方向、距离及剩余时间由技能自己保存。 */
  get warning() {
    const locked = this.phase === 'aim' || this.phase === 'strike';
    const remaining = this.phase === 'strike' ? this.strikeLength * (1 - smooth(this.time / this.strikeTime)) : this.strikeLength;
    const progress = this.phase === 'aim' ? this.time / DASH.aim
      : this.phase === 'approach' ? this.visibleTime / DASH.show : this.elapsed / DASH.windup;
    return { locked, progress: sat(progress), distance: remaining };
  }

  private enter(phase: DashPhase): void {
    this.phase = phase;
    this.time = 0;
    if (phase === 'brake') {
      this.brakeLift = this.lift;
      this.brakeLoad = this.load;
      this.brakeThrust = this.thrust;
      this.brakeRoll = this.roll;
      this.brakePitch = this.pitch;
      // 飞越中失去目标时也要平滑下降。三次缓动的峰值速度是平均值的 1.5 倍。
      this.brakeDuration = Math.max(DASH.brake, 0.18 + this.lift * 1.5 / 8);
    }
  }

  private turn(yaw: number, dt: number): number {
    const delta = wrapYaw(yaw - this.yaw);
    const limit = (this.phase === 'approach' ? 5.2 : 3.4) * dt;
    this.yaw = wrapYaw(this.yaw + Math.max(-limit, Math.min(limit, delta)));
    return delta;
  }

  private strikeAim(target: DashPlayer): XZ {
    const v = Math.hypot(target.vx, target.vz);
    const t = Math.min(DASH.aim + DASH.standOff / DASH.strikeSpeed, 1.5 / Math.max(0.01, v));
    return { x: target.x + target.vx * t, z: target.z + target.vz * t };
  }

  private lockStrike(target: DashPlayer): void {
    // 锁定后横向闪避有效，之后的视角、移速和位置都不会改变这次撞击。
    const aim = this.strikeAim(target);
    const d = distance(this, aim);
    this.yaw = heading(this, aim);
    this.strikeLength = d + 1;
    this.strikeTime = Math.max(0.28, this.strikeLength * 1.5 / DASH.strikeSpeed);
    this.speed = 0;
    this.enter('aim');
  }

  step(dt: number, target: DashPlayer | null, clear: Clear, canSee: Clear,
    floor: (p: XZ) => number, baseY: number): void {
    this.elapsed += dt;
    this.time += dt;
    // The game sends snapshots rather than an observation every physics substep.
    // Buffer normal snapshot jumps and follow them smoothly. Large teleports still cancel.
    if (this.gameTracking && target && (this.phase==='crouch'||this.phase==='charge'||this.phase==='approach')) {
      if (this.lastObservation && distance(this.lastObservation,target)>1.8) target=null;
      else {
        this.lastObservation={x:target.x,z:target.z};
        if (!this.tracked) this.tracked={...target};
        const p=this.tracked, d=distance(p,target);
        const f=d>1e-8?Math.min(1,5*dt/d):1;
        p.x+=(target.x-p.x)*f; p.z+=(target.z-p.z)*f;
        p.y+=(target.y-p.y)*Math.min(1,dt*12);
        p.vx=target.vx; p.vz=target.vz; p.viewX=target.viewX; p.viewZ=target.viewZ;
        target=p;
      }
    }
    if (!target && this.phase !== 'strike' && this.phase !== 'brake' && this.phase !== 'settle' && this.phase !== 'ended') {
      this.enter('brake');
    }
    if (this.phase === 'crouch' || this.phase === 'charge') {
      if (!target) return;
      const d = distance(this, target);
      const error = d > 0.08 ? this.turn(heading(this, target), dt) : 0;
      // 腿的垂直缩短量近似随屈曲角平方增长。同步抬脚，避免先把直立身体抬高。
      const u = sat(this.elapsed / DASH.crouch);
      this.load = smooth(u) ** 0.65;
      this.lift = DASH.hover * this.load ** 2;
      if (this.elapsed >= DASH.crouch && this.phase === 'crouch') this.enter('charge');
      if (this.elapsed >= DASH.windup && Math.abs(error) < (this.gameTracking?.20:.09)) {
        this.curve = new DashFlyover(this, target, baseY + this.lift);
        this.enter('approach');
      } else if (this.elapsed >= DASH.windup + (this.gameTracking?2:.6)) this.enter('brake');
      return;
    }

    if (this.phase === 'approach' && target) {
      const curve = this.curve!;
      const p = curve.sample(this.time, dt, target, floor);
      if (!p || this.time > curve.duration + FLY.descent + (this.gameTracking?4:1.8)) {
        this.enter('brake');
        return;
      }
      this.stage = p.descent === 0 ? 'flyover' : 'front';
      this.travelled += distance(this, p);
      this.x = p.x;
      this.z = p.z;
      this.speed = p.speed;
      this.roll = p.roll;
      this.pitch = p.pitch;
      this.lift = Math.max(DASH.low, p.y - baseY + DASH.low * smooth(p.descent));
      // 在下降途中转回身，面对玩家。接近与飞越期间不做伤害判定。
      const aim = this.strikeAim(target);
      const headingTo = p.descent < 0.18 ? p.direction : heading(this, aim);
      const error = this.turn(headingTo, dt);
      const d = distance(this, target);
      const dot = (this.x - target.x) * target.viewX + (this.z - target.z) * target.viewZ;
      const front = dot >= Math.cos(this.gameTracking?Math.PI/4:DASH.viewAngle) * d;
      const close = Math.abs(d - DASH.standOff) < (this.gameTracking?.65:.35);
      // 正面亮招期间仍跟随玩家。必须连续在视野中、无遮挡、有最后一撞的直线通路。
      const visible = p.descent >= 1 && front && close && Math.abs(error) < (this.gameTracking?.25:.12)
        && this.lift < 0.4 && clear(this, target) && canSee(this, target);
      this.visibleTime = visible ? this.visibleTime + dt : 0;
      if (visible) this.stage = 'show';
      if (this.visibleTime + 1e-8 >= DASH.show) this.lockStrike(target);
      return;
    }
    let travel = 0;
    if (this.phase === 'aim') {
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
      const u = sat(this.time / this.brakeDuration);
      const level = 1 - smooth(this.time / 0.28);
      this.speed = 0;
      this.thrust = this.brakeThrust * (1 - smooth(u * 2.5));
      this.load = this.brakeLoad * (1 - smooth(u));
      this.pitch = this.brakePitch * level;
      this.roll = this.brakeRoll * level;
      this.lift = this.brakeLift * (1 - smooth((this.time - 0.18) / (this.brakeDuration - 0.18)));
      if (u >= 1) this.enter('settle');
    }
    if (travel <= 0) return;
    const next = { x: this.x + travel * Math.cos(this.yaw), z: this.z - travel * Math.sin(this.yaw) };
    if (!clear(this, next)) {
      this.speed = 0;
      this.enter('brake');
      return;
    }
    this.travelled += travel;
    this.x = next.x;
    this.z = next.z;
  }
}
