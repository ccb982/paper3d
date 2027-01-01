import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { samplePPath } from '../command/squatCommon';
import { solveStandStage1 } from './standStage1';
import { standSupportGeometry, projectPolyMargin, publishStandMargins } from '../standMargin';
import { buildStandStage2 } from './standStage2';
import { readStanceFrame } from '../stanceFrame';
import { worldAngles } from '../singleLegServo/singleLegFootPath';
import { ankleYawAssist, PLANTED_YAW_ANKLE_MAX, PLANTED_YAW_HIP_MAX } from '../walkServo/turnYaw';

/**
 * New standing pipeline command:
 *   Stage0 contact/support (read-only, supplied by Control)
 *   -> Stage1 gravity/support wrench -> leg ID feedforward
 *   -> Stage2 stance-aware posture targets/PD
 *   -> Control's single FinalPD/Executor output.
 */
export interface StandTurnOptions {
  /** 髋 yaw 目标偏转（rad，相对起始站姿；双侧同向）。 */
  hipYaw?: number;
  /** 斜坡时长（s）。 */
  duration?: number;
  /** 踝 yaw 参与分配比例（>0 与髋同向助力；<0 反向补偿/仅平贴）。 */
  ankleYawShare?: number;
  /** 踝 roll 平贴补偿增益（基于脚 roll 误差的 PD 目标修正）。 */
  ankleRollComp?: number;
  /** 髋 roll 目标偏转（rad，相对起始站姿；用于站立换重基元验证）。 */
  hipRoll?: number;
  /** 目标 COM 侧向位移（m，+z=左）；闭环命令髋 roll，踝 roll 保持脚平贴。 */
  comShiftZ?: number;
  /** 目标 COM 沿起始朝向局部左方向位移（m，+左）；闭环命令髋 roll。 */
  comShiftLocalLeft?: number;
}

export class StandServoCommand implements LowerBodyCommand {
  readonly id = 'stand' as const;
  /** 短促蓄力只给出蹲深，仍由站立的接触支撑和关节控制执行。 */
  dashDepth = 0;
  private entryQ: Float64Array | null = null;
  private elapsed = 0;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private holdEntryPose = false;
  private stanceCenterX = 0;
  private stanceCenterZ = 0;
  private handoffSupport: { copX: number; copZ: number; shareL?: number; shareR?: number } | null = null;
  private handoffBalance = false;
  private handoffSettledT = 0;
  /** walk→stand 交接用完整 DCM 阻尼目标；其他交接保持旧增益。 */
  private handoffFromWalk = false;
  private cycleStance = false;
  // 站立平衡下的髋/踝转向基元（固定双脚，命令层只写 qRef/kp/kd，PD 出力）
  private turnActive = false;
  private turnT = 0;
  private turnDuration = 2.0;
  private turnHipTarget = 0.6;
  private turnAnkleYawShare = 0;
  private turnAnkleRollComp = 0;
  private turnHipRollTarget = 0;
  private turnComShiftZ = 0;
  private turnComShiftLeft = 0;
  private turnBaseComZ = 0;
  private turnBaseComX = 0;
  private turnBaseTorsoYaw = 0;
  private turnBaseReady = false;
  private readonly turnBaseHipRoll = [0, 0];
  private readonly turnBaseHipYaw = [0, 0];
  private readonly turnBaseAnkleYaw = [0, 0];
  private readonly turnBaseAnkleRoll = [0, 0];
  private readonly turnBaseFootRoll = [0, 0];

  constructor(private readonly n: number) {
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  /** Walk→stand handoff: capture last hold pose and feasible CoP/load share. */
  beginHandoff(cop?: { copX: number; copZ: number; shareL?: number; shareR?: number } | null, source: 'step' | 'walk' | 'cycle' = 'step'): void {
    this.holdEntryPose = true;
    this.handoffBalance = true;
    this.handoffFromWalk = source !== 'step';
    this.cycleStance = source === 'cycle';
    this.handoffSettledT = 0;
    (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 1;
    this.handoffSupport = cop && Number.isFinite(cop.copX + cop.copZ) ? { ...cop } : null;
  }
  holdCurrentPose(): void { this.holdEntryPose = true; }

  /** 开启站立转向基元：固定双脚，命令层用髋 yaw 主转向、踝限位内补偿。 */
  startTurn(opts: StandTurnOptions = {}): void {
    this.turnActive = true;
    this.turnT = 0;
    this.turnBaseReady = false;
    const hipRaw = Number.isFinite(opts.hipYaw) ? Number(opts.hipYaw) : 0.6;
    this.turnHipTarget = Math.max(-PLANTED_YAW_HIP_MAX, Math.min(PLANTED_YAW_HIP_MAX, hipRaw));
    this.turnDuration = Math.max(0.1, Number.isFinite(opts.duration) ? Number(opts.duration) : 2.0);
    this.turnAnkleYawShare = Math.max(-1, Math.min(1, Number(opts.ankleYawShare ?? 0) || 0));
    this.turnAnkleRollComp = Math.max(0, Number(opts.ankleRollComp ?? 0) || 0);
    this.turnHipRollTarget = Number.isFinite(opts.hipRoll) ? Number(opts.hipRoll) : 0;
    this.turnComShiftZ = Number.isFinite(opts.comShiftZ) ? Number(opts.comShiftZ) : 0;
    this.turnComShiftLeft = Math.max(-0.05, Math.min(0.05, Number.isFinite(opts.comShiftLocalLeft) ? Number(opts.comShiftLocalLeft) : 0));
  }

  stopTurn(): void {
    this.turnActive = false;
    this.turnT = 0;
    this.turnBaseReady = false;
  }

  get turnRunning(): boolean { return this.turnActive; }
  get turnBusy(): boolean { return this.turnActive && this.turnT < this.turnDuration; }

  reset(): void {
    this.dashDepth = 0;
    this.turnActive = false;
    this.turnT = 0;
    this.turnBaseReady = false;
    this.holdEntryPose = false;
    this.stanceCenterX = 0;
    this.stanceCenterZ = 0;
    this.handoffBalance = false;
    this.handoffFromWalk = false;
    this.cycleStance = false;
    this.handoffSettledT = 0;
    this.handoffSupport = null;
    (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 0;
    this.entryQ = null;
    this.elapsed = 0;
    this.tauGravity.fill(0);
    this.ff.fill(0);
    this.qRef.fill(0);
    this.kp.fill(Number.NaN);
    this.kd.fill(Number.NaN);
  }

  step(ctx: LowerBodyContext): LowerBodyOutput {
    const body = ctx.world.body;
    const dt = Math.max(1e-5, ctx.dt);
    if (!this.entryQ) {
      this.entryQ = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) this.entryQ[i] = body.dofs[i]?.angle ?? 0;
      this.elapsed = 0;
    }
    this.elapsed += dt;
    const st0 = ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    const whole = st0?.whole;
    const comXNow = whole ? whole.com.x : Number(st0?.comX) || 0;
    const comYNow = whole ? whole.com.y : Number(st0?.comY) || 0;
    const comZNow = whole ? whole.com.z : Number(st0?.comZ) || 0;
    const comVXNow = whole ? whole.comVel.x : Number(st0?.comVX) || 0;
    const comVZNow = whole ? whole.comVel.z : Number(st0?.comVZ) || 0;
    const stance = readStanceFrame(ctx.world);
    const staggered = stance.staggered;

    // 查表步延续停步时的双脚中点，防止脚掌滚动改变接触凸包后又把支撑目标拉偏。
    const standGeo = st0 ? standSupportGeometry(st0) : null;
    if (staggered && st0 && standGeo) {
      this.stanceCenterX = this.cycleStance ? (st0.feet[0].footX + st0.feet[1].footX) * .5 : standGeo.centroid.x;
      this.stanceCenterZ = this.cycleStance ? (st0.feet[0].footZ + st0.feet[1].footZ) * .5 : standGeo.centroid.z;
      this.handoffBalance = true;
      this.handoffSupport = null;
      ctx.setComTarget?.(this.stanceCenterX, this.stanceCenterZ);
    }
    if (this.elapsed >= 0.5) this.holdEntryPose = false;

    if (this.handoffBalance && st0) {
      const fx0 = staggered ? this.stanceCenterX : 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
      const fz0 = staggered ? this.stanceCenterZ : 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
      const err = Math.hypot(comXNow - fx0, comZNow - fz0);
      const vel = Math.hypot(comVXNow, comVZNow);
      const settled = this.elapsed >= 0.5 && err <= 0.015 && vel <= 0.05;
      this.handoffSettledT = settled ? this.handoffSettledT + dt : 0;
      if (this.handoffSettledT >= 0.25 && !staggered) { this.handoffBalance = false; this.handoffFromWalk = false; }
    }

    const s2 = buildStandStage2(ctx.world, this.entryQ, this.elapsed, dt, ctx.upperOnly === true, undefined, undefined, true);
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    if (this.holdEntryPose && this.entryQ) {
      for (let i = 0; i < this.n; i++) {
        const d = body.dofs[i]!;
        if (/^(hip|knee|foot|ankle|spine|neck)_/.test(d.name)) this.qRef[i] = this.entryQ[i]!;
      }
    }
    this.tauGravity.fill(0);
    this.ff.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    if (st0) {
      let target = this.handoffSupport;
      this.handoffSupport = null;
      if (!target && this.handoffBalance) {
        const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
        // 短步停下时两脚在前向重叠，过大的回中增益会把压力中心推至后缘。
        // 查表步交回站立后让 Stage1 先吸收剩余速度，再缓和回中。
        const kp = Math.max(0, Number(env.SQC_STAND_HANDOFF_KP ?? (this.cycleStance ? 1 : 3)) || 0);
        const h = Math.max(0.55, comYNow || 0.94);
        const om = Math.sqrt(9.81 / h);
        const fx = staggered ? this.stanceCenterX : 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
        const fz = staggered ? this.stanceCenterZ : 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
        const cx = comXNow, cz = comZNow;
        const cvx = comVXNow, cvz = comVZNow;
        if (this.handoffFromWalk) {
          // 行走→站立：在捕获点目标上加入适度速度阻尼（kv 可调），避免步行末速在站立
          // 首秒内把 COM 横向甩出 5cm，同时不像满 DCM 那样把 CoP 目标推到支撑边缘饱和。
          const envH = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
          const kv = Math.max(0, Number(envH.SQC_STAND_WALK_HANDOFF_KV ?? (this.cycleStance ? 2 : 1.5)) || 0);
          const damp = (1 + kv) / om;
          target = {
            copX: cx + damp * cvx + kp * (cx - fx),
            copZ: cz + damp * cvz + kp * (cz - fz),
          };
        } else {
          target = {
            copX: cx + cvx / om + kp * (cx - fx),
            copZ: cz + cvz / om + kp * (cz - fz),
          };
        }
      }
      if (target && standGeo && staggered) {
        const q = projectPolyMargin({ x: target.copX, z: target.copZ }, standGeo.hull, standGeo.targetMargin);
        target = { copX: q.x, copZ: q.z };
      }
      if (standGeo) publishStandMargins(ctx.world, st0, standGeo, target ? { x: target.copX, z: target.copZ } : null);
      const s1 = solveStandStage1(ctx.world, st0, dt, { ...target, cycleStance: this.cycleStance || this.dashDepth > 0 });
      this.ff.set(s1.tau);
      support = s1.support;
      if (ctx.upperOnly) {
        for (let i = 0; i < this.n; i++) {
          const d = body.dofs[i]!;
          if (/^(spine|neck)_/.test(d.name)) this.ff[i] = 0;
        }
      }
    } else {
      body.gravityComp(this.tauGravity, -9.81);
    }

    if (this.dashDepth > 0) {
      const pose = samplePPath(this.dashDepth);
      const bend = (key: string, angle: number, kp: number, kd: number) => {
        const i = body.dofByName(key, 2);
        if (i < 0) return;
        this.qRef[i] = angle;
        this.kp[i] = kp;
        this.kd[i] = kd;
      };
      for (const sd of ['l', 'r']) {
        bend('hip_' + sd, pose.hip, 340, 12);
        bend('knee_' + sd, pose.knee, 550, 14);
        bend('foot_' + sd, pose.ankle, 300, 8);
      }
      bend('spine1', pose.sp1, 140, 10);
      bend('spine2', pose.sp2, 140, 10);
      bend('spine3', pose.sp3, 140, 10);
    }
    if (this.turnActive && st0) {
      this.turnT += dt;
      const bodyNow = ctx.world.body;
      const idx = (name: string, ax: number) => bodyNow.dofByName(name, ax);
      if (!this.turnBaseReady) {
        for (const [k, sd] of (['l', 'r'] as const).entries()) {
          const hi = idx(`hip_${sd}`, 1), ai = idx(`foot_${sd}`, 1), ar = idx(`foot_${sd}`, 0), hr = idx(`hip_${sd}`, 0);
          this.turnBaseHipYaw[k] = hi >= 0 ? bodyNow.dofs[hi]!.angle : 0;
          this.turnBaseHipRoll[k] = hr >= 0 ? bodyNow.dofs[hr]!.angle : 0;
          this.turnBaseAnkleYaw[k] = ai >= 0 ? bodyNow.dofs[ai]!.angle : 0;
          this.turnBaseAnkleRoll[k] = ar >= 0 ? bodyNow.dofs[ar]!.angle : 0;
          this.turnBaseFootRoll[k] = Number(st0.feet[k]?.footWorldRoll ?? 0) || 0;
        }
        this.turnBaseComZ = comZNow;
        this.turnBaseComX = comXNow;
        const tbi = bodyNow.indexByKey.get('torso');
        this.turnBaseTorsoYaw = tbi !== undefined ? worldAngles(bodyNow.bodies[tbi]!.rotation())[1] : 0;
        this.turnBaseReady = true;
      }
      const u = Math.max(0, Math.min(1, this.turnT / this.turnDuration));
      const sm = u * u * (3 - 2 * u);
      const delta = this.turnHipTarget * sm;
      let deltaRoll = this.turnHipRollTarget * sm;
      if (Math.abs(this.turnComShiftLeft) > 1e-9) {
        const lx = Math.sin(this.turnBaseTorsoYaw), lz = Math.cos(this.turnBaseTorsoYaw);
        const shift = this.turnComShiftLeft * sm;
        const tx = this.turnBaseComX + lx * shift, tz = this.turnBaseComZ + lz * shift;
        const comX = comXNow, comZ = comZNow;
        const errLeft = (tx - comX) * lx + (tz - comZ) * lz;
        deltaRoll = Math.max(-0.095, Math.min(0.095, 2.0 * shift + 1.0 * errLeft));
      } else if (Math.abs(this.turnComShiftZ) > 1e-9) {
        // 站立换重基元：COM 侧向闭环 -> 双侧髋 roll 命令（限幅在稳定区 ±4.6°），
        // 踝 roll 仍只做平贴限位补偿；PD 由现有执行器完成。
        const targetZ = this.turnBaseComZ + this.turnComShiftZ * sm;
        const comZ = comZNow;
        // 前馈近似逆增益 + COM 误差反馈；限幅在站立换重稳定区（约 ±5.4° 髋 roll）。
        deltaRoll = Math.max(-0.095, Math.min(0.095, 2.0 * this.turnComShiftZ * sm + 1.0 * (targetZ - comZ)));
      }
      for (const [k, sd] of (['l', 'r'] as const).entries()) {
        const hr = idx(`hip_${sd}`, 0);
        if (hr >= 0 && Math.abs(deltaRoll) > 1e-9) {
          const d = bodyNow.dofs[hr]!;
          this.qRef[hr] = Math.max(d.min, Math.min(d.max, this.turnBaseHipRoll[k]! + deltaRoll));
          if (Number.isFinite(this.kp[hr]!)) this.kp[hr] = Math.max(this.kp[hr]!, 300);
          if (Number.isFinite(this.kd[hr]!)) this.kd[hr] = Math.max(this.kd[hr]!, 12);
        }
        const hi = idx(`hip_${sd}`, 1);
        if (hi >= 0) {
          const d = bodyNow.dofs[hi]!;
          this.qRef[hi] = Math.max(d.min, Math.min(d.max, this.turnBaseHipYaw[k]! + delta));
          if (Number.isFinite(this.kp[hi]!)) this.kp[hi] = Math.max(this.kp[hi]!, 300);
          if (Number.isFinite(this.kd[hi]!)) this.kd[hi] = Math.max(this.kd[hi]!, 12);
        }
        const ai = idx(`foot_${sd}`, 1);
        if (ai >= 0) {
          const d = bodyNow.dofs[ai]!;
          const lim = Math.max(0.02, Math.min(PLANTED_YAW_ANKLE_MAX, Math.min(Math.abs(d.min), Math.abs(d.max)) * 0.9));
          // 命令层：踝 yaw 同向助力（与髋同向才增加净躯干 yaw）；踝只做 PD 目标，不出力矩。
          const share = ankleYawAssist(delta, this.turnAnkleYawShare, lim);
          this.qRef[ai] = Math.max(d.min, Math.min(d.max, this.turnBaseAnkleYaw[k]! + share));
          if (Number.isFinite(this.kp[ai]!)) this.kp[ai] = Math.max(this.kp[ai]!, 80);
          if (Number.isFinite(this.kd[ai]!)) this.kd[ai] = Math.max(this.kd[ai]!, 8);
        }
        const ar = idx(`foot_${sd}`, 0);
        if (ar >= 0) {
          const d = bodyNow.dofs[ar]!;
          const rollErr = (Number(st0.feet[k]?.footWorldRoll ?? this.turnBaseFootRoll[k]) || 0) - this.turnBaseFootRoll[k]!;
          const lim = Math.max(0.02, Math.min(0.22, Math.min(Math.abs(d.min), Math.abs(d.max)) * 0.9));
          const comp = Math.max(-lim, Math.min(lim, -this.turnAnkleRollComp * rollErr));
          this.qRef[ar] = Math.max(d.min, Math.min(d.max, this.turnBaseAnkleRoll[k]! + comp));
          if (Number.isFinite(this.kp[ar]!)) this.kp[ar] = Math.max(this.kp[ar]!, 90);
          if (Number.isFinite(this.kd[ar]!)) this.kd[ar] = Math.max(this.kd[ar]!, 8);
        }
      }
    }
    const legDbg: Record<string, unknown> = {};
    for (const n of ['hip_l', 'knee_l', 'foot_l', 'hip_r', 'knee_r', 'foot_r', 'spine1', 'spine2', 'spine3', 'neck']) {
      const i = body.dofByName(n, 2);
      if (i < 0) continue;
      const d = body.dofs[i]!;
      const kp = Number.isFinite(this.kp[i]) ? this.kp[i]! : (0.5 * d.tauMax) / Math.max(0.3, Math.max(Math.abs(d.min), Math.abs(d.max)));
      const kd = Number.isFinite(this.kd[i]) ? this.kd[i]! : 0.05 * d.tauMax;
      legDbg[n] = {
        q: +d.angle.toFixed(3), qRef: +this.qRef[i]!.toFixed(3), v: +d.vel.toFixed(2),
        kp: +kp.toFixed(1), kd: +kd.toFixed(1), ff: +this.ff[i]!.toFixed(1),
        tau: +(kp * (this.qRef[i]! - d.angle) - kd * d.vel + this.ff[i]!).toFixed(1),
      };
    }
    (globalThis as { __SQC_STAND_V2?: unknown }).__SQC_STAND_V2 = {
      t: +ctx.world.clock.toFixed(3),
      mode: 'standV2',
      support,
      elapsed: +this.elapsed.toFixed(3),
      hasStage0: !!st0,
      stance: {
        mid: [+stance.midX.toFixed(3), +stance.midZ.toFixed(3)],
        fwd: [+stance.fwdX.toFixed(3), +stance.fwdZ.toFixed(3)],
        along: +stance.alongOffset.toFixed(4),
        staggered: staggered ? 1 : 0,
        center: [+this.stanceCenterX.toFixed(4), +this.stanceCenterZ.toFixed(4)],
        handoffBalance: this.handoffBalance ? 1 : 0,
      },
      legs: legDbg,
    };
    return {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support,
      mode: 'standV2',
      kp: this.kp,
      kd: this.kd,
    };
  }
}
