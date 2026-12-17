import type { World } from '../world';
import type { Stage0State, Stage1Out } from './pipelineTypes';
import type { FootSensorReading } from './footContact';

export type HipBalanceStrategy = 'hold' | 'ankle' | 'hip' | 'fail';

export interface HipBalanceState {
  t: number;
  valid: boolean;
  strategy: HipBalanceStrategy;
  reason: string;
  mAbdL: number;
  mAbdR: number;
  demandNormL: number;
  demandNormR: number;
  demandVsReserveL: number;
  demandVsReserveR: number;
  reserveL: number;
  reserveR: number;
  pelvisRoll: number;
  frameRollError: number;
  rollDeviation: number;
  rollRef: number;
  pelvisRollVel: number;
  trunkRoll: number;
  loadL: number;
  loadR: number;
  loadAsym: number;
  unloadedSide: 'l' | 'r' | 'none';
  trendelenburg: number;
  xcomZErr: number;
  copZ: number;
  copMarginZ: number;
  copMarginNorm: number;
  hipStrategy: number;
  hipBias: number;
  hipBiasL: number;
  hipBiasR: number;
  stanceSide: 'l' | 'r' | 'none';
  authority: number;
}

export interface HipBalanceInput {
  world: World;
  dt: number;
  st0: Stage0State | null;
  st1: Stage1Out | null;
  fl: FootSensorReading;
  fr: FootSensorReading;
  xcomZ: number;
  copZ: number;
  copMarginZ: number;
  comZ: number;
  comVZ: number;
  trunkRoll: number;
  frameRollError: number;
  singleSupportSide?: 'l' | 'r' | null;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

const _roll = new WeakMap<World, { e: number; ref: number; v: number; session: number }>();
const _strategy = new WeakMap<World, HipBalanceStrategy>();

interface HipPoint {
  x: number;
  y: number;
  z: number;
}

function hipPoint(w: World, side: 'l' | 'r'): HipPoint {
  const i = w.body.dofByName(`hip_${side}`, 2);
  if (i < 0) return { x: 0, y: 0, z: 0 };
  const a = w.body.dofs[i]!.anchorWorld;
  return { x: a[0] ?? 0, y: a[1] ?? 0, z: a[2] ?? 0 };
}

function footAbdMoment(s: FootSensorReading, hip: HipPoint): { m: number; fy: number; fzLat: number } {
  if (!s.contact) return { m: 0, fy: 0, fzLat: 0 };
  const cw = s.contactWrench;
  const fyRaw = Number.isFinite(cw?.fy) ? cw.fy : s.fzFiltered;
  const fy = Math.abs(fyRaw) > 1 ? fyRaw : s.fzFiltered;
  const fzLat = Number.isFinite(cw?.fz) ? cw.fz : 0;
  const mx = Number.isFinite(cw?.mx) ? cw.mx : 0;
  const py = Number.isFinite(s.footY) ? s.footY : 0;
  const pz = Number.isFinite(s.footZ) ? s.footZ : 0;
  const m = mx + (py - hip.y) * fzLat - (pz - hip.z) * fy;
  return { m, fy, fzLat };
}

export function detectHipBalance(inp: HipBalanceInput): HipBalanceState {
  const { world: w, dt, st0, st1, fl, fr } = inp;
  const hL = hipPoint(w, 'l');
  const hR = hipPoint(w, 'r');
  const tL = footAbdMoment(fl, hL);
  const tR = footAbdMoment(fr, hR);
  const mAbdL = Math.abs(tL.m);
  const mAbdR = Math.abs(tR.m);

  const hiL = w.body.dofByName('hip_l', 2);
  const hiR = w.body.dofByName('hip_r', 2);
  const tauMaxL = Math.max(1, hiL >= 0 ? w.body.dofs[hiL]!.tauMax : 1);
  const tauMaxR = Math.max(1, hiR >= 0 ? w.body.dofs[hiR]!.tauMax : 1);
  const reserveL = Math.max(0, Number.isFinite(st1?.hipTauReserveL) ? st1!.hipTauReserveL : 0.5 * tauMaxL);
  const reserveR = Math.max(0, Number.isFinite(st1?.hipTauReserveR) ? st1!.hipTauReserveR : 0.5 * tauMaxR);
  const demandNormL = mAbdL / Math.max(1, tauMaxL);
  const demandNormR = mAbdR / Math.max(1, tauMaxR);
  const demandVsReserveL = mAbdL / Math.max(1, reserveL);
  const demandVsReserveR = mAbdR / Math.max(1, reserveR);

  const loadL = fl.contact ? Math.max(0, fl.fzFiltered) : 0;
  const loadR = fr.contact ? Math.max(0, fr.fzFiltered) : 0;
  const loadSum = loadL + loadR;
  const loadAsym = loadSum > 1 ? (loadL - loadR) / loadSum : 0;

  const frameRoll = Number.isFinite(inp.frameRollError) ? inp.frameRollError : 0;
  const handoffT = Number((globalThis as { __SQC_RISE_HANDOFF?: { t?: number } }).__SQC_RISE_HANDOFF?.t);
  let rollState = _roll.get(w);
  if (!rollState || (Number.isFinite(handoffT) && rollState.session !== handoffT)) {
    rollState = { e: frameRoll, ref: frameRoll, v: 0, session: Number.isFinite(handoffT) ? handoffT : -1 };
    _roll.set(w, rollState);
  }
  const rollDev = frameRoll - rollState.ref;
  let rollVel = 0;
  if (dt > 1e-5) {
    const raw = clamp((frameRoll - rollState.e) / dt, -5, 5);
    const tau = Math.max(1e-4, Math.abs(num('SQC_HIP_BALANCE_ROLL_TAU', 0.04)));
    const a = 1 - Math.exp(-dt / tau);
    rollVel = rollState.v + (raw - rollState.v) * a;
  }
  rollState.e = frameRoll;
  rollState.v = rollVel;

  const mZNorm = (s: FootSensorReading): number => {
    if (!s.contact) return 0;
    const half = Math.max(1e-3, s.copHalfZ);
    return clamp((half - Math.abs(s.copZFiltered - s.footZ)) / half, 0, 1);
  };
  const copMarginNorm = Math.min(mZNorm(fl), mZNorm(fr));
  const xcomZErr = inp.xcomZ - inp.copZ;

  const rollSign = num('SQC_HIP_BALANCE_ROLL_SIGN', 1) >= 0 ? 1 : -1;
  const unloadedSide: 'l' | 'r' | 'none' = loadAsym > Math.abs(num('SQC_HIP_BALANCE_ASYM_TOUCH', 0.15))
    ? 'r'
    : loadAsym < -Math.abs(num('SQC_HIP_BALANCE_ASYM_TOUCH', 0.15)) ? 'l' : 'none';
  const dropSide = rollSign * rollDev > 0 ? 'r' : 'l';
  const trendelenburg = unloadedSide === 'none' ? 0 : (dropSide === unloadedSide ? 1 : -1);

  const ss = inp.singleSupportSide ?? null;
  const contactOk = ss === 'l' ? fl.contact : ss === 'r' ? fr.contact : (fl.contact && fr.contact);
  const stage1Ok = st1 ? st1.feasible !== false : true;
  const valid = contactOk && stage1Ok;

  const demandEnter = Math.abs(num('SQC_HIP_BALANCE_DEMAND_ENTER', 0.12));
  const demandExit = Math.abs(num('SQC_HIP_BALANCE_DEMAND_EXIT', 0.07));
  const rollEnter = Math.abs(num('SQC_HIP_BALANCE_ROLL_ENTER', 0.09));
  const rollExit = Math.abs(num('SQC_HIP_BALANCE_ROLL_EXIT', 0.05));
  const rollVelEnter = Math.abs(num('SQC_HIP_BALANCE_ROLLVEL_ENTER', 0.9));
  const rollVelExit = Math.abs(num('SQC_HIP_BALANCE_ROLLVEL_EXIT', 0.45));
  const asymEnter = Math.abs(num('SQC_HIP_BALANCE_ASYM_ENTER', 0.30));
  const asymExit = Math.abs(num('SQC_HIP_BALANCE_ASYM_EXIT', 0.18));
  const xcomEnter = Math.abs(num('SQC_HIP_BALANCE_XCOM_ENTER', 0.04));
  const xcomExit = Math.abs(num('SQC_HIP_BALANCE_XCOM_EXIT', 0.02));
  const copEnter = Math.abs(num('SQC_HIP_BALANCE_COP_ENTER', 0.20));
  const copExit = Math.abs(num('SQC_HIP_BALANCE_COP_EXIT', 0.30));
  const ankleEnter = Math.abs(num('SQC_HIP_BALANCE_ANKLE_ENTER', 0.02));
  const ankleExit = Math.abs(num('SQC_HIP_BALANCE_ANKLE_EXIT', 0.01));

  const demandMetric = Math.max(demandVsReserveL, demandVsReserveR);
  const rollMag = Math.abs(rollDev);
  const rollVelMag = Math.abs(rollVel);
  const asymMag = Math.abs(loadAsym);
  const xcomMag = Math.abs(xcomZErr);

  const hipEnter = demandMetric > demandEnter || rollMag > rollEnter || rollVelMag > rollVelEnter
    || asymMag > asymEnter || xcomMag > xcomEnter || copMarginNorm < copEnter;
  const hipStay = demandMetric > demandExit || rollMag > rollExit || rollVelMag > rollVelExit
    || asymMag > asymExit || xcomMag > xcomExit || copMarginNorm < copExit;
  const ankleOn = xcomMag > ankleEnter;

  const prevStrategy = _strategy.get(w) ?? 'hold';
  let strategy: HipBalanceStrategy;
  if (!valid) strategy = 'fail';
  else if (prevStrategy === 'hip') strategy = hipStay ? 'hip' : ankleOn ? 'ankle' : 'hold';
  else strategy = hipEnter ? 'hip' : ankleOn ? 'ankle' : 'hold';
  _strategy.set(w, strategy);

  const excess = Math.max(
    (demandMetric - demandExit) / Math.max(1e-6, 1 - demandExit),
    (rollMag - rollExit) / Math.max(1e-6, rollEnter - rollExit),
    (rollVelMag - rollVelExit) / Math.max(1e-6, rollVelEnter - rollVelExit),
    (asymMag - asymExit) / Math.max(1e-6, asymEnter - asymExit),
    (xcomMag - xcomExit) / Math.max(1e-6, xcomEnter - xcomExit),
    (copExit - copMarginNorm) / Math.max(1e-6, copExit - copEnter),
  );
  const hipStrategy = strategy === 'hip' ? clamp(Math.max(0.35, excess), 0, 1) : 0;

  const supportAuth = clamp(st1 ? st1.supportScale : 1, 0, 1);
  const tauMax = Math.max(1, Math.min(tauMaxL, tauMaxR));
  const resFrac = clamp(Math.min(reserveL, reserveR) / Math.max(1, 0.25 * tauMax), 0, 1);
  const authority = valid ? supportAuth * resFrac : 0;
  const kp = Math.abs(num('SQC_HIP_BALANCE_ROLL_KP', 0.5));
  const cap = Math.abs(num('SQC_HIP_BALANCE_ROLL_CAP', 0.10));
  const rollBias = clamp(rollSign * -kp * rollDev, -cap, cap);
  const hipBias = authority * hipStrategy * rollBias;
  let stanceSide: 'l' | 'r' | 'none' = 'none';
  if (unloadedSide === 'r') stanceSide = 'l';
  else if (unloadedSide === 'l') stanceSide = 'r';
  else if (Math.abs(loadAsym) > 0.02) stanceSide = loadAsym > 0 ? 'l' : 'r';
  else if (Math.abs(rollDev) > 1e-4) stanceSide = dropSide === 'r' ? 'l' : 'r';
  if (ss) stanceSide = ss;
  const asymKp = Math.abs(num('SQC_HIP_BALANCE_ASYM_KP', 0.5));
  const asymLoadK = Math.abs(num('SQC_HIP_BALANCE_ASYM_LOAD_K', 0.05));
  const asymCap = Math.abs(num('SQC_HIP_BALANCE_ASYM_CAP', cap));
  const asymBiasMag = clamp(
    authority * hipStrategy * (asymKp * Math.abs(rollDev) + asymLoadK * Math.abs(loadAsym)),
    0, asymCap,
  );
  const asymSign = num('SQC_HIP_BALANCE_ASYM_SIGN', 1) >= 0 ? 1 : -1;
  const hipBiasL = stanceSide === 'l' ? -asymSign * asymBiasMag : 0;
  const hipBiasR = stanceSide === 'r' ? asymSign * asymBiasMag : 0;

  const reasons: string[] = [];
  if (!contactOk) reasons.push('contact');
  if (!stage1Ok) reasons.push('stage1');
  if (demandMetric > demandEnter) reasons.push('demand');
  if (rollMag > rollEnter) reasons.push('roll');
  if (rollVelMag > rollVelEnter) reasons.push('rollvel');
  if (asymMag > asymEnter) reasons.push('asym');
  if (xcomMag > xcomEnter) reasons.push('xcom');
  if (copMarginNorm < copEnter) reasons.push('cop');

  return {
    t: +w.clock.toFixed(4),
    valid,
    strategy,
    reason: reasons.join(',') || 'ok',
    mAbdL: +mAbdL.toFixed(2),
    mAbdR: +mAbdR.toFixed(2),
    demandNormL: +demandNormL.toFixed(3),
    demandNormR: +demandNormR.toFixed(3),
    demandVsReserveL: +demandVsReserveL.toFixed(3),
    demandVsReserveR: +demandVsReserveR.toFixed(3),
    reserveL: +reserveL.toFixed(1),
    reserveR: +reserveR.toFixed(1),
    pelvisRoll: +(st0?.pelvisRoll ?? 0).toFixed(4),
    frameRollError: +frameRoll.toFixed(4),
    rollDeviation: +rollDev.toFixed(4),
    rollRef: +rollState.ref.toFixed(4),
    pelvisRollVel: +rollVel.toFixed(3),
    trunkRoll: +inp.trunkRoll.toFixed(4),
    loadL: +loadL.toFixed(1),
    loadR: +loadR.toFixed(1),
    loadAsym: +loadAsym.toFixed(3),
    unloadedSide,
    trendelenburg,
    xcomZErr: +xcomZErr.toFixed(4),
    copZ: +inp.copZ.toFixed(4),
    copMarginZ: +inp.copMarginZ.toFixed(4),
    copMarginNorm: +copMarginNorm.toFixed(3),
    hipStrategy: +hipStrategy.toFixed(3),
    hipBias: +hipBias.toFixed(4),
    hipBiasL: +hipBiasL.toFixed(4),
    hipBiasR: +hipBiasR.toFixed(4),
    stanceSide,
    authority: +authority.toFixed(3),
  };
}
