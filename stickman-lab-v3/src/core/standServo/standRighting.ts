import type { World } from '../world';
import { baseAngFor } from '../servo/baseTable';
import { qRotateVec, type Quat } from '../quat';

interface HomeBody {
  p: [number, number, number];
  yaw: number;
  pitch: number;
  roll: number;
}

interface StandHomePose {
  feet: { l: HomeBody; r: HomeBody };
  pelvis: HomeBody;
  chest: HomeBody;
}

interface RightingErrors {
  posture: number;
  pelvisYaw: number;
  chestYaw: number;
  pelvisTilt: number;
  chestTilt: number;
  footYaw: [number, number];
  center: number;
}

interface RightingState {
  active: boolean;
  force: boolean;
  hold: boolean;
  blend: number;
  settleT: number;
  corr: number[];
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
const maxAbs = (vals: number[]): number => {
  let m = 0;
  for (const v of vals) m = Math.max(m, Math.abs(v));
  return m;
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
  return { p: [t.x, t.y, t.z], yaw: yawOf(qq), pitch: tilt.pitch, roll: tilt.roll };
};

export function captureStandHome(w: World): void {
  const pelvis = bodyHome(w, 'torso');
  const chest = bodyHome(w, 'spine4') ?? bodyHome(w, 'spine3') ?? pelvis;
  const feet = { l: bodyHome(w, 'foot_l'), r: bodyHome(w, 'foot_r') };
  if (!pelvis || !chest || !feet.l || !feet.r) return;
  homeByWorld.set(w, { feet: { l: feet.l, r: feet.r }, pelvis, chest });
}

export function resetStandRighting(w: World): void {
  stateByWorld.set(w, {
    active: false,
    force: false,
    hold: false,
    blend: 0,
    settleT: 0,
    corr: [0, 0, 0, 0, 0, 0],
    errors: { posture: 0, pelvisYaw: 0, chestYaw: 0, pelvisTilt: 0, chestTilt: 0, footYaw: [0, 0], center: 0 },
  });
}

export function requestStandRighting(w: World, hold = false): void {
  let st = stateByWorld.get(w);
  if (!st) {
    resetStandRighting(w);
    st = stateByWorld.get(w)!;
  }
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

const ownedDofs: Array<[string, number]> = [
  ['hip_l', 0], ['hip_l', 1], ['hip_l', 2],
  ['hip_r', 0], ['hip_r', 1], ['hip_r', 2],
  ['knee_l', 2], ['knee_r', 2],
  ['spine1', 0], ['spine1', 1], ['spine1', 2],
  ['spine2', 0], ['spine2', 1], ['spine2', 2],
  ['spine3', 0], ['spine3', 1], ['spine3', 2],
  ['neck', 0], ['neck', 1], ['neck', 2],
];

function currentErrors(w: World, home: StandHomePose): RightingErrors {
  const pelvis = bodyHome(w, 'torso');
  const chest = bodyHome(w, 'spine4') ?? bodyHome(w, 'spine3');
  const fl = bodyHome(w, 'foot_l');
  const fr = bodyHome(w, 'foot_r');
  let posture = 0;
  for (const [name, axis] of ownedDofs) {
    const i = w.body.dofByName(name, axis);
    if (i < 0) continue;
    const d = w.body.dofs[i]!;
    posture = Math.max(posture, Math.abs(wrap(d.angle - homeTarget(name, axis))));
  }
  const pelvisYaw = pelvis ? wrap(pelvis.yaw - home.pelvis.yaw) : 0;
  const chestYaw = chest ? wrap(chest.yaw - home.chest.yaw) : 0;
  const pelvisTilt = pelvis ? Math.hypot(wrap(pelvis.pitch - home.pelvis.pitch), wrap(pelvis.roll - home.pelvis.roll)) : 0;
  const chestTilt = chest ? Math.hypot(wrap(chest.pitch - home.chest.pitch), wrap(chest.roll - home.chest.roll)) : 0;
  const fy: [number, number] = [
    fl ? wrap(fl.yaw - home.feet.l.yaw) : 0,
    fr ? wrap(fr.yaw - home.feet.r.yaw) : 0,
  ];
  const center = pelvis ? Math.hypot(pelvis.p[0] - home.pelvis.p[0], pelvis.p[2] - home.pelvis.p[2]) : 0;
  return { posture, pelvisYaw, chestYaw, pelvisTilt, chestTilt, footYaw: fy, center };
}

export function applyStandRighting(
  w: World,
  qRef: Float64Array,
  kp: Float64Array,
  kd: Float64Array,
  elapsed: number,
  dt: number,
  upperOnly: boolean,
  ready: boolean,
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
  const exitAngle = Math.max(0.015, num('SQC_STAND_RIGHT_ANGLE_EXIT', 0.04));
  const holdT = Math.max(0, num('SQC_STAND_RIGHT_HOLD', 0.35));
  const danger = Math.max(err.posture, err.center);
  const forceEnv = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).SQC_STAND_RIGHT_FORCE ?? '0') === '1';
  const canApply = !upperOnly && ready;
  if (state.force || forceEnv) {
    state.active = true;
  } else if (canApply && !state.active && danger > enterAngle) {
    state.active = true;
    state.settleT = 0;
  }
  if (state.active && canApply) {
    const settled = danger <= exitAngle;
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

  if (!state.active && state.blend <= 0.02) state.corr.fill(0);
  if (applyRec > 0) {
    const dtSafe = Math.max(1e-5, dt);
    {
      const torso = bodyHome(w, 'torso');
      if (torso) {
        const ex = home.pelvis.p[0] - torso.p[0];
        const ez = home.pelvis.p[2] - torso.p[2];
        const cerr = Math.hypot(ex, ez);
        const posOn = String(((globalThis as { process?: { env?: Record<string, string> } }).process?.env ?? {}).SQC_STAND_RIGHT_POS_ON ?? '0') !== '0';
        if (posOn && cerr > 0.008) {
          const legJ: Array<[string, number]> = [
            ['hip_l', 0], ['hip_l', 2], ['knee_l', 2],
            ['hip_r', 0], ['hip_r', 2], ['knee_r', 2],
          ];
          const cols: Array<[number, number]> = [];
          for (const [nm, ax] of legJ) {
            const i = w.body.dofByName(nm, ax);
            if (i < 0) { cols.push([0, 0]); continue; }
            const d = w.body.dofs[i]!;
            const rx = torso.p[0] - d.anchorWorld[0]!;
            const ry = torso.p[1] - d.anchorWorld[1]!;
            const rz = torso.p[2] - d.anchorWorld[2]!;
            const axW = d.axisWorld[0]!, ayW = d.axisWorld[1]!, azW = d.axisWorld[2]!;
            cols.push([-(ayW * rz - azW * ry), -(axW * ry - ayW * rx)]);
          }
          const m = 6;
          const a: number[][] = [];
          for (let i = 0; i < m; i++) {
            const row: number[] = [];
            for (let j = 0; j < m; j++) row.push(cols[i]![0] * cols[j]![0] + cols[i]![1] * cols[j]![1]);
            row[i] = row[i]! + 0.05;
            a.push(row);
          }
          const b: number[] = new Array<number>(m).fill(0);
          for (let i = 0; i < m; i++) b[i] = cols[i]![0] * ex + cols[i]![1] * ez;
          for (let i = 0; i < m; i++) {
            for (let j = 0; j < i; j++) {
              const f = a[i]![j]! / a[j]![j]!;
              for (let k2 = j; k2 < m; k2++) a[i]![k2] = a[i]![k2]! - f * a[j]![k2]!;
              b[i] = b[i]! - f * b[j]!;
            }
          }
          const dq = new Array<number>(m).fill(0);
          for (let i = m - 1; i >= 0; i--) {
            let s = b[i]!;
            for (let j = i + 1; j < m; j++) s -= a[i]![j]! * dq[j]!;
            dq[i] = a[i]![i]! > 1e-9 ? s / a[i]![i]! : 0;
          }
          const ki = Math.max(0.05, num('SQC_STAND_RIGHT_POS_KI', 2.2));
          const maxRate = Math.max(0.05, num('SQC_STAND_RIGHT_POS_RATE', 0.55));
          const cap = Math.max(0.05, num('SQC_STAND_RIGHT_POS_CAP', 0.40));
          for (let i = 0; i < m; i++) {
            const v = Number.isFinite(dq[i]) ? dq[i]! : 0;
            state.corr[i] = clamp((state.corr[i] ?? 0) + clamp(ki * v, -maxRate, maxRate) * dt, -cap, cap);
          }
        }
      }
    }
    const jointGain = Math.max(0.2, num('SQC_STAND_RIGHT_JOINT_GAIN', 1.25));
    const spineKp = Math.abs(num('SQC_STAND_V2_SPINE_KP', 140)) * Math.max(1, num('SQC_STAND_RIGHT_SPINE_GAIN', 1.15));
    const spineKd = Math.abs(num('SQC_STAND_V2_SPINE_KD', 10)) * Math.max(1, num('SQC_STAND_RIGHT_SPINE_GAIN', 1.15)) * 0.85;
    const hipKp = Math.abs(num('SQC_STAND_V2_HIP_KP', 300)) * jointGain;
    const hipKd = Math.abs(num('SQC_STAND_V2_HIP_KD', 12)) * Math.sqrt(jointGain) * 1.15;
    const kneeKp = Math.abs(num('SQC_STAND_V2_KNEE_KP', 300)) * jointGain;
    const kneeKd = Math.abs(num('SQC_STAND_V2_KNEE_KD', 12)) * Math.sqrt(jointGain) * 1.15;
    const footKp = Math.abs(num('SQC_STAND_RIGHT_FOOT_KP', 55));
    const footKd = Math.abs(num('SQC_STAND_RIGHT_FOOT_KD', 10));
    for (const [name, axis] of ownedDofs) {
      const i = w.body.dofByName(name, axis);
      if (i < 0 || !Number.isFinite(kp[i]!)) continue;
      const d = w.body.dofs[i]!;
      const homeQ = homeTarget(name, axis);
      qRef[i] = qRef[i]! + (homeQ - qRef[i]!) * applyRec;
      const inertia = Math.max(1e-6, Number((d as unknown as { inertiaLow?: number }).inertiaLow ?? d.inertia ?? 0.05));
      const kpStable = Math.max(1e-4, 0.18 * inertia / (dtSafe * dtSafe));
      const kdStable = Math.max(1e-4, 0.9 * inertia / dtSafe);
      if (/^(spine\d*|neck)$/.test(name)) {
        kp[i] = Math.max(kp[i]!, Math.min(spineKp, kpStable));
        kd[i] = Math.max(kd[i]!, Math.min(spineKd, kdStable));
      } else if (/^foot_/.test(name)) {
        kp[i] = Math.max(kp[i]!, Math.min(footKp, kpStable));
        kd[i] = Math.max(kd[i]!, Math.min(footKd, kdStable));
      } else if (/^hip_/.test(name)) {
        kp[i] = Math.min(Math.max(kp[i]!, hipKp), kpStable);
        kd[i] = Math.min(Math.max(kd[i]!, hipKd), kdStable);
      } else if (/^knee_/.test(name)) {
        kp[i] = Math.min(Math.max(kp[i]!, kneeKp), kpStable);
        kd[i] = Math.min(Math.max(kd[i]!, kneeKd), kdStable);
      } else {
        kp[i] = Math.min(Math.max(kp[i]!, kp[i]!), kpStable);
        kd[i] = Math.min(Math.max(kd[i]!, kd[i]!), kdStable);
      }
    }
    const legApply: Array<[string, number]> = [
      ['hip_l', 0], ['hip_l', 2], ['knee_l', 2],
      ['hip_r', 0], ['hip_r', 2], ['knee_r', 2],
    ];
    for (let k = 0; k < legApply.length; k++) {
      const [nm, ax] = legApply[k]!;
      const i = w.body.dofByName(nm, ax);
      if (i >= 0) qRef[i] = qRef[i]! + (state.corr[k] ?? 0) * applyRec;
    }
  }

  (globalThis as { __SQC_STAND_RIGHTING?: unknown }).__SQC_STAND_RIGHTING = {
    t: +w.clock.toFixed(3),
    active: state.active ? 1 : 0,
    force: state.force ? 1 : 0,
    blend: +state.blend.toFixed(3),
    rec: +rec.toFixed(3),
    danger: +danger.toFixed(3),
    err: {
      posture: +err.posture.toFixed(3),
      pelvisYaw: +err.pelvisYaw.toFixed(3),
      chestYaw: +err.chestYaw.toFixed(3),
      pelvisTilt: +err.pelvisTilt.toFixed(3),
      chestTilt: +err.chestTilt.toFixed(3),
      footYaw: [+err.footYaw[0].toFixed(3), +err.footYaw[1].toFixed(3)],
      center: +err.center.toFixed(3),
    },
    corr: state.corr.map((v) => +v.toFixed(3)),
  };
}
