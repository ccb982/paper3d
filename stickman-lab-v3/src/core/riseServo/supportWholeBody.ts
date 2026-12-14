import type { World } from '../world';
import type { Stage0State, SupportTarget } from './pipelineTypes';
import { solveSupportWrenchQp } from './supportWrenchQp';
import { computeWholeBodyContactDemand, computeWholeBodySupportID } from './wholeBodySupportID';

export interface WholeBodySupportCommand {
  hipL: number;
  hipR: number;
  kneeL: number;
  kneeR: number;
  footL: number;
  footR: number;
  trunk: [number, number, number];
  trunkAxes: Record<string, [number, number, number]>;
  fzTotal: number;
  copX: number;
  copZ: number;
  qpResidual: number;
  residualF: [number, number, number];
  residualM: [number, number, number];
  contacts: Array<{ side: 'l' | 'r'; fz: number; fx: number; fzShear: number; tx: number; ty: number; tz: number }>;
  valid: boolean;
  reason: string;
}

const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};

const activeFoot = (f: Stage0State['feet'][number]): boolean =>
  f.contact && f.state !== 'airborne' && f.sensor.fz > 1;

/**
 * Quasi-static whole-body support:
 *   1. choose total contact wrench from desired fz/CoP
 *   2. distribute it over active feet with friction/CoP constraints
 *   3. propagate solved contact wrenches + segment weights through the whole body
 *   4. return joint torques.
 *
 * This replaces the single-leg solveStaticLegTorques support path. It does not
 * write actuators; Stage1B remains the single owner of the output.
 */
export function buildWholeBodySupport(w: World, st: Stage0State, target: SupportTarget): WholeBodySupportCommand {
  const empty: WholeBodySupportCommand = {
    hipL: 0, hipR: 0, kneeL: 0, kneeR: 0, footL: 0, footR: 0,
    trunk: [0, 0, 0], trunkAxes: {}, fzTotal: 0, copX: 0, copZ: 0, qpResidual: 0,
    residualF: [0, 0, 0], residualM: [0, 0, 0], contacts: [], valid: false, reason: 'inactive',
  };
  const feet = st.feet.filter(activeFoot);
  if (feet.length !== 2) return { ...empty, reason: 'contact' };

  // Whole-body support is driven by the contact demand of the whole body, not
  // by summing per-foot Stage1 fz targets. Summing targets can exceed mg (the
  // probe showed 848N vs weight), leaving a large residual force even when the
  // contact QP itself is satisfied.
  const demand = computeWholeBodyContactDemand(w);
  // Static STS support: total normal force is body weight. Do NOT use measured
  // demand as total: once the feet unload, measured acceleration collapses and
  // the "required" support goes to ~143N while the body is falling.
  const dynamicTotal = num('SQC_STAGE1B_WB_DYNAMIC', 0) !== 0;
  const useTargetFz = num('SQC_STAGE1C_TARGET_FZ', 0) !== 0;
  const targetFz = Math.max(0, target.fzL) + Math.max(0, target.fzR);
  const totalFz = dynamicTotal
    ? Math.max(0, demand.fy)
    : (useTargetFz && targetFz > 1 ? targetFz : Math.max(1, w.sk.massTotal * 9.81));
  if (!(totalFz > 1)) return { ...empty, reason: 'fz' };
  // Keep Stage1 CoP intent for distribution, but total normal force comes from
  // whole-body demand so the support ID is force-balanced.
  const wsum = Math.max(1e-9, Math.max(0, target.fzL) + Math.max(0, target.fzR));
  const copX = wsum > 1e-6
    ? (target.copL * Math.max(0, target.fzL) + target.copR * Math.max(0, target.fzR)) / wsum
    : demand.copX;
  const copZ = wsum > 1e-6
    ? (target.copZL * Math.max(0, target.fzL) + target.copZR * Math.max(0, target.fzR)) / wsum
    : demand.copZ;

  const foot = (side: 'l' | 'r'): Stage0State['feet'][number] | undefined => st.feet.find((f) => f.side === side);
  const domains = (['l', 'r'] as const).map((side) => {
    const f = foot(side)!;
    const body = w.body.indexByKey.get(`foot_${side}`) ?? -1;
    return { side, f, body };
  });
  const qpFeet = domains.map(({ f }) => ({
    x: f.footX, y: f.footY, z: f.footZ,
    fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0,
    halfX: Math.max(0.01, f.halfX > 1e-4 ? f.halfX : 0.06),
    halfZ: Math.max(0.01, f.halfZ > 1e-4 ? f.halfZ : 0.04),
    mu: Math.max(0.1, Math.abs(num('SQC_SUPPORT_MU', 0.7))),
    fzMin: 0,
  }));
  const nW = qpFeet.length * 6;
  const baseA = Array.from({ length: 6 }, () => new Array<number>(nW).fill(0));
  for (let fi = 0; fi < qpFeet.length; fi++) {
    const f = qpFeet[fi]!;
    const b = fi * 6;
    baseA[0]![b] = 1; baseA[1]![b + 1] = 1; baseA[2]![b + 2] = 1;
    baseA[3]![b + 1] = -f.z; baseA[3]![b + 2] = f.y; baseA[3]![b + 3] = 1;
    baseA[4]![b] = f.z; baseA[4]![b + 2] = -f.x; baseA[4]![b + 4] = 1;
    baseA[5]![b] = -f.y; baseA[5]![b + 1] = f.x; baseA[5]![b + 5] = 1;
  }
  const baseB = [0, totalFz, 0, -copZ * totalFz, 0, copX * totalFz];
  const qpW = solveSupportWrenchQp({
    feet: qpFeet, baseA, baseB,
    baseWeight: Math.abs(num('SQC_STAGE1B_WB_BASE_W', 1000)),
    ankleWeight: Math.abs(num('SQC_STAGE1B_WB_ANKLE_W', 0.2)),
    pressureWeight: Math.abs(num('SQC_STAGE1B_WB_PRESSURE_W', 2)),
    pressureRatio: 0.5,
  });
  let qpResidual = 0;
  for (let r = 0; r < 6; r++) {
    let v = baseB[r]!;
    for (let c = 0; c < nW; c++) v -= baseA[r]![c]! * qpW[c]!;
    qpResidual = Math.max(qpResidual, Math.abs(v));
  }

  // QP wrenches are about each foot origin. Pass the same frame to whole-body ID.
  const contacts: Array<{
    body: number; x: number; y: number; z: number;
    fx: number; fy: number; fz: number; mx: number; my: number; mz: number;
  }> = [];
  const dbgContacts: WholeBodySupportCommand['contacts'] = [];
  for (let i = 0; i < domains.length; i++) {
    const d = domains[i]!;
    if (d.body < 0) continue;
    const q = i * 6;
    const fx = qpW[q] ?? 0;
    const fy = qpW[q + 1] ?? 0;
    const fz = qpW[q + 2] ?? 0;
    const tx = qpW[q + 3] ?? 0;
    const ty = qpW[q + 4] ?? 0;
    const tz = qpW[q + 5] ?? 0;
    const f = d.f;
    contacts.push({ body: d.body, x: f.footX, y: f.footY, z: f.footZ, fx, fy, fz, mx: tx, my: ty, mz: tz });
    dbgContacts.push({ side: d.side, fz: +fy.toFixed(1), fx: +fx.toFixed(1), fzShear: +fz.toFixed(1), tx: +tx.toFixed(1), ty: +ty.toFixed(1), tz: +tz.toFixed(1) });
  }
  if (contacts.length !== 2 || qpResidual > Math.max(5, totalFz * 0.05)) {
    return { ...empty, fzTotal: totalFz, copX, copZ, qpResidual, contacts: dbgContacts, reason: 'qp' };
  }

  const dynamicId = num('SQC_STAGE1C_DYNAMIC', 0) !== 0;
  const wb = computeWholeBodySupportID(w, contacts, { dynamic: dynamicId });
  const t = (name: string): number => wb.byName.get(name)?.torque ?? 0;
  const trunkAxes: Record<string, [number, number, number]> = {};
  for (const n of ['spine1', 'spine2', 'spine3', 'neck'] as const) {
    const ax = wb.byNameAxes.get(n);
    if (ax) trunkAxes[n] = [-ax[0]!, -ax[1]!, -ax[2]!];
  }
  return {
    hipL: t('hip_l'), hipR: t('hip_r'),
    kneeL: t('knee_l'), kneeR: t('knee_r'),
    footL: t('foot_l'), footR: t('foot_r'),
    trunk: [t('spine1'), t('spine2'), t('spine3')],
    trunkAxes,
    fzTotal: totalFz, copX, copZ, qpResidual,
    residualF: [wb.residualForce.x, wb.residualForce.y, wb.residualForce.z],
    residualM: [wb.residualMoment.x, wb.residualMoment.y, wb.residualMoment.z],
    contacts: dbgContacts, valid: true, reason: 'ok',
  };
}
