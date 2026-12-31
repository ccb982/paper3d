import type { World } from './world';
import type { ControlModule } from './control';
import { SquatRuntime } from './squatRuntime';
import { supportCleanReset } from './servo/supportClean';
import { resetRescueState } from './servo/rescue';
import { captureStandHome, resetStandRighting } from './standServo/standRighting';
import { applyArmPose, crouchFistPose, mixPose, relaxedPose } from './combat/handPoses';

const envStore = (): Record<string, string> | undefined =>
  (globalThis as { process?: { env?: Record<string, string> } }).process?.env;

const smooth = (u: number): number => {
  const x = Math.max(0, Math.min(1, u));
  return x * x * (3 - 2 * x);
};

export type ReassemblePhase = 'scatter' | 'converge' | 'show' | 'rise' | 'settle' | 'done';

export interface ReassembleOptions {
  targetX: number;
  targetZ: number;
  /** 重组后的初始朝向（面向玩家方位） */
  yaw?: number;
  crouchP?: number;
  descentT?: number;
  scatterT?: number;
  convergeT?: number;
  showT?: number;
}

/**
 * 倒下后的海猫裂解重组：
 *   隐藏骨架重置到落点 → 暗中下蹲 → 碎片飞散/汇聚到蹲姿 → 显示蹲下的海猫 → 起立。
 * 碎片实体位姿由 main 根据 phase/phaseT 与该实体实时物理姿态插值驱动。
 */
export class ReassembleRuntime {
  phase: ReassemblePhase = 'scatter';
  phaseT = 0;
  elapsed = 0;
  finished = false;
  readonly scatterDur: number;
  readonly convergeDur: number;
  readonly showDur: number;
  readonly targetX: number;
  readonly targetZ: number;
  readonly targetYaw: number;
  private readonly crouchP: number;
  private readonly descentT: number;
  private squat: SquatRuntime | null = null;
  private readonly envSaved: Record<string, string | undefined> = {};
  private riseT = 0;
  private settleT = 0;
  private prevExternalHook: World['externalStepHook'] = null;
  private groundT = 0;
  private footAnchors: { l: { x: number; z: number; yaw: number }; r: { x: number; z: number; yaw: number } } | null = null;
  private footHook: ((w: World, dt: number) => void) | null = null;

  constructor(
    private readonly world: World,
    private readonly control: ControlModule,
    opts: ReassembleOptions,
  ) {
    this.targetX = opts.targetX;
    this.targetZ = opts.targetZ;
    this.targetYaw = opts.yaw ?? 0;
    this.crouchP = Math.max(0.2, Math.min(0.85, opts.crouchP ?? 0.8));
    this.descentT = Math.max(0.3, opts.descentT ?? 0.9);
    this.scatterDur = Math.max(0.2, opts.scatterT ?? 0.55);
    this.convergeDur = Math.max(0.3, opts.convergeT ?? 0.9);
    this.showDur = Math.max(0.05, opts.showT ?? 0.35);
  }

  private saveEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const k of [
      'SQD_T', 'SQC_SQD_HOLD_P', 'SQC_SQD_NO_SUPPORT', 'SQC_AUTO_RISE_ENABLE', 'SQC_AUTO_RISE_T', 'SQC_JUMP_MODE',
      'SQC_HIP_IN_RANDOM', 'SQC_HIP_IN_TARGET',
    ]) {
      this.envSaved[k] = env[k];
    }
    env.SQD_T = String(this.descentT);
    env.SQC_SQD_HOLD_P = String(this.crouchP);
    env.SQC_AUTO_RISE_ENABLE = '0';
    env.SQC_JUMP_MODE = '0';
    env.SQC_HIP_IN_RANDOM = '0';
    env.SQC_HIP_IN_TARGET = '0';
    delete env.SQC_AUTO_RISE_T;
  }

  private restoreEnv(): void {
    const env = envStore();
    if (!env) return;
    for (const [k, v] of Object.entries(this.envSaved)) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }

  private applyArms(): void {
    const m = this.control.manual;
    if (this.phase === 'scatter' || this.phase === 'converge' || this.phase === 'show') {
      for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, crouchFistPose(sd));
      return;
    }
    const u = this.phase === 'rise' ? smooth(Math.min(1, this.riseT / 0.55)) : 1;
    for (const sd of ['l', 'r'] as const) applyArmPose(m, sd, mixPose(crouchFistPose(sd), relaxedPose, u));
  }

  private allRbs(): Array<{ setLinvel(v: { x: number; y: number; z: number }, w: boolean): void; setAngvel(v: { x: number; y: number; z: number }, w: boolean): void; resetForces(w: boolean): void; resetTorques(w: boolean): void; translation(): { x: number; y: number; z: number }; setTranslation(v: { x: number; y: number; z: number }, w: boolean): void }> {
    const b = this.world.body as unknown as { allBodies?: Array<ReturnType<ReassembleRuntime['allRbs']>[number]>; bodies: Array<ReturnType<ReassembleRuntime['allRbs']>[number]> };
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

  start(): void {
    this.saveEnv();
    const w = this.world;
    const ctl = this.control;
    this.prevExternalHook = w.externalStepHook;
    w.externalStepHook = null;
    ctl.actions.abort();
    ctl.manual.clear();
    ctl.stopStandTurn();
    if (ctl.walkActive) ctl.cancelWalk();
    if (ctl.singleLegActive) ctl.cancelSingleLeg();
    supportCleanReset();
    resetRescueState();
    w.controller = ctl;
    w.driveEnabled = true;
    // 1) 彻底清掉倒地时的速度/外力/残余动作，回到干净站立骨架（原点）。
    w.reset();
    w.body.setFootMassScale(1);
    this.zeroBodies();
    // 1.5) 按玩家方位在隐藏骨架初始朝向基础上整体绕竖直轴旋转（重组后直接面向玩家）。
    if (Math.abs(this.targetYaw) > 1e-6) {
      const com = new Float64Array(3); w.body.com(com);
      const c = Math.cos(this.targetYaw), sn = Math.sin(this.targetYaw);
      const qs = Math.sin(this.targetYaw / 2), qc = Math.cos(this.targetYaw / 2);
      for (const rb of w.body.allBodies) {
        const p = rb.translation();
        const dx = p.x - com[0]!, dz = p.z - com[2]!;
        rb.setTranslation({ x: com[0]! + dx * c + dz * sn, y: p.y, z: com[2]! - dx * sn + dz * c }, true);
        const q = rb.rotation();
        rb.setRotation({ x: qc * q.x + qs * q.z, y: qc * q.y + qs * q.w, z: qc * q.z - qs * q.x, w: qc * q.w - qs * q.y }, true);
      }
      resetStandRighting(w);
      captureStandHome(w);
      w.drive.captureRest();
      this.zeroBodies();
    }
    // 2) 只横向平移到落点，保持地面高度/站立姿态；重新捕获站姿 home。
    const c0 = new Float64Array(3);
    w.body.com(c0);
    const dx = this.targetX - c0[0]!;
    const dz = this.targetZ - c0[2]!;
    for (const rb of this.allRbs()) {
      const p = rb.translation();
      rb.setTranslation({ x: p.x + dx, y: p.y, z: p.z + dz }, true);
    }
    this.zeroBodies();
    w.drive.captureRest();
    // 3) 清空 Control 遗留状态（手抛/支撑/足底传感器/旧动作全局），保证不带入任何外力。
    ctl.resetToDefaultStand();
    supportCleanReset();
    resetRescueState();
    captureStandHome(w);
    w.drive.captureRest();
    this.zeroBodies();
    this.captureFootAnchors();
    this.installFootHook();
    // resetToDefaultStand 会删除环境变量和 __SQC_* 全局；在其后重新设置本次蹲姿环境。
    const env = envStore();
    if (env) {
      env.SQD_T = String(this.descentT);
      env.SQC_SQD_HOLD_P = String(this.crouchP);
      env.SQC_SQD_NO_SUPPORT = '0';
      env.SQC_AUTO_RISE_ENABLE = '0';
      env.SQC_JUMP_MODE = '0';
      env.SQC_HIP_IN_RANDOM = '0';
      env.SQC_HIP_IN_TARGET = '0';
      delete env.SQC_AUTO_RISE_T;
    }
    (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__ = 1;
    this.groundT = 0;
    this.squat = new SquatRuntime(w, ctl, { skipPreAlign: true });
    this.squat.start();
    this.applyArms();
    this.phase = 'scatter';
    this.phaseT = 0;
    this.elapsed = 0;
    this.finished = false;
    this.publish();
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
      const kraft = (e: number, vel: number): number => Math.max(-1.2, Math.min(1.2, 55 * e - 12 * vel));
      rb.setLinvel({ x: kraft(a.x - p.x, v.x), y: v.y, z: kraft(a.z - p.z, v.z) }, true);
      const aw = rb.angvel();
      const ey = Math.atan2(Math.sin(a.yaw - this.footYaw(w, side)), Math.cos(a.yaw - this.footYaw(w, side)));
      const wy = Math.max(-2.5, Math.min(2.5, -35 * ey + 8 * aw.y));
      rb.setAngvel({ x: aw.x, y: wy, z: aw.z }, true);
    }
  }

  private installFootHook(): void {
    if (!this.footHook) this.footHook = (w: World) => this.holdFeet(w);
    this.world.externalStepHook = this.footHook;
  }

  private readyForRise(): boolean {
    const c = new Float64Array(3);
    this.world.body.com(c);
    const v = this.control.sensors.comVel ?? new Float64Array(3);
    const dt = this.world.dt;
    const fL = this.world.body.footNormalForce('l', dt);
    const fR = this.world.body.footNormalForce('r', dt);
    const li = this.world.body.indexByKey.get('foot_l');
    const ri = this.world.body.indexByKey.get('foot_r');
    const fyL = li !== undefined ? this.world.body.bodies[li]!.translation().y : 9;
    const fyR = ri !== undefined ? this.world.body.bodies[ri]!.translation().y : 9;
    // 必须是双脚真实承重、脚底贴地（不是悬空/穿地）、重心在蹲姿高度且几乎静止。
    const grounded = fL > 10 && fR > 10 && fyL > 0.015 && fyL < 0.13 && fyR > 0.015 && fyR < 0.13;
    const inCrouch = c[1]! > 0.48 && c[1]! < 0.84;
    const still = Math.hypot(v[0]!, v[1]!, v[2]!) < 0.12;
    return grounded && inCrouch && still;
  }

  private beginRise(): void {
    const env = envStore();
    if (env) delete env.SQC_SQD_HOLD_P;
    // 不带入任何残余速度/外力：蹲姿站定清零后再起立。
    this.zeroBodies();
    this.world.body.setFootMassScale(1);
    this.control.actions.abort();
    this.control.manual.clear();
    this.world.switchPoseState('squat');
    (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE = { t: +this.world.clock.toFixed(3) };
    (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE = 1;
    (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__ = 0;
    this.phase = 'rise';
    this.phaseT = 0;
    this.riseT = 0;
  }

  step(): void {
    if (this.finished) return;
    const w = this.world;
    const dt = w.dt;
    this.elapsed += dt;
    this.phaseT += dt;

    if (this.phase === 'scatter' || this.phase === 'converge') {
      this.applyArms();
      this.squat?.step();
      if (this.phase === 'scatter' && this.phaseT >= this.scatterDur) {
        this.phase = 'converge';
        this.phaseT = 0;
      } else if (this.phase === 'converge' && this.phaseT >= this.convergeDur && this.readyForRise()) {
        // 重组完成的瞬间：双脚贴地/承重/静止检查通过 → 清速度外力，冻结成稳定的地上蹲姿再亮相。
        this.zeroBodies();
        this.world.body.setFootMassScale(1);
        this.phase = 'show';
        this.phaseT = 0;
        (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__ = 0;
      }
      this.publish();
      return;
    }

    if (this.phase === 'show') {
      // 冻结展示真正站地的蹲姿（不推进物理、不带入外部速度/力）。
      if (this.phaseT >= this.showDur) {
        if (this.readyForRise()) this.beginRise();
        else this.phaseT = this.showDur - 0.05;
      }
      this.publish();
      return;
    }

    if (this.phase === 'rise') {
      w.advance(1);
      this.riseT += dt;
      if ((globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE === 1) {
        this.phase = 'settle';
        this.phaseT = 0;
        this.settleT = 0;
      } else if (this.riseT > 5) {
        this.phase = 'settle';
        this.phaseT = 0;
        this.settleT = 0;
      }
      this.publish();
      return;
    }

    if (this.phase === 'settle') {
      w.advance(1);
      this.settleT += dt;
      if (this.settleT >= 0.45) {
        this.restoreEnv();
        delete (globalThis as { __SQC_AUTO_RISE?: unknown }).__SQC_AUTO_RISE;
        delete (globalThis as { __SQC_RISE_ACTIVE?: unknown }).__SQC_RISE_ACTIVE;
        (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__ = 0;
        this.world.externalStepHook = this.prevExternalHook;
        this.finished = true;
        this.phase = 'done';
        this.publish();
        return;
      }
      this.publish();
    }
  }

  dispose(): void {
    this.restoreEnv();
    this.world.externalStepHook = this.prevExternalHook;
    (globalThis as { __SQC_HIDE_CHARACTER__?: unknown }).__SQC_HIDE_CHARACTER__ = 0;
  }

  private publish(): void {
    const c = new Float64Array(3);
    this.world.body.com(c);
    (globalThis as { __SQC_REASSEMBLE_STATE?: unknown }).__SQC_REASSEMBLE_STATE = {
      phase: this.phase,
      t: +this.elapsed.toFixed(2),
      phaseT: +this.phaseT.toFixed(2),
      scatterT: this.scatterDur,
      convergeT: this.convergeDur,
      showT: this.showDur,
      targetX: +this.targetX.toFixed(3),
      targetZ: +this.targetZ.toFixed(3),
      com: [+c[0]!.toFixed(3), +c[1]!.toFixed(3), +c[2]!.toFixed(3)],
      finished: this.finished ? 1 : 0,
      cmd: (globalThis as { __SQC_CMD_PD?: { cmd?: string } }).__SQC_CMD_PD?.cmd ?? null,
    };
  }
}
