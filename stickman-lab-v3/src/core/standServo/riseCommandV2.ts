import type { LowerBodyCommand, LowerBodyContext, LowerBodyOutput } from '../command/lowerBody';
import type { Stage0State } from '../servo/pipelineTypes';
import { baseAng, baseAngFor } from '../servo/baseTable';
import { solveStandStage1 } from './standStage1';
import { buildStandStage2 } from './standStage2';
import { getSquatStanceIntent, readSquatStanceFrame, getJumpHome, captureSquatStanceIntent } from '../squatStance';
import { samplePPath } from '../command/squatCommon';
import { computeSquatSupport } from '../command/squatSupport';
import { ankleLocalTarget } from '../servo/ankleLocal';
import { solveStaticLegTorques } from '../servo/legInverseDynamics';
import { TorsoCommand } from '../command/torsoCommand';
import { applyStage0FootPosture } from '../servo/stage0FootPosture';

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
  private readonly torso = new TorsoCommand();
  private riseDeltaY = 0;
  private depthInit = false;
  private pStart = 1;
  private riseAdaptiveT = 1.4;
  private settleT = 0;
  private jumpPhase: 'launch' | 'air' | 'land' | 'hold' | 'rise2' = 'launch';
  private jumpT = 0;
  private jumpAirT = 0;
  private jumpAirStartP = 0;
  private jumpLandStartP = 0;
  private jumpAirQ: Float64Array | null = null;
  private jumpFootTgt: { l: { x: number; z: number }; r: { x: number; z: number } } | null = null;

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
    this.riseDeltaY = 0;
    this.depthInit = false;
    this.pStart = 1;
    this.riseAdaptiveT = Math.max(0.2, Math.abs(num('SQC_RISE_V2_T', 1.4)));
    this.settleT = 0;
    this.jumpPhase = 'launch';
    this.jumpT = 0;
    this.jumpAirT = 0;
    this.jumpAirStartP = 0;
    this.jumpLandStartP = 0;
    this.jumpAirQ = null;
    this.jumpFootTgt = null;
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
    const stanceIntent = getSquatStanceIntent(ctx.world);
    const riseBase = Math.max(0.2, Math.abs(num('SQC_RISE_V2_T', 1.4)));

    // 自适应起立：从当前真实髋/膝屈曲深度求起始路径参数 pStart（不再总从 p=1 底部重新往下压），
    // 不同蹲深/起始姿态只走剩余行程；行程越浅用时越短，避免固定 1.4s 路径对浅蹲/深蹲都硬套。
    if (!this.depthInit) {
      this.depthInit = true;
      this.pStart = 1;
      this.riseAdaptiveT = riseBase;
      if (stanceIntent && stanceIntent.qStand.length === this.n && this.entryQ) {
        const q0 = stanceIntent.qStand;
        const avgQ = (n: string, arr: Float64Array): number => {
          const a = body.dofByName(`${n}_l`, 2), b = body.dofByName(`${n}_r`, 2);
          return a >= 0 && b >= 0 ? 0.5 * (arr[a]! + arr[b]!) : 0;
        };
        const p1 = samplePPath(1);
        const curHip = avgQ('hip', this.entryQ), curKnee = avgQ('knee', this.entryQ);
        const standHip = avgQ('hip', q0), standKnee = avgQ('knee', q0);
        const dHip = p1.hip - standHip, dKnee = p1.knee - standKnee;
        const fHip = Math.abs(dHip) > 1e-4 ? (curHip - standHip) / dHip : 1;
        const fKnee = Math.abs(dKnee) > 1e-4 ? (curKnee - standKnee) / dKnee : 1;
        this.pStart = clamp(0.5 * (fHip + fKnee), 0.08, 1);
        this.riseAdaptiveT = riseBase * (0.55 + 0.45 * this.pStart);
      }
    }
    const jumpMode = num('SQC_JUMP_MODE', 0) > 0;
    let riseT = this.riseAdaptiveT;
    if (jumpMode && !this.jumpFootTgt && num('SQC_JUMP_PLACE_LEGACY', 0) <= 0) {
      const si = stanceIntent;
      const fixed = (k: string): number => {
        const ev = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
        const v = Number(ev[k]);
        return Number.isFinite(v) && ev[k] !== undefined && ev[k] !== '' ? v : Number.NaN;
      };
      const fLX = fixed('SQC_JUMP_FIX_LX'), fLZ = fixed('SQC_JUMP_FIX_LZ');
      const fRX = fixed('SQC_JUMP_FIX_RX'), fRZ = fixed('SQC_JUMP_FIX_RZ');
      if (Number.isFinite(fLX) && Number.isFinite(fLZ) && Number.isFinite(fRX) && Number.isFinite(fRZ)) {
        this.jumpFootTgt = { l: { x: fLX, z: fLZ }, r: { x: fRX, z: fRZ } };
      } else {
        const home = num('SQC_JUMP_HOME_TARGETS', 0) > 0 ? getJumpHome(ctx.world) : null;
        if (home) {
          const lx = num('SQC_JUMP_TGT_LX', 0.028), lz = num('SQC_JUMP_TGT_LZ', 0.140);
          const rx = num('SQC_JUMP_TGT_RX', 0.006), rz = num('SQC_JUMP_TGT_RZ', -0.201);
          const latX = -home.fwdZ, latZ = home.fwdX;
          this.jumpFootTgt = {
            l: { x: home.midX + home.fwdX * lx + latX * lz, z: home.midZ + home.fwdZ * lx + latZ * lz },
            r: { x: home.midX + home.fwdX * rx + latX * rz, z: home.midZ + home.fwdZ * rx + latZ * rz },
          };
        }
      }
      const halfDef = num('SQC_JUMP_PLACE_HALF', 0.15);
      const halfL = Math.max(0.08, num('SQC_JUMP_PLACE_HALF_L', 0.159)) + Math.max(0, num('SQC_JUMP_PLACE_WIDEN', 0));
      const halfR = Math.max(0.08, num('SQC_JUMP_PLACE_HALF_R', 0.173)) + Math.max(0, num('SQC_JUMP_PLACE_WIDEN', 0));
      const xOff = num('SQC_JUMP_PLACE_X_OFF', 0.02);
      const zOff = num('SQC_JUMP_PLACE_Z_OFF', -0.024);
      if (!this.jumpFootTgt && si?.footL && si?.footR) {
        const latX = -si.fwdZ, latZ = si.fwdX;
        const fwdX = si.fwdX, fwdZ = si.fwdZ;
        this.jumpFootTgt = {
          l: { x: si.midX + fwdX * xOff + latX * (halfL + zOff), z: si.midZ + fwdZ * xOff + latZ * (halfL + zOff) },
          r: { x: si.midX + fwdX * xOff - latX * (halfR - zOff), z: si.midZ + fwdZ * xOff - latZ * (halfR - zOff) },
        };
      } else if (!this.jumpFootTgt && st0?.feet && st0.feet.length >= 2) {
        const midX = 0.5 * (st0.feet[0]!.footX + st0.feet[1]!.footX);
        const midZ = 0.5 * (st0.feet[0]!.footZ + st0.feet[1]!.footZ);
        const latX = -(si?.fwdZ ?? 0), latZ = si?.fwdX ?? 1;
        const fwdX = si?.fwdX ?? 1, fwdZ = si?.fwdZ ?? 0;
        this.jumpFootTgt = {
          l: { x: midX + fwdX * xOff + latX * (halfL + zOff), z: midZ + fwdZ * xOff + latZ * (halfL + zOff) },
          r: { x: midX + fwdX * xOff - latX * (halfR - zOff), z: midZ + fwdZ * xOff - latZ * (halfR - zOff) },
        };
      }
    }
    const jumpMg = Math.max(1, ctx.world.sk.massTotal * 9.81);
    const fzJ0 = st0?.feet?.[0]?.sensor?.fz ?? 0;
    const fzJ1 = st0?.feet?.[1]?.sensor?.fz ?? 0;
    const touchingJ = fzJ0 > 0.06 * jumpMg || fzJ1 > 0.06 * jumpMg;
    const jumpFastP = clamp(num('SQC_JUMP_FAST_P', 0.60), 0.05, 0.9);
    const jumpFastT = Math.max(0.05, num('SQC_JUMP_FAST_T', 0.24));
    const jumpAirP = clamp(num('SQC_JUMP_AIR_P', 0.12), 0, 0.4);
    const jumpAbsP = clamp(num('SQC_JUMP_ABSORB_P', 0.30), 0.2, 1);
    const jumpAbsT = Math.max(0.05, num('SQC_JUMP_ABSORB_T', 0.35));
    const jumpHoldT = Math.max(0, num('SQC_JUMP_HOLD_T', 0.12));
    const jumpRise2T = Math.max(0.2, num('SQC_JUMP_RISE2_T', 1.2)) * (0.55 + 0.45 * jumpAbsP);
    const fastP = Math.max(0, Math.min(0.95, num('SQC_RISE_FAST_P', 0)));
    let jumpTSlow = 0;
    let p: number;
    if (jumpMode) {
      (globalThis as { __SQC_JUMP_ACTIVE?: unknown }).__SQC_JUMP_ACTIVE = 1;
      this.jumpT += dt;
      if (this.jumpPhase === 'launch') {
        if (this.pStart > jumpFastP + 0.02) {
          const r = Math.max(0, 1 - jumpFastP / this.pStart);
          let lo = 0, hi = 1;
          for (let k = 0; k < 24; k++) { const mid = 0.5 * (lo + hi); if (smooth(mid) < r) lo = mid; else hi = mid; }
          jumpTSlow = hi * riseT;
          if (this.elapsed < jumpTSlow) p = this.pStart * (1 - smooth(this.elapsed / riseT));
          else {
            const u = Math.min(1, (this.elapsed - jumpTSlow) / jumpFastT);
            p = jumpFastP * (1 - smooth(u));
            if (u >= 1) p = 0;
          }
        } else {
          jumpTSlow = 0;
          p = this.pStart * (1 - smooth(Math.min(1, this.elapsed / riseT)));
          if (this.elapsed >= riseT) p = 0;
        }
        this.jumpAirT = touchingJ ? 0 : this.jumpAirT + dt;
        if (this.jumpAirT >= Math.max(0.003, num('SQC_JUMP_AIR_DETECT_T', 0.005))) {
          this.jumpPhase = 'air';
          this.jumpT = 0;
          this.jumpAirStartP = p;
          this.jumpAirQ = new Float64Array(body.dofs.length);
          for (let i = 0; i < body.dofs.length; i++) this.jumpAirQ[i] = body.dofs[i]!.angle;
        } else if (this.elapsed > jumpTSlow + jumpFastT + 0.30) {
          this.jumpPhase = 'land';
          this.jumpT = 0;
          this.jumpLandStartP = jumpAirP;
          if (num('SQC_JUMP_RECAPTURE', 0) > 0) {
            const qNow = new Float64Array(body.dofs.length);
            for (let i = 0; i < qNow.length; i++) qNow[i] = body.dofs[i]?.angle ?? 0;
            captureSquatStanceIntent(ctx.world, qNow);
          }
        }
      } else if (this.jumpPhase === 'air') {
        p = jumpAirP;
        if (this.jumpT >= Math.max(0.02, num('SQC_JUMP_AIR_MIN_T', 0.02)) && touchingJ) {
          this.jumpPhase = 'land';
          this.jumpT = 0;
          this.jumpLandStartP = jumpAirP;
          if (num('SQC_JUMP_RECAPTURE', 0) > 0) {
            const qNow = new Float64Array(body.dofs.length);
            for (let i = 0; i < qNow.length; i++) qNow[i] = body.dofs[i]?.angle ?? 0;
            captureSquatStanceIntent(ctx.world, qNow);
          }
        }
      } else if (this.jumpPhase === 'land') {
        const u = Math.min(1, this.jumpT / jumpAbsT);
        const prof = num('SQC_JUMP_LAND_EASE', 1) > 0 ? 1 - (1 - u) * (1 - u) : smooth(u);
        p = this.jumpLandStartP + (jumpAbsP - this.jumpLandStartP) * prof;
        if (u >= 1) {
          this.jumpPhase = 'hold';
          this.jumpT = 0;
        }
      } else if (this.jumpPhase === 'hold') {
        p = jumpAbsP;
        if (this.jumpT >= jumpHoldT) {
          this.jumpPhase = 'rise2';
          this.jumpT = 0;
          this.settleT = 0;
          if (num('SQC_JUMP_RECAPTURE', 0) > 0) {
            const qNow = new Float64Array(body.dofs.length);
            for (let i = 0; i < qNow.length; i++) qNow[i] = body.dofs[i]?.angle ?? 0;
            captureSquatStanceIntent(ctx.world, qNow);
            this.riseDeltaY = 0;
          }
        }
      } else {
        riseT = jumpRise2T;
        p = jumpAbsP * (1 - smooth(Math.min(1, this.jumpT / riseT)));
        if (this.jumpT >= riseT) p = 0;
      }
      (globalThis as { __SQC_JUMP_STATE?: unknown }).__SQC_JUMP_STATE = {
        t: +ctx.world.clock.toFixed(3), phase: this.jumpPhase, p: +p.toFixed(3),
        jumpT: +this.jumpT.toFixed(3), elapsed: +this.elapsed.toFixed(3),
        pStart: +this.pStart.toFixed(3), fz: [+fzJ0.toFixed(0), +fzJ1.toFixed(0)],
      };
    } else if (fastP > 0 && this.pStart > fastP + 0.02) {
      // 起跳模式：先按正常速度升到 fastP（躯干已近竖直），再在 fastT 内快速蹬伸到 0。
      const r = Math.max(0, 1 - fastP / this.pStart);
      let lo = 0, hi = 1;
      for (let k = 0; k < 24; k++) { const mid = 0.5 * (lo + hi); if (smooth(mid) < r) lo = mid; else hi = mid; }
      const tSlow = hi * riseT;
      const fastT = Math.max(0.05, num('SQC_RISE_FAST_T', 0.18));
      if (this.elapsed < tSlow) p = this.pStart * (1 - smooth(this.elapsed / riseT));
      else {
        const u = Math.min(1, (this.elapsed - tSlow) / fastT);
        p = fastP * (1 - smooth(u));
        if (u >= 1) p = 0;
      }
    } else {
      p = this.pStart * (1 - smooth(Math.min(1, this.elapsed / riseT)));
      if (this.elapsed >= riseT) p = 0;
    }
    if (stanceIntent && stanceIntent.qStand.length === this.n) {
      const q0 = stanceIntent.qStand;
      const bodyN = this.n;
      if (this.riseDeltaY === 0) {
        const hiL = body.dofByName('hip_l', 2), hiR = body.dofByName('hip_r', 2);
        const curY = hiL >= 0 && hiR >= 0 ? 0.5 * (body.dofs[hiL]!.anchorWorld[1]! + body.dofs[hiR]!.anchorWorld[1]!) : 0.8;
        const standY = 0.5 * (stanceIntent.hipL.y + stanceIntent.hipR.y);
        this.riseDeltaY = standY - curY;
      }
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
      const jumpAirPhase = jumpMode && this.jumpPhase === 'air';
      const ankleTgt = jumpAirPhase
        ? k.ankle
        : ankleLocalTarget({ p, comX: comFwd, comVX: velFwd, comY, targetX: k.comX });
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
      // 骨盆侧向回中：按真实髋外展轴几何把 XCoM 侧偏换成双髋 0 轴目标修正。
      const latX2 = -stFrame.fwdZ, latZ2 = stFrame.fwdX;
      const cX0 = 0.5 * (stFrame.footL.x + stFrame.footR.x), cZ0 = 0.5 * (stFrame.footL.z + stFrame.footR.z);
      const comNow = ctx.sensors?.com ?? new Float64Array(3);
      const velNow = ctx.sensors?.comVel ?? new Float64Array(3);
      const omLat = Math.sqrt(9.81 / Math.max(0.3, comNow[1] ?? 0.8));
      const latOff = (comNow[0]! - cX0) * latX2 + (comNow[2]! - cZ0) * latZ2;
      const latVel = velNow[0]! * latX2 + velNow[2]! * latZ2;
      const shiftDesiredRaw = clamp(-2.5 * (latOff + latVel / omLat), -0.15, 0.15);
      const latScale = jumpMode
        ? (this.jumpPhase === 'rise2'
          ? num('SQC_JUMP_LAT_SCALE_RISE2', num('SQC_JUMP_LAT_SCALE', 0.5))
          : num('SQC_JUMP_LAT_SCALE', 0.5))
        : 1;
      const shiftDesired = jumpMode ? shiftDesiredRaw * latScale : shiftDesiredRaw;
      const hipLatDelta: Record<'l' | 'r', number> = { l: 0, r: 0 };
      for (const sd of ['l', 'r'] as const) {
        const i0 = body.dofByName(`hip_${sd}`, 0);
        if (i0 < 0) continue;
        const hd = body.dofs[i0]!;
        const fb = body.indexByKey.get(`foot_${sd}`);
        if (fb === undefined) continue;
        const fp = body.bodies[fb]!.translation();
        const rx = fp.x - hd.anchorWorld[0]!, ry = fp.y - hd.anchorWorld[1]!, rz = fp.z - hd.anchorWorld[2]!;
        const ax = hd.axisWorld[0]!, ay = hd.axisWorld[1]!, az = hd.axisWorld[2]!;
        const cx = ay * rz - az * ry, cz = ax * ry - ay * rx;
        const shiftPerQ = -(cx * latX2 + cz * latZ2);
        if (Math.abs(shiftPerQ) > 0.05) hipLatDelta[sd] = clamp(shiftDesired / shiftPerQ, -0.30, 0.30);
      }
      const landSpread = jumpMode && this.jumpPhase !== 'launch' && this.jumpPhase !== 'air'
        ? num('SQC_JUMP_LAND_SPREAD', 0) : 0;
      const canonAxial = jumpMode && this.jumpPhase !== 'launch' && this.jumpPhase !== 'air';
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
          const cBase = canonAxial ? (baseAngFor('stand', nm, ax) ?? 0) : q0[i]!;
          const vTgt = cBase + (nm === `hip_${sd}` && ax === 0 ? hipLatDelta[sd] + landSpread : 0);
          const isHip0 = nm === `hip_${sd}` && ax === 0;
          setAng(nm, ax, vTgt, isHip0 ? 600 : nm.startsWith('knee') ? 220 : nm.startsWith('hip') ? 300 : 200, (isHip0 ? 0.08 : 0.02) * Math.max(10, body.dofs[i]!.tauMax));
        }
      }
      // 躯干任务：专用 TorsoCommand 生成脊柱 PD 目标；起立初段允许躯干保持适度前倾，再回竖直。
      const uPitch = clamp(this.elapsed / Math.max(0.05, riseT), 0, 1);
      const wantPitch = jumpMode ? 0
        : Math.abs(num('SQC_RISE_PITCH_MAX', 0.20)) * Math.max(0, 1 - uPitch / 0.65) * Math.max(0, Math.min(1, uPitch / 0.12));
      const wantRoll = jumpMode && !jumpAirPhase
        ? clamp(num('SQC_JUMP_TORSO_ROLL_K', 1) * latErr, -0.2, 0.2) : 0;
      const torso = this.torso.step(ctx.world, { pitch: wantPitch, roll: wantRoll, fwdX: stFrame.fwdX, fwdZ: stFrame.fwdZ });
      for (const [i, target] of torso.targets) {
        this.qRef[i] = target; this.kp[i] = torso.kp; this.kd[i] = torso.kd;
      }
      if (jumpAirPhase && this.jumpAirQ) {
        const kdMul = Math.max(0.1, num('SQC_JUMP_AIR_KD', 2));
        const comNowX = ctx.sensors?.com?.[0] ?? 0;
        const comNowZ = ctx.sensors?.com?.[2] ?? 0;
        const latK = num('SQC_JUMP_AIR_LAT_K', 0);
        const latMax = Math.max(0.05, num('SQC_JUMP_AIR_LAT_MAX', 0.4));
        const hipMax = Math.max(0.1, num('SQC_JUMP_AIR_HIP_MAX', 1.0));
        const hipK = num('SQC_JUMP_AIR_HIP_K', 8);
        const spread = num('SQC_JUMP_AIR_SPREAD', 0.04);
        const symAir = num('SQC_JUMP_AIR_SYM', 0) > 0;
        const fxL = st0?.feet?.[0]?.footX, fxR = st0?.feet?.[1]?.footX;
        const fzL = st0?.feet?.[0]?.footZ, fzR = st0?.feet?.[1]?.footZ;
        const tgtL = this.jumpFootTgt?.l, tgtR = this.jumpFootTgt?.r;
        const eXL = Number.isFinite(fxL) ? (tgtL ? tgtL.x : comNowX) - fxL! : 0;
        const eXR = Number.isFinite(fxR) ? (tgtR ? tgtR.x : comNowX) - fxR! : 0;
        const hipAddCommon = clamp(hipK * (symAir ? 0.5 * (eXL + eXR) : eXL), -hipMax, hipMax);
        let abL = 0, abR = 0;
        const jacZ = (sd: 'l' | 'r'): number => {
          const hi0 = body.dofByName(`hip_${sd}`, 0);
          const fb = body.indexByKey.get(`foot_${sd}`);
          if (hi0 < 0 || fb === undefined) return 0;
          const hd = body.dofs[hi0]!;
          const fp = body.bodies[fb]!.translation();
          const rx = fp.x - hd.anchorWorld[0]!, ry = fp.y - hd.anchorWorld[1]!;
          return hd.axisWorld[0]! * ry - hd.axisWorld[1]! * rx;
        };
        const jL = jacZ('l'), jR = jacZ('r');
        if (Number.isFinite(fzL) && Number.isFinite(fzR) && tgtL && tgtR) {
          const eWL = tgtL.z - fzL!;
          const eWR = fzR! - tgtR.z;
          if (symAir) {
            const eW = 0.5 * (eWL + eWR);
            if (Math.abs(jL) > 0.05) abL = clamp(latK * eW / jL, -latMax, latMax);
            if (Math.abs(jR) > 0.05) abR = clamp(latK * (-eW) / jR, -latMax, latMax);
          } else {
            if (Math.abs(jL) > 0.05) abL = clamp(latK * eWL / jL, -latMax, latMax);
            if (Math.abs(jR) > 0.05) abR = clamp(latK * (-eWR) / jR, -latMax, latMax);
          }
        }
        const mirrorAvg = (nm: 'hip' | 'knee' | 'foot', ax: 0 | 1 | 2, sd: 'l' | 'r'): number | null => {
          const iL = body.dofByName(`${nm}_l`, ax), iR = body.dofByName(`${nm}_r`, ax);
          if (iL < 0 || iR < 0 || !Number.isFinite(this.jumpAirQ![iL]!) || !Number.isFinite(this.jumpAirQ![iR]!)) return null;
          const sgn = ax === 2 ? 1 : -1;
          const avg = 0.5 * (this.jumpAirQ![iL]! + sgn * this.jumpAirQ![iR]!);
          return sd === 'l' ? avg : sgn * avg;
        };
        const hip2L = mirrorAvg('hip', 2, 'l'), hip2R = mirrorAvg('hip', 2, 'r');
        const hip0L = mirrorAvg('hip', 0, 'l'), hip0R = mirrorAvg('hip', 0, 'r');
        for (const sd of ['l', 'r'] as const) {
          const hipAdd = symAir ? clamp(hipK * 0.5 * (eXL + eXR), -hipMax, hipMax) : (sd === 'l' ? hipAddCommon : clamp(hipK * eXR, -hipMax, hipMax));
          const abAdd = sd === 'l' ? abL : abR;
          for (const nm of [`hip_${sd}`, `knee_${sd}`, `foot_${sd}`]) {
            for (const ax of [0, 1, 2] as const) {
              const i = body.dofByName(nm, ax);
              if (i < 0 || !Number.isFinite(this.jumpAirQ[i]!)) continue;
              this.qRef[i] = this.jumpAirQ[i]!;
              const type = nm.startsWith('hip_') ? 'hip' : nm.startsWith('knee_') ? 'knee' : 'foot';
              if (symAir) {
                const avg = mirrorAvg(type, ax, sd);
                if (avg !== null) this.qRef[i] = avg;
              }
              if (ax === 2 && nm.startsWith('hip_')) {
                const base = symAir ? ((sd === 'l' ? hip2L : hip2R) ?? this.jumpAirQ[i]!) : this.jumpAirQ[i]!;
                this.qRef[i] = base + hipAdd;
              }
              if (ax === 0 && nm.startsWith('hip_')) {
                const base = symAir ? ((sd === 'l' ? hip0L : hip0R) ?? this.jumpAirQ[i]!) : this.jumpAirQ[i]!;
                this.qRef[i] = base + abAdd + spread;
              }
              if (Number.isFinite(this.kp[i]!) && this.kp[i]! > 0) this.kd[i] = this.kd[i]! * kdMul;
            }
          }
        }
        for (const nm of ['spine1', 'spine2', 'spine3', 'neck']) {
          for (const ax of [0, 1, 2] as const) {
            const i = body.dofByName(nm, ax);
            if (i < 0 || !Number.isFinite(this.jumpAirQ[i]!)) continue;
            this.qRef[i] = this.jumpAirQ[i]!;
            if (Number.isFinite(this.kp[i]!) && this.kp[i]! > 0) this.kd[i] = this.kd[i]! * kdMul;
          }
        }
      }
      if (jumpMode && this.jumpFootTgt && (this.jumpPhase === 'land' || this.jumpPhase === 'hold' || this.jumpPhase === 'rise2')
        && st0?.feet && st0.feet.length >= 2) {
        const pKx = num('SQC_JUMP_PLACE_X_K', 0);
        const pKz = num('SQC_JUMP_PLACE_Z_K', 0);
        if (pKx > 0 || pKz > 0) {
          const pmax = Math.max(0.02, num('SQC_JUMP_PLACE_MAX', 0.35));
          for (const sd of ['l', 'r'] as const) {
            const sideIdx = sd === 'l' ? 0 : 1;
            const tgt = this.jumpFootTgt[sd];
            const f = st0.feet[sideIdx]!;
            const hi2 = body.dofByName(`hip_${sd}`, 2);
            const hi0 = body.dofByName(`hip_${sd}`, 0);
            if (pKx > 0 && hi2 >= 0 && Number.isFinite(f.footX) && Number.isFinite(this.qRef[hi2]!)) {
              this.qRef[hi2] = this.qRef[hi2]! + clamp(pKx * (tgt.x - f.footX), -pmax, pmax);
            }
            const fb = body.indexByKey.get(`foot_${sd}`);
            if (pKz > 0 && hi0 >= 0 && fb !== undefined && Number.isFinite(f.footZ) && Number.isFinite(this.qRef[hi0]!)) {
              const hd = body.dofs[hi0]!;
              const fp = body.bodies[fb]!.translation();
              const rx = fp.x - hd.anchorWorld[0]!, ry = fp.y - hd.anchorWorld[1]!;
              const ax = hd.axisWorld[0]!, ay = hd.axisWorld[1]!;
              const dzPerQ = ax * ry - ay * rx;
              if (Math.abs(dzPerQ) > 0.05) {
                this.qRef[hi0] = this.qRef[hi0]! + clamp(pKz * (tgt.z - f.footZ) / dzPerQ, -pmax, pmax);
              }
            }
          }
        }
      }
      void spW; void sagLean; void latLean;
      const ni = body.dofByName('neck', 2);
      if (ni >= 0) setAng('neck', 2, q0[ni]!, 60, 8);
      const g = new Float64Array(bodyN), sb = new Float64Array(bodyN);
      computeSquatSupport(body, g, sb, this.tauGravity);
      const mg = Math.max(1, ctx.world.sk.massTotal * 9.81);
      if (st0?.feet?.[0]?.contact && st0.feet[1]?.contact && (!jumpMode || this.jumpPhase !== 'launch') && !jumpAirPhase) {
        // 双脚着地后用真实支撑多边形和三轴接触力矩，提前制动，避免起立至顶仍带横向速度。
        const kp = num('RISE_KP_TEST', 0.7), kv = num('RISE_KV_TEST', 1.5);
        const targetX = mid.x + fwdX * k.comX, targetZ = mid.z + fwdZ * k.comX;
        const com = ctx.sensors.com;
        const balance = solveStandStage1(ctx.world, st0, dt, {
          cycleStance: true,
          copX: com[0]! + kv * cvx / omegaC + kp * (com[0]! - targetX),
          copZ: com[2]! + kv * cvz / omegaC + kp * (com[2]! - targetZ),
        });
        const blend = num('RISE_BLEND_TEST', 1);
        for (let i = 0; i < bodyN; i++) {
          if (!/^(hip|knee|foot)_/.test(body.dofs[i]!.name)) continue;
          this.tauGravity[i] = (1 - blend) * this.tauGravity[i]! + blend * balance.tau[i]!;
        }
      } else if (st0?.feet && st0.feet.length >= 2) {
        // 左右腿分别按实际 COM 投影分配竖直载荷，脚 CoP 限制在各自支撑内；不再双腿同力。
        const pL = stFrame.footL, pR = stFrame.footR;
        const lx = pR.x - pL.x, lz = pR.z - pL.z, ll = lx * lx + lz * lz;
        const com = ctx.sensors?.com ?? new Float64Array(3);
        const tShare = ll > 1e-6 ? clamp(((com[0]! - pL.x) * lx + (com[2]! - pL.z) * lz) / ll, 0, 1) : 0.5;
        const shareR = clamp(tShare, 0.22, 0.78), shareL = 1 - shareR;
        for (const sd of ['l', 'r'] as const) {
          const f = st0.feet[sd === 'l' ? 0 : 1]!;
          const uProg = jumpMode ? Math.max(0, Math.min(1, this.jumpT / riseT)) : Math.max(0, Math.min(1, this.elapsed / riseT));
          const aUp = this.riseDeltaY * 6 * (1 - 2 * uProg) / Math.max(0.04, riseT * riseT);
          const fzScale = Math.max(0.7, Math.min(1.6, 1 + aUp / 9.81));
          const fzT = mg * (sd === 'l' ? shareL : shareR) * fzScale;
          const minXf = Math.max(f.supportMinX + 0.008, Number.isFinite(f.cwc?.copMinX) ? f.cwc.copMinX : -Infinity);
          const maxXf = Math.min(f.supportMaxX - 0.008, Number.isFinite(f.cwc?.copMaxX) ? f.cwc.copMaxX : Infinity);
          const minZf = Math.max(f.supportMinZ + 0.008, Number.isFinite(f.cwc?.copMinZ) ? f.cwc.copMinZ : -Infinity);
          const maxZf = Math.min(f.supportMaxZ - 0.008, Number.isFinite(f.cwc?.copMaxZ) ? f.cwc.copMaxZ : Infinity);
          const copX = clamp(com[0]!, minXf, maxXf);
          const copZ = clamp(com[2]!, minZf, maxZf);
          const id = solveStaticLegTorques(ctx.world, sd, { ...f.sensor, copX, copZ }, fzT, {}, {}, [], 0, stFrame);
          const setT = (nm: string, v: number): void => { const i = body.dofByName(nm, 2); if (i >= 0) this.tauGravity[i] = v; };
          setT(`hip_${sd}`, id.hip); setT(`knee_${sd}`, id.knee); setT(`foot_${sd}`, id.ankle);
        }
      }
      applyStage0FootPosture(ctx.world, this.qRef, 0.5 * (jumpMode ? Math.max(0, num('SQC_JUMP_FOOT_POSTURE', 1)) : 1), st0);
      if (jumpMode) {
        const lvlK = Math.max(0, num('SQC_JUMP_FOOT_LEVEL_K', 0));
        const lvlMax = Math.max(0.05, num('SQC_JUMP_FOOT_LEVEL_MAX', 0.5));
        if (lvlK > 0) {
          for (const sd of ['l', 'r'] as const) {
            const fb = body.indexByKey.get(`foot_${sd}`);
            if (fb === undefined) continue;
            const q = body.bodies[fb]!.rotation();
            const qn = Math.hypot(q.x, q.y, q.z, q.w) || 1;
            const x = q.x / qn, y = q.y / qn, z = q.z / qn, w = q.w / qn;
            const ux = 2 * (x * y - w * z), uy = 1 - 2 * (x * x + z * z), uz = 2 * (w * x + y * z);
            const un = Math.hypot(ux, uy, uz) || 1;
            const nx = ux / un, ny = uy / un, nz = uz / un;
            // desired correction rotation to bring foot up toward world +Y: d = up x (0,1,0)
            const dx = -nz, dy = 0, dz = nx;
            // dUp = d x up
            const dux = dy * nz - dz * ny;
            const duy = dz * nx - dx * nz;
            const duz = dx * ny - dy * nx;
            for (const ax of [0, 1, 2] as const) {
              const i = body.dofByName(`foot_${sd}`, ax);
              if (i < 0 || !Number.isFinite(this.qRef[i]!)) continue;
              const aw = body.dofs[i]!.axisWorld;
              const cx = aw[1]! * nz - aw[2]! * ny;
              const cz = aw[0]! * ny - aw[1]! * nx;
              const cy = aw[2]! * nx - aw[0]! * nz;
              const den = cx * cx + cy * cy + cz * cz;
              if (den < 1e-4) continue;
              const dq = clamp(lvlK * (dux * cx + duy * cy + duz * cz) / den, -lvlMax, lvlMax);
              this.qRef[i] = this.qRef[i]! + dq;
            }
          }
        }
      }
      if (jumpAirPhase) this.tauGravity.fill(0);
      // 下降 → 起立交接：前 0.22s 从 SquatDown 最后一帧的输出平滑过渡到 RiseV2，
      // 避免目标/支撑前馈切换造成的脚部冲击与瞬时卸载。
      const lastSq = (globalThis as { __SQC_SQUAT_DOWN_LAST?: { t: number; qRef: Float64Array; kp: Float64Array; kd: Float64Array; tauGravity: Float64Array; ff: Float64Array } }).__SQC_SQUAT_DOWN_LAST;
      const uHand = clamp(this.elapsed / 0.22, 0, 1);
      const sHand = uHand * uHand * (3 - 2 * uHand);
      if (lastSq && ctx.world.clock - lastSq.t < 0.6 && sHand < 1) {
        const mixv = (a: number, b: number): number => a + (b - a) * sHand;
        for (let i = 0; i < this.n; i++) {
          const d = body.dofs[i]!;
          if (!/^(hip|knee|foot|ankle)_|^spine[123]$/.test(d.name)) continue;
          if (Number.isFinite(lastSq.qRef[i]!)) this.qRef[i] = mixv(lastSq.qRef[i]!, this.qRef[i]!);
          if (Number.isFinite(lastSq.kp[i]!)) this.kp[i] = mixv(lastSq.kp[i]!, Number.isFinite(this.kp[i]!) ? this.kp[i]! : lastSq.kp[i]!);
          if (Number.isFinite(lastSq.kd[i]!)) this.kd[i] = mixv(lastSq.kd[i]!, Number.isFinite(this.kd[i]!) ? this.kd[i]! : lastSq.kd[i]!);
          this.tauGravity[i] = mixv(lastSq.tauGravity[i] ?? 0, this.tauGravity[i] ?? 0);
          this.ff[i] = mixv(lastSq.ff[i] ?? 0, this.ff[i] ?? 0);
        }
      }
      {
        const iL0 = body.dofByName('hip_l', 0), iR0 = body.dofByName('hip_r', 0);
        (globalThis as { __SQC_RISE_HIP0?: unknown }).__SQC_RISE_HIP0 = iL0 >= 0 ? {
          qRef: +this.qRef[iL0]!.toFixed(4), kp: +this.kp[iL0]!.toFixed(1), kd: +this.kd[iL0]!.toFixed(2),
          ff: +(this.ff[iL0] ?? 0).toFixed(1), tg: +(this.tauGravity[iL0] ?? 0).toFixed(1),
          q: +body.dofs[iL0]!.angle.toFixed(4), v: +body.dofs[iL0]!.vel.toFixed(2),
          qR: iR0 >= 0 ? +body.dofs[iR0]!.angle.toFixed(4) : null,
        } : null;
      }
      const fzL = st0!.feet[0]!.sensor.fz, fzR = st0!.feet[1]!.sensor.fz;
      const bothContact = fzL > 0.1 * mg && fzR > 0.1 * mg;
      {
        const iL = body.dofByName('hip_l', 0), iR = body.dofByName('hip_r', 0);
        (globalThis as { __SQC_RISE_LAT?: unknown }).__SQC_RISE_LAT = {
          t: +ctx.world.clock.toFixed(3), p: +p.toFixed(3), latOff: +latOff.toFixed(4), latVel: +latVel.toFixed(3),
          shiftDesired: +shiftDesired.toFixed(4), dL: +hipLatDelta.l.toFixed(3), dR: +hipLatDelta.r.toFixed(3),
          q0L: iL >= 0 ? +q0[iL]!.toFixed(3) : null, q0R: iR >= 0 ? +q0[iR]!.toFixed(3) : null,
          qRefL: iL >= 0 ? +this.qRef[iL]!.toFixed(3) : null, qRefR: iR >= 0 ? +this.qRef[iR]!.toFixed(3) : null,
          qL: iL >= 0 ? +body.dofs[iL]!.angle.toFixed(3) : null, qR: iR >= 0 ? +body.dofs[iR]!.angle.toFixed(3) : null,
          fzL: +fzL.toFixed(0), fzR: +fzR.toFixed(0),
        };
      }
      const support: LowerBodyOutput['support'] = bothContact ? 'both' : fzL > 0.1 * mg ? 'l' : fzR > 0.1 * mg ? 'r' : 'none';
      // 起立完成门控：不仅看时间+双脚接触，还要 COM/XCoM 收回实际双脚中点、
      // 横向/纵向速度收敛且达到站立膝/髋伸展，稳定保持一小段才交接给 StandCommand。
      // 否则刚起立就带侧向摆动/偏载交给站立，出现交接后站立晃动和长期 60/40 偏载。
      const comNowE = ctx.sensors?.com ?? new Float64Array(3);
      const velNowE = ctx.sensors?.comVel ?? new Float64Array(3);
      const midX = 0.5 * (st0!.feet[0]!.footX + st0!.feet[1]!.footX);
      const midZ = 0.5 * (st0!.feet[0]!.footZ + st0!.feet[1]!.footZ);
      const comErrE = Math.hypot((comNowE[0] ?? 0) - midX, (comNowE[2] ?? 0) - midZ);
      const spdE = Math.hypot(velNowE[0] ?? 0, velNowE[2] ?? 0);
      const avgAbs = (n: string): number => {
        const a = body.dofByName(`${n}_l`, 2), b = body.dofByName(`${n}_r`, 2);
        return a >= 0 && b >= 0 ? 0.5 * (Math.abs(body.dofs[a]!.angle) + Math.abs(body.dofs[b]!.angle)) : 9;
      };
      const poseOk = avgAbs('hip') <= 0.10 && avgAbs('knee') <= 0.10;
      // 主门控：COM 收回双脚中点附近（<=5cm）+ 速度收敛；另加“已到顶且完全静止”的兜底，
      // 避免残差停在 3~5cm（脚位/站宽略偏）时 done 永不置位，court 不释放、下一轮蹲下被卡死。
      const gateTime = jumpMode ? this.jumpT : this.elapsed;
      const gateRiseT = riseT;
      const jumpGateOk = !jumpMode || (this.jumpPhase === 'rise2' && p <= 0.01);
      const jComMax = jumpMode ? Math.max(0.003, num('SQC_JUMP_DONE_COM', 0.05)) : 0.05;
      const jSpdMax = jumpMode ? Math.max(0.005, num('SQC_JUMP_DONE_SPD', 0.08)) : 0.08;
      const settledStrict = jumpGateOk && gateTime >= gateRiseT + 0.10 && bothContact && poseOk && comErrE <= jComMax && spdE <= jSpdMax;
      const settledTop = jumpGateOk && gateTime >= gateRiseT + 0.70 && bothContact && poseOk
        && comErrE <= (jumpMode ? Math.max(0.01, num('SQC_JUMP_DONE_COM_TOP', 0.08)) : 0.08)
        && spdE <= (jumpMode ? Math.max(0.01, num('SQC_JUMP_DONE_SPD_TOP', 0.05)) : 0.05);
      const settled = settledStrict || settledTop;
      this.settleT = settled ? this.settleT + dt : 0;
      const earlyDone = !jumpMode && num('SQC_RISE_EARLY_DONE', 0) > 0 && p <= 0.01 && bothContact && this.elapsed >= riseT;
      const done = earlyDone || (settled && this.settleT >= 0.20);
      if (done) (globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE = 1;
      (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = {
        p: +p.toFixed(3), done: done ? 1 : 0, exit: done ? 'success' : 'run',
        elapsed: +this.elapsed.toFixed(3), mode: 'riseV2-path',
      };
      (globalThis as { __SQC_RISE_V2?: unknown }).__SQC_RISE_V2 = {
        t: +ctx.world.clock.toFixed(3), elapsed: +this.elapsed.toFixed(3), p: +p.toFixed(3),
        support, feasible: bothContact, done: done ? 1 : 0, poseErr: +comErrE.toFixed(4),
        comErr: +comErrE.toFixed(4), speed: +spdE.toFixed(3), settleT: +this.settleT.toFixed(2), poseOk: poseOk ? 1 : 0,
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
    if (done) (globalThis as { __SQC_RISE_V2_DONE?: unknown }).__SQC_RISE_V2_DONE = 1;
    (globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD = { p: +p.toFixed(3), done: done ? 1 : 0, exit: done ? 'success' : 'run', elapsed: +this.elapsed.toFixed(3), mode: 'riseV2' };
    return { qRef: this.qRef, tauGravity: this.tauGravity, ff: this.ff, support, mode: 'riseV2', kp: this.kp, kd: this.kd };
  }
}
