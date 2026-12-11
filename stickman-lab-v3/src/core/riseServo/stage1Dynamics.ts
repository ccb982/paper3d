import type { World } from '../world';
import { buildLowerBodyDynamics, type LowerBodyDynamics } from './lowerBodyDynamics';


function worldAngularMomentum(rb: {
  principalInertia(): { x: number; y: number; z: number };
  principalInertiaLocalFrame(): { x: number; y: number; z: number; w: number };
}, w: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const q = rb.principalInertiaLocalFrame();
  const ix = -q.x, iy = -q.y, iz = -q.z, iw = q.w;
  const lx = iw * w.x + iy * w.z - iz * w.y;
  const ly = iw * w.y + iz * w.x - ix * w.z;
  const lz = iw * w.z + ix * w.y - iy * w.x;
  const ii = rb.principalInertia();
  const hx = lx * ii.x, hy = ly * ii.y, hz = lz * ii.z;
  return {
    x: q.w * hx + q.y * hz - q.z * hy,
    y: q.w * hy + q.z * hx - q.x * hz,
    z: q.w * hz + q.x * hy - q.y * hx,
  };
}

export interface Stage1Dynamics {
  dyn: LowerBodyDynamics;
  qdd: number[];
  mqdd: number[];
  c: number[];
  total: number[];
  source: 'obs' | 'diff';
}

const _state = new WeakMap<World, { prevVel: Float64Array; t: number }>();
const _filt = new WeakMap<World, { qdd: Float64Array; t: number }>();
const _bodyVel = new WeakMap<World, Map<number, [number, number, number, number, number, number]>>();
const num = (k: string, d: number): number => {
  const v = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.[k]);
  return Number.isFinite(v) ? v : d;
};
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function buildStage1Dynamics(w: World): Stage1Dynamics {
  const dyn = buildLowerBodyDynamics(w);
  const n = dyn.dofs.length;
  const qdd = new Array<number>(n).fill(0);
  const source = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_DYN_QDD ?? 'obs') === 'diff' ? 'diff' : 'obs';
  if (source === 'diff') {
    let s = _state.get(w);
    const nDofs = w.body.dofs.length;
    if (!s) {
      const prev = new Float64Array(nDofs);
      for (let i = 0; i < nDofs; i++) prev[i] = w.body.dofs[i]!.vel;
      s = { prevVel: prev, t: w.clock };
      _state.set(w, s);
    }
    const dt = Math.max(1e-4, w.clock - s.t);
    const cap = Math.abs(num('SQC_STAGE1_DYN_QDD_MAX', 80));
    for (let k = 0; k < n; k++) {
      const di = dyn.dofs[k]!;
      const vel = w.body.dofs[di]!.vel;
      qdd[k] = clamp((vel - s.prevVel[di]!) / dt, -cap, cap);
      s.prevVel[di] = vel;
    }
    s.t = w.clock;
  } else {
    const obs = (globalThis as { __ACC_OBS?: Record<string, number> }).__ACC_OBS ?? {};
    const cap = Math.abs(num('SQC_STAGE1_DYN_QDD_MAX', 80));
    for (let k = 0; k < n; k++) {
      const name = dyn.names[k]!;
      const q = /^hip_/.test(name) ? obs.qddHip
        : /^knee_/.test(name) ? obs.qddKnee
        : /^foot_/.test(name) ? obs.qddAnkle
        : 0;
      qdd[k] = clamp(Number.isFinite(q) ? q! : 0, -cap, cap);
    }
  }
  const gain = num('SQC_STAGE1_DYN_QDD_GAIN', 0.5);
  const lpHz = Math.max(0, num('SQC_STAGE1_DYN_QDD_LP_HZ', 0));
  if (lpHz > 0) {
    let f = _filt.get(w);
    if (!f || f.qdd.length !== n) {
      f = { qdd: new Float64Array(n), t: w.clock };
      for (let k = 0; k < n; k++) f.qdd[k] = qdd[k]!;
      _filt.set(w, f);
    }
    const dt = Math.max(1e-4, w.clock - f.t);
    f.t = w.clock;
    const alpha = 1 - Math.exp(-dt / (1 / (2 * Math.PI * lpHz)));
    for (let k = 0; k < n; k++) {
      f.qdd[k]! += (qdd[k]! - f.qdd[k]!) * alpha;
      qdd[k] = f.qdd[k]!;
    }
  }
  const mqddRaw = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = 0; j < n; j++) sum += dyn.M[i]![j]! * qdd[j]!;
    mqddRaw[i] = sum;
  }
  const mqdd = mqddRaw.map((v) => v * gain);
  const c = new Array<number>(n).fill(0);
  const inertialRaw = new Array<number>(n).fill(0);
  let hist = _bodyVel.get(w);
  if (!hist) { hist = new Map(); _bodyVel.set(w, hist); }
  const dt = Math.max(1e-4, w.dt);
  const accel = new Map<number, { ax: number; ay: number; az: number; hx: number; hy: number; hz: number }>();
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const rb = w.body.bodies[bi]!;
    const v = rb.linvel();
    const H = worldAngularMomentum(rb, rb.angvel());
    const pv = hist.get(bi);
    accel.set(bi, {
      ax: pv ? (v.x - pv[0]) / dt : 0,
      ay: pv ? (v.y - pv[1]) / dt : 0,
      az: pv ? (v.z - pv[2]) / dt : 0,
      hx: pv ? (H.x - pv[3]) / dt : 0,
      hy: pv ? (H.y - pv[4]) / dt : 0,
      hz: pv ? (H.z - pv[5]) / dt : 0,
    });
    hist.set(bi, [v.x, v.y, v.z, H.x, H.y, H.z]);
  }
  for (let k = 0; k < n; k++) {
    const di = dyn.dofs[k]!;
    const d = w.body.dofs[di]!;
    const axis = d.axisWorld;
    const an = d.anchorWorld;
    let ntx = 0, nty = 0, ntz = 0;
    for (const bi of w.body.subtree[d.joint] ?? []) {
      const rb = w.body.bodies[bi]!;
      const p = rb.worldCom();
      const m = rb.mass();
      const a = accel.get(bi)!;
      const rx = p.x - an[0]!, ry = p.y - an[1]!, rz = p.z - an[2]!;
      const bfx = m * (-a.ax), bfy = m * (-a.ay), bfz = m * (-a.az);
      ntx += ry * bfz - rz * bfy + a.hx;
      nty += rz * bfx - rx * bfz + a.hy;
      ntz += rx * bfy - ry * bfx + a.hz;
    }
    const sgn = /^(hip|knee)_/.test(d.name) ? -1 : 1;
    inertialRaw[k] = sgn * (ntx * axis[0]! + nty * axis[1]! + ntz * axis[2]!);
  }
  const inertial = inertialRaw.map((v) => v * gain);
  for (let k = 0; k < n; k++) c[k] = inertialRaw[k]! - mqddRaw[k]!;
  const useInertial = String((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_STAGE1_DYN_SRC ?? 'inertial') !== 'mqdd';
  const total = useInertial ? inertial : mqdd;
  (globalThis as { __SQC_STAGE1_DYN?: unknown }).__SQC_STAGE1_DYN = {
    source,
    qdd: qdd.map((v) => +v.toFixed(3)),
    mqdd: mqdd.map((v) => +v.toFixed(1)),
    inertial: inertial.map((v) => +v.toFixed(1)),
    coriolis: c.map((v) => +v.toFixed(1)),
    total: total.map((v) => +v.toFixed(1)),
    names: dyn.names,
    src: useInertial ? 'inertial' : 'mqdd',
    t: w.clock,
  };
  return { dyn, qdd, mqdd, c, total, source };
}
