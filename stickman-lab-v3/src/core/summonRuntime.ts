import type { World } from './world';
import type { ControlModule } from './control';
import { SquatRuntime } from './squatRuntime';
import { HoverPose } from './chase/hoverPose';
import { supportCleanReset } from './servo/supportClean';
import { resetRescueState } from './servo/rescue';
import { standingReady } from './standServo/standingReady';
import { worldAngles } from './singleLegServo/singleLegFootPath';
import { captureStandHome, relocateStandHome } from './standServo/standRighting';
import {
  applyArmPose, applyHandPose, crouchFistPose, guardPose, holdPose, mixPose, reachPose, relaxedPose,
} from './combat/handPoses';

const envStore = (): Record<string, string> | undefined =>
  (globalThis as { process?: { env?: Record<string, string> } }).process?.env;

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

export type SummonKind = 'knife' | 'bomb';
export type SummonPhase = 'brace' | 'crouch' | 'conjure' | 'grab' | 'rise' | 'settle' | 'done';

export interface SummonOptions {
  kind: SummonKind;
  hand?: 'l' | 'r';
  crouchP?: number;
  descentT?: number;
  conjureT?: number;
  grabT?: number;
  riseT?: number;
  holdT?: number;
  /** 实战从当前朝向与脚锚进入，不初始化演示场景。 */
  inPlace?: boolean;
}

/**
 * 蹲下从地下掏出武器 → 站起持物：
 *   crouch 下蹲（双手/单手下探）→ conjure 物件从地下升起 → grab 握住 → rise 起立举到胸前 → settle 站定。
 * 物件网格与位姿由 main 按 phase/phaseT 驱动；本类只负责身体、手部手臂伺服与相位。
 */
export class SummonRuntime {
  readonly kind: SummonKind;
  readonly hand: 'l' | 'r';
  phase: SummonPhase = 'crouch';
  phaseT = 0;
  elapsed = 0;
  finished = false;
  readonly crouchP: number;
  readonly descentT: number;
  readonly conjureT: number;
  readonly grabT: number;
  readonly riseDur: number;
  readonly holdT: number;
  private squat: SquatRuntime | null = null;
  private brace: HoverPose | null = null;
  private readonly envSaved: Record<string, string | undefined> = {};
  private prevExternalHook: World['externalStepHook'] = null;
  private footAnchors: { l: { x: number; z: number; yaw: number }; r: { x: number; z: number; yaw: number } } | null = null;
  private footHook: ((w: World) => void) | null = null;
  private riseElapsed = 0;
  private settleT = 0;
  private groundT = 0;
  /** 原取物蹲起控制器在局部 +X 下工作。整场战斗继续使用原来的世界坐标。 */
  frame: { x: number; z: number; yaw: number } | null = null;

  private transformPose(yaw: number, fromX: number, fromZ: number, toX: number, toZ: number): void {
    const w = this.world;
    const sn = Math.sin(yaw), cs = Math.cos(yaw);
    const s = Math.sin(yaw / 2), c = Math.cos(yaw / 2);
    for (const rb of w.body.allBodies) {
      const p = rb.translation(), q = rb.rotation();
      const dx = p.x - fromX, dz = p.z - fromZ;
      rb.setTranslation({ x: toX + dx * cs + dz * sn, y: p.y, z: toZ - dx * sn + dz * cs }, true);
      rb.setRotation({ x: c*q.x + s*q.z, y: c*q.y + s*q.w, z: c*q.z - s*q.x, w: c*q.w - s*q.y }, true);
      rb.recomputeMassPropertiesFromColliders();
    }
    this.zeroBodies();
    w.body.updateDofState();
  }

  private leaveFrame(): void {
    if (!this.frame) return;
    const { x, z, yaw } = this.frame;
    this.frame = null;
    this.transformPose(yaw, 0, 0, x, z);
    this.control.resetToDefaultStand();
    relocateStandHome(this.world, x, z, yaw);
  }

  constructor(
    private readonly world: World,
    private readonly control: ControlModule,
    private readonly opts: SummonOptions,
  ) {
    this.kind = opts.kind;
    this.hand = opts.kind === 'knife' ? 'r' : (opts.hand ?? (Math.random() < 0.5 ? 'l' : 'r'));
    this.crouchP = Math.max(0.2, Math.min(0.85, opts.crouchP ?? 0.8));
    this.descentT = Math.max(0.3, opts.descentT ?? 0.9);
    this.conjureT = Math.max(0.2, opts.conjureT ?? 0.75);
    this.grabT = Math.max(0.05, opts.grabT ?? 0.25);
    this.riseDur = Math.max(0.3, opts.riseT ?? 1.6);
    this.holdT = Math.max(0.05, opts.holdT ?? 0.45);
  }

  private saveEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const k of ['SQD_T', 'SQC_SQD_HOLD_P', 'SQC_SQD_NO_SUPPORT', 'SQC_AUTO_RISE_ENABLE', 'SQC_AUTO_RISE_T', 'SQC_JUMP_MODE', 'SQC_RISE_HOLD_T']) {
      this.envSaved[k] = env[k];
    }
  }

  private restoreEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const [k, v] of Object.entries(this.envSaved)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }

  private finalSideKind(side: 'l' | 'r'): 'hold' | 'guard' {
    if (this.kind === 'knife') return 'hold';
    return side === this.hand ? 'hold' : 'guard';
  }

  private startSidePose(side: 'l' | 'r') {
    if (this.kind === 'bomb' && side !== this.hand) return guardPose(side);
    return reachPose(side, this.kind);
  }

  private applyArms(): void {
    const m = this.control.manual;
    if (this.phase === 'crouch') {
      const u = smooth(this.phaseT / Math.max(0.2, this.descentT * 0.75));
      for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, mixPose(relaxedPose, crouchFistPose(sd), u));
      return;
    }
    if (this.phase === 'conjure') {
      const u = smooth(Math.min(1, this.phaseT / Math.max(0.2, this.conjureT * 0.35)));
      for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, mixPose(crouchFistPose(sd), this.startSidePose(sd), u));
      return;
    }
    if (this.phase === 'grab') {
      for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, this.startSidePose(sd));
      return;
    }
    if (this.phase === 'rise') {
      const u = smooth(this.riseElapsed / Math.max(0.2, this.riseDur * 0.55));
      for (const sd of ['l', 'r'] as const) {
        const start = this.startSidePose(sd);
        const end = this.finalSideKind(sd) === 'hold' ? holdPose(sd, this.kind) : guardPose(sd);
        applyArmPose(m, sd, mixPose(start, end, u));
      }
      return;
    }
    for (const sd of ['l', 'r'] as const) applyHandPose(m, this.kind, this.hand, sd, this.finalSideKind(sd));
  }

  private allRbs(): Array<{ setLinvel(v: { x: number; y: number; z: number }, w: boolean): void; setAngvel(v: { x: number; y: number; z: number }, w: boolean): void; resetForces(w: boolean): void; resetTorques(w: boolean): void; translation(): { x: number; y: number; z: number }; setTranslation(v: { x: number; y: number; z: number }, w: boolean): void }> {
    const b = this.world.body as unknown as { allBodies?: Array<ReturnType<SummonRuntime['allRbs']>[number]>; bodies: Array<ReturnType<SummonRuntime['allRbs']>[number]> };
    return b.allBodies ?? b.bodies;
  }

  private zeroBodies(): void {
    for (const rb of this.allRbs()) {
      rb.setLinvel({ x: 0, y: 0, z: 0 }, true);
      rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      rb.resetForces(true);
      rb.resetTorques(true);
    }
    for (const rb of this.world.body.bodies) rb.setGravityScale(1, true);
  }

  private footYaw(w: World, side: 'l' | 'r'): number {
    const i = w.body.indexByKey.get('foot_' + side);
    if (i === undefined) return 0;
    const q = w.body.bodies[i]!.rotation();
    return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
  }

  private captureFootAnchors(): void {
    const w = this.world;
    const anchor = (side: 'l' | 'r') => {
      const i = w.body.indexByKey.get('foot_' + side);
      const p = i === undefined ? { x: 0, z: 0 } : w.body.bodies[i]!.translation();
      return { x: p.x, z: p.z, yaw: this.footYaw(w, side) };
    };
    this.footAnchors = { l: anchor('l'), r: anchor('r') };
  }

  private holdFeet(w: World): void {
    if (!this.footAnchors) return;
    for (const side of ['l', 'r'] as const) {
      const i = w.body.indexByKey.get('foot_' + side);
      if (i === undefined) continue;
      const rb = w.body.bodies[i]!;
      const a = this.footAnchors[side];
      const p = rb.translation();
      const v = rb.linvel();
      // 写的是速度而非力。每拍以锚点误差给出目标速度，保留少量原速度，避免正负限速间反复跳变。
      const follow = (e: number, vel: number) => Math.max(-1.2, Math.min(1.2, 45 * e + 0.15 * vel));
      rb.setLinvel({ x: follow(a.x - p.x, v.x), y: v.y, z: follow(a.z - p.z, v.z) }, true);
      const aw = rb.angvel();
      const ey = Math.atan2(Math.sin(a.yaw - this.footYaw(w, side)), Math.cos(a.yaw - this.footYaw(w, side)));
      const wy = Math.max(-2.5, Math.min(2.5, 35 * ey - 0.1 * aw.y));
      rb.setAngvel({ x: aw.x, y: wy, z: aw.z }, true);
    }
  }

  private installFootHook(): void {
    this.prevExternalHook = this.world.externalStepHook;
    if (!this.footHook) this.footHook = (w: World) => this.holdFeet(w);
    this.world.externalStepHook = this.footHook;
  }

  private restoreFootHook(): void {
    if (this.footHook && this.world.externalStepHook === this.footHook) this.world.externalStepHook = this.prevExternalHook;
  }

  start(): void {
    this.saveEnv();
    const w = this.world;
    const ctl = this.control;
    ctl.stopStandTurn();
    if (ctl.walkActive) ctl.cancelWalk();
    if (ctl.singleLegActive) ctl.cancelSingleLeg();
    ctl.actions.abort();
    ctl.manual.clear();
    supportCleanReset();
    resetRescueState();
    if (this.opts.inPlace) {
      const center = new Float64Array(3);
      w.body.com(center);
      const yaw = worldAngles(w.torso().rotation())[1];
      const x = center[0]!, z = center[2]!;
      this.frame = { x, z, yaw };
      this.transformPose(-yaw, x, z, 0, 0);
      relocateStandHome(w, 0, 0, 0);
      ctl.resetToDefaultStand();
    } else {
      // 记录当前站位并清空倒地/旧动作/外力，重置到干净标准站姿（脚仍落在地面上）。
      const c0 = new Float64Array(3);
      w.body.com(c0);
      const targetX = c0[0]!, targetZ = c0[2]!;
      w.controller = ctl;
      w.driveEnabled = true;
      w.reset();
      w.body.setFootMassScale(1);
      this.zeroBodies();
      const c1 = new Float64Array(3);
      w.body.com(c1);
      const dx = targetX - c1[0]!, dz = targetZ - c1[2]!;
      for (const rb of this.allRbs()) {
        const tr = rb.translation();
        rb.setTranslation({ x: tr.x + dx, y: tr.y, z: tr.z + dz }, true);
      }
      this.zeroBodies();
      w.drive.captureRest();
      ctl.resetToDefaultStand();
      supportCleanReset();
      resetRescueState();
      captureStandHome(w);
      w.drive.captureRest();
      this.zeroBodies();
      w.body.setFootMassScale(1);
    }
    if (this.frame) {
      // 刚结束弧线步时双脚常前后错开。先利用原地转身的骨架收脚，避免蹲起时一脚悬空。
      this.brace = new HoverPose(w, ctl, 0);
      this.phase = 'brace';
      this.publish();
      return;
    }
    this.beginCrouch();
  }

  private beginCrouch(): void {
    const w = this.world, ctl = this.control;
    this.captureFootAnchors();
    this.installFootHook();
    const env = envStore();
    if (env) {
      env.SQD_T = String(this.descentT);
      env.SQC_SQD_HOLD_P = String(this.crouchP);
      env.SQC_SQD_NO_SUPPORT = '0';
      env.SQC_AUTO_RISE_ENABLE = '0';
      env.SQC_JUMP_MODE = '0';
      delete env.SQC_AUTO_RISE_T;
    }
    this.squat = new SquatRuntime(w, ctl, { skipPreAlign: true });
    this.squat.start();
    this.phase = 'crouch';
    this.phaseT = 0;
    this.finished = false;
    this.riseElapsed = 0;
    this.settleT = 0;
    this.groundT = 0;
    this.applyArms();
    this.publish();
  }

  private crouchedGrounded(): boolean {
    const w = this.world;
    const c = new Float64Array(3);
    w.body.com(c);
    const v = this.control.sensors.comVel ?? new Float64Array(3);
    const fL = w.body.footNormalForce('l', w.dt);
    const fR = w.body.footNormalForce('r', w.dt);
    return fL > 10 && fR > 10 && c[1]! > 0.48 && c[1]! < 0.84 && Math.hypot(v[0]!, v[1]!, v[2]!) < 0.25;
  }

  private beginRise(): void {
    const env = envStore();
    if (env) delete env.SQC_SQD_HOLD_P;
    this.control.actions.abort();
    // 保留手臂 manual 目标：起立过程继续把物件举到胸前。
    this.world.switchPoseState('squat');
    (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE = { t: +this.world.clock.toFixed(3) };
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 1;
    this.phase = 'rise';
    this.phaseT = 0;
    this.riseElapsed = 0;
  }

  step(): void {
    if (this.finished) return;
    const w = this.world;
    const dt = w.dt;
    this.elapsed += dt;
    this.phaseT += dt;

    if (this.brace && this.frame) {
      const u = Math.min(1, this.phaseT / 0.28);
      this.brace.step({ x: 0, z: 0, lift: 0, elapsed: u * 0.18, yaw: 0, load: 0, thrust: 0, swing: 0 });
      if (u >= 1) {
        this.brace.dispose();
        this.brace = null;
        // 收脚姿势与原演示的下蹲初态对齐，避免把上一招的转腰和接触缓存带进蹲起。
        w.restoreStandPose();
        w.body.setFootMassScale(1);
        this.zeroBodies();
        this.control.resetToDefaultStand();
        this.beginCrouch();
      }
      this.publish();
      return;
    }

    if (this.phase === 'crouch' || this.phase === 'conjure' || this.phase === 'grab') {
      this.applyArms();
      this.squat?.step();
      if (this.phase === 'crouch') {
        this.groundT = this.crouchedGrounded() ? this.groundT + dt : 0;
        if (this.phaseT >= Math.max(0.55, this.descentT * 0.75) && this.groundT >= 0.12) {
          this.phase = 'conjure';
          this.phaseT = 0;
        }
      } else if (this.phase === 'conjure') {
        if (this.phaseT >= this.conjureT) {
          this.phase = 'grab';
          this.phaseT = 0;
        }
      } else if (this.phase === 'grab') {
        if (this.phaseT >= this.grabT) this.beginRise();
      }
      this.publish();
      return;
    }

    if (this.phase === 'rise') {
      this.applyArms();
      w.advance(1);
      this.riseElapsed += dt;
      if ((globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE === 1 || (!this.frame && this.riseElapsed > 5)) {
        this.phase = 'settle';
        this.phaseT = 0;
        this.settleT = 0;
      }
      this.publish();
      return;
    }

    if (this.phase === 'settle') {
      this.applyArms();
      w.advance(1);
      this.settleT = !this.frame || standingReady(w, this.control) ? this.settleT + dt : 0;
      if (this.settleT >= this.holdT) {
        this.restoreEnv();
        delete (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE;
        delete (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE;
        this.restoreFootHook();
        this.leaveFrame();
        this.finished = true;
        this.phase = 'done';
        this.publish();
        return;
      }
      this.publish();
    }
  }

  dispose(): void {
    this.brace?.dispose();
    this.brace = null;
    this.restoreEnv();
    this.restoreFootHook();
    this.leaveFrame();
  }

  private publish(): void {
    const c = new Float64Array(3);
    this.world.body.com(c);
    (globalThis as { __SQC_SUMMON_STATE?: unknown }).__SQC_SUMMON_STATE = {
      kind: this.kind,
      hand: this.hand,
      phase: this.phase,
      t: +this.elapsed.toFixed(2),
      phaseT: +this.phaseT.toFixed(2),
      conjureT: this.conjureT,
      grabT: this.grabT,
      com: [+c[0]!.toFixed(3), +c[1]!.toFixed(3), +c[2]!.toFixed(3)],
      finished: this.finished ? 1 : 0,
      cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null,
    };
  }
}
