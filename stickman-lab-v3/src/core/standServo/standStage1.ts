import type { World } from '../world';
import type { Stage0State } from '../servo/pipelineTypes';
import { solveStaticLegTorques, solveStaticLegTorques3D } from '../servo/legInverseDynamics';
import { getStandRightingAnkle } from './standRighting';
import { worldAngles } from '../singleLegServo/singleLegFootPath';
import { allocateTwoFootCop } from '../walkServo/supportCommand';
import { solveWalkStage1 } from '../walkServo/walkStage1';

export type StandSupportMode = 'both' | 'l' | 'r' | 'none';

export interface StandStage1Output {
  tau: Float64Array;
  support: StandSupportMode;
  fzL: number;
  fzR: number;
  fzTotal: number;
  copX: number;
  copZ: number;
  footCopX: [number, number];
  footCopZ: [number, number];
  feasible: boolean;
  reason: string;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

type P2 = { x: number; z: number };
const cross2 = (o: P2, a: P2, b: P2): number => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
const hullXZ = (raw: readonly P2[]): P2[] => {
  const pts = raw.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z)).sort((a, b) => a.x - b.x || a.z - b.z);
  const uniq: P2[] = [];
  for (const p of pts) {
    const q = uniq[uniq.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.z - q.z) > 1e-7) uniq.push(p);
  }
  if (uniq.length <= 2) return uniq;
  const lo: P2[] = [], hi: P2[] = [];
  for (const p of uniq) { while (lo.length >= 2 && cross2(lo[lo.length - 2]!, lo[lo.length - 1]!, p) <= 1e-12) lo.pop(); lo.push(p); }
  for (let i = uniq.length - 1; i >= 0; i--) { const p = uniq[i]!; while (hi.length >= 2 && cross2(hi[hi.length - 2]!, hi[hi.length - 1]!, p) <= 1e-12) hi.pop(); hi.push(p); }
  hi.pop(); lo.pop();
  return lo.concat(hi);
};
const projectPoly = (p: P2, poly: readonly P2[]): P2 => {
  if (poly.length === 0) return { x: p.x, z: p.z };
  if (poly.length === 1) return { x: poly[0]!.x, z: poly[0]!.z };
  if (poly.length === 2) {
    const a = poly[0]!, b = poly[1]!;
    const vx = b.x - a.x, vz = b.z - a.z, vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    return { x: a.x + vx * t, z: a.z + vz * t };
  }
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; area += a.x * b.z - b.x * a.z; }
  const ccw = area >= 0;
  let inside = true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const c = (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
    if ((ccw && c < -1e-9) || (!ccw && c > 1e-9)) { inside = false; break; }
  }
  if (inside) return { x: p.x, z: p.z };
  let best = { x: poly[0]!.x, z: poly[0]!.z }, bestD = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const vx = b.x - a.x, vz = b.z - a.z, vv = vx * vx + vz * vz;
    const t = vv > 1e-18 ? clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / vv, 0, 1) : 0;
    const c = { x: a.x + vx * t, z: a.z + vz * t };
    const dd = (c.x - p.x) ** 2 + (c.z - p.z) ** 2;
    if (dd < bestD) { bestD = dd; best = c; }
  }
  return best;
};

const footRange = (
  f: Stage0State['feet'][number],
): { minX: number; maxX: number; minZ: number; maxZ: number } => {
  let minX = Number(f.supportMinX);
  let maxX = Number(f.supportMaxX);
  let minZ = Number(f.supportMinZ);
  let maxZ = Number(f.supportMaxZ);
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX - minX < 0.02) {
    const hx = Math.max(0.02, Math.abs(Number(f.halfX) || 0.08));
    minX = f.footX - hx;
    maxX = f.footX + hx;
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ - minZ < 0.02) {
    const hz = Math.max(0.02, Math.abs(Number(f.halfZ) || 0.04));
    minZ = f.footZ - hz;
    maxZ = f.footZ + hz;
  }
  const cMinX = Number(f.cwc?.copMinX), cMaxX = Number(f.cwc?.copMaxX);
  const cMinZ = Number(f.cwc?.copMinZ), cMaxZ = Number(f.cwc?.copMaxZ);
  if (Number.isFinite(cMinX) && Number.isFinite(cMaxX) && cMaxX > cMinX) { minX = Math.max(minX, cMinX); maxX = Math.min(maxX, cMaxX); }
  if (Number.isFinite(cMinZ) && Number.isFinite(cMaxZ) && cMaxZ > cMinZ) { minZ = Math.max(minZ, cMinZ); maxZ = Math.min(maxZ, cMaxZ); }
  return { minX, maxX, minZ, maxZ };
};

/**
 * Stage1 for standing: allocates gravity + contact wrench to the stance feet
 * and converts each desired foot wrench to leg joint torques. No writer here;
 * the single FinalPD/Executor output consumes these torques as feedforward.
 */
export interface StandStage1SupportTarget {
  cycleStance?: boolean;
  copX?: number;
  copZ?: number;
  fz?: number;
}

export function solveStandStage1(w: World, st: Stage0State, _dt: number, supportTarget?: StandStage1SupportTarget): StandStage1Output {
  const n = w.body.dofs.length;
  const tau = new Float64Array(n);
  const body = w.body;
  const hl = w.heldLoad;
  const whole = st.whole;
  const payloadM = whole ? whole.payloadMass : (hl ? Math.max(0, hl.mass) : 0);
  const bodyM = w.sk.massTotal;
  const totalM = whole ? whole.totalMass : bodyM + payloadM;
  const mg = Math.max(1, totalM * 9.81);
  const pShare = totalM > 0 ? payloadM / totalM : 0;
  const effComX = whole ? whole.com.x : st.comX * (1 - pShare) + (hl ? hl.x : st.comX) * pShare;
  const effComZ = whole ? whole.com.z : st.comZ * (1 - pShare) + (hl ? hl.z : st.comZ) * pShare;
  const effComVX = whole ? whole.comVel.x : st.comVX;
  const effComVZ = whole ? whole.comVel.z : st.comVZ;
  const feet = st.feet;
  const activeL = !!feet[0]?.contact && feet[0].state !== 'airborne';
  const activeR = !!feet[1]?.contact && feet[1].state !== 'airborne';
  const support: StandSupportMode = activeL && activeR ? 'both' : activeL ? 'l' : activeR ? 'r' : 'none';

  // Static gravity compensation for the whole body; leg sagittal axes are
  // overwritten below by the contact-wrench leg ID so they carry upper-body
  // weight instead of only their own subtree.
  body.gravityComp(tau, -9.81);

  if (!activeL && !activeR) {
    return {
      tau,
      support,
      fzL: 0,
      fzR: 0,
      fzTotal: 0,
      copX: effComX,
      copZ: effComZ,
      footCopX: [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0],
      footCopZ: [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0],
      feasible: false,
      reason: 'no-contact',
    };
  }

  const omega = Math.sqrt(9.81 / Math.max(0.3, st.comY));
  const dcmX = effComX + (Number(effComVX) || 0) / omega;
  const dcmZ = effComZ + (Number(effComVZ) || 0) / omega;

  const rL = footRange(feet[0]);
  const rR = footRange(feet[1]);
  const rectPoly = (r: { minX: number; maxX: number; minZ: number; maxZ: number }): P2[] => [
    { x: r.minX, z: r.minZ }, { x: r.maxX, z: r.minZ }, { x: r.maxX, z: r.maxZ }, { x: r.minX, z: r.maxZ },
  ];
  const rawPoly = (f: Stage0State['feet'][number] | undefined, r: { minX: number; maxX: number; minZ: number; maxZ: number }): P2[] => {
    if (!f) return rectPoly(r);
    const p = (f.supportPolygon ?? []).filter((q) => Number.isFinite(q.x) && Number.isFinite(q.z)).map((q) => ({ x: q.x, z: q.z }));
    const h = hullXZ(p);
    return h.length >= 3 ? h : rectPoly(r);
  };
  const polyL = rawPoly(feet[0], rL);
  const polyR = rawPoly(feet[1], rR);
  const combinedHull = hullXZ([...(activeL ? polyL : []), ...(activeR ? polyR : [])]);
  const activeRanges = [
    ...(activeL ? [rL] : []),
    ...(activeR ? [rR] : []),
  ];
  const minX = Math.min(...activeRanges.map((r) => r.minX));
  const maxX = Math.max(...activeRanges.map((r) => r.maxX));
  const minZ = Math.min(...activeRanges.map((r) => r.minZ));
  const maxZ = Math.max(...activeRanges.map((r) => r.maxZ));
  const mX = Math.min(0.015, Math.max(0, (maxX - minX) * 0.15));
  const mZ = Math.min(0.015, Math.max(0, (maxZ - minZ) * 0.15));
  const refX = activeL && activeR ? 0.5 * (feet[0].footX + feet[1].footX) : activeL ? feet[0].footX : feet[1].footX;
  const refZ = activeL && activeR ? 0.5 * (feet[0].footZ + feet[1].footZ) : activeL ? feet[0].footZ : feet[1].footZ;
  const kPos = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_COM_KP ?? 0.5));
  let copX = clamp(dcmX + kPos * (effComX - refX), minX + mX, maxX - mX);
  let copZ = clamp(dcmZ + kPos * (effComZ - refZ), minZ + mZ, maxZ - mZ);
  // 双支撑载荷分配：按实测左右垂直力差，把 CoP 向轻侧脚中心偏置，避免长期 65/35 偏载交给单支撑。
  let loadErrDbg = 0, loadKickDbg = 0;
  if (activeL && activeR) {
    const fzLa = Math.max(0, Number(feet[0]?.sensor.fz) || 0);
    const fzRa = Math.max(0, Number(feet[1]?.sensor.fz) || 0);
    loadErrDbg = (fzLa - fzRa) / Math.max(1, fzLa + fzRa);
    const envB = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    // 负载均衡 CoP 偏置默认关闭：站立时它把 CoP 推向轻载脚（偏离支撑中心），
    // 对倒立摆是正反馈——蹲起后 COM 有 2~4cm 偏移会被放大成 1/3~2/3 偏载并让全身漂移。
    // 需要静态均载时可显式设 SQC_STAND_LOAD_BALANCE_K>0；默认依靠 COM 回中/踝回正。
    const kLoad = Math.max(0, Number(envB.SQC_STAND_LOAD_BALANCE_K ?? 0) || 0);
    const spanZ = Number(feet[1]?.footZ ?? 0) - Number(feet[0]?.footZ ?? 0);
    loadKickDbg = kLoad * loadErrDbg * spanZ;
    copZ = clamp(copZ + loadKickDbg, minZ + mZ, maxZ - mZ);
  }
  const ra = getStandRightingAnkle(w);
  if (ra) {
    const envR = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
    const alignMul = ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_MUL ?? 2.0)) : 1;
    const kR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KP ?? 1.4)) * alignMul;
    const dR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_KD ?? 0.25)) * alignMul;
    const capR = Math.max(0, Number(envR.SQC_STAND_RIGHT_ANKLE_CAP ?? 0.08)) * (ra.align ? Math.max(1, Number(envR.SQC_STAND_RIGHT_ANKLE_ALIGN_CAP_MUL ?? 1.35)) : 1);
    const bx = clamp(ra.rec * (kR * ra.ex + dR * (Number(st.comVX) || 0)), -capR, capR);
    const bz = clamp(ra.rec * (kR * ra.ez + dR * (Number(st.comVZ) || 0)), -capR, capR);
    copX = clamp(copX + bx, minX + mX, maxX - mX);
    copZ = clamp(copZ + bz, minZ + mZ, maxZ - mZ);
  }

  // Righting/align: closed-loop lateral CoP from measured foot load & CoP, so the ankles
  // actually realize the requested lateral correction instead of trusting target fz shares.
  const envLat = (globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {};
  const latCoef = Math.max(0, Number(envLat.SQC_STAND_V2_LAT_COP_COEF ?? 0.8));
  const latMax = Math.max(0, Number(envLat.SQC_STAND_V2_LAT_COP_MAX ?? 0.03));
  let latShift = 0;
  if (ra) {
    const faL = activeL && feet[0]?.copValid ? Math.max(0, Number(feet[0].fz) || 0) : 0;
    const faR = activeR && feet[1]?.copValid ? Math.max(0, Number(feet[1].fz) || 0) : 0;
    if (faL + faR > 1) {
      const actualCopZ = (faL * feet[0].copZ + faR * feet[1].copZ) / (faL + faR);
      latShift = clamp(copZ - actualCopZ, -latMax, latMax);
    }
  }

  const hasSupportTarget = !!(supportTarget && Number.isFinite(supportTarget.copX));
  const handoffPolyMode = Number((globalThis as { __SQC_STAND_HANDOFF_MODE?: unknown }).__SQC_STAND_HANDOFF_MODE ?? 0) === 1;
  const usePolyTarget = hasSupportTarget || handoffPolyMode;
  if (hasSupportTarget) {
    copX = supportTarget!.copX!;
    if (Number.isFinite(supportTarget!.copZ)) copZ = supportTarget!.copZ!;
  }
  if (usePolyTarget) {
    const q = projectPoly({ x: copX, z: copZ }, combinedHull);
    copX = q.x; copZ = q.z;
  }

  let fzL = 0;
  let fzR = 0;
  let footCopX: [number, number] = [feet[0]?.footX ?? 0, feet[1]?.footX ?? 0];
  let footCopZ: [number, number] = [feet[0]?.footZ ?? 0, feet[1]?.footZ ?? 0];

  const floorFrac = clamp(Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_FOOT_FLOOR_FRAC ?? 0.20)), 0, 0.45);
  const cycleSupport = supportTarget?.cycleStance && activeL && activeR;
  if (activeL && activeR) {
    const minShare = clamp(floorFrac, 0.05, 0.45);
    if (cycleSupport) {
      // 错步停下时，脚掌与世界轴的夹角可以任意。延续 hold 的双脚分配与三轴接触力矩。
      const alloc = allocateTwoFootCop({
        target: { x: copX, z: copZ }, poly1: polyL, poly2: polyR,
        centers: [{ x: feet[0].footX, z: feet[0].footZ }, { x: feet[1].footX, z: feet[1].footZ }],
        share2Min: 0.15, share2Max: 0.85, iterate: true,
      });
      fzL = mg * alloc.share1;
      fzR = mg * alloc.share2;
      footCopX = [alloc.cop1.x, alloc.cop2.x];
      footCopZ = [alloc.cop1.z, alloc.cop2.z];
    } else if (usePolyTarget) {
      const target: P2 = { x: copX, z: copZ };
      const pL = projectPoly(target, polyL);
      const pR = projectPoly(target, polyR);
      const vx = pR.x - pL.x, vz = pR.z - pL.z;
      const vv = vx * vx + vz * vz;
      const t = vv > 1e-10 ? clamp(((target.x - pL.x) * vx + (target.z - pL.z) * vz) / vv, 0, 1) : 0.5;
      const shareL = clamp(1 - t, minShare, 1 - minShare);
      let aP = { ...pL }, bP = { ...pR };
      for (let it = 0; it < 4; it++) {
        const wL = shareL, wR = 1 - shareL;
        const ex = target.x - (wL * aP.x + wR * bP.x);
        const ez = target.z - (wL * aP.z + wR * bP.z);
        if (ex * ex + ez * ez < 1e-10) break;
        if (wL > 1e-4) aP = projectPoly({ x: aP.x + ex / wL * 0.5, z: aP.z + ez / wL * 0.5 }, polyL);
        if (wR > 1e-4) bP = projectPoly({ x: bP.x + ex / wR * 0.5, z: bP.z + ez / wR * 0.5 }, polyR);
      }
      fzL = mg * shareL;
      fzR = mg - fzL;
      footCopX = [aP.x, bP.x];
      footCopZ = [aP.z, bP.z];
    } else {
      const zL = feet[0].footZ;
      const zR = feet[1].footZ;
      const dz = zR - zL;
      const dx = feet[1].footX - feet[0].footX;
      const span2 = dx * dx + dz * dz;
      let shareL = 0.5;
      if (span2 > 0.03 * 0.03) {
        const t = clamp(((copX - feet[0].footX) * dx + (copZ - feet[0].footZ) * dz) / span2, 0, 1);
        shareL = clamp(1 - t, minShare, 1 - minShare);
      }
      fzL = mg * shareL;
      fzR = mg - fzL;
      const lx = clamp(copX, rL.minX + mX, rL.maxX - mX);
      const rx = clamp(copX, rR.minX + mX, rR.maxX - mX);
      const lz = clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ);
      const rz = clamp(copZ, rR.minZ + mZ, rR.maxZ - mZ);
      footCopX = [lx, rx];
      footCopZ = [lz, rz];
    }
  } else if (activeL) {
    fzL = supportTarget && Number.isFinite(supportTarget.fz) ? clamp(supportTarget.fz!, 0.4 * mg, 1.6 * mg) : mg;
    footCopX = [clamp(copX, rL.minX + mX, rL.maxX - mX), feet[1]?.footX ?? 0];
    footCopZ = [clamp(copZ, rL.minZ + mZ, rL.maxZ - mZ), feet[1]?.footZ ?? 0];
  } else {
    fzR = supportTarget && Number.isFinite(supportTarget.fz) ? clamp(supportTarget.fz!, 0.4 * mg, 1.6 * mg) : mg;
    footCopX = [feet[0]?.footX ?? 0, clamp(copX, rR.minX + mX, rR.maxX - mX)];
    footCopZ = [feet[0]?.footZ ?? 0, clamp(copZ, rR.minZ + mZ, rR.maxZ - mZ)];
  }

  let feasible = true;
  let reason = 'ok';
  // 站立平衡的矢状面默认沿世界 +x；原地转身后身体朝向 yaw 可能任意，必须把“前/侧向”转到
  // 当前躯干朝向，否则 180° 时矢状面力矩方向反号（StandCommand 接手后直接后倒）。
  const envStand = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const yawAware = String(envStand.SQC_STAND_V2_YAW_AWARE ?? '1') !== '0';
  const torsoBi = body.indexByKey.get('torso');
  const headingYaw = torsoBi !== undefined ? worldAngles(body.bodies[torsoBi]!.rotation())[1] : 0;
  const headingYawWrapped = Math.atan2(Math.sin(headingYaw), Math.cos(headingYaw));
  const yawAwareMin = Math.max(0, Number(envStand.SQC_STAND_V2_YAW_AWARE_MIN ?? 2.2) || 2.2);
  const headingFrame = yawAware && Math.abs(headingYawWrapped) > yawAwareMin;
  const applyLeg = (side: 'l' | 'r', fz: number, copFootX: number, copFootZ: number): void => {
    if (fz <= 0) return;
    const idx = side === 'l' ? 0 : 1;
    const foot = feet[idx]!;
    const fc = { ...foot.sensor, copX: copFootX, copZ: copFootZ };
    const id = headingFrame
      ? solveStaticLegTorques3D(w, side, fc, fz, {}, {}, [], 0)
      : solveStaticLegTorques(w, side, fc, fz, {}, {}, [], 0);
    const legIdOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_LEG_ID ?? '1') !== '0';
    const legIdSign = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_LEG_ID_SIGN ?? 1) < 0 ? -1 : 1;
    if (!legIdOn) return;
    const set = (name: string, v: number): void => {
      const i = body.dofByName(name, 2);
      if (i >= 0 && Number.isFinite(v)) tau[i] = v * legIdSign;
    };
    set(`hip_${side}`, id.hip);
    set(`knee_${side}`, id.knee);
    const ankleCopOn = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAND_V2_ANKLE_COP ?? '1') !== '0';
    if (ankleCopOn) {
      const fj2 = body.dofByName(`foot_${side}`, 2);
      const fj0 = body.dofByName(`foot_${side}`, 0);
      if (headingFrame) {
        // 按该脚实际朝向投影 CoP 前/侧向偏移（踝 pitch/roll 关节轴随脚体 yaw 旋转）。
        const fbi = body.indexByKey.get(`foot_${side}`);
        const fyaw = fbi !== undefined ? worldAngles(body.bodies[fbi]!.rotation())[1] : headingYaw;
        const cF = Math.cos(fyaw), sF = Math.sin(fyaw);
        const ax = fj2 >= 0 ? body.dofs[fj2]!.anchorWorld[0]! : foot.footX;
        const az = fj0 >= 0 ? body.dofs[fj0]!.anchorWorld[2]! : foot.footZ;
        const dxw = copFootX - ax, dzw = copFootZ - az;
        const u = cF * dxw - sF * dzw;
        const v = sF * dxw + cF * dzw;
        if (fj2 >= 0) tau[fj2] = -fz * clamp(u, -0.05, 0.14);
        if (fj0 >= 0) tau[fj0] = 0.6 * fz * clamp(v, -0.02, 0.02);
      } else {
        if (fj2 >= 0) {
          const ax = body.dofs[fj2]!.anchorWorld[0]!;
          const dx = clamp(copFootX - ax, -0.05, 0.14);
          tau[fj2] = -fz * dx;
        }
        if (fj0 >= 0) {
          const fzA = Math.max(0, Number(foot.fz) || 0);
          if (ra && fzA > 5 && foot.copValid) {
            const margin = 0.004;
            const lo = foot.supportMinZ + margin - foot.copZ;
            const hi = foot.supportMaxZ - margin - foot.copZ;
            if (hi > lo) {
              const dz = clamp(latShift, lo, hi);
              tau[fj0] = -latCoef * fzA * dz;
            }
          } else {
            const az = body.dofs[fj0]!.anchorWorld[2]!;
            const dz = clamp(copFootZ - az, -0.02, 0.02);
            tau[fj0] = 0.6 * fz * dz;
          }
        }
      }
    } else {
      set(`foot_${side}`, id.ankle);
    }
    if (!id.feasible) { feasible = false; reason = `leg-infeasible-${side}`; }
  };
  if (cycleSupport) {
    const contact = solveWalkStage1({ w, st, targets: [
      { side: 'l', fz: fzL, copX: footCopX[0], copZ: footCopZ[0] },
      { side: 'r', fz: fzR, copX: footCopX[1], copZ: footCopZ[1] },
    ] });
    for (let i = 0; i < n; i++) tau[i] += contact.tau[i];
    feasible = contact.feasible;
    reason = contact.reason;
  } else {
    if (activeL) applyLeg('l', fzL, footCopX[0], footCopZ[0]);
    if (activeR) applyLeg('r', fzR, footCopX[1], footCopZ[1]);
  }

  const out: StandStage1Output = {
    tau,
    support,
    fzL,
    fzR,
    fzTotal: fzL + fzR,
    copX,
    copZ,
    footCopX,
    footCopZ,
    feasible,
    reason,
  };
  (globalThis as { __SQC_STAND_STAGE1?: unknown }).__SQC_STAND_STAGE1 = {
    t: +w.clock.toFixed(3),
    support,
    fzL: +fzL.toFixed(1),
    fzR: +fzR.toFixed(1),
    fzTotal: +(fzL + fzR).toFixed(1),
    copX: +copX.toFixed(4),
    copZ: +copZ.toFixed(4),
    footCopX: footCopX.map((v) => +v.toFixed(4)),
    footCopZ: footCopZ.map((v) => +v.toFixed(4)),
    feasible,
    reason,
    tauDbg: {
      hipL: +(tau[body.dofByName('hip_l', 2)] ?? 0).toFixed(1),
      kneeL: +(tau[body.dofByName('knee_l', 2)] ?? 0).toFixed(1),
      footL: +(tau[body.dofByName('foot_l', 2)] ?? 0).toFixed(1),
      hipR: +(tau[body.dofByName('hip_r', 2)] ?? 0).toFixed(1),
      kneeR: +(tau[body.dofByName('knee_r', 2)] ?? 0).toFixed(1),
      footR: +(tau[body.dofByName('foot_r', 2)] ?? 0).toFixed(1),
    },
    com: [+st.comX.toFixed(4), +st.comY.toFixed(4), +st.comZ.toFixed(4)],
    comV: [+st.comVX.toFixed(3), +st.comVY.toFixed(3), +st.comVZ.toFixed(3)],
    loadErr: +loadErrDbg.toFixed(3), loadKickZ: +loadKickDbg.toFixed(4),
    ref: [+refX.toFixed(4), +refZ.toFixed(4)],
  };
  return out;
}
