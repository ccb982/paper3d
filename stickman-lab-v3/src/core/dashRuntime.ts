import type { Collider } from '@dimforge/rapier3d';
import type { World } from './world';
import type { ChaseAction } from './chase/chaseTypes';
import { Flight } from './chase/flight';
import type { ControlModule } from './control';
import { SquatRuntime } from './squatRuntime';
import { supportCleanReset } from './servo/supportClean';
import { standingReady } from './standServo/standingReady';
import { resetRescueState } from './servo/rescue';
import { applyArmPose, crouchFistPose, mixPose, relaxedPose } from './combat/handPoses';

const envStore = (): Record<string, string> | undefined =>
  (globalThis as { process?: { env?: Record<string, string> } }).process?.env;

const envNum = (k: string, d: number): number => {
  const v = Number(envStore()?.[k]);
  return Number.isFinite(v) ? v : d;
};

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

export interface DashWallTarget {
  readonly faceX: number;
  readonly collider: Collider;
}

export type DashRuntimeOptions = ({ wall: DashWallTarget; move?: never } | {
  move: ChaseAction; speed: number; wall?: never;
  /** 每个物理步检查真实接触。返回命中则此步结束技能，宿主随后安全重建骨架。 */
  onTravel: (position: { x: number; z: number }) => boolean;
}) & {
  /** 蹲姿稳定保持时间（秒）；验收要求 3s+。 */
  holdS?: number;
  crouchP?: number;
  descentT?: number;
}

/** 蹲姿冲刺。手动撞墙演示在碰撞后结束，追击按指定方向减速落地并恢复站姿。 */
export class DashRuntime {
  private readonly squat: SquatRuntime;
  private phase: 'face' | 'crouch' | 'hold' | 'charge' | 'dash' | 'land' | 'ended' = 'crouch';
  private flight: Flight | null = null;
  private settled = 0;
  private landingTime = 0;
  private elapsed = 0;
  private holdStableT = 0;
  private reachT = 0;
  private dashT = 0;
  private wallHit = false;
  private bulletHit = false;
  private endReason: string | null = null;
  private finishedFlag = false;
  private readonly envSaved: Record<string, string | undefined> = {};
  private readonly startComX: number;
  private readonly holdTarget: number;
  private readonly crouchP: number;
  private readonly descentT: number;
  private readonly dashSpeed: number;
  private readonly hoverH: number;
  private readonly liftStartT: number;
  private readonly liftDur: number;
  private readonly dashRampT: number;
  private x0 = 0;
  private holdT = 0;
  private liftActive = false;

  private inFlight = false;
  private prevDriveEnabled = true;
  private refG: number[] = [];
  private refJoints: number[] = [];
  private refJointIdx: number[] = [];
  private refTorsoQ = { x: 0, y: 0, z: 0, w: 1 };
  private refComY = 0;
  private prevOffX = 0;
  private prevOffY = 0;
  private flightStartComX = 0;
  private bulletCollider: Collider | null = null;
  private bulletDir = { x: 1, y: 0, z: 0 };
  private lastMaxV = 0;
  private lastMaxW = 0;

  constructor(
    private readonly world: World,
    private readonly control: ControlModule,
    private readonly opts: DashRuntimeOptions,
  ) {
    this.holdTarget = Math.max(0.5, opts.holdS ?? 3.2);
    this.crouchP = Math.max(0.1, Math.min(0.85, opts.crouchP ?? envNum('SQC_DASH_CROUCH_P', 0.8)));
    this.descentT = Math.max(0.15, opts.descentT ?? 1.0);
    this.dashSpeed = Math.max(0.2, envNum('SQC_DASH_SPEED', 5.0));
    this.hoverH = Math.max(0, envNum('SQC_DASH_HOVER_H', 0.35));
    this.liftStartT = Math.max(0, envNum('SQC_DASH_LIFT_START', 0.25));
    this.liftDur = Math.max(0.2, envNum('SQC_DASH_LIFT_DUR', 2.9));
    this.dashRampT = Math.max(0.1, envNum('SQC_DASH_RAMP_T', 2.0));
    const c = new Float64Array(3);
    world.body.com(c);
    this.startComX = c[0]!;
    this.squat = new SquatRuntime(world, control, { skipPreAlign: true });
  }

  get finished(): boolean { return this.finishedFlag; }
  get end(): string | null { return this.endReason; }
  get wall(): DashWallTarget | undefined { return this.opts.wall; }
  get directed(): boolean { return !!this.opts.move; }
  get startX(): number { return this.startComX; }

  setBullet(collider: Collider | null, dir?: { x: number; y: number; z: number }): void {
    this.bulletCollider = collider;
    if (dir) this.bulletDir = dir;
  }

  private saveEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const k of ['SQD_T', 'SQC_SQD_HOLD_P', 'SQC_SQD_NO_SUPPORT', 'SQC_AUTO_RISE_ENABLE', 'SQC_AUTO_RISE_T', 'SQC_JUMP_MODE']) {
      this.envSaved[k] = env[k];
    }
    env.SQD_T = String(this.descentT);
    env.SQC_SQD_HOLD_P = String(this.crouchP);
    env.SQC_AUTO_RISE_ENABLE = '0';
    env.SQC_JUMP_MODE = '0';
    delete env.SQC_AUTO_RISE_T;
    delete env.SQC_SQD_NO_SUPPORT;
  }

  private restoreEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const [k, v] of Object.entries(this.envSaved)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }

  start(): void {
    if (!this.directed) this.saveEnv();
    supportCleanReset();
    resetRescueState();
    this.control.actions.abort();
    this.control.actions.idleEnabled = false;
    this.control.manual.clear();
    if (this.directed) {
      this.control.stopStandTurn();
      this.flight = Flight.pivot(this.world, this.opts.move!.endYaw, this.descentT * 0.26);
      if (this.flight) this.phase = 'face';
    } else {
      this.squat.start();
      this.applyArms();
    }
    this.world.controller = this.control;
    this.world.driveEnabled = true;
    this.publish();
  }

  /** 蹲姿伺服：双手掌心向下攥拳（含升空/虚空飞行段）。 */
  private applyArms(): void {
    const m = this.control.manual;
    for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, crouchFistPose(sd));
  }

  private comSnapshot(): { x: number; y: number; z: number; vx: number; vy: number; vz: number } {
    const c = new Float64Array(3);
    this.world.body.com(c);
    const v = this.control.sensors.comVel ?? new Float64Array(3);
    return { x: c[0]!, y: c[1]!, z: c[2]!, vx: v[0]!, vy: v[1]!, vz: v[2]! };
  }

  private feetLoaded(): boolean {
    const dt = this.world.dt;
    return this.world.body.footNormalForce('l', dt) > 5 && this.world.body.footNormalForce('r', dt) > 5;
  }

  private wallContact(): boolean {
    let hit = false;
    if (!this.opts.wall) return false;
    this.world.world.contactPairsWith(this.opts.wall.collider, (other) => {
      const par = other.parent();
      if (par && par.isDynamic()) hit = true;
    });
    return hit;
  }

  private bulletContact(): boolean {
    if (!this.bulletCollider) return false;
    let hit = false;
    try {
      this.world.world.contactPairsWith(this.bulletCollider, (other) => {
        const par = other.parent();
        if (par && par.isDynamic()) hit = true;
      });
    } catch { return false; }
    return hit;
  }

  private capturePoseRefs(): void {
    const bodies = this.world.body.bodies;
    this.refG = new Array<number>(bodies.length);
    for (let i = 0; i < bodies.length; i++) {
      const rb = bodies[i]!;
      this.refG[i] = rb.gravityScale();
      rb.setGravityScale(0, true);
    }
    this.refJointIdx = [];
    this.refJoints = [];
    const keyJoints: Array<[string, number]> = [];
    for (const sd of ['l', 'r'] as const) {
      for (const ax of [0, 1, 2] as const) keyJoints.push([`hip_${sd}`, ax], [`knee_${sd}`, ax]);
      keyJoints.push([`foot_${sd}`, 2]);
    }
    for (const nm of ['spine1', 'spine2', 'spine3'] as const) keyJoints.push([nm, 2], [nm, 0]);
    for (const [nm, ax] of keyJoints) {
      const i = this.world.body.dofByName(nm, ax);
      if (i < 0) continue;
      this.refJointIdx.push(i);
      this.refJoints.push(this.world.body.dofs[i]!.angle);
    }
    const ti = this.world.body.indexByKey.get('torso');
    if (ti !== undefined) {
      const q = bodies[ti]!.rotation();
      this.refTorsoQ = { x: q.x, y: q.y, z: q.z, w: q.w };
    }
  }

  /** 下蹲保持阶段开始缓慢升空：关重力（虚空间），但控制器/蹲姿伺服继续正常运行。 */
  private beginLift(): void {
    if (this.liftActive) return;
    this.liftActive = true;
    this.inFlight = true;
    this.prevOffY = 0;
    this.refComY = this.comSnapshot().y;
    this.prevDriveEnabled = this.world.driveEnabled;
    this.world.controller = this.control;
    this.world.driveEnabled = true;
    const env = envStore();
    if (env) env.SQC_SQD_NO_SUPPORT = '1';
    this.capturePoseRefs();
  }

  private liftOffsetY(holdT: number): number {
    const u = (holdT - this.liftStartT) / this.liftDur;
    return this.hoverH * smooth(u);
  }

  private dashOffsetX(dashT: number): { x: number; v: number } {
    const vmax = this.dashSpeed;
    const ramp = this.dashRampT;
    if (dashT <= ramp) {
      return { x: 0.5 * (vmax / ramp) * dashT * dashT, v: vmax * (dashT / ramp) };
    }
    return { x: 0.5 * vmax * ramp + vmax * (dashT - ramp), v: vmax };
  }

  private beginFlight(): void {
    if (!this.liftActive) this.beginLift();
    this.phase = 'dash';
    this.dashT = 0;
    this.prevOffX = 0;
    const s0 = this.comSnapshot();
    this.x0 = s0.x;
    this.flightStartComX = s0.x;
  }

  private restorePhysicsAfterFlight(): void {
    if (!this.inFlight) return;
    const bodies = this.world.body.bodies;
    for (let i = 0; i < bodies.length; i++) {
      bodies[i]!.setGravityScale(this.refG[i] ?? 1, true);
    }
    this.world.driveEnabled = this.prevDriveEnabled;
    this.inFlight = false;
  }

  private translateAll(dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const body = this.world.body as unknown as { allBodies?: Array<{ translation(): { x: number; y: number; z: number }; setTranslation(v: { x: number; y: number; z: number }, w: boolean): void }> };
    const all = body.allBodies ?? this.world.body.bodies;
    for (const rb of all) {
      const p = rb.translation();
      rb.setTranslation({ x: p.x + dx, y: p.y + dy, z: p.z }, true);
    }
  }

  /** 蹲姿伺服健康检查：控制器还在算 + 关节/躯干姿态没塌 + 重心没掉。返回失效原因或 null。 */
  private checkServo(expectedHover: number): string | null {
    const bodies = this.world.body.bodies;
    let mv = 0, mw = 0;
    for (const rb of bodies) {
      const v = rb.linvel(); const w = rb.angvel();
      mv = Math.max(mv, Math.hypot(v.x, v.y, v.z));
      mw = Math.max(mw, Math.hypot(w.x, w.y, w.z));
    }
    this.lastMaxV = mv;
    this.lastMaxW = mw;
    const servoDead = this.world.controller !== this.control || !this.world.driveEnabled;
    let maxJointErr = 0;
    for (let k = 0; k < this.refJointIdx.length; k++) {
      const d = this.world.body.dofs[this.refJointIdx[k]!]!;
      maxJointErr = Math.max(maxJointErr, Math.abs(d.angle - this.refJoints[k]!));
    }
    let torsoErr = 0;
    const ti = this.world.body.indexByKey.get('torso');
    if (ti !== undefined) {
      const q = bodies[ti]!.rotation();
      const dot = Math.abs(q.x * this.refTorsoQ.x + q.y * this.refTorsoQ.y + q.z * this.refTorsoQ.z + q.w * this.refTorsoQ.w);
      torsoErr = 2 * Math.acos(Math.max(-1, Math.min(1, dot)));
    }
    const s = this.comSnapshot();
    const expectY = this.refComY + expectedHover;
    const comDrop = expectY - s.y;
    const jointLim = envNum('SQC_DASH_SERVO_JOINT_TOL', 0.75);
    const torsoLim = envNum('SQC_DASH_SERVO_TORSO_TOL', 0.5);
    const dropLim = envNum('SQC_DASH_SERVO_DROP_TOL', 0.22);
    (globalThis as { __SQC_DASH_SERVO?: unknown }).__SQC_DASH_SERVO = {
      ready: servoDead ? 0 : 1, maxJointErr: +maxJointErr.toFixed(3), torsoErr: +torsoErr.toFixed(3), comDrop: +comDrop.toFixed(3),
    };
    if (servoDead || maxJointErr > jointLim || torsoErr > torsoLim || comDrop > dropLim) return 'servo-fail';
    return null;
  }

  private applyKnockback(): void {
    const knockSpeed = envNum('SQC_DASH_KNOCK_SPEED', 3.0);
    const knockUp = envNum('SQC_DASH_KNOCK_UP', 1.8);
    const dx = this.bulletDir.x;
    const dy = this.bulletDir.y;
    const dz = this.bulletDir.z;
    const h = Math.hypot(dx, dz) || 1;
    const nx = dx / h, nz = dz / h;
    const bodies = this.world.body.bodies;
    const masses = this.world.sk.bodies;
    for (let i = 0; i < bodies.length; i++) {
      const m = masses[i]?.mass ?? 0;
      if (!(m > 0)) continue;
      bodies[i]!.applyImpulse({ x: m * nx * knockSpeed, y: m * (knockUp + Math.max(0, dy) * 0.5), z: m * nz * knockSpeed }, true);
    }
  }

  private endDash(reason: string): void {
    if (this.finishedFlag) return;
    this.endReason = reason;
    this.phase = 'ended';
    this.finishedFlag = true;
    const bodies = this.world.body.bodies;
    if (this.inFlight) {
      this.restorePhysicsAfterFlight();
      if (reason === 'wall' || reason === 'fall') {
        for (const rb of bodies) {
          rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
          rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
        }
      }
    }
    if (reason === 'bullet') this.applyKnockback();
    this.restoreEnv();
    this.control.actions.abort();
    this.control.manual.clear();
    // 一次性动作结束：关掉控制器，恢复物理后让角色自然倒地/被打飞。
    this.world.controller = null;
    this.world.driveEnabled = true;
    delete (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE;
    delete (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE;
    this.publish();
  }

  /** main 在结束/复位时调用：确保环境/物理状态/钩子恢复，避免残留。 */
  dispose(): void {
    if (this.directed) this.control.setDashDepth(0);
    this.flight?.dispose();
    this.flight = null;
    if (this.inFlight) this.restorePhysicsAfterFlight();
    this.restoreEnv();
    this.control.manual.clear();
  }

  private publish(): void {
    const s = this.comSnapshot();
    (globalThis as { __SQC_DASH_STATE?: unknown }).__SQC_DASH_STATE = {
      phase: this.phase,
      t: +this.elapsed.toFixed(2),
      windup: this.directed ? this.descentT : undefined,
      holdS: +this.holdStableT.toFixed(2),
      holdTarget: this.holdTarget,
      crouchP: this.crouchP,
      dashT: +this.dashT.toFixed(2),
      dashV: this.directed ? this.flight?.speed ?? 0 : +this.dashOffsetX(this.dashT).v.toFixed(2),
      vz: +s.vz.toFixed(2),
      rampT: this.dashRampT,
      holdT: +this.holdT.toFixed(2),
      liftActive: this.liftActive ? 1 : 0,
      x: +s.x.toFixed(3),
      y: +s.y.toFixed(3),
      vx: +s.vx.toFixed(2),
      vy: +s.vy.toFixed(2),
      xRel: +(s.x - this.x0).toFixed(3),
      wallFaceX: this.opts.wall?.faceX ?? null,
      z: +s.z.toFixed(3),
      directed: this.directed,
      wallHit: this.wallHit ? 1 : 0,
      bulletHit: this.bulletHit ? 1 : 0,
      maxV: +this.lastMaxV.toFixed(2),
      maxW: +this.lastMaxW.toFixed(2),
      endReason: this.endReason,
      finished: this.finishedFlag ? 1 : 0,
      cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null,
    };
  }

  private stepDirected(): void {
    if (!this.opts.move) return;
    const w = this.world, dt = w.dt;
    const move = this.opts.move;
    const uPrep = Math.min(1, this.elapsed / this.descentT);
    const load = this.phase === 'land' ? 1 - smooth(this.landingTime / 0.45)
      : smooth((uPrep - 0.26) / 0.50);
    this.control.setDashDepth(this.crouchP * load);
    for (const sd of ['l', 'r'] as const) {
      applyArmPose(this.control.manual, sd, mixPose(relaxedPose, crouchFistPose(sd), load));
    }
    if (this.phase === 'face') {
      const u = this.flight!.step(dt);
      w.advance(1);
      if (u >= 1) {
        this.flight!.dispose();
        this.flight = null;
        this.phase = 'crouch';
      }
    } else if (this.phase === 'crouch' || this.phase === 'charge') {
      w.advance(1);
      if (load >= 1) this.phase = 'charge';
      if (this.elapsed >= this.descentT && this.feetLoaded()) {
        this.phase = 'dash';
        this.flight = new Flight(w, move, Math.max(0.36, move.distance / this.opts.speed), 0.14);
      }
    } else if (this.phase === 'dash') {
      this.dashT += dt;
      const u = this.flight!.step(dt);
      w.advance(1);
      if (this.opts.onTravel(this.comSnapshot())) {
        this.finishedFlag = true;
        this.phase = 'ended';
        this.endReason = 'impact';
      } else if (u >= 1) {
        this.flight!.dispose();
        this.flight = null;
        this.phase = 'land';
      }
    } else if (this.phase === 'land') {
      w.advance(1);
      this.landingTime += dt;
      this.settled = load === 0 && standingReady(w, this.control) ? this.settled + dt : 0;
      if (this.settled >= 0.08) {
        this.finishedFlag = true;
        this.phase = 'ended';
        this.endReason = 'arrived';
      }
    }
    // 执行层确认实际倒地才报告失败，不按预计耗时切换动作。
    if (this.comSnapshot().y < 0.38) this.endDash('fall');
    this.publish();
  }

  /** 每个物理步调用一次（内部自行 advance / squat.step）。 */
  step(): void {
    if (this.finishedFlag) return;
    if (this.directed) {
      this.elapsed += this.world.dt;
      this.stepDirected();
      return;
    }
    this.applyArms();
    this.elapsed += this.world.dt;

    if (this.phase === 'crouch') {
      this.squat.step();
      if (this.bulletContact()) { this.bulletHit = true; this.endDash('bullet'); return; }
      const s = this.comSnapshot();
      const speed = Math.hypot(s.vx, s.vz);
      const loaded = this.feetLoaded();
      const inCrouch = s.y > 0.45 && s.y < 0.9 && Math.abs(s.vy) < 0.25 && speed < 0.12 && loaded;
      this.reachT = inCrouch ? this.reachT + this.world.dt : 0;
      if (this.reachT >= 0.35) {
        this.phase = 'hold';
        this.holdStableT = 0;
        this.holdT = 0;
      }
      this.publish();
      return;
    }

    if (this.phase === 'hold') {
      this.holdT += this.world.dt;
      if (!this.liftActive) {
        this.squat.step();
        if (this.bulletContact()) { this.bulletHit = true; this.endDash('bullet'); return; }
        const s = this.comSnapshot();
        const loaded = this.feetLoaded();
        const stable = s.y > 0.4 && s.y < 0.95 && Math.hypot(s.vx, s.vy, s.vz) < 0.08 && loaded;
        this.holdStableT = stable ? this.holdStableT + this.world.dt : 0;
        if (this.holdT >= this.liftStartT && s.y > 0.45 && s.y < 0.9) this.beginLift();
        if (this.holdStableT >= this.holdTarget) this.beginFlight();
        this.publish();
        return;
      }
      // 蹲姿保持中缓慢上升（虚空升空），伺服仍正常算；失效就掉。
      const offY = this.liftOffsetY(this.holdT);
      const dy = offY - this.prevOffY;
      this.prevOffY = offY;
      this.translateAll(0, dy);
      this.world.advance(1);
      if (this.bulletContact()) { this.bulletHit = true; this.endDash('bullet'); return; }
      const fail = this.checkServo(offY);
      if (fail) { this.endDash(fail); return; }
      this.holdStableT += this.world.dt;
      if (this.holdStableT >= this.holdTarget) this.beginFlight();
      this.publish();
      return;
    }

    if (this.phase === 'dash') {
      const dt = this.world.dt;
      this.dashT += dt;
      const off = this.dashOffsetX(this.dashT);
      const dx = off.x - this.prevOffX;
      this.prevOffX = off.x;
      // 虚空整体平移（只加水平增量；竖直高度由蹲姿上升段已经抬到 hoverH）。
      this.translateAll(dx, 0);
      this.world.advance(1);
      if (this.bulletContact()) { this.bulletHit = true; this.endDash('bullet'); return; }
      if (this.wallContact()) { this.wallHit = true; this.endDash('wall'); return; }
      const fail = this.checkServo(this.hoverH);
      if (fail) { this.endDash(fail); return; }
      if (this.dashT > Math.max(0.5, envNum('SQC_DASH_MAX_T', 60.0))) {
        this.endDash('fall');
        return;
      }
      this.publish();
    }
  }
}
