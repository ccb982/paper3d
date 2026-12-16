import type { World } from '../world';
import type { LowerBodyOutput } from './lowerBody';
import { baseState } from '../servo/baseTable';
import { getRiseSession } from '../riseServo/riseSession';

const isLower = (name: string): boolean => /^(hip|knee|foot|ankle)_/.test(name);
const isTrunk = (name: string): boolean => /^(spine\d*|neck)$/.test(name);

export function computeLowerBodyPDTorques(w: World, out: LowerBodyOutput): Float64Array {
  const result = new Float64Array(w.body.dofs.length);
  const env = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const stage1Use = (globalThis as { __SQC_USE_STAGE1?: { use?: number } }).__SQC_USE_STAGE1?.use === 1;
  const riseActive = !!((globalThis as { __SQC_RISE_CMD?: unknown }).__SQC_RISE_CMD);
  // Ownership is the live RiseSession, not stale debug globals. After C the
  // session is ended, so the stand command's upper qRef=0 PD must actually run;
  // otherwise the body stays folded forward like a zombie.
  const riseSessionActive = getRiseSession(w)?.active === true;
  const bounceActive = (globalThis as { __SQC_BOUNCE_ACTIVE?: unknown }).__SQC_BOUNCE_ACTIVE === 1;
  const standV2Active = (globalThis as { __SQC_STAND_V2_ACTIVE?: unknown }).__SQC_STAND_V2_ACTIVE === 1;
  const skipStage1Owned = !bounceActive && riseSessionActive && String(env.SQR_RISE_STAGE1_SKIP_DIRECT ?? '1') !== '0';
  for (let i = 0; i < w.body.dofs.length; i++) {
    const d = w.body.dofs[i]!;
    if ((!isLower(d.name) && !isTrunk(d.name)) || d.engineMotor) continue;
    if (d.engineMotor) continue;
    // When Stage1 is the support owner, the RiseCommand direct PD must not write
    // hip/knee/ankle/spine again. Otherwise the QP command is overwritten one layer later.
    if (skipStage1Owned && d.axis === 2 && (isLower(d.name) || isTrunk(d.name))) continue;
    const worldFoot = !bounceActive && !standV2Active && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_ANKLE_WORLD ?? '1') === '1'
      && baseState() === 'stand' && (globalThis as { __SQC_SQUAT_DOWN?: boolean }).__SQC_SQUAT_DOWN !== true && /^foot_/.test(d.name);
    if (worldFoot) continue;
    if (out.noPd?.has(i)) continue;
    const lim = Math.max(Math.abs(d.min), Math.abs(d.max), 0.3);
    const kpDef = out.kp?.[i];
    const kdDef = out.kd?.[i];
    const kp = kpDef !== undefined && Number.isFinite(kpDef) ? kpDef : (0.5 * d.tauMax) / lim;
    const kd = kdDef !== undefined && Number.isFinite(kdDef) ? kdDef : Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.V3_LOWER_PD_KD ?? 0.05) * d.tauMax;
    const gs = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.V3_LOWER_GRAV ?? 1);
    let tau = kp * (out.qRef[i]! - d.angle) - kd * d.vel + (out.tauGravity[i] ?? 0) * (Number.isFinite(gs) ? gs : 1) + (out.ff[i] ?? 0);
    const cap = 0.8 * Math.max(1, d.tauMax);
    tau = Math.max(-cap, Math.min(cap, tau));
    result[i] = tau;
  }
  const hipL = w.body.dofByName('hip_l', 2);
  const hipR = w.body.dofByName('hip_r', 2);
  (globalThis as { __SQC_DIRECT_DBG?: unknown }).__SQC_DIRECT_DBG = {
    t: w.clock, stage1Use: stage1Use ? 1 : 0, riseActive: riseActive ? 1 : 0, skip: skipStage1Owned ? 1 : 0,
    hipL: hipL >= 0 ? +(result[hipL] ?? 0).toFixed(1) : null,
    hipR: hipR >= 0 ? +(result[hipR] ?? 0).toFixed(1) : null,
    ffL: +((out.ff?.[hipL] ?? 0)).toFixed(1), ffR: +((out.ff?.[hipR] ?? 0)).toFixed(1),
  };
  return result;
}

export function applyLowerBodyPDDirect(w: World, out: LowerBodyOutput): void {
  const tau = computeLowerBodyPDTorques(w, out);
  for (let i = 0; i < tau.length; i++) {
    if (tau[i] !== 0) w.executor.addTorque(i, tau[i]!);
  }
}
