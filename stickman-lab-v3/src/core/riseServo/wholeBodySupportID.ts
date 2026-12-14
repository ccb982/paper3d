import type { World } from '../world';

/**
 * Whole-body static support ID.
 *
 * Unlike support6dTau (single-leg Jacobian from a foot wrench), this propagates
 * every desired foot contact through the full body tree: segment weights + all
 * contact wrenches are accumulated at each joint. It is the Stage1 support
 * force chain, not a joint-load readout of the current contact state.
 *
 * Static first (qd=qdd=0). Dynamic acceleration/base terms will be added only
 * after the static residual and hand checks pass.
 */
export interface DesiredContact {
  body: number;
  x: number; y: number; z: number;
  fx: number; fy: number; fz: number;
  mx?: number; my?: number; mz?: number;
}

export interface WholeBodyJointSupport {
  name: string;
  child: string;
  torque: number;
  axisTorques: [number, number, number];
  moment: { x: number; y: number; z: number };
  force: { x: number; y: number; z: number };
  anchor: { x: number; y: number; z: number };
}

export interface WholeBodySupportOutput {
  joints: WholeBodyJointSupport[];
  byName: Map<string, WholeBodyJointSupport>;
  byNameAxes: Map<string, [number, number, number]>;
  residualForce: { x: number; y: number; z: number };
  residualMoment: { x: number; y: number; z: number };
  fzTotal: number;
  weight: number;
}

const G = 9.81;

export interface BodyAcceleration {
  ax: number; ay: number; az: number;
  hx: number; hy: number; hz: number;
}

function worldAngularMomentum(rb: { principalInertia(): {x:number;y:number;z:number}; principalInertiaLocalFrame(): {x:number;y:number;z:number;w:number} }, w: {x:number;y:number;z:number}) {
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

const _accelPrev = new WeakMap<World, Map<number, [number, number, number, number, number, number]>>();
const _accelCache = new WeakMap<World, { t: number; out: Map<number, BodyAcceleration> }>();

export function measureBodyAccelerations(w: World): Map<number, BodyAcceleration> {
  const cached = _accelCache.get(w);
  if (cached && cached.t === w.clock) return cached.out;
  const out = new Map<number, BodyAcceleration>();
  let hist = _accelPrev.get(w);
  if (!hist) { hist = new Map(); _accelPrev.set(w, hist); }
  const dt = Math.max(w.dt, 1e-6);
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const rb = w.body.bodies[bi]!;
    const v = rb.linvel();
    const av = rb.angvel();
    const H = worldAngularMomentum(rb, av);
    const pv = hist.get(bi);
    out.set(bi, {
      ax: pv ? (v.x - pv[0]) / dt : 0,
      ay: pv ? (v.y - pv[1]) / dt : 0,
      az: pv ? (v.z - pv[2]) / dt : 0,
      hx: pv ? (H.x - pv[3]) / dt : 0,
      hy: pv ? (H.y - pv[4]) / dt : 0,
      hz: pv ? (H.z - pv[5]) / dt : 0,
    });
    hist.set(bi, [v.x, v.y, v.z, H.x, H.y, H.z]);
  }
  _accelCache.set(w, { t: w.clock, out });
  return out;
}

export interface WholeBodyContactDemand {
  fx: number;
  fy: number;
  fz: number;
  copX: number;
  copZ: number;
  mx: number;
  my: number;
  mz: number;
}

/** Net contact wrench required by the current whole-body gravity/inertia. */
export function computeWholeBodyContactDemand(w: World): WholeBodyContactDemand {
  const accels = measureBodyAccelerations(w);
  let fx = 0, fy = 0, fz = 0;
  let mx = 0, my = 0, mz = 0;
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const rb = w.body.bodies[bi]!;
    const m = rb.mass();
    if (!(m > 0)) continue;
    const p = rb.worldCom();
    const a = accels.get(bi)!;
    const bfx = -m * a.ax;
    const bfy = -m * G - m * a.ay;
    const bfz = -m * a.az;
    fx += bfx; fy += bfy; fz += bfz;
    mx += p.y * bfz - p.z * bfy + a.hx;
    my += p.z * bfx - p.x * bfz + a.hy;
    mz += p.x * bfy - p.y * bfx + a.hz;
  }
  const req = { fx: -fx, fy: -fy, fz: -fz, mx: -mx, my: -my, mz: -mz };
  const copX = Math.abs(req.fy) > 1e-9 ? req.mz / req.fy : 0;
  const copZ = Math.abs(req.fy) > 1e-9 ? -req.mx / req.fy : 0;
  return { ...req, copX, copZ };
}

export function computeWholeBodySupportID(
  w: World,
  contacts: DesiredContact[],
  opts: { dynamic?: boolean; accels?: Map<number, BodyAcceleration> } = {},
): WholeBodySupportOutput {
  const dynamic = opts.dynamic === true;
  const accels = dynamic ? (opts.accels ?? measureBodyAccelerations(w)) : null;
  const joints: WholeBodyJointSupport[] = [];
  const byName = new Map<string, WholeBodyJointSupport>();
  const byNameAxes = new Map<string, [number, number, number]>();

  // Total external wrench about world origin: contact force/moment + all weights.
  let rx = 0, ry = 0, rz = 0;
  let rmx = 0, rmy = 0, rmz = 0;
  let fzTotal = 0;
  for (const c of contacts) {
    rx += c.fx; ry += c.fy; rz += c.fz;
    rmx += c.y * c.fz - c.z * c.fy + (c.mx ?? 0);
    rmy += c.z * c.fx - c.x * c.fz + (c.my ?? 0);
    rmz += c.x * c.fy - c.y * c.fx + (c.mz ?? 0);
    fzTotal += c.fy;
  }
  for (let bi = 0; bi < w.body.bodies.length; bi++) {
    const rb = w.body.bodies[bi]!;
    const m = rb.mass();
    if (!(m > 0)) continue;
    const p = rb.worldCom();
    const fy = -m * G;
    ry += fy;
    rmx += -p.z * fy;
    rmy += 0;
    rmz += p.x * fy;
    if (accels) {
      const a = accels.get(bi)!;
      const bfx = -m * a.ax;
      const bfy = -m * a.ay;
      const bfz = -m * a.az;
      rx += bfx; ry += bfy; rz += bfz;
      rmx += p.y * bfz - p.z * bfy + a.hx;
      rmy += p.z * bfx - p.x * bfz + a.hy;
      rmz += p.x * bfy - p.y * bfx + a.hz;
    }
  }

  w.sk.joints.forEach((j, ji) => {
    let anchor: Float64Array | null = null;
    const axes: Array<Float64Array | null> = [null, null, null];
    for (const d of w.body.dofs) {
      if (d.joint !== ji) continue;
      if (!anchor) anchor = d.anchorWorld;
      if (d.axis >= 0 && d.axis <= 2) axes[d.axis] = d.axisWorld;
    }
    if (!anchor || !axes[2]) return;

    let fx = 0, fy = 0, fz = 0;
    let mx = 0, my = 0, mz = 0;
    for (const bi of w.body.subtree[ji] ?? []) {
      const rb = w.body.bodies[bi]!;
      const m = rb.mass();
      if (!(m > 0)) continue;
      const p = rb.worldCom();
      const rx2 = p.x - anchor[0]!, ry2 = p.y - anchor[1]!, rz2 = p.z - anchor[2]!;
      const fyw = -m * G;
      fy += fyw;
      mx += ry2 * 0 - rz2 * fyw;
      my += rz2 * 0 - rx2 * 0;
      mz += rx2 * fyw - ry2 * 0;
      if (accels) {
        const a = accels.get(bi)!;
        const bfx = -m * a.ax;
        const bfy = -m * a.ay;
        const bfz = -m * a.az;
        fx += bfx; fy += bfy; fz += bfz;
        mx += ry2 * bfz - rz2 * bfy + a.hx;
        my += rz2 * bfx - rx2 * bfz + a.hy;
        mz += rx2 * bfy - ry2 * bfx + a.hz;
      }
    }

    const sub = new Set(w.body.subtree[ji] ?? []);
    for (const c of contacts) {
      if (!sub.has(c.body)) continue;
      const rx2 = c.x - anchor[0]!, ry2 = c.y - anchor[1]!, rz2 = c.z - anchor[2]!;
      fx += c.fx; fy += c.fy; fz += c.fz;
      mx += ry2 * c.fz - rz2 * c.fy + (c.mx ?? 0);
      my += rz2 * c.fx - rx2 * c.fz + (c.my ?? 0);
      mz += rx2 * c.fy - ry2 * c.fx + (c.mz ?? 0);
    }

    const sgn = /^(hip|knee)_/.test(j.name) ? -1 : 1;
    const axisTorques: [number, number, number] = [0, 0, 0];
    for (let ax = 0; ax < 3; ax++) {
      const a = axes[ax];
      if (a) axisTorques[ax] = sgn * (mx * a[0]! + my * a[1]! + mz * a[2]!);
    }
    const torque = axisTorques[2];
    const out: WholeBodyJointSupport = {
      name: j.name,
      child: j.childKey,
      torque,
      axisTorques,
      moment: { x: mx, y: my, z: mz },
      force: { x: fx, y: fy, z: fz },
      anchor: { x: anchor[0]!, y: anchor[1]!, z: anchor[2]! },
    };
    joints.push(out);
    byName.set(j.name, out);
    byNameAxes.set(j.name, axisTorques);
  });

  return {
    joints,
    byName,
    byNameAxes,
    residualForce: { x: rx, y: ry, z: rz },
    residualMoment: { x: rmx, y: rmy, z: rmz },
    fzTotal,
    weight: w.sk.massTotal * G,
  };
}
