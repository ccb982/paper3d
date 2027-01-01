/**
 * 行走 Stage1 · 支撑层（唯一支撑求解入口）
 *
 * 职责（与站立 Stage1 同一层）：
 *   Stage0 只读快照 + 命令层每脚目标(fz/cop/必要切向力/接触 yaw)
 *     → CoP 可行域校验/内缩 + 余量
 *     → 接触 wrench → 腿三轴支撑前馈（与旧 addWorldMoment 同口径的完整 3 轴力矩映射）
 *   只输出支撑前馈 tau + perFoot + feasibility/margins；
 *   × 不写 qRef/kp/kd、不改姿态、不直接写最终力矩（最终仍 PD + ff）
 */
import type { World } from '../world';
import type { WalkCycleRow } from './arcSegmentTable';
import type { Stage0FootState, Stage0State } from '../servo/pipelineTypes';
import { addWorldMoment } from '../singleLegServo/singleLegSupport';
import { buildAllowableZmpRegion, azrMargin } from './supportCommand';
import { xcomPoint } from './predictCom';

export interface WalkStage1FootTarget {
  side: 'l' | 'r';
  /** 该脚目标法向力（N，>0 才参与支撑）。 */
  fz: number;
  copX: number;
  copZ: number;
  /** 世界系水平接触力（由命令层 DCM/动量给出，可缺省 0）。 */
  fx?: number;
  fzLat?: number;
  /** 该脚接触 yaw 矩（N·m，已按 share 分配）。 */
  contactYaw?: number;
  /** 踝前馈增益（命令层 CWC 余量很低时衰减；缺省 1）。 */
  ankleGain?: number;
}

export interface WalkStage1Input {
  w: World;
  st: Stage0State;
  targets: WalkStage1FootTarget[];
  /** 连续行走的支撑方向。使用双脚分配完成后的总压力中心，避免换重时两脚对拉。 */
  drive?: WalkSupportDrive;
  /** 转向/任意朝向时可开启 heading-local 矢状面（当前仅保留接口，三轴力矩映射天然世界系）。 */
  yawAware?: boolean;
}

export interface WalkSupportDrive {
  cop: Readonly<{ x: number; z: number }>;
  gain: number;
}

/** 换重参考结束时，实测脚位和法向力可能已偏离规划。按外推重心在脚掌内的
 * 余量提前收力，速度越快，越早停止送重。只修正压力中心和分载，不代替接触、抓地和闭步判定。
 */
export function transferDrive(
  st: Pick<Stage0State, 'comX' | 'comZ' | 'comY' | 'comVX' | 'comVZ'>,
  foot: Pick<Stage0FootState, 'contact' | 'fz' | 'footX' | 'footZ' | 'supportPolygon'>,
  oldForce: number, elapsed: number, row: WalkCycleRow,
) {
  if (elapsed <= 0 || !foot.contact || foot.supportPolygon.length < 3 || foot.fz < 0
    || ![elapsed, st.comX, st.comZ, st.comVX, st.comVZ, st.comY, foot.footX, foot.footZ, foot.fz, oldForce]
      .every(Number.isFinite)) return null;
  const { ramp, reserve, maxCop } = row.transfer;
  const xi = xcomPoint({ x: st.comX, z: st.comZ, vx: st.comVX, vz: st.comVZ }, st.comY);
  const dx = foot.footX - xi.x, dz = foot.footZ - xi.z;
  const distance = Math.hypot(dx, dz);
  const margin = azrMargin(xi, foot.supportPolygon);
  if (!Number.isFinite(margin)) return null;
  const fraction = foot.fz / Math.max(1, foot.fz + Math.max(0, oldForce));
  const need = clamp((reserve - margin) / reserve, 0, 1);
  const u = clamp(elapsed / ramp, 0, 1);
  const gain = u * u * (3 - 2 * u);
  const pressure = gain * need * Math.min(maxCop, distance);
  // 外推重心已进入新脚后，若法向载荷仍偏小，逐渐把支撑份额交给新脚。
  const deficit = Math.max(0, row.handoffShare - fraction);
  const minShare = gain * (1 - need) * (row.handoffShare + 0.5 * deficit);
  if (!(pressure > 0 || minShare > 0)) return null;
  // CoP 放在重心后方获得向前的地面反力，保留双脚分配器与单脚摩擦圆的最终限幅。
  const scale = pressure / Math.max(1e-6, distance);
  return { x: -dx * scale, z: -dz * scale, fraction, margin, gain, minShare };
}

/** 沿总 CoP 指向重心的方向施加支撑反力。水平分量随该脚法向载荷变化，按摩擦圆限幅。 */
export function walkSupportForce(
  com: Pick<Stage0State, 'comX' | 'comY' | 'comZ'>,
  drive: WalkSupportDrive,
  fz: number, contact: boolean, mu: number,
) {
  if (!contact || !(fz > 0 && mu > 0 && drive.gain > 0)) return { fx: 0, fzLat: 0 };
  const h = Math.max(0.55, com.comY);
  const fx = fz * (drive.gain * (com.comX - drive.cop.x) / h);
  const fzLat = fz * (drive.gain * (com.comZ - drive.cop.z) / h);
  const force = Math.hypot(fx, fzLat);
  if (!Number.isFinite(force)) return { fx: 0, fzLat: 0 };
  const limit = fz * mu;
  if (force <= limit) return { fx, fzLat };
  const scale = limit / force;
  return { fx: fx * scale, fzLat: fzLat * scale };
}

/** 换重的平贴反馈。沿脚底法线 × 竖直方向回正，随实测载荷和倾角渐入。 */
export function soleMoment(foot: Stage0FootState, weight: number, tuning: WalkCycleRow['sole']) {
  const { load, loadRamp, tilt, ramp, kp, kd, limit } = tuning;
  if (!foot.contact || !Number.isFinite(foot.fz) || !(weight > 0 && foot.fz > weight * load && foot.footTilt > tilt)) return null;
  const [nx, , nz] = foot.soleNormalWorld;
  const [wx, , wz] = foot.footAngularVelocity;
  const gain = Math.min(1, (foot.footTilt - tilt) / ramp);
  const k = kp * gain, d = kd * gain;
  const share = Math.min(1, (foot.fz / weight - load) / loadRamp);
  const x = share * (-k * nz - d * wx), z = share * (k * nx - d * wz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const cap = limit / Math.max(limit, Math.hypot(x, z));
  return { x: x * cap, z: z * cap };
}

export interface WalkStage1FootResult {
  /** 进入支撑力矩解算的水平反力（N，世界系 X/Z）。 */
  fx: number;
  fzLat: number;
  side: 'l' | 'r';
  fz: number;
  copX: number;
  copZ: number;
  copClippedX: number;
  copClippedZ: number;
  clipped: boolean;
  copMarginX: number;
  copMarginZ: number;
  fzMargin: number;
  feasible: boolean;
  reason: string;
  /** Stage0 公共抓地字段（不另起一套阈值）。 */
  gripState?: string;
  gripLevel?: string;
  gripOk?: boolean;
  gripReason?: string;
  cwcMargin?: number;
  yawFrictionUse?: number;
  yawFrictionMargin?: number;
  yawSlip?: boolean;
}

export interface WalkStage1Output {
  /** 支撑前馈（叠加到重力补偿/PD ff 上；不写 qRef）。 */
  tau: Float64Array;
  perFoot: WalkStage1FootResult[];
  feasible: boolean;
  reason: string;
  /** 目标总 CoP 与可达总 CoP 的残差（世界系，命令层据此降速/改步/yaw，而不是只写 debug）。 */
  residual: { copX: number; copZ: number; fz: number };
  /** 当前目标在 Stage1 约束裁剪后真正可达的总 CoP（fz 加权）。 */
  maxReachableCop: { x: number; z: number };
  margins: {
    copEdge: number;
    frictionUseMax: number;
    gripOk: boolean;
    contactCount: number;
    footTiltMax: number;
    slipMax: number;
    yawFrictionUseMax: number;
    yawFrictionMarginMin: number;
    yawSlip: boolean;
    /** 公共 AZR（接触脚 CWC 凸包）对总目标 CoP 的边距（m，内正外负）。 */
    azrMargin: number;
  };
  yawFrame: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const numberOrUndefined = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const wrapPi = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));

/** 将目标 CoP 裁剪到该脚 Stage0 支撑区/CWC 内缩范围，返回裁剪结果与余量（纯函数）。 */
/** 汇总 Stage1 目标与裁剪后可达总 CoP/法向力残差（纯函数）。 */
export function summarizeStage1Residual(
  targets: ReadonlyArray<{ fz: number; copX: number; copZ: number }>,
  achieved: ReadonlyArray<{ fz: number; copX: number; copZ: number }>,
): { residual: { copX: number; copZ: number; fz: number }; maxReachableCop: { x: number; z: number } } {
  let tf = 0, tx = 0, tz = 0, af = 0, ax = 0, az = 0;
  for (const t of targets) {
    if (!(t.fz > 0)) continue;
    tf += t.fz; tx += t.fz * t.copX; tz += t.fz * t.copZ;
  }
  for (const a of achieved) {
    if (!(a.fz > 0)) continue;
    af += a.fz; ax += a.fz * a.copX; az += a.fz * a.copZ;
  }
  const tcx = tf > 1e-9 ? tx / tf : 0, tcz = tf > 1e-9 ? tz / tf : 0;
  const acx = af > 1e-9 ? ax / af : 0, acz = af > 1e-9 ? az / af : 0;
  return {
    residual: { copX: tcx - acx, copZ: tcz - acz, fz: tf - af },
    maxReachableCop: { x: acx, z: acz },
  };
}

export function clipCopToFoot(
  foot: Stage0State['feet'][number] | undefined,
  copX: number,
  copZ: number,
  margin: number,
  useCwc = true,
): { x: number; z: number; clipped: boolean; marginX: number; marginZ: number } {
  if (!foot) return { x: copX, z: copZ, clipped: false, marginX: 0, marginZ: 0 };
  const m = Math.max(0, margin);
  let minX = Number(foot.supportMinX), maxX = Number(foot.supportMaxX);
  let minZ = Number(foot.supportMinZ), maxZ = Number(foot.supportMaxZ);
  // 复用 Stage0 公共抓地安全区：CWC 已按抓地/倾角/摩擦等收紧；CWC 无效时回退物理支撑范围。
  const c0x = Number(foot.cwc?.copMinX), c1x = Number(foot.cwc?.copMaxX);
  const c0z = Number(foot.cwc?.copMinZ), c1z = Number(foot.cwc?.copMaxZ);
  const useCwcX = Number.isFinite(c0x) && Number.isFinite(c1x) && c1x > c0x;
  const useCwcZ = Number.isFinite(c0z) && Number.isFinite(c1z) && c1z > c0z;
  // 稳/部分稳阶段保持旧物理支撑范围以防基线漂移；一旦 Stage0 判 slipping/rocking/lost，
  // 立即收紧到 Stage0 公共抓地安全区 CWC（含倾角/抓地收缩量）。
  const riskyGrip = foot.gripState === 'slipping' || foot.gripState === 'rocking' || foot.gripState === 'lost' || foot.gripLevel === 'lost';
  if (useCwc && riskyGrip) {
    if (useCwcX) { minX = Math.max(minX, c0x); maxX = Math.min(maxX, c1x); }
    if (useCwcZ) { minZ = Math.max(minZ, c0z); maxZ = Math.min(maxZ, c1z); }
  }
  const ix0 = minX + m, ix1 = maxX - m, iz0 = minZ + m, iz1 = maxZ - m;
  const x = clamp(copX, Math.min(ix0, ix1), Math.max(ix0, ix1));
  const z = clamp(copZ, Math.min(iz0, iz1), Math.max(iz0, iz1));
  return {
    x, z,
    clipped: Math.abs(x - copX) > 1e-9 || Math.abs(z - copZ) > 1e-9,
    marginX: Math.min(x - minX, maxX - x),
    marginZ: Math.min(z - minZ, maxZ - z),
  };
}

/**
 * 行走 Stage1 支撑求解：
 * 每脚目标 (fz, CoP, fx/fzLat, contactYaw) → 支撑 fz 能力校验 → 接触 wrench 对
 * hip/knee/ankle 三轴关节力矩 = axis · (r × F + M)，与旧引擎支撑前馈同数学口径，
 * 但收口到一个 Stage1 模块并输出 feasibility/余量。
 */
export function solveWalkStage1(inp: WalkStage1Input): WalkStage1Output {
  const { w, st } = inp;
  const body = w.body;
  const tau = new Float64Array(body.dofs.length);
  const perFoot: WalkStage1FootResult[] = [];
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const margin = Math.max(0, Number(env.SQC_WALK_STAGE1_COP_MARGIN ?? 0) || 0);
  const fzMinFrac = Math.max(0, Number(env.SQC_WALK_STAGE1_FZ_MIN ?? 0) || 0);
  const fzMaxFrac = Math.max(0.2, Number(env.SQC_WALK_STAGE1_FZ_MAX ?? 10) || 10);
  const edgeMin = Math.max(0, Number(env.SQC_WALK_STAGE1_EDGE_MIN ?? 0) || 0);
  const cwcClipOn = Number(env.SQC_WALK_STAGE1_CWC_CLIP ?? 0) !== 0;
  const weight = Math.max(1, w.sk.massTotal * 9.81);
  const torsoBi = body.indexByKey.get('torso');
  const yawWrapped = torsoBi !== undefined
    ? wrapPi((() => {
      const q = body.bodies[torsoBi]!.rotation();
      return Math.atan2(2 * (q.w * q.y + q.z * q.x), 1 - 2 * (q.y * q.y + q.z * q.z));
    })())
    : 0;
  const yawFrame = !!inp.yawAware && Math.abs(yawWrapped) > 2.2;
  let feasible = true;
  let reason = 'ok';
  let copEdge = Infinity, frictionUseMax = 0, gripOk = true, contactCount = 0, footTiltMax = 0, slipMax = 0;
  let yawFrictionUseMax = 0, yawFrictionMarginMin = Infinity, yawSlipAny = false;
  let azrWeight = 0, azrCopX = 0, azrCopZ = 0;

  for (const t of inp.targets) {
    if (t.fz <= 0) continue;
    const idx = t.side === 'l' ? 0 : 1;
    const foot = st.feet[idx];
    const contactOk = !!foot && foot.contact !== false;
    const clip = clipCopToFoot(foot, t.copX, t.copZ, margin, cwcClipOn);
    const fzClamped = clamp(t.fz, fzMinFrac * weight, fzMaxFrac * weight);
    const fzClipped = Math.abs(fzClamped - t.fz) > 1e-6;
    // 抓地判定直接复用 Stage0 公共抓地任务（gripLevel/gripOk/gripState/gripReason），
    // Stage1 不再自建 tilt/slip 阈值；只补充 CWC 安全区边距与 fz 可行域判定。
    const footGripOk = foot?.gripOk !== false;
    const footGripState = String(foot?.gripState ?? 'stable');
    const footGripLevel = String(foot?.gripLevel ?? (footGripOk ? 'ok' : 'degraded'));
    const footYawUse = Number(foot?.yawFrictionUse ?? 0) || 0;
    const footYawMargin = typeof foot?.yawFrictionMargin === 'number' ? foot.yawFrictionMargin : 1 - footYawUse;
    const footYawSlip = foot?.yawSlip === true;
    const gripBad = !footGripOk || footGripLevel === 'lost' || footGripState === 'lost' || footGripState === 'slipping' || footGripState === 'rocking' || footYawSlip;
    yawFrictionUseMax = Math.max(yawFrictionUseMax, footYawUse);
    yawFrictionMarginMin = Math.min(yawFrictionMarginMin, footYawMargin);
    yawSlipAny = yawSlipAny || footYawSlip;
    const clipOk = !clip.clipped && clip.marginX >= edgeMin && clip.marginZ >= edgeMin;
    const fzOk = fzClamped - fzMinFrac * weight >= 0 && fzMaxFrac * weight - fzClamped >= 0;
    const footOk = contactOk && clipOk && !gripBad && fzOk;
    let footReason = 'ok';
    if (!contactOk) footReason = 'no-contact';
    else if (!clipOk) footReason = clip.clipped ? 'cop-clipped' : 'cop-edge';
    else if (!fzOk) footReason = 'fz';
    else if (gripBad) footReason = 'grip-lost';
    azrWeight += fzClamped;
    azrCopX += fzClamped * clip.x;
    azrCopZ += fzClamped * clip.z;
    const { fx, fzLat } = inp.drive
      ? walkSupportForce(st, inp.drive, fzClamped, contactOk, foot?.cwc?.mu ?? 0)
      : { fx: t.fx ?? 0, fzLat: t.fzLat ?? 0 };
    perFoot.push({
      fx, fzLat,
      side: t.side, fz: fzClamped, copX: t.copX, copZ: t.copZ,
      copClippedX: clip.x, copClippedZ: clip.z, clipped: clip.clipped || fzClipped,
      copMarginX: clip.marginX, copMarginZ: clip.marginZ,
      fzMargin: Math.min(fzClamped - fzMinFrac * weight, fzMaxFrac * weight - fzClamped),
      feasible: footOk, reason: footReason,
      gripState: footGripState, gripLevel: footGripLevel, gripOk: footGripOk,
      gripReason: foot?.gripReason, cwcMargin: numberOrUndefined(foot?.cwcMargin),
      yawFrictionUse: footYawUse, yawFrictionMargin: footYawMargin, yawSlip: footYawSlip,
    });
    if (!footOk) { feasible = false; if (reason === 'ok') reason = `${footReason}-${t.side}`; }
    if (contactOk) {
      copEdge = Math.min(copEdge, clip.marginX, clip.marginZ);
      frictionUseMax = Math.max(frictionUseMax, Number(foot.frictionUse ?? 0) || 0);
      gripOk = gripOk && foot.gripOk !== false;
      contactCount++;
      footTiltMax = Math.max(footTiltMax, Number(foot.footTilt ?? 0) || 0);
      slipMax = Math.max(slipMax, Number(foot.slipSpeed ?? 0) || 0);
    }

    // 竖向力、水平支撑反力和接触偏航矩共用同一条三轴映射。
    const wfz = fzClamped;
    const yawM = t.contactYaw ?? 0;
    const ankleGain = Math.max(0, t.ankleGain ?? 1);
    const legs: Array<{ axes: [number, number, number]; gain: number }> = [
      { axes: [body.dofByName(`hip_${t.side}`, 0), body.dofByName(`hip_${t.side}`, 1), body.dofByName(`hip_${t.side}`, 2)], gain: 1 },
      { axes: [body.dofByName(`knee_${t.side}`, 0), body.dofByName(`knee_${t.side}`, 1), body.dofByName(`knee_${t.side}`, 2)], gain: 1 },
      { axes: [body.dofByName(`foot_${t.side}`, 0), body.dofByName(`foot_${t.side}`, 1), body.dofByName(`foot_${t.side}`, 2)], gain: ankleGain },
    ];
    for (const { axes, gain } of legs) {
      if (axes.some((i) => i < 0)) continue;
      const anchor = body.dofs[axes[0]!]!.anchorWorld;
      const rx = clip.x - anchor[0]!, ry = -anchor[1]!, rz = clip.z - anchor[2]!;
      // 三轴完整支撑前馈：力矩 = r × F + M（与旧 addWorldMoment 支撑环同口径）
      addWorldMoment(w, tau, axes, [
        rz * wfz - ry * fzLat,
        rx * fzLat - rz * fx + yawM,
        ry * fx - rx * wfz,
      ], gain);
    }
  }
  const azrPoly = buildAllowableZmpRegion(st.feet, 0);
  const totalCopX = azrWeight > 1e-6 ? azrCopX / azrWeight : 0;
  const totalCopZ = azrWeight > 1e-6 ? azrCopZ / azrWeight : 0;
  const azrM = azrWeight > 1e-6 ? azrMargin({ x: totalCopX, z: totalCopZ }, azrPoly) : 0;
  const residualSummary = summarizeStage1Residual(
    inp.targets.map((t) => ({ fz: t.fz, copX: t.copX, copZ: t.copZ })),
    perFoot.map((p) => ({ fz: p.fz, copX: p.copClippedX, copZ: p.copClippedZ })),
  );
  return {
    tau, perFoot, feasible, reason,
    residual: residualSummary.residual,
    maxReachableCop: residualSummary.maxReachableCop,
    margins: {
      copEdge: Number.isFinite(copEdge) ? copEdge : 0,
      frictionUseMax, gripOk, contactCount, footTiltMax, slipMax,
      yawFrictionUseMax,
      yawFrictionMarginMin: Number.isFinite(yawFrictionMarginMin) ? yawFrictionMarginMin : 1,
      yawSlip: yawSlipAny,
      azrMargin: azrM,
    },
    yawFrame,
  };
}
