import type { World } from '../world';
import { getStage0IfCurrent } from '../servo/stage0Frame';
import { baseAngFor } from '../servo/baseTable';
import { qConj, qMul, qOf, qRotateVec, qToRotVec, type Quat } from '../quat';

interface HomeBody {
  p: [number, number, number];
  q: Quat;
  yaw: number;
  pitch: number;
  roll: number;
}

interface ArmHomeTarget {
  dof: number;
  name: string;
  axis: number;
  angle: number;
}

interface StandHomePose {
  feet: { l: HomeBody; r: HomeBody };
  pelvis: HomeBody;
  chest: HomeBody;
  head: HomeBody | null;
  com: [number, number, number];
  arms: ArmHomeTarget[];
  frameYaw: number;
}

interface RightingErrors {
  danger: number;
  pelvisAng: number;
  chestAng: number;
  headAng: number;
  twist: number;
  comErr: number;
  comX: number;
  comZ: number;
  centerX: number;
  centerZ: number;
  centerErr: number;
  loadAsym: number;
  symErr: number;
  armErr: number;
  armSymErr: number;
  velMax: number;
}

interface RightingState {
  active: boolean;
  force: boolean;
  hold: boolean;
  align: boolean;
  blend: number;
  settleT: number;
  filt: number[];
  errors: RightingErrors;
}

const homeByWorld = new WeakMap<World, StandHomePose>();
const stateByWorld = new WeakMap<World, RightingState>();

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const wrap = (v: number): number => {
  let a = v;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};
const smooth = (u: number): number => {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
};
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const yawOf = (q: Quat): number => {
  const v = new Float64Array(3);
  qRotateVec(q, 1, 0, 0, v);
  return Math.atan2(-v[2]!, v[0]!);
};
const tiltOf = (q: Quat): { pitch: number; roll: number } => {
  const v = new Float64Array(3);
  qRotateVec(q, 0, 1, 0, v);
  return { pitch: Math.atan2(v[0]!, v[1]!), roll: Math.atan2(v[2]!, v[1]!) };
};
const bodyHome = (w: World, key: string): HomeBody | null => {
  const bi = w.body.indexByKey.get(key);
  if (bi === undefined) return null;
  const rb = w.body.bodies[bi]!;
  const t = rb.translation();
  const q = rb.rotation();
  const qq: Quat = { x: q.x, y: q.y, z: q.z, w: q.w };
  const tilt = tiltOf(qq);
  return { p: [t.x, t.y, t.z], q: qq, yaw: yawOf(qq), pitch: tilt.pitch, roll: tilt.roll };
};
const rotVecTo = (now: Quat, home: Quat): [number, number, number] => {
  const e = new Float64Array(3);
  qToRotVec(qMul(home, qConj(now)), e);
  return [e[0]!, e[1]!, e[2]!];
};

export function captureStandHome(w: World): void {
  const pelvis = bodyHome(w, 'torso');
  const chest = bodyHome(w, 'spine4') ?? bodyHome(w, 'spine3') ?? pelvis;
  const head = bodyHome(w, 'head');
  const feet = { l: bodyHome(w, 'foot_l'), r: bodyHome(w, 'foot_r') };
  if (!pelvis || !chest || !feet.l || !feet.r) return;
  const com = new Float64Array(3);
  w.body.com(com);
  const arms: ArmHomeTarget[] = [];
  for (const pair of [['shoulder_l', 'shoulder_r'], ['elbow_l', 'elbow_r']] as const) {
    for (const ax of [0, 1, 2]) {
      const iL = w.body.dofByName(pair[0], ax);
      const iR = w.body.dofByName(pair[1], ax);
      if (iL < 0 || iR < 0) continue;
      const dL = w.body.dofs[iL]!;
      const dR = w.body.dofs[iR]!;
      const sgn = ax === 2 ? 1 : -1;
      const avg = 0.5 * (dL.angle + sgn * dR.angle);
      arms.push({ dof: iL, name: dL.name, axis: ax, angle: avg });
      arms.push({ dof: iR, name: dR.name, axis: ax, angle: sgn * avg });
    }
  }
  homeByWorld.set(w, {
    feet: { l: feet.l, r: feet.r },
    pelvis, chest, head,
    com: [com[0]!, com[1]!, com[2]!],
    arms,
    frameYaw: pelvis.yaw,
  });
}

/** 移动标准站姿的参考系，保留原有站姿和手臂基准。不能把腾空的蹲姿捕获成站姿。 */
export function relocateStandHome(w: World, x: number, z: number, yaw: number): void {
  const home = homeByWorld.get(w);
  if (!home) return;
  const delta = yaw - home.frameYaw;
  const sn = Math.sin(delta), cs = Math.cos(delta);
  const rot = { x: 0, y: Math.sin(delta / 2), z: 0, w: Math.cos(delta / 2) };
  for (const part of [home.pelvis, home.chest, home.head, home.feet.l, home.feet.r]) {
    if (!part) continue;
    const dx = part.p[0] - home.com[0], dz = part.p[2] - home.com[2];
    part.p[0] = x + cs * dx + sn * dz;
    part.p[2] = z - sn * dx + cs * dz;
    part.q = qMul(rot, part.q);
    part.yaw = yawOf(part.q);
    Object.assign(part, tiltOf(part.q));
  }
  home.com[0] = x;
  home.com[2] = z;
  home.frameYaw = yaw;
  resetStandRighting(w);
}

export function getStandArmHomeTargets(w: World): ArmHomeTarget[] | null {
  return homeByWorld.get(w)?.arms ?? null;
}

/** 世界初始标准站姿的双脚水平位置（只读；用于蹲下前脚距归一）。 */
export function getStandHomeFeet(w: World): { l: { x: number; z: number }; r: { x: number; z: number } } | null {
  const home = homeByWorld.get(w);
  if (!home) return null;
  return {
    l: { x: home.feet.l.p[0], z: home.feet.l.p[2] },
    r: { x: home.feet.r.p[0], z: home.feet.r.p[2] },
  };
}

/** 世界初始标准站姿的脚朝向（yaw，rad）；用于行走/预对齐逐步把脚朝向拉回标准。 */
export function getStandHomeFootYaw(w: World): { l: number; r: number } | null {
  const home = homeByWorld.get(w);
  if (!home) return null;
  return { l: home.feet.l.yaw, r: home.feet.r.yaw };
}

/** 标准站姿中左右脚相对骨盆前向的朝向偏置（rad）；用于局部标准态脚朝向归一。 */
export function getStandHomeFootYawOffset(w: World): { l: number; r: number } | null {
  const home = homeByWorld.get(w);
  if (!home) return null;
  const wrap = (v: number): number => Math.atan2(Math.sin(v), Math.cos(v));
  return { l: wrap(home.feet.l.yaw - home.frameYaw), r: wrap(home.feet.r.yaw - home.frameYaw) };
}

export function resetStandRighting(w: World): void {
  stateByWorld.set(w, {
    active: false,
    force: false,
    hold: false,
    align: false,
    blend: 0,
    settleT: 0,
    filt: new Array<number>(7).fill(0),
    errors: {
      danger: 0, pelvisAng: 0, chestAng: 0, headAng: 0, twist: 0, comErr: 0, comX: 0, comZ: 0,
      centerX: 0, centerZ: 0, centerErr: 0, loadAsym: 0, symErr: 0, armErr: 0, armSymErr: 0, velMax: 0,
    },
  });
}

export function requestStandRighting(w: World, hold = false, align = false): void {
  let st = stateByWorld.get(w);
  if (!st) {
    resetStandRighting(w);
    st = stateByWorld.get(w)!;
  }
  st.align = align;
  st.force = true;
  st.hold = hold;
  st.active = true;
  st.settleT = 0;
}

export function isStandRightingSettled(w: World): boolean {
  const st = stateByWorld.get(w);
  if (!st) return true;
  return !st.force && !st.active && st.blend <= 0.02;
}

export function isStandRightingActive(w: World): boolean {
  const st = stateByWorld.get(w);
  return !!st && (st.force || st.active);
}

const homeTarget = (name: string, axis: number): number => {
  const b = baseAngFor('stand', name, axis);
  return b !== undefined && Number.isFinite(b) ? b : 0;
};

const spineJoints: Array<[string, number]> = [
  ['spine1', 0], ['spine1', 1], ['spine1', 2],
  ['spine2', 0], ['spine2', 1], ['spine2', 2],
  ['spine3', 0], ['spine3', 1], ['spine3', 2],
];
const neckJoints: Array<[string, number]> = [
  ['neck', 0], ['neck', 1], ['neck', 2],
];
const hipJoints: Array<[string, number]> = [
  ['hip_l', 0], ['hip_l', 1], ['hip_l', 2],
  ['hip_r', 0], ['hip_r', 1], ['hip_r', 2],
];

function currentErrors(w: World, home: StandHomePose): RightingErrors {
  const pelvis = bodyHome(w, 'torso');
  const chest = bodyHome(w, 'spine4') ?? bodyHome(w, 'spine3');
  const head = bodyHome(w, 'head');
  const fl = bodyHome(w, 'foot_l');
  const fr = bodyHome(w, 'foot_r');
  let pelvisAng = 0, chestAng = 0, headAng = 0, twist = 0;
  if (pelvis) {
    const e = rotVecTo(pelvis.q, home.pelvis.q);
    pelvisAng = Math.hypot(e[0], e[2]);
  }
  if (chest) {
    const e = rotVecTo(chest.q, home.chest.q);
    chestAng = Math.hypot(e[0], e[2]);
  }
  if (head && home.head) {
    const e = rotVecTo(head.q, home.head.q);
    headAng = Math.hypot(e[0], e[2]);
  }
  if (pelvis && chest) {
    const nowTwist = wrap(chest.yaw - pelvis.yaw);
    const homeTwist = wrap(home.chest.yaw - home.pelvis.yaw);
    twist = wrap(nowTwist - homeTwist);
  }
  let comErr = 0, comX = 0, comZ = 0, centerX = 0, centerZ = 0, centerErr = 0;
  if (fl && fr) {
    const c = new Float64Array(3);
    w.body.com(c);
    const curMidX = 0.5 * (fl.p[0] + fr.p[0]);
    const curMidZ = 0.5 * (fl.p[2] + fr.p[2]);
    const homeMidX = 0.5 * (home.feet.l.p[0] + home.feet.r.p[0]);
    const homeMidZ = 0.5 * (home.feet.l.p[2] + home.feet.r.p[2]);
    const homeRelX = home.com[0] - homeMidX;
    const homeRelZ = home.com[2] - homeMidZ;
    const curRelX = c[0]! - curMidX;
    const curRelZ = c[2]! - curMidZ;
    comX = curRelX - homeRelX;
    comZ = curRelZ - homeRelZ;
    comErr = Math.hypot(comX, comZ);
    centerX = curRelX;
    centerZ = curRelZ;
    centerErr = Math.hypot(centerX, centerZ);
  }
  const st0g = getStage0IfCurrent(w);
  const fzL = st0g.feet[0]!.sensor.fz;
  const fzR = st0g.feet[1]!.sensor.fz;
  const loadAsym = (fzL - fzR) / Math.max(1e-6, Math.abs(fzL) + Math.abs(fzR));
  let symErr = 0;
  for (const [lName, rName] of [['hip_l', 'hip_r'], ['knee_l', 'knee_r'], ['foot_l', 'foot_r']] as const) {
    for (const ax of [0, 1, 2]) {
      // Ankle roll/twist (foot 0/1) are contact torque variables, not posture; exclude them.
      if (lName === 'foot_l' && ax !== 2) continue;
      const iL = w.body.dofByName(lName, ax);
      const iR = w.body.dofByName(rName, ax);
      if (iL < 0 || iR < 0) continue;
      const sgn = ax === 2 ? 1 : -1;
      symErr = Math.max(symErr, Math.abs(w.body.dofs[iL]!.angle - sgn * w.body.dofs[iR]!.angle));
    }
  }
  for (const nm of ['spine1', 'spine2', 'spine3', 'neck']) {
    for (const ax of [0, 1]) {
      const i = w.body.dofByName(nm, ax);
      if (i >= 0) symErr = Math.max(symErr, Math.abs(w.body.dofs[i]!.angle));
    }
  }
  let armErr = 0;
  for (const a of home.arms) {
    const d = w.body.dofs[a.dof];
    if (d) armErr = Math.max(armErr, Math.abs(d.angle - a.angle));
  }
  let armSymErr = 0;
  for (const [lName, rName] of [['shoulder_l', 'shoulder_r'], ['elbow_l', 'elbow_r']] as const) {
    for (const ax of [0, 1, 2]) {
      const iL = w.body.dofByName(lName, ax);
      const iR = w.body.dofByName(rName, ax);
      if (iL < 0 || iR < 0) continue;
      const sgn = ax === 2 ? 1 : -1;
      armSymErr = Math.max(armSymErr, Math.abs(w.body.dofs[iL]!.angle - sgn * w.body.dofs[iR]!.angle));
    }
  }
  let velMax = 0;
  for (const d of w.body.dofs) {
    if (/^(hip|knee|foot|ankle)_/.test(d.name)) velMax = Math.max(velMax, Math.abs(d.vel));
  }
  const danger = Math.max(pelvisAng, chestAng, headAng, Math.abs(twist));
  return {
    danger, pelvisAng, chestAng, headAng, twist, comErr, comX, comZ,
    centerX, centerZ, centerErr, loadAsym, symErr, armErr, armSymErr, velMax,
  };
}

function angularDelta(
  w: World,
  joints: Array<[string, number]>,
  sign: number,
  target: [number, number, number],
  gain: number,
): Map<number, number> {
  const out = new Map<number, number>();
  const cols: number[][] = [];
  const idx: number[] = [];
  const m = joints.length;
  const a00 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  void a00;
  const A: number[][] = Array.from({ length: 3 }, () => [0, 0, 0]);
  for (const [nm, ax] of joints) {
    const i = w.body.dofByName(nm, ax);
    idx.push(i);
    if (i < 0) { cols.push([0, 0, 0]); continue; }
    const d = w.body.dofs[i]!;
    const c = [sign * d.axisWorld[0]!, sign * d.axisWorld[1]!, sign * d.axisWorld[2]!];
    cols.push(c);
    for (let r = 0; r < 3; r++) for (let k = 0; k < 3; k++) A[r]![k]! += c[r]! * c[k]!;
  }
  for (let r = 0; r < 3; r++) A[r]![r] = A[r]![r]! + 0.05;
  const t = [target[0] * gain, target[1] * gain, target[2] * gain];
  const y = solve3(A, t);
  for (let j = 0; j < m; j++) {
    const di = idx[j]!;
    if (di < 0) continue;
    const c = cols[j]!;
    out.set(di, c[0]! * y[0]! + c[1]! * y[1]! + c[2]! * y[2]!);
  }
  return out;
}

function solve3(A: number[][], b: number[]): number[] {
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < 3; i++) {
    let piv = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[piv]![i]!)) piv = r;
    if (piv !== i) { const t = m[i]!; m[i] = m[piv]!; m[piv] = t; }
    const d = m[i]![i]!;
    if (Math.abs(d) < 1e-9) continue;
    for (let r = i + 1; r < 3; r++) {
      const f = m[r]![i]! / d;
      for (let c = i; c < 4; c++) m[r]![c] = m[r]![c]! - f * m[i]![c]!;
    }
  }
  const x = [0, 0, 0];
  for (let i = 2; i >= 0; i--) {
    const d = m[i]![i]!;
    if (Math.abs(d) < 1e-9) { x[i] = 0; continue; }
    let s = m[i]![3]!;
    for (let c = i + 1; c < 3; c++) s -= m[i]![c]! * x[c]!;
    x[i] = s / d;
  }
  return x;
}

export function getStandRightingAnkle(w: World): { rec: number; ex: number; ez: number; align: boolean } | null {
  const st = stateByWorld.get(w);
  if (!st) return null;
  const rec = smooth(st.blend);
  if (rec <= 0.02) return null;
  return {
    rec,
    ex: st.align ? st.errors.centerX : st.errors.comX,
    ez: st.align ? st.errors.centerZ : st.errors.comZ,
    align: st.align,
  };
}

export function applyStandRighting(
  w: World,
  qRef: Float64Array,
  _kp: Float64Array,
  _kd: Float64Array,
  elapsed: number,
  dt: number,
  upperOnly: boolean,
  ready: boolean,
  opts?: { skipHip?: boolean; skipSym?: boolean },
): void {
  const home = homeByWorld.get(w);
  if (!home) return;
  let state = stateByWorld.get(w);
  if (!state) {
    resetStandRighting(w);
    state = stateByWorld.get(w)!;
  }
  if (elapsed <= dt * 1.5) {
    state.active = false;
    state.blend = 0;
    state.settleT = 0;
  }
  const err = currentErrors(w, home);
  state.errors = err;
  const enterAngle = Math.max(0.04, num('SQC_STAND_RIGHT_ANGLE_ENTER', 0.14));
  const exitAngle = Math.max(0.015, num('SQC_STAND_RIGHT_ANGLE_EXIT', 0.045));
  const alignTol = Math.max(0.01, num('SQC_STAND_RIGHT_ALIGN_TOL', 0.05));
  const alignCenterTol = Math.max(0.003, num('SQC_STAND_RIGHT_ALIGN_CENTER_TOL', 0.015));
  const alignLoadTol = Math.max(0.01, num('SQC_STAND_RIGHT_ALIGN_LOAD_TOL', 0.08));
  const alignSymTol = Math.max(0.04, num('SQC_STAND_RIGHT_ALIGN_SYM_TOL', 0.10));
  const alignArmTol = Math.max(0.10, num('SQC_STAND_RIGHT_ALIGN_ARM_TOL', 0.35));
  const alignArmSymTol = Math.max(0.04, num('SQC_STAND_RIGHT_ALIGN_ARM_SYM_TOL', 0.12));
  const alignVelTol = Math.max(0.2, num('SQC_STAND_RIGHT_ALIGN_VEL_TOL', 1.0));
  const alignHoldT = Math.max(0, num('SQC_STAND_RIGHT_ALIGN_HOLD_T', 0.10));
  const holdT = Math.max(0, num('SQC_STAND_RIGHT_HOLD', 0.25));
  const forceEnv = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).SQC_STAND_RIGHT_FORCE ?? '0') === '1';
  const canApply = !upperOnly && ready;
  // Pre-squat alignment is judged only on local, self-referential symmetry:
  // L/R joint mirror error, arm symmetry/home return and local joint speeds.
  // World COM / orientation / foot force metrics stay diagnostic only.
  const alignSettled = err.symErr <= alignSymTol
    && err.armErr <= alignArmTol
    && err.armSymErr <= alignArmSymTol
    && err.velMax <= alignVelTol;
  if (state.force && !state.hold && state.align) {
    state.active = true;
    state.settleT = alignSettled ? state.settleT + dt : 0;
    if (alignSettled && state.settleT >= alignHoldT && !forceEnv) {
      state.force = false;
      state.active = false;
      state.blend = 0;
      state.settleT = 0;
    }
  } else if (state.force || forceEnv) {
    state.active = true;
  } else if (canApply && !state.active && err.danger > enterAngle) {
    state.active = true;
    state.settleT = 0;
  }
  if (state.active && canApply && !(state.align && state.force)) {
    const settled = state.align ? alignSettled : (err.danger <= exitAngle);
    state.settleT = settled ? state.settleT + dt : 0;
    if (settled && state.settleT >= holdT && !state.hold && !forceEnv) {
      state.active = false;
      state.force = false;
    }
  }
  const blendT = Math.max(0.05, num('SQC_STAND_RIGHT_BLEND_T', 0.35));
  if (state.active) state.blend = Math.min(1, state.blend + dt / blendT);
  else state.blend = Math.max(0, state.blend - dt / blendT);
  const rec = smooth(state.blend);
  const applyRec = canApply ? rec : 0;

  let hipMax = 0, spineMax = 0, neckMax = 0;
  if (applyRec > 0) {
    const alignScale = state.align ? Math.max(1, num('SQC_STAND_RIGHT_ALIGN_GAIN', 1.35)) : 1;
    const chest = bodyHome(w, 'spine4') ?? bodyHome(w, 'spine3');
    const pelvis = bodyHome(w, 'torso');
    const head = bodyHome(w, 'head');
    const tau = Math.max(0.01, num('SQC_STAND_RIGHT_FILTER_TAU', 0.15));
    const alpha = 1 - Math.exp(-Math.max(1e-5, dt) / tau);
    const rawP = pelvis ? rotVecTo(pelvis.q, home.pelvis.q) : [0, 0, 0];
    const rawC = chest ? rotVecTo(chest.q, home.chest.q) : [0, 0, 0];
    const rawH = head && home.head ? rotVecTo(head.q, home.head.q) : [0, 0, 0];
    const raw = [rawP[0]!, rawP[2]!, rawC[0]!, rawC[1]!, rawC[2]!, rawH[0]!, rawH[2]!];
    for (let k = 0; k < state.filt.length; k++) {
      state.filt[k] = state.filt[k]! + alpha * (raw[k]! - state.filt[k]!);
    }
    if (chest) {
      const cTarget: [number, number, number] = [state.filt[2]!, clamp(-err.twist, -0.45, 0.45), state.filt[4]!];
      const dSpine = angularDelta(w, spineJoints, 1, cTarget, Math.max(0.1, num('SQC_STAND_RIGHT_SPINE_K', 0.85)) * alignScale);
      for (const [i, dq] of dSpine) {
        const v = clamp(dq * applyRec, -0.22, 0.22);
        const d = w.body.dofs[i]!;
        const base = baseAngFor('stand', d.name, d.axis);
        const target = (base !== undefined && Number.isFinite(base) ? base : 0) + v;
        qRef[i] = clamp(target, d.min * 0.95, d.max * 0.95);
        spineMax = Math.max(spineMax, Math.abs(v));
      }
    }
    if (head && home.head) {
      const hTarget: [number, number, number] = [state.filt[5]!, 0, state.filt[6]!];
      const dNeck = angularDelta(w, neckJoints, 1, hTarget, Math.max(0.1, num('SQC_STAND_RIGHT_NECK_K', 0.5)) * alignScale);
      for (const [i, dq] of dNeck) {
        const v = clamp(dq * applyRec, -0.18, 0.18);
        const d = w.body.dofs[i]!;
        const base = baseAngFor('stand', d.name, d.axis);
        const target = (base !== undefined && Number.isFinite(base) ? base : 0) + v;
        qRef[i] = clamp(target, d.min * 0.95, d.max * 0.95);
        neckMax = Math.max(neckMax, Math.abs(v));
      }
    }
    if (pelvis && !opts?.skipHip) {
      const pTarget: [number, number, number] = [state.filt[0]!, 0, state.filt[1]!];
      const eAng = angularDelta(w, hipJoints, 1, pTarget, Math.max(0.05, num('SQC_STAND_RIGHT_HIP_ORIENT_K', 0.55)) * alignScale);
      const hipDq = new Array<number>(hipJoints.length).fill(0);
      const hIdx: number[] = [];
      for (let j = 0; j < hipJoints.length; j++) {
        const [nm, ax] = hipJoints[j]!;
        const i = w.body.dofByName(nm, ax);
        hIdx.push(i);
        if (i >= 0) hipDq[j] = eAng.get(i) ?? 0;
      }
      for (let j = 0; j < hipJoints.length; j++) {
        const i = hIdx[j]!;
        if (i < 0) continue;
        const d = w.body.dofs[i]!;
        const v = clamp(hipDq[j]! * applyRec, -0.26, 0.26);
        qRef[i] = clamp(qRef[i]! + v, d.min * 0.95, d.max * 0.95);
        hipMax = Math.max(hipMax, Math.abs(v));
      }
    }
    if (!opts?.skipSym && (state.align || state.active)) {
      const symGain = Math.max(0, Math.min(1, num('SQC_STAND_RIGHT_SYM_GAIN', 1)));
      for (const [ln, rn] of [['hip_l', 'hip_r'], ['knee_l', 'knee_r'], ['foot_l', 'foot_r']] as const) {
        for (const ax of [0, 1, 2]) {
          const iL = w.body.dofByName(ln, ax);
          const iR = w.body.dofByName(rn, ax);
          if (iL < 0 || iR < 0) continue;
          const sgn = ax === 2 ? 1 : -1;
          const diff = w.body.dofs[iL]!.angle - sgn * w.body.dofs[iR]!.angle;
          const dL = w.body.dofs[iL]!;
          const dR = w.body.dofs[iR]!;
          qRef[iL] = clamp(qRef[iL]! - 0.5 * diff * applyRec * symGain, dL.min * 0.95, dL.max * 0.95);
          qRef[iR] = clamp(qRef[iR]! + 0.5 * sgn * diff * applyRec * symGain, dR.min * 0.95, dR.max * 0.95);
        }
      }
    }
  }

  (globalThis as { __SQC_STAND_RIGHTING?: unknown }).__SQC_STAND_RIGHTING = {
    t: +w.clock.toFixed(3),
    active: state.active ? 1 : 0,
    force: state.force ? 1 : 0,
    hold: state.hold ? 1 : 0,
    align: state.align ? 1 : 0,
    blend: +state.blend.toFixed(3),
    rec: +rec.toFixed(3),
    danger: +err.danger.toFixed(3),
    err: {
      pelvisAng: +err.pelvisAng.toFixed(3),
      chestAng: +err.chestAng.toFixed(3),
      headAng: +err.headAng.toFixed(3),
      twist: +err.twist.toFixed(3),
      comErr: +err.comErr.toFixed(4),
      centerX: +err.centerX.toFixed(4),
      centerZ: +err.centerZ.toFixed(4),
      centerErr: +err.centerErr.toFixed(4),
      loadAsym: +err.loadAsym.toFixed(3),
      symErr: +err.symErr.toFixed(4),
      armErr: +err.armErr.toFixed(4),
      armSymErr: +err.armSymErr.toFixed(4),
      velMax: +err.velMax.toFixed(3),
    },
    corr: {
      hip: +hipMax.toFixed(3),
      spine: +spineMax.toFixed(3),
      neck: +neckMax.toFixed(3),
    },
  };
}
