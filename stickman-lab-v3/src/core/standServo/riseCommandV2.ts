import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { baseAng } from '../servo/baseTable';
import { solveStandStage1 } from './standStage1';
import { buildStandStage2 } from './standStage2';
import { getSquatStanceIntent, readSquatStanceFrame } from '../squatStance';
import { samplePPath } from '../command/squatCommon';
import { computeSquatSupport } from '../command/squatSupport';
import { ankleLocalTarget } from '../servo/ankleLocal';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const smooth = (u: number): number => { const x = Math.max(0, Math.min(1, u)); return x * x * (3 - 2 * x); };
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** Rise: same stance-local path/support/PD as SquatDownCommand, run in reverse (p:1→0). */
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
    const stanceIntent = getSquatStanceIntent(ctx.world);

    if (stanceIntent && stanceIntent.qStand.length === this.n) {
      const q0 = stanceIntent.qStand;
      const bodyN = this.n;
      const k = samplePPath(p);
      const stFrame = readSquatStanceFrame(ctx.world);
      const fwdX = stFrame.fwdX, fwdZ = stFrame.fwdZ;
      const latX = -fwdZ, latZ = fwdX;
      const mid = { x: 0.5 * (stFrame.footL.x + stFrame.footR.x), z: 0.5 * (stFrame.footL.z + stFrame.footR.z) };
      const dx = (ctx.sensors?.com?.[0] ?? 0) - mid.x;
      const dz = (ctx.sensors?.com?.[2] ?? 0) - mid.z;
      const comFwd = dx * fwdX + dz * fwdZ;
      const comLat = dx * latX + dz * latZ;
      const cvx = ctx.sensors?.comVel?.[0] ?? 0, cvz = ctx.sensors?.comVel?.[2] ?? 0;
      const velFwd = cvx * fwdX + cvz * fwdZ;
      const velLat = cvx * latX + cvz * latZ;
      const comY = ctx.sensors?.com?.[1] ?? 0.8;
      const omegaC = Math.sqrt(9.81 / Math.max(0.3, comY));
      const sagErr = k.comX - (comFwd + velFwd / omegaC);
      const latErr = -(comLat + velLat / omegaC);
      const sagLean = clamp(-sagErr / 0.55, -0.25, 0.25);
      const latLean = clamp(latErr / 0.50, -0.25, 0.25);
      const ankleTgt = ankleLocalTarget({ p, comX: comFwd, comVX: velFwd, comY, targetX: k.comX });
      const spW = [0.45, 0.25, 0.30] as const;

      this.qRef.set(this.entryQ!);
      this.kp.fill(0); this.kd.fill(0); this.ff.fill(0); this.tauGravity.fill(0);
      const setAng = (nm: string, ax: number, v: number, kp: number, kd: number): void => {
        const i = body.dofByName(nm, ax);
        if (i < 0) return;
        this.qRef[i] = v; this.kp[i] = kp; this.kd[i] = kd;
      };
      const jIdx = (nm: string): number => body.dofByName(nm, 2);
      const meanPair = (a: string, b: string): number => {
        const ia = jIdx(a), ib = jIdx(b);
        return ia >= 0 && ib >= 0 ? 0.5 * (q0[ia]! + q0[ib]!) : 0;
      };
      const meanHip0 = meanPair('hip_l', 'hip_r');
      const meanKnee0 = meanPair('knee_l', 'knee_r');
      const meanFoot0 = meanPair('foot_l', 'foot_r');
      for (const sd of ['l', 'r'] as const) {
        const hi = jIdx(`hip_${sd}`), ki = jIdx(`knee_${sd}`), fi = jIdx(`foot_${sd}`);
        const dHip = hi >= 0 ? clamp(q0[hi]! - meanHip0, -0.12, 0.12) : 0;
        const dKnee = ki >= 0 ? clamp(q0[ki]! - meanKnee0, -0.12, 0.12) : 0;
        const dFoot = fi >= 0 ? clamp(q0[fi]! - meanFoot0, -0.08, 0.08) : 0;
        setAng(`hip_${sd}`, 2, k.hip + dHip, 300, 0.02 * Math.max(10, hi >= 0 ? body.dofs[hi]!.tauMax : 220));
        setAng(`knee_${sd}`, 2, k.knee + dKnee, 550, 0.02 * Math.max(10, ki >= 0 ? body.dofs[ki]!.tauMax : 220));
        setAng(`foot_${sd}`, 2, ankleTgt + dFoot, 300, 0.02 * Math.max(10, fi >= 0 ? body.dofs[fi]!.tauMax : 220));
        for (const [nm, ax] of [[`hip_${sd}`, 0], [`hip_${sd}`, 1], [`knee_${sd}`, 0], [`knee_${sd}`, 1], [`foot_${sd}`, 0], [`foot_${sd}`, 1]] as const) {
          const i = body.dofByName(nm, ax);
          if (i < 0) continue;
          setAng(nm, ax, q0[i]!, nm.startsWith('knee') ? 220 : nm.startsWith('hip') ? 300 : 200, 0.02 * Math.max(10, body.dofs[i]!.tauMax));
        }
      }
      const spNames = ['spine1', 'spine2', 'spine3'] as const;
      const spSag = [k.sp1, k.sp2, k.sp3] as const;
      for (let j = 0; j < 3; j++) {
        const nm = spNames[j]!;
        setAng(nm, 2, spSag[j]! + sagLean * spW[j]!, 140, 10);
        const i0 = body.dofByName(nm, 0), i1 = body.dofByName(nm, 1);
        if (i0 >= 0) setAng(nm, 0, q0[i0]! + latLean * spW[j]!, 140, 10);
        if (i1 >= 0) setAng(nm, 1, q0[i1]!, 140, 10);
      }
      const ni = body.dofByName('neck', 2);
      if (ni >= 0) setAng('neck', 2, q0[ni]!, 60, 8);
      const g = new Float64Array(bodyN), sb = new Float64Array(bodyN);
      computeSquatSupport(body, g, sb, this.tauGravity);
      const mg = Math.max(1, ctx.world.sk.massTotal * 9.81);
      if (st0?.feet && st0.feet.length >= 2) {
        // 左右腿分别按实际 COM 投影分配竖直载荷，脚 CoP 限制在各自支撑内；不再双腿同力。
        const pL = stFrame.footL, pR = stFrame.footR;
        const lx = pR.x - pL.x, lz = pR.z - pL.z, ll = lx * lx + lz * lz;
        const com = ctx.sensors?.com ?? new Float64Array(3);
        const tShare = ll > 1e-6 ? clamp(((com[0]! - pL.x) * lx + (com[2]! - pL.z) * lz) / ll, 0, 1) : 0.5;
        const shareR = clamp(tShare, 0.22, 0.78), shareL = 1 - shareR;
        for (const sd of ['l', 'r'] as const) {
          const f = st0.feet[sd === 'l' ? 0 : 1]!;
          const fzT = mg * (sd === 'l' ? shareL : shareR);
          const copX = clamp(com[0]!, f.supportMinX + 0.008, f.supportMaxX - 0.008);
          const copZ = clamp(com[2]!, f.supportMinZ + 0.008, f.supportMaxZ - 0.008);
          const id = solveStaticLegTorques(ctx.world, sd, { ...f.sensor, copX, copZ }, fzT, {}, {}, [], 0);
          const setT = (nm: string, v: number): void => { const i = body.dofByName(nm, 2); if (i >= 0) this.tauGravity[i] = v; };
          setT(`hip_${sd}`, id.hip); setT(`knee_${sd}`, id.knee); setT(`foot_${sd}`, id.ankle);
        }
      }
      const fzL = body.footNormalForce('l', ctx.dt), fzR = body.footNormalForce('r', ctx.dt);
      const bothContact = fzL > 0.1 * mg && fzR > 0.1 * mg;
      const support: LowerBodyOutput['support'] = bothContact ? 'both' : fzL > 0.1 * mg ? 'l' : fzR > 0.1 * mg ? 'r' : 'none';
      const done = this.elapsed >= riseT + 0.12 && bothContact;
      (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
        p: +p.toFixed(3), done: done ? 1 : 0, exit: done ? 'success' : 'run',
        elapsed: +this.elapsed.toFixed(3), mode: 'riseV2-path',
      };
      (globalThis as { __SQC_RISE_V2?: unknown }).__SQC_RISE_V2 = {
        t: +ctx.world.clock.toFixed(3), elapsed: +this.elapsed.toFixed(3), p: +p.toFixed(3),
        support, feasible: bothContact, done: done ? 1 : 0, poseErr: 0,
        fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0), bothContact, mode: 'path',
      };
      return { qRef: this.qRef, tauGravity: this.tauGravity, ff: this.ff, support, mode: 'riseV2', kp: this.kp, kd: this.kd };
    }

    const s2 = buildStandStage2(ctx.world, this.entryQ, this.elapsed, dt, ctx.upperOnly === true, riseT);
    this.qRef.set(s2.qRef); this.kp.set(s2.kp); this.kd.set(s2.kd);
    this.tauGravity.fill(0); this.ff.fill(0);
    let support: LowerBodyOutput['support'] = 'none';
    let feasible = false;
    if (st0) {
      const s1 = solveStandStage1(ctx.world, st0, dt);
      this.ff.set(s1.tau); support = s1.support; feasible = s1.feasible;
    } else body.gravityComp(this.tauGravity, -9.81);
    const done = p <= 0.01 && feasible;
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = { p: +p.toFixed(3), done: done ? 1 : 0, exit: done ? 'success' : 'run', elapsed: +this.elapsed.toFixed(3), mode: 'riseV2' };
    return { qRef: this.qRef, tauGravity: this.tauGravity, ff: this.ff, support, mode: 'riseV2', kp: this.kp, kd: this.kd };
  }
}
