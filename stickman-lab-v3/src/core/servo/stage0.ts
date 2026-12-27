import type { World } from '../world';
import { sampleFootContact } from './footContact';
import type { Stage0ContactMode, Stage0FootState, Stage0GripLevel, Stage0GripState, Stage0State } from './pipelineTypes';
import { estimateFootPose } from './footPose';
import { estimateContactFx } from './contactFxEstimate';
import { computeSupportCapabilitySnapshot } from './supportCapability';
import { computeStage0Momentum } from './momentumSnapshot';

const _footRef = new WeakMap<World, Partial<Record<'l' | 'r', { roll: number; pitch: number }>>>();
const _footTargetActive = new WeakMap<World, Partial<Record<'l' | 'r', boolean>>>();
const _gripArea = new WeakMap<World, Partial<Record<'l' | 'r', { area: number; t: number }>>>();

export function resetFootPoseRefs(w: World): void { _footRef.delete(w); _footTargetActive.delete(w); _gripArea.delete(w); }

export interface Stage0Ctl {
  sensors: { com: Float64Array; comVel: Float64Array };
}

const bodyTilt = (w: World): { roll: number; pitch: number; normal: [number, number, number] } => {
  const bi = w.body.indexByKey.get('torso') ?? w.body.indexByKey.get('spine4');
  const q = bi === undefined ? { x: 0, y: 0, z: 0, w: 1 } : w.body.bodies[bi]!.rotation();
  const up: [number, number, number] = [2 * (q.x * q.y - q.w * q.z), 1 - 2 * (q.x * q.x + q.z * q.z), 2 * (q.w * q.x + q.y * q.z)];
  const nn = Math.hypot(up[0], up[1], up[2]) || 1;
  const n: [number, number, number] = [up[0] / nn, up[1] / nn, up[2] / nn];
  if (n[1] < 0) { n[0] = -n[0]; n[1] = -n[1]; n[2] = -n[2]; }
  return { roll: Math.atan2(n[0], n[1]), pitch: Math.atan2(n[2], n[1]), normal: n };
};

export function buildStage0(w: World, ctl: Stage0Ctl): Stage0State {
  const q = new Float64Array(w.body.dofs.length);
  const qd = new Float64Array(w.body.dofs.length);
  for (let i = 0; i < q.length; i++) { q[i] = w.body.dofs[i]!.angle; qd[i] = w.body.dofs[i]!.vel; }
  const gripModeOn = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_MODE ?? 0) !== 0;
  const contactCenterOn = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CONTACT_CENTER ?? 0) !== 0;
  const footArchitectureOn = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_ARCH ?? 1) !== 0;
  const gripMirrorOn = footArchitectureOn && String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_GRIP_MIRROR ?? '0') !== '0';
  const anchors = (globalThis as { __SQC_FOOT_ANCHOR?: Record<string, { active?: number; err?: number }> }).__SQC_FOOT_ANCHOR;
  const contactFx = estimateContactFx(w, w.sk.massTotal);
  const fzL0 = w.body.footNormalForce('l', w.dt);
  const fzR0 = w.body.footNormalForce('r', w.dt);
  const fzSum0 = Math.max(1, fzL0 + fzR0);
  const foot = (side: 'l' | 'r'): Stage0FootState => {
    const fc = sampleFootContact(w, side);
    const pose = estimateFootPose(w, side);
    let refs = _footRef.get(w);
    if (!refs) { refs = {}; _footRef.set(w, refs); }
    if (!refs[side] && fc.flat) refs[side] = { roll: pose.worldRoll, pitch: pose.worldPitch };
    const ref = refs[side];
    const ai0 = w.body.dofByName(`foot_${side}`, 0);
    const ai2 = w.body.dofByName(`foot_${side}`, 2);
    const ankleNow0 = ai0 >= 0 ? w.body.dofs[ai0]!.angle : 0;
    const ankleNow2 = ai2 >= 0 ? w.body.dofs[ai2]!.angle : 0;
    const footRollError = ref ? pose.worldRoll - ref.roll : 0;
    const footPitchError = ref ? pose.worldPitch - ref.pitch : 0;
    const a = anchors?.[side];
    const anchorError = a?.err ?? 0;
    const copMargin = fc.contact
      ? contactCenterOn
        ? Math.min(
          Math.min(fc.copXFiltered - fc.supportMinX, fc.supportMaxX - fc.copXFiltered),
          Math.min(fc.copZFiltered - fc.supportMinZ, fc.supportMaxZ - fc.copZFiltered),
        )
        : Math.min(fc.copHalfX - Math.abs(fc.copXFiltered - fc.footX), fc.copHalfZ - Math.abs(fc.copZFiltered - fc.footZ))
      : -1;
    const permitReason: string[] = [];
    if (!fc.contact) permitReason.push('no-contact');
    if (fc.state !== 'loaded') permitReason.push(`state:${fc.state}`);
    if (!fc.copValid) permitReason.push('cop-invalid');
    if (!fc.flat) permitReason.push('foot-not-flat');
    if (pose.worldTilt > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_WORLD_TILT ?? 0.30))) permitReason.push('world-tilt');
    const rollGate = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_ROLL_ERR ?? 0.15));
    if (ref && Math.abs(footRollError) > rollGate) permitReason.push('ankle-roll');
    if (ref && Math.abs(footPitchError) > rollGate) permitReason.push('ankle-pitch');
    if (anchorError > 0.02) permitReason.push('anchor-err');
    if (copMargin < 0.005) permitReason.push('cop-margin');
    const gripSpeedOk = fc.contactSlipSpeed <= Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_SLIP_SPEED ?? 0.15));
    // Keep ankle/foot roll safety in the grip admission: contact-patch slip is
    // the only quantity changed to patch velocity, but flatness/ankle-roll/tilt
    // must still be able to reject a rolling/spraining foot.
    const gripReasons: string[] = [...permitReason];
    if (!gripSpeedOk) gripReasons.push('foot-speed');
    const gripOk = gripReasons.length === 0;
    const gripLevel: Stage0GripLevel = !fc.contact || fc.state === 'airborne'
      ? 'lost'
      : gripOk ? 'ok' : 'degraded';
    const gripReason = gripOk ? 'ok' : (gripReasons.join(',') || `state:${fc.state}`);
    const fper = w.perception.feet[side === 'l' ? 0 : 1];
    const contactFxEst = fc.contact ? contactFx * (fc.fzFiltered / fzSum0) : 0;
    const muCwc = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_MU ?? 0.7));
    const useFxGrip = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CONTACT_FX_GRIP ?? 1) !== 0;
    const frictionUseEst = fc.contact ? Math.abs(contactFxEst) / Math.max(1, muCwc * fc.fzFiltered) : 0;
    const frictionUse = useFxGrip ? Math.max(fper?.frictionUse ?? 0, frictionUseEst) : (fper?.frictionUse ?? 0);
    const slip = (useFxGrip && frictionUseEst > 1) || fc.contactSlipSpeed > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_SLIP_SPEED ?? 0.15));
    const fbi = w.body.indexByKey.get(`foot_${side}`);
    const fv = fbi === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[fbi]!.angvel();
    const footAngVel = Math.hypot(fv.x, fv.y, fv.z);
    const cwcReason: string[] = [];
    if (!fc.contact) cwcReason.push('no-contact');
    if (fc.fzFiltered < 0.02 * w.sk.massTotal * 9.81) cwcReason.push('low-fz');
    if (!fc.copInside) cwcReason.push('cop-outside');
    if (frictionUse > 1) cwcReason.push('friction');
    if (slip) cwcReason.push('slip');
    if (footAngVel > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_ANGVEL ?? 10))) cwcReason.push('foot-angvel');
    const cwcOk = cwcReason.length === 0;
    const supportOk = cwcOk && fc.flat;
    // Stage0 公共抓地任务：足底越倾斜/翻倒趋势越大，CoP 允许区收缩越多，
    // 让所有命令层/S Stage1 都直接消费同一份抓地安全区，而不是各自写固定边距。
    const baseMargin = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_COP_MARGIN ?? 0.005));
    const tiltMarginMax = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_COP_TILT_MARGIN ?? 0.020));
    const tiltNow = Math.max(0, Number(fc.footTilt) || 0, Number(pose.worldTilt) || 0);
    const tiltNorm = Math.max(0, Math.min(1, (tiltNow - 0.03) / 0.20));
    const margin = Math.min(0.045, baseMargin + tiltNorm * tiltMarginMax);
    const minX = fc.supportMinX + margin, maxX = fc.supportMaxX - margin;
    const minZ = fc.supportMinZ + margin, maxZ = fc.supportMaxZ - margin;
    const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
    const allowedCoPX = minX <= maxX ? clamp(fc.copXFiltered, minX, maxX) : fc.copXFiltered;
    const allowedCoPZ = minZ <= maxZ ? clamp(fc.copZFiltered, minZ, maxZ) : fc.copZFiltered;
    const ankleReserve = Math.max(0, Math.min(1, fc.copMarginNorm));
    const footTarget: [number, number, number] = [0, 0, 0];
    let targetActive = false;
    if (fc.contact && ref) {
      const enterMargin = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_ENTER_MARGIN ?? 0.02));
      const exitMargin = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_EXIT_MARGIN ?? 0.03));
      const enterTilt = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_ENTER_TILT ?? 0.05));
      const exitTilt = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_EXIT_TILT ?? 0.03));
      let activeMap = _footTargetActive.get(w);
      if (!activeMap) { activeMap = {}; _footTargetActive.set(w, activeMap); }
      const prev = activeMap[side] ?? false;
      const want = !fc.flat || copMargin < enterMargin || pose.worldTilt > enterTilt;
      const keep = !fc.flat || copMargin < exitMargin || pose.worldTilt > exitTilt;
      targetActive = prev ? keep : want;
      activeMap[side] = targetActive;
    }
    if (targetActive && fc.contact && ref) {
      const rollGain = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_ROLL_GAIN ?? 0.3));
      const pitchGain = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_PITCH_GAIN ?? 0.3));
      const cap = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE0_FOOT_TARGET_CAP ?? 0.15));
      footTarget[0] = Math.max(-cap, Math.min(cap, -rollGain * pose.worldRoll));
      footTarget[2] = Math.max(-cap, Math.min(cap, -pitchGain * pose.worldPitch));
    }
    const footTargetWeight = targetActive
      ? Math.max(0, Math.min(1, cwcOk ? Math.min(1, fc.copMarginNorm / 0.03) : 0))
      : 0;
    const edgeLoad = { medial: 0, lateral: 0, toe: 0, heel: 0 };
    for (const c of fc.contactPoints) {
      if (c.lx < 0) edgeLoad.medial += c.fn; else edgeLoad.lateral += c.fn;
      if (c.lz > 0) edgeLoad.toe += c.fn; else edgeLoad.heel += c.fn;
    }
    const contactAreaRatio = Math.max(0, Math.min(1, fc.supportPolygonArea / 0.018));
    const supportAreaRatio = Math.max(0, fc.supportPolygonArea / 0.018);
    const supportCenterX = fc.supportPolygon.length > 0 ? fc.supportPolygon.reduce((a, p) => a + p.x, 0) / fc.supportPolygon.length : fc.footX;
    const supportCenterZ = fc.supportPolygon.length > 0 ? fc.supportPolygon.reduce((a, p) => a + p.z, 0) / fc.supportPolygon.length : fc.footZ;
    const forceConf = Math.max(0, Math.min(1, fc.fzFiltered / (0.1 * w.sk.massTotal * 9.81)));
    const areaConf = Math.max(0, Math.min(1, fc.supportPolygonArea / 0.002));
    const normalConf = Math.max(0, Math.min(1, (fc.soleNormal[1] - 0.5) / 0.5));
    const contactConfidence = forceConf * areaConf * normalConf * (fc.copValid ? 1 : 0.5);
    const mu = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_CWC_MU ?? 0.7));
    const cwc = {
      mu,
      copMinX: fc.supportMinX + margin,
      copMaxX: fc.supportMaxX - margin,
      copMinZ: fc.supportMinZ + margin,
      copMaxZ: fc.supportMaxZ - margin,
      fzMin: 0.02 * w.sk.massTotal * 9.81,
      fzMax: Math.max(0.5 * w.sk.massTotal * 9.81, fc.fzFiltered * 1.5),
      feasible: cwcOk,
      reason: cwcReason.join(',') || 'ok',
    };
    const cwcMarginReason: string[] = [];
    let cwcMargin = 0;
    let frictionMargin = 0;
    if (fc.contact && fc.fzFiltered > 1) {
      const fzN = Math.max(1, fc.fzFiltered);
      const tangent = Math.hypot(fc.contactWrench.fx, fc.contactWrench.fz);
      const frictionM = (mu * fzN - tangent) / Math.max(1, mu * fzN);
      frictionMargin = frictionM;
      const rollM = (Math.abs(fc.copHalfZ) * fzN - Math.abs(fc.contactWrench.mx)) / Math.max(1e-6, Math.abs(fc.copHalfZ) * fzN);
      const pitchM = (Math.abs(fc.copHalfX) * fzN - Math.abs(fc.contactWrench.mz)) / Math.max(1e-6, Math.abs(fc.copHalfX) * fzN);
      const copM = fc.copMarginNorm;
      cwcMargin = Math.max(0, Math.min(1, Math.min(frictionM, rollM, pitchM, copM)));
      if (frictionM < 0.2) cwcMarginReason.push('friction');
      if (rollM < 0.2) cwcMarginReason.push('roll-moment');
      if (pitchM < 0.2) cwcMarginReason.push('pitch-moment');
      if (copM < 0.2) cwcMarginReason.push('cop');
    } else {
      cwcMarginReason.push('no-contact');
    }
    // 公共抓地补充：足底 yaw 扭转摩擦能力（接触斑压力加权半径 × μ × fz）。
    // 与 contactWrench.my（绕足体竖轴）同口径；用于命令层 yaw 预算/Stage1 余量，
    // 先作为只读能力输出，不改变现有 grip 判定阈值。
    let yawMoment = 0;
    let yawFrictionCap = 0;
    let yawFrictionUse = 0;
    let yawFrictionMargin = 0;
    let yawSlip = false;
    if (fc.contact && fc.fzFiltered > 1) {
      yawMoment = Math.abs(Number(fc.contactWrench.my) || 0);
      let sumFn = 0, sumR = 0;
      for (const cp of fc.contactPoints) {
        const fn = Math.max(0, Number(cp.fn) || 0);
        if (fn <= 0) continue;
        const r = Math.hypot(cp.x - fc.footX, cp.z - fc.footZ);
        sumFn += fn;
        sumR += fn * r;
      }
      const rEff = sumFn > 1e-6 ? sumR / sumFn : 0.06;
      yawFrictionCap = Math.max(1e-6, muCwc * fc.fzFiltered * Math.max(0, rEff));
      yawFrictionUse = yawMoment / yawFrictionCap;
      yawFrictionMargin = 1 - yawFrictionUse;
      yawSlip = yawFrictionUse > 1;
    }
    let gripAreas = _gripArea.get(w);
    if (!gripAreas) { gripAreas = {}; _gripArea.set(w, gripAreas); }
    const prevArea = gripAreas[side];
    const supportAreaTrend = prevArea ? (fc.supportPolygonArea - prevArea.area) / Math.max(1e-4, w.clock - prevArea.t) / 0.018 : 0;
    gripAreas[side] = { area: fc.supportPolygonArea, t: w.clock };
    const slipSpeed = fc.contactSlipSpeed;
    const footRotationRate = footAngVel;
    const gripStateReason: string[] = [];
    let gripState: Stage0GripState = 'stable';
    if (!fc.contact) { gripState = 'lost'; gripStateReason.push('no-contact'); }
    else if (slip || frictionUse > 1 || frictionMargin <= 0.02 || slipSpeed > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_SLIP_V ?? 0.12))) { gripState = 'slipping'; gripStateReason.push('slip/friction'); }
    else if (footRotationRate > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_ROCK_V ?? 1.5)) || fc.footTilt > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_ROCK_TILT ?? 0.35)) || supportAreaTrend < -Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_AREA_TREND ?? 0.02))) { gripState = 'rocking'; gripStateReason.push('rocking/area-trend'); }
    else if (supportAreaRatio < Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_PARTIAL_AREA ?? 0.8)) || cwcMargin < Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_PARTIAL_CWC ?? 0.25))) { gripState = 'partial'; gripStateReason.push('partial-support'); }
    const footOrientationAllowed = !gripModeOn || gripState === 'stable' || gripState === 'partial';
    const gripFootWeight = gripState === 'stable'
      ? 1
      : gripState === 'partial'
        ? Math.max(0, Math.min(0.5, Math.min(1, supportAreaRatio / Math.max(1e-6, Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_GRIP_PARTIAL_AREA ?? 0.8)))) * 0.5))
        : 0;
    return {
      side,
      contact: fc.contact,
      state: fc.state,
      sensor: fc,
      footX: fc.footX,
      footY: fc.footY,
      footZ: fc.footZ,
      copX: fc.copXFiltered,
      copZ: fc.copZFiltered,
      copValid: fc.copValid,
      halfX: fc.copHalfX,
      halfZ: fc.copHalfZ,
      fz: fc.fzFiltered,
      load: fc.fzFiltered,
      anchorActive: (a?.active ?? 0) === 1,
      active: fc.contact || (a?.active ?? 0) === 1 || (Number.isFinite(fc.footY) && fc.footY < 0.15),
      anchorError,
      copPermit: permitReason.length === 0,
      copPermitReason: permitReason.join(',') || 'ok',
      gripLevel,
      gripOk,
      gripReason,
      flat: fc.flat && pose.worldTilt <= Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_WORLD_TILT ?? 0.30)) && (!ref || (Math.abs(footRollError) <= rollGate && Math.abs(footPitchError) <= rollGate)),
      footTilt: Math.max(fc.footTilt, pose.worldTilt),
      contactArea: fc.contactArea,
      soleNormalWorld: pose.soleNormal,
      footWorldRoll: pose.worldRoll,
      footWorldPitch: pose.worldPitch,
      groundNormalWorld: [0, 1, 0],
      groundRoll: 0,
      groundPitch: 0,
      footRollTarget: 0,
      footPitchTarget: 0,
      footRollTargetError: 0,
      footPitchTargetError: 0,
      footPoseError: [0, 0, 0],
      footAngularVelocity: [0, 0, 0],
      footOrientationWeight: 0,
      footRelRoll: pose.relRoll,
      footRelPitch: pose.relPitch,
      ankleRefReady: fc.contact,
      ankleRef0: ankleNow0,
      ankleRef2: ankleNow2,
      gripPose: { side, roll: 0, pitch: 0, arch: 0, mfoot: 0, contactMode: 'hold', weight: 0, source: 'hold' },
      footRollError,
      footPitchError,
      footRefReady: !!ref,
      footTarget,
      footOrientationTarget: [footTarget[0], footTarget[2]],
      footTargetWeight,
      supportPolygon: fc.supportPolygon,
      contactPatch: fc.contactPoints,
      contactWrench: fc.contactWrench,
      supportPolygonArea: fc.supportPolygonArea,
      supportAreaRatio,
      supportAreaTrend,
      supportCenterX,
      supportCenterZ,
      contactAreaRatio,
      contactConfidence,
      frictionMargin,
      yawMoment,
      yawFrictionCap,
      yawFrictionUse,
      yawFrictionMargin,
      yawSlip,
      contactFxEst,
      slipSpeed,
      footRotationRate,
      gripState,
      gripStateReason: gripStateReason.join(',') || 'stable',
      footOrientationAllowed,
      gripFootWeight,
      cwcMargin,
      cwcMarginReason: cwcMarginReason.join(',') || 'ok',
      rightingMode: 'hold',
      rightingReason: 'init',
      edgeLoad,
      cwc,
      supportMinX: fc.supportMinX,
      supportMaxX: fc.supportMaxX,
      supportMinZ: fc.supportMinZ,
      supportMaxZ: fc.supportMaxZ,
      frictionUse,
      slip,
      footAngVel,
      cwcOk,
      cwcReason: cwcReason.join(',') || 'ok',
      supportOk,
      allowedCoPX,
      allowedCoPZ,
      copMarginNorm: fc.copMarginNorm,
      ankleReserve,
    };
  };
  const poseL = estimateFootPose(w, 'l');
  const poseR = estimateFootPose(w, 'r');
  const supportNormal: [number, number, number] = [
    poseL.soleNormal[0] + poseR.soleNormal[0],
    poseL.soleNormal[1] + poseR.soleNormal[1],
    poseL.soleNormal[2] + poseR.soleNormal[2],
  ];
  const sn = Math.hypot(supportNormal[0], supportNormal[1], supportNormal[2]) || 1;
  supportNormal[0] /= sn; supportNormal[1] /= sn; supportNormal[2] /= sn;
  if (supportNormal[1] < 0) { supportNormal[0] = -supportNormal[0]; supportNormal[1] = -supportNormal[1]; supportNormal[2] = -supportNormal[2]; }
  const supportRoll = Math.atan2(supportNormal[0], supportNormal[1]);
  const supportPitch = Math.atan2(supportNormal[2], supportNormal[1]);
  const wrap = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
  const feet: [Stage0FootState, Stage0FootState] = [foot('l'), foot('r')];
  const gripRefRoll = feet[1].footWorldRoll;
  const gripRefPitch = feet[1].footWorldPitch;
  // ground normal must come from the contact/terrain, not from the foot sole.
  // Using the foot sole as "ground" makes a tilted foot look level.
  const gn: [number, number, number] = [0, 1, 0];
  for (const f of feet) {
    if (!f.contact) continue;
    const n = f.sensor.soleNormal;
    gn[0] += n[0]; gn[1] += n[1] - 1; gn[2] += n[2];
  }
  const gnn = Math.hypot(gn[0], gn[1], gn[2]) || 1;
  gn[0] /= gnn; gn[1] /= gnn; gn[2] /= gnn;
  if (gn[1] < 0) { gn[0] = -gn[0]; gn[1] = -gn[1]; gn[2] = -gn[2]; }
  const groundRoll = Math.atan2(gn[0], gn[1]);
  const groundPitch = Math.atan2(gn[2], gn[1]);
  const confGate = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_RIGHTING_CONF ?? 0.35));
  const errGate = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_RIGHTING_ERR ?? 0.05));
  const reserveGate = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_RIGHTING_RESERVE ?? 0.15));
  for (const f of feet) {
    f.groundNormalWorld = gn;
    f.groundRoll = groundRoll;
    f.groundPitch = groundPitch;
    const flatGround = Math.abs(groundRoll) <= 0.02 && Math.abs(groundPitch) <= 0.02;
    const edge = f.edgeLoad;
    const edgeSum = edge.medial + edge.lateral + edge.toe + edge.heel;
    let contactMode: Stage0ContactMode = 'hold';
    if (f.contact) {
      contactMode = f.flat ? 'flat' : edgeSum <= 1e-6 ? 'edge'
        : edge.medial > 0 && edge.lateral <= 1e-6 ? 'medial'
          : edge.lateral > 0 && edge.medial <= 1e-6 ? 'lateral'
            : edge.toe > 0 && edge.heel <= 1e-6 ? 'toe'
              : edge.heel > 0 && edge.toe <= 1e-6 ? 'heel' : 'edge';
    }
    const gripRoll = gripMirrorOn ? (f.side === 'l' ? -gripRefRoll : gripRefRoll) : (flatGround ? 0 : groundRoll);
    const gripPitch = gripMirrorOn ? (f.side === 'l' ? -gripRefPitch : gripRefPitch) : (flatGround ? 0 : groundPitch);
    f.gripPose = {
      side: f.side,
      roll: gripRoll,
      pitch: gripPitch,
      arch: 0,
      mfoot: 0,
      contactMode,
      weight: f.contact ? Math.max(0, Math.min(1, f.copMarginNorm / 0.05)) : 0,
      source: f.contact ? (flatGround ? 'feedforward' : 'terrain') : 'hold',
    };
    f.footRollTarget = gripMirrorOn ? gripRoll : groundRoll;
    f.footPitchTarget = gripMirrorOn ? gripPitch : groundPitch;
    f.footRollTargetError = wrap(f.footRollTarget - f.footWorldRoll);
    f.footPitchTargetError = wrap(f.footPitchTarget - f.footWorldPitch);
    f.footPoseError = [f.footRollTargetError, f.footPitchTargetError, 0];
    const fbiW = w.body.indexByKey.get(`foot_${f.side}`);
    const fvW = fbiW === undefined ? { x: 0, y: 0, z: 0 } : w.body.bodies[fbiW]!.angvel();
    f.footAngularVelocity = [fvW.x, fvW.y, fvW.z];
    const cwcFootOk = f.cwcOk
      || (footArchitectureOn && f.contact && f.copMarginNorm > 0.02 && f.gripState !== 'slipping' && f.gripState !== 'lost');
    f.footOrientationWeight = gripModeOn
      ? (f.footOrientationAllowed ? Math.min(f.gripFootWeight, cwcFootOk ? Math.max(0, Math.min(1, f.copMarginNorm / 0.1)) : 0) : 0)
      : (f.contact && cwcFootOk ? Math.max(0, Math.min(1, f.copMarginNorm / 0.1)) : 0);
    const err = Math.max(Math.abs(f.footRollTargetError), Math.abs(f.footPitchTargetError));
    if (!f.contact) {
      f.rightingMode = 'hold';
      f.rightingReason = 'no-contact';
    } else if (gripModeOn && (f.gripState === 'rocking' || f.gripState === 'slipping')) {
      f.rightingMode = 'shank';
      f.rightingReason = `grip:${f.gripState}`;
    } else if (f.contactConfidence < confGate) {
      f.rightingMode = 'hold';
      f.rightingReason = `confidence:${f.contactConfidence.toFixed(2)}`;
    } else if (err > errGate) {
      if ((!gripModeOn || f.footOrientationAllowed) && cwcFootOk && f.cwcMargin >= Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_RIGHTING_CWC ?? 0.2)) && f.ankleReserve >= reserveGate) {
        f.rightingMode = 'foot';
        f.rightingReason = `err:${err.toFixed(3)}`;
      } else {
        f.rightingMode = 'shank';
        f.rightingReason = `err:${err.toFixed(3)},cwc:${f.cwcOk ? 1 : 0},cwcM:${f.cwcMargin.toFixed(2)},reserve:${f.ankleReserve.toFixed(2)}`;
      }
    } else {
      f.rightingMode = 'hold';
      f.rightingReason = 'within-deadband';
    }
  }
  const modeRank: Record<string, number> = { recover: 3, shank: 2, foot: 1, hold: 0 };
  let rightingMode: Stage0State['rightingMode'] = 'hold';
  for (const f of feet) if (modeRank[f.rightingMode]! > modeRank[rightingMode]!) rightingMode = f.rightingMode;
  (globalThis as { __SQC_RIGHTING?: unknown }).__SQC_RIGHTING = { mode: rightingMode, feet: feet.map((f) => ({ side: f.side, mode: f.rightingMode, reason: f.rightingReason, rollErr: f.footRollTargetError, pitchErr: f.footPitchTargetError, conf: f.contactConfidence })) };
  const pelvis = bodyTilt(w);
  const frameRollError = pelvis.roll - supportRoll;
  const framePitchError = pelvis.pitch - supportPitch;
  (globalThis as { __SQC_SUPPORT_FRAME?: unknown }).__SQC_SUPPORT_FRAME = { supportNormal, supportRoll, supportPitch, pelvisRoll: pelvis.roll, pelvisPitch: pelvis.pitch, frameRollError, framePitchError };
  const state: Stage0State = {
    q, qd,
    comX: ctl.sensors.com[0]!, comY: ctl.sensors.com[1]!, comZ: ctl.sensors.com[2]!,
    comVX: ctl.sensors.comVel[0]!, comVY: ctl.sensors.comVel[1]!, comVZ: ctl.sensors.comVel[2]!,
    contactFx,
    feet,
    supportNormal,
    supportRoll,
    supportPitch,
    pelvisRoll: pelvis.roll,
    pelvisPitch: pelvis.pitch,
    frameRollError,
    framePitchError,
    rightingMode,
  };
  // 只读快照：上一拍实际交付力矩用于扭矩余量，避免在命令提交前读本拍空账本。
  const appliedTorque = (name: string, axis: number): number => {
    const dof = w.body.dofByName(name, axis);
    return dof >= 0 ? w.executor.appliedLast(dof) : 0;
  };
  const tauMax = (name: string, axis: number): number => {
    const dof = w.body.dofByName(name, axis);
    return dof >= 0 ? w.body.dofs[dof]!.tauMax : 1;
  };
  state.capability = computeSupportCapabilitySnapshot(state, { t: w.clock, appliedTorque, tauMax });
  state.momentum = computeStage0Momentum(w, state);
  return state;
}
