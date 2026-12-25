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

  constructor(private readonly n: number) {
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  /** Walk→stand handoff: capture last hold pose and feasible CoP/load share. */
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
    this.stanceCenterX = 0;
    this.stanceCenterZ = 0;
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
      if (this.handoffSettledT >= 0.25 && !staggered) this.handoffBalance = false;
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
    // 站立姿态层横向平衡：仅靠 CoP/载荷分配不能把 COM 拉回脚中心（PD 锁住站姿形状），
    // 按实测 COM 侧偏与侧向速度调整双髋 0 轴外展角，使 COM 真正移到实际双脚中线上，再交给 CoP 细调。
    if (st0 && st0.feet[0]?.contact && st0.feet[1]?.contact) {
      const envL = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
      const kP = Math.max(0, Number(envL.SQC_STAND_LAT_KP ?? 1.5) || 0);
      const kD = Math.max(0, Number(envL.SQC_STAND_LAT_KD ?? 0.30) || 0);
      const midX = 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0));
      const midZ = 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0));
      const ex = (Number(st0.comX) || 0) - midX;
      const ez = (Number(st0.comZ) || 0) - midZ;
      const fwd = stance.fwdX !== 0 || stance.fwdZ !== 0 ? stance : { fwdX: 1, fwdZ: 0 };
      const latX = -fwd.fwdZ, latZ = fwd.fwdX;
      const offLat = ex * latX + ez * latZ;
      const velLat = (Number(st0.comVX) || 0) * latX + (Number(st0.comVZ) || 0) * latZ;
      const desiredShift = Math.max(-0.08, Math.min(0.08, -(kP * offLat + kD * velLat)));
      const delta: Record<'l' | 'r', number> = { l: 0, r: 0 };
      for (const sd of ['l', 'r'] as const) {
        const i0 = body.dofByName(`hip_${sd}`, 0);
        const fb = body.indexByKey.get(`foot_${sd}`);
        if (i0 < 0 || fb === undefined) continue;
        const hd = body.dofs[i0]!;
        const fp = body.bodies[fb]!.translation();
        const rx = fp.x - hd.anchorWorld[0]!, ry = fp.y - hd.anchorWorld[1]!, rz = fp.z - hd.anchorWorld[2]!;
        const ax = hd.axisWorld[0]!, ay = hd.axisWorld[1]!, az = hd.axisWorld[2]!;
        const cx = ay * rz - az * ry, cz = ax * ry - ay * rx;
        const shiftPerQ = -(cx * latX + cz * latZ);
        if (Math.abs(shiftPerQ) > 0.05) {
          delta[sd] = Math.max(-0.20, Math.min(0.20, desiredShift / shiftPerQ));
          this.qRef[i0] = this.qRef[i0]! + delta[sd];
        }
      }
      (globalThis as { __SQC_STAND_LAT?: unknown }).__SQC_STAND_LAT = {
        t: +ctx.world.clock.toFixed(3), offLat: +offLat.toFixed(4), velLat: +velLat.toFixed(3),
        desiredShift: +desiredShift.toFixed(4), dL: +delta.l.toFixed(3), dR: +delta.r.toFixed(3),
        qRefL: body.dofByName('hip_l', 0) >= 0 ? +this.qRef[body.dofByName('hip_l', 0)]!.toFixed(3) : null,
        qRefR: body.dofByName('hip_r', 0) >= 0 ? +this.qRef[body.dofByName('hip_r', 0)]!.toFixed(3) : null,
      };
    }
    this.tauGravity.fill(0);
    this.ff.fill(0);

    let support: LowerBodyOutput['support'] = 'none';
    if (st0) {
      let target = this.handoffSupport;
      this.handoffSupport = null;
      if (!target && st0) {
        const activeFootX = st0.feet[0]?.contact ? Number(st0.feet[0]?.footX ?? 0) : Number(st0.feet[1]?.footX ?? 0);
        const activeFootZ = st0.feet[0]?.contact ? Number(st0.feet[0]?.footZ ?? 0) : Number(st0.feet[1]?.footZ ?? 0);
        // 站姿/起立交接后持续用 XCoM 动态 CoP 目标：以实际双脚中点为平衡中心，
        // 不再只在 handoff/staggered 的前 0.5s 做一次；否则行走后脚位略偏/略斜时
        // 交接站立会长期 60/40 偏载（COM 停在脚中点一侧）。
        const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
        const kp = Math.max(0, Number(env.SQC_STAND_BALANCE_KP ?? 0.75) || 0);
        const h = Math.max(0.55, Number(st0.comY) || 0.94);
        const om = Math.sqrt(9.81 / h);
        // 平衡中心用实际双脚中心（不是 hull 质心）：staggered/脚外撇不对称时 hull 质心会偏移，
        // 把 COM 吊在质心上仍会造成 55/45 长期偏载。脚中心让左右竖直载荷收敛到 50/50。
        const haveBoth = !!st0.feet[0]?.contact && !!st0.feet[1]?.contact;
        const fx = haveBoth
          ? 0.5 * (Number(st0.feet[0]?.footX ?? 0) + Number(st0.feet[1]?.footX ?? 0))
          : (activeFootX);
        const fz = haveBoth
          ? 0.5 * (Number(st0.feet[0]?.footZ ?? 0) + Number(st0.feet[1]?.footZ ?? 0))
          : (activeFootZ);
        const cx = Number(st0.comX) || 0, cz = Number(st0.comZ) || 0;
        const cvx = Number(st0.comVX) || 0, cvz = Number(st0.comVZ) || 0;
        const spd = Math.hypot(cvx, cvz);
        target = {
          copX: cx + cvx / om + kp * (cx - fx),
          copZ: cz + cvz / om + kp * (cz - fz),
        };
        (globalThis as { __SQC_STAND_BALANCE?: unknown }).__SQC_STAND_BALANCE = {
          t: +ctx.world.clock.toFixed(3), com: [+cx.toFixed(4), +cz.toFixed(4)],
          center: [+fx.toFixed(4), +fz.toFixed(4)], vel: [+cvx.toFixed(3), +cvz.toFixed(3)],
          err: +Math.hypot(cx - fx, cz - fz).toFixed(4), speed: +spd.toFixed(3),
          target: [+target.copX.toFixed(4), +target.copZ.toFixed(4)],
        };
      }
      if (target && standGeo) {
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
