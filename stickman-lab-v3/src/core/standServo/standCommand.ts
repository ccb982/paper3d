import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { solveStandStage1 } from './standStage1';
import { buildStandStage2 } from './standStage2';

/**
 * New standing pipeline command:
 *   Stage0 contact/support (read-only, supplied by Control)
 *   -> Stage1 gravity/support wrench -> leg ID feedforward
 *   -> Stage2 posture targets/PD
 *   -> Control's single FinalPD/Executor output.
 */
export class StandServoCommand implements LowerBodyCommand {
  readonly id = 'stand' as const;
  private entryQ: Float64Array | null = null;
  private elapsed = 0;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;
  private holdEntryPose = false;
  private handoffSupport: { copX: number; copZ: number; shareL?: number; shareR?: number } | null = null;
  private handoffBalance = false;
  private handoffSettledT = 0;

  constructor(private readonly n: number) {
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  /** Walk→stand handoff: capy last hold pose and feasible CoP/load share. */
  beginHandoff(cop?: { copX: number; copZ: number; shareL?: number; shareR?: number } | null): void {
    this.holdEntryPose = true;
    this.handoffBalance = true;
    this.handoffSettledT = 0;
    (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 1;
    this.handoffSupport = cop && Number.isFinite(cop.copX + cop.copZ) ? { ...cop } : null;
  }
  holdCurrentPose(): void { this.holdEntryPose = true; }

  reset(): void {
    this.holdEntryPose = false;
    this.handoffBalance = false;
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
    if (this.elapsed >= 0.5) {
      this.holdEntryPose = false;
    }

    const st0 = ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    if (this.handoffBalance && st0) {
      const fx0 = 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
      const fz0 = 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
      const err = Math.hypot(Number(st0.comX) - fx0, Number(st0.comZ) - fz0);
      const vel = Math.hypot(Number(st0.comVX) || 0, Number(st0.comVZ) || 0);
      const settled = this.elapsed >= 0.5 && err <= 0.025 && vel <= 0.06;
      this.handoffSettledT = settled ? this.handoffSettledT + dt : 0;
      if (this.handoffSettledT >= 0.25) this.handoffBalance = false;
    }
    const s2 = buildStandStage2(ctx.world, this.entryQ, this.elapsed, dt, ctx.upperOnly === true);
    this.qRef.set(s2.qRef);
    // Hold the measured handoff pose only while contact support settles. After
    // that window Stage2 resumes its normal entry-to-default stand blend.
    if (this.holdEntryPose && this.entryQ) {
      for (let i = 0; i < this.n; i++) {
        const d = body.dofs[i]!;
        if (/^(hip|knee|foot|ankle|spine|neck)_/.test(d.name)) this.qRef[i] = this.entryQ[i]!;
      }
    }
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    this.tauGravity.fill(0);
    this.ff.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    if (st0) {
      let target = this.handoffSupport;
      this.handoffSupport = null;
      if (!target && this.handoffBalance) {
        const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
        const kp = Math.max(0, Number(env.SQC_STAND_HANDOFF_KP ?? 3.0) || 0);
        const h = Math.max(0.55, Number(st0.comY) || 0.94);
        const om = Math.sqrt(9.81 / h);
        const fx = 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
        const fz = 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
        const cx = Number(st0.comX) || 0, cz = Number(st0.comZ) || 0;
        const cvx = Number(st0.comVX) || 0, cvz = Number(st0.comVZ) || 0;
        target = {
          copX: cx + cvx / om + kp * (cx - fx),
          copZ: cz + cvz / om + kp * (cz - fz),
        };
      }
      const s1 = solveStandStage1(ctx.world, st0, dt, target ? { copX: target.copX, copZ: target.copZ } : undefined);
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
