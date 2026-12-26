import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { solveStandStage1 } from './standStage1';
import { standSupportGeometry, projectPolyMargin, publishStandMargins } from '../standMargin';
import { buildStandStage2 } from './standStage2';
import { readStanceFrame } from '../stanceFrame';

/**
 * New standing pipeline command:
 *   Stage0 contact/support (read-only, supplied by Control)
 *   -> Stage1 gravity/support wrench -> leg ID feedforward
 *   -> Stage2 stance-aware posture targets/PD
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
  private stanceCenterX = 0;
  private stanceCenterZ = 0;
  private handoffSupport: { copX: number; copZ: number; shareL?: number; shareR?: number } | null = null;
  private handoffBalance = false;
  private handoffSettledT = 0;
  /** walk→stand 交接用完整 DCM 阻尼目标；其他交接保持旧增益。 */
  private handoffFromWalk = false;

  constructor(private readonly n: number) {
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  /** Walk→stand handoff: capture last hold pose and feasible CoP/load share. */
  beginHandoff(cop?: { copX: number; copZ: number; shareL?: number; shareR?: number } | null, fromWalk = false): void {
    this.holdEntryPose = true;
    this.handoffBalance = true;
    this.handoffFromWalk = fromWalk;
    this.handoffSettledT = 0;
    (globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE = 1;
    this.handoffSupport = cop && Number.isFinite(cop.copX + cop.copZ) ? { ...cop } : null;
  }
  holdCurrentPose(): void { this.holdEntryPose = true; }

  reset(): void {
    this.holdEntryPose = false;
    this.stanceCenterX = 0;
    this.stanceCenterZ = 0;
    this.handoffBalance = false;
    this.handoffFromWalk = false;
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
    const stance = readStanceFrame(ctx.world);
    const staggered = stance.staggered;

    // Staggered stance: COM target is the actual support-hull centroid; keep
    // active balance feedback and never hold a stale walk CoP target.
    const standGeo = st0 ? standSupportGeometry(st0) : null;
    if (staggered && st0 && standGeo) {
      this.stanceCenterX = standGeo.centroid.x;
      this.stanceCenterZ = standGeo.centroid.z;
      this.handoffBalance = true;
      this.handoffSupport = null;
      ctx.setComTarget?.(this.stanceCenterX, this.stanceCenterZ);
    }
    if (this.elapsed >= 0.5) this.holdEntryPose = false;

    if (this.handoffBalance && st0) {
      const fx0 = staggered ? this.stanceCenterX : 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
      const fz0 = staggered ? this.stanceCenterZ : 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
      const err = Math.hypot(Number(st0.comX) - fx0, Number(st0.comZ) - fz0);
      const vel = Math.hypot(Number(st0.comVX) || 0, Number(st0.comVZ) || 0);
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
        const kp = Math.max(0, Number(env.SQC_STAND_HANDOFF_KP ?? 3.0) || 0);
        const h = Math.max(0.55, Number(st0.comY) || 0.94);
        const om = Math.sqrt(9.81 / h);
        const fx = staggered ? this.stanceCenterX : 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
        const fz = staggered ? this.stanceCenterZ : 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
        const cx = Number(st0.comX) || 0, cz = Number(st0.comZ) || 0;
        const cvx = Number(st0.comVX) || 0, cvz = Number(st0.comVZ) || 0;
        if (this.handoffFromWalk) {
          // 行走→站立：在捕获点目标上加入适度速度阻尼（kv 可调），避免步行末速在站立
          // 首秒内把 COM 横向甩出 5cm，同时不像满 DCM 那样把 CoP 目标推到支撑边缘饱和。
          const envH = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
          const kv = Math.max(0, Number(envH.SQC_STAND_WALK_HANDOFF_KV ?? 1.5) || 0);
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
