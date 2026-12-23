import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { baseAng } from '../servo/baseTable';
import { solveStandStage1 } from './standStage1';
import { buildStandStage2 } from './standStage2';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const smooth = (u: number): number => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };

/** Rise on the same Stage0/Stage1/Stage2 pipeline as Stand. */
export class RiseCommandV2 implements LowerBodyCommand {
  readonly id = 'squatRise' as const;
  private entryQ: Float64Array | null = null;
  private elapsed = 0;
  private readonly tauGravity: Float64Array;
  private readonly ff: Float64Array;
  private readonly qRef: Float64Array;
  private readonly kp: Float64Array;
  private readonly kd: Float64Array;

  constructor(private readonly n: number) {
    this.tauGravity = new Float64Array(n);
    this.ff = new Float64Array(n);
    this.qRef = new Float64Array(n);
    this.kp = new Float64Array(n);
    this.kd = new Float64Array(n);
  }

  reset(): void {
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
    const riseT = Math.max(0.2, Math.abs(num('SQC_RISE_V2_T', 1.4)));
    const p = Math.max(0, 1 - smooth(Math.min(1, this.elapsed / riseT)));
    const st0 = ctx.stage0 ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
    const s2 = buildStandStage2(ctx.world, this.entryQ, this.elapsed, dt, ctx.upperOnly === true, riseT);
    this.qRef.set(s2.qRef);
    this.kp.set(s2.kp);
    this.kd.set(s2.kd);
    this.tauGravity.fill(0);
    this.ff.fill(0);
    let support: LowerBodyOutput['support'] = 'none';
    let feasible = false;
    if (st0) {
      const f0 = st0.feet?.[0], f1 = st0.feet?.[1];
      let supportTarget: { copX: number; copZ: number } | undefined;
      if (f0 && f1) {
        const fx = 0.5 * (Number(f0.footX) + Number(f1.footX));
        const fz = 0.5 * (Number(f0.footZ) + Number(f1.footZ));
        const cx = Number(st0.comX) || 0, cz = Number(st0.comZ) || 0;
        const cvx = Number(st0.comVX) || 0, cvz = Number(st0.comVZ) || 0;
        const h = Math.max(0.55, Number(st0.comY) || 0.94);
        const om = Math.sqrt(9.81 / h);
        const kp = Math.max(0, Number(num('SQC_RISE_SUPPORT_KP', num('SQC_STAND_HANDOFF_KP', 3.0))) || 0);
        supportTarget = {
          copX: cx + cvx / om + kp * (cx - fx),
          copZ: cz + cvz / om + kp * (cz - fz),
        };
      }
      const s1 = solveStandStage1(ctx.world, st0, dt, supportTarget);
      this.ff.set(s1.tau);
      support = s1.support;
      feasible = s1.feasible;
      if (ctx.upperOnly) {
        for (let i = 0; i < this.n; i++) {
          const d = body.dofs[i]!;
          if (/^(spine|neck)_/.test(d.name)) this.ff[i] = 0;
        }
      }
    } else {
      body.gravityComp(this.tauGravity, -9.81);
    }

    const mg = Math.max(1, ctx.world.sk.massTotal * 9.81);
    const fzL = body.footNormalForce('l', ctx.dt);
    const fzR = body.footNormalForce('r', ctx.dt);
    const feet = st0?.feet;
    const bothContact = !!feet && feet[0]?.contact === true && feet[1]?.contact === true && feet[0].state !== 'airborne' && feet[1].state !== 'airborne';
    const supportReady = fzL >= 0.25 * mg && fzR >= 0.25 * mg;
    let poseErr = 0;
    for (const nm of ['hip_l', 'hip_r', 'knee_l', 'knee_r', 'foot_l', 'foot_r', 'spine1', 'spine2', 'spine3']) {
      const i = body.dofByName(nm, 2);
      if (i < 0) continue;
      const target = baseAng(nm, 2) ?? 0;
      poseErr = Math.max(poseErr, Math.abs(body.dofs[i]!.angle - target));
    }
    const poseOk = poseErr <= Math.max(0.15, Math.abs(num('SQC_RISE_V2_DONE_POSE', 0.25)));
    const done = p <= 0.01 && feasible && bothContact && supportReady && poseOk;
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
      p: +p.toFixed(3), done: done ? 1 : 0,
      exit: done ? 'success' : p <= 0.01 ? 'settle' : 'run',
      elapsed: +this.elapsed.toFixed(3), mode: 'riseV2',
    };
    if (done) (globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE = 1;
    (globalThis as { __SQC_RISE_V2?: unknown }).__SQC_RISE_V2 = {
      t: +ctx.world.clock.toFixed(3), elapsed: +this.elapsed.toFixed(3), p: +p.toFixed(3),
      support, feasible, done: done ? 1 : 0, poseErr: +poseErr.toFixed(3),
      fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0), bothContact,
    };
    return {
      qRef: this.qRef,
      tauGravity: this.tauGravity,
      ff: this.ff,
      support,
      mode: 'riseV2',
      kp: this.kp,
      kd: this.kd,
    };
  }
}
