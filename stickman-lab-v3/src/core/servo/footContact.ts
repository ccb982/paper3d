/* READ-ONLY SENSOR: 本模块只采样，不写执行器；写手白名单见架构文档 112。 */
import type { World } from '../world';

export type FootContactState = 'airborne' | 'touchdown' | 'loaded' | 'slipping';

export interface FootContactPoint {
  x: number; y: number; z: number;
  lx: number; ly: number; lz: number;
  fx: number; fy: number; fz: number;
  nx: number; ny: number; nz: number;
  jn: number; jt: number;
  fn: number;
  friction?: number;
  solverContacts?: number;
  colliderFriction?: number;
}

export interface FootSensorReading {
  side: 'l' | 'r';
  time: number;
  valid: boolean;
  contact: boolean;
  state: FootContactState;
  fz: number;
  fzHeld: number;
  copXHeld: number;
  copZHeld: number;
  loadValid: boolean;
  fzFiltered: number;
  fzTarget: number;
  normalError: number;
  copValid: boolean;
  copX: number;
  copZ: number;
  copTargetX: number;
  copTargetZ: number;
  copErrorX: number;
  copErrorZ: number;
  copInside: boolean;
  copXFiltered: number;
  copZFiltered: number;
  copMarginX: number;
  copMarginZ: number;
  copMarginNorm: number;
  copVelX: number;
  copVelZ: number;
  copSpeed: number;
  copHalfX: number;
  copHalfZ: number;
  supportMinX: number;
  supportMaxX: number;
  supportMinZ: number;
  supportMaxZ: number;
  supportPolygon: Array<{ x: number; z: number }>;
  supportPolygonArea: number;
  contactPoints: FootContactPoint[];
  contactWrench: { fx: number; fy: number; fz: number; mx: number; my: number; mz: number };
  footX: number;
  footY: number;
  footZ: number;
  footSpeed: number;
  contactSlipSpeed: number;
  parts: { foot: number; arch: number; mfoot: number };
  contactEnterFz: number;
  contactExitFz: number;
  contactCount: number;
  contactArea: number;
  footTilt: number;
  soleNormal: [number, number, number];
  flat: boolean;
}

interface SensorState {
  contact: boolean;
  contactFrames: number;
  fzLp: number;
  copXLp: number;
  copZLp: number;
  copVXLp: number;
  copVZLp: number;
  lastCopX: number;
  lastCopZ: number;
  hasCop: boolean;
  hasLastCop: boolean;
  lastLoadT: number;
  lastLoadFz: number;
  lastLoadCopX: number;
  lastLoadCopZ: number;
}

const COP_HALF_X = 0.09;
const COP_HALF_Z = 0.05;
const _state = new WeakMap<World, Map<'l' | 'r', SensorState>>();
/** 每帧缓存：同一 w.clock 内只采样/推进一次滤波器，所有消费者读同一份。 */
const _cache = new WeakMap<World, Map<'l' | 'r', { clock: number; reading: FootSensorReading }>>();

type P2 = { x: number; z: number };
function cross(o: P2, a: P2, b: P2): number { return (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x); }
function convexHull(points: P2[]): P2[] {
  if (points.length <= 2) return points;
  const pts = [...points].sort((a, b) => a.x === b.x ? a.z - b.z : a.x - b.x);
  const lower: P2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop(); upper.pop();
  return lower.concat(upper);
}
function qInvRotate(q: { x: number; y: number; z: number; w: number }, v: [number, number, number]): [number, number, number] {
  const tx = 2 * (-q.y * v[2] + q.z * v[1]);
  const ty = 2 * (-q.z * v[0] + q.x * v[2]);
  const tz = 2 * (-q.x * v[1] + q.y * v[0]);
  return [
    v[0] - q.w * tx - q.y * tz + q.z * ty,
    v[1] - q.w * ty - q.z * tx + q.x * tz,
    v[2] - q.w * tz - q.x * ty + q.y * tx,
  ];
}

function polygonArea(points: P2[]): number {
  if (points.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) * 0.5;
}

function insideConvex(p: P2, hull: P2[]): boolean {
  if (hull.length < 3) return false;
  let sign = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i]!, b = hull[(i + 1) % hull.length]!;
    const c = cross(a, b, p);
    if (Math.abs(c) < 1e-9) continue;
    const s = Math.sign(c);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

const getState = (w: World, side: 'l' | 'r'): SensorState => {
  let m = _state.get(w);
  if (!m) { m = new Map(); _state.set(w, m); }
  let s = m.get(side);
  if (!s) { s = { contact: false, contactFrames: 0, fzLp: 0, copXLp: 0, copZLp: 0, copVXLp: 0, copVZLp: 0, lastCopX: 0, lastCopZ: 0, hasCop: false, hasLastCop: false, lastLoadT: -1e9, lastLoadFz: 0, lastLoadCopX: 0, lastLoadCopZ: 0 }; m.set(side, s); }
  return s;
};

/** 高精度足底感受：只采样/滤波/判定，不写执行器。 */
/** 法庭重开时清掉跨局接触/滤波状态。 */
export function resetFootSensor(w: World): void { _state.delete(w); _cache.delete(w); }

export function sampleFootContact(w: World, side: 'l' | 'r'): FootSensorReading {
  let cm = _cache.get(w);
  if (!cm) { cm = new Map(); _cache.set(w, cm); }
  const hit = cm.get(side);
  if (hit && hit.clock === w.clock) return hit.reading;
  const s = getState(w, side);
  const fz = w.body.footNormalForce(side, w.dt);
  const cop = new Float64Array(3);
  const copValid = w.body.footCoP(side, w.dt, cop);
  const bi = w.body.indexByKey.get(`foot_${side}`);
  const rb = bi !== undefined ? w.body.bodies[bi]! : null;
  const p = rb ? rb.translation() : { x: 0, y: 0, z: 0 };
  const v = rb ? rb.linvel() : { x: 0, y: 0, z: 0 };
  const footSpeed = Math.hypot(v.x, v.z);
  const contactSamples = w.body.footContactSamples(side, w.dt);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const c of contactSamples) {
    minX = Math.min(minX, c.x); maxX = Math.max(maxX, c.x);
    minZ = Math.min(minZ, c.z); maxZ = Math.max(maxZ, c.z);
  }
  const hasPoly = contactSamples.length > 0 && Number.isFinite(minX);
  const contactCount = contactSamples.length;
  const contactArea = hasPoly ? Math.max(0, maxX - minX) * Math.max(0, maxZ - minZ) : 0;
  let soleNormal: [number, number, number] = [0, 1, 0];
  let footTilt = 0;
  if (contactSamples.length >= 1) {
    let nx = 0, ny = 0, nz = 0;
    for (const c of contactSamples) {
      const w = Math.max(1e-6, c.jn || c.fz || 0);
      nx += c.nx * w; ny += c.ny * w; nz += c.nz * w;
    }
    const nn = Math.hypot(nx, ny, nz);
    if (nn > 1e-9) {
      nx /= nn; ny /= nn; nz /= nn;
      if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
      soleNormal = [nx, ny, nz];
      footTilt = Math.acos(Math.max(-1, Math.min(1, ny)));
    }
  }
  let slipNum = 0, slipDen = 0;
  for (const c of contactSamples) {
    const cvx = Number((c as { vx?: number }).vx ?? 0);
    const cvy = Number((c as { vy?: number }).vy ?? 0);
    const cvz = Number((c as { vz?: number }).vz ?? 0);
    const vn = cvx * c.nx + cvy * c.ny + cvz * c.nz;
    const tx = cvx - vn * c.nx, ty = cvy - vn * c.ny, tz = cvz - vn * c.nz;
    const wgt = Math.max(1e-6, c.jn || c.fz || 0);
    slipNum += Math.hypot(tx, ty, tz) * wgt; slipDen += wgt;
  }
  const contactSlipSpeed = slipDen > 1e-9 ? slipNum / slipDen : footSpeed;
  const flatTilt = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_FLAT_TILT ?? 0.12));
  const flatArea = Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_FLAT_AREA ?? 0.0015));
  const flat = s.contact && contactCount >= 3 && contactArea >= flatArea && footTilt <= flatTilt;
  const copHalfX = hasPoly ? Math.max(0.02, Math.max(p.x - minX, maxX - p.x)) : COP_HALF_X;
  const copHalfZ = hasPoly ? Math.max(0.02, Math.max(p.z - minZ, maxZ - p.z)) : COP_HALF_Z;
  const hull = hasPoly ? convexHull(contactSamples.map((c) => ({ x: c.x, z: c.z }))) : [];
  const W = w.sk.massTotal * 9.81;
  const enter = Math.max(20, W * 0.03);
  const exit = Math.max(8, enter * 0.35);
  const wasContact = s.contact;
  const wantContact = s.contact ? fz >= exit : fz > enter;
  if (wantContact === s.contact) s.contactFrames = 0;
  else if (++s.contactFrames >= 3) { s.contact = wantContact; s.contactFrames = 0; }
  const a = 1 - Math.exp(-w.dt / 0.02);
  // 接触切换时重置滤波，避免离地后 fzFiltered 仍停留在旧载荷
  if (s.contact !== wasContact) s.fzLp = fz;
  else s.fzLp += (fz - s.fzLp) * a;
  if (copValid) {
    if (!s.hasCop) { s.copXLp = cop[0]!; s.copZLp = cop[1]!; s.hasCop = true; }
    else { s.copXLp += (cop[0]! - s.copXLp) * a; s.copZLp += (cop[1]! - s.copZLp) * a; }
  }
  const target = { copX: p.x, copZ: p.z };
  // copInside 用滤波后的 CoP：raw CoP 在边界抖动会让 capacity/capFactor 逐帧翻转
  const copXCtrl = s.hasCop ? s.copXLp : (cop[0] ?? 0);
  const copZCtrl = s.hasCop ? s.copZLp : (cop[1] ?? 0);
  if (fz > 1 && copValid) {
    s.lastLoadT = w.clock;
    s.lastLoadFz = fz;
    s.lastLoadCopX = copXCtrl;
    s.lastLoadCopZ = copZCtrl;
  }
  const loadHoldT = Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_LOAD_HOLD ?? 0.10);
  const loadValid = w.clock - s.lastLoadT <= Math.max(0.02, loadHoldT);
  const fzHeld = loadValid ? s.lastLoadFz : fz;
  const copXHeld = loadValid ? s.lastLoadCopX : copXCtrl;
  const copZHeld = loadValid ? s.lastLoadCopZ : copZCtrl;
  if (s.contact !== wasContact || !copValid) {
    s.hasLastCop = false;
    s.copVXLp = 0;
    s.copVZLp = 0;
  }
  let rawVX = 0;
  let rawVZ = 0;
  if (copValid && s.hasLastCop && w.dt > 1e-6) {
    rawVX = Math.max(-5, Math.min(5, (copXCtrl - s.lastCopX) / w.dt));
    rawVZ = Math.max(-5, Math.min(5, (copZCtrl - s.lastCopZ) / w.dt));
  }
  const av = 1 - Math.exp(-w.dt / 0.03);
  s.copVXLp += (rawVX - s.copVXLp) * av;
  s.copVZLp += (rawVZ - s.copVZLp) * av;
  if (copValid) { s.lastCopX = copXCtrl; s.lastCopZ = copZCtrl; s.hasLastCop = true; }
  const copMarginX = copValid
    ? (hasPoly ? Math.min(copXCtrl - minX, maxX - copXCtrl) : copHalfX - Math.abs(copXCtrl - p.x))
    : -copHalfX;
  const copMarginZ = copValid
    ? (hasPoly ? Math.min(copZCtrl - minZ, maxZ - copZCtrl) : copHalfZ - Math.abs(copZCtrl - p.z))
    : -copHalfZ;
  const copMarginNorm = Math.max(0, Math.min(1, Math.min(copMarginX / copHalfX, copMarginZ / copHalfZ)));
  const copInside = copValid && (hull.length >= 3 ? insideConvex({ x: copXCtrl, z: copZCtrl }, hull) : (copMarginX > 0 && copMarginZ > 0));
  const state: FootContactState = !s.contact
    ? 'airborne'
    : (!copInside || contactSlipSpeed > Math.abs(Number((globalThis as { process?: { env?: Record<string, string> } }).process?.env?.SQC_FOOT_SLIP_SPEED ?? 0.15)))
      ? 'slipping'
      : fz > W * 0.15
        ? 'loaded'
        : 'touchdown';
  const parts = {
    foot: w.body.footPartNormalForce(side, 'foot', w.dt),
    arch: w.body.footPartNormalForce(side, 'arch', w.dt),
    mfoot: w.body.footPartNormalForce(side, 'mfoot', w.dt),
  };
  const footQ = rb ? rb.rotation() : { x: 0, y: 0, z: 0, w: 1 };
  const contactPoints: FootContactPoint[] = contactSamples.map((c) => {
    const l = qInvRotate(footQ, [c.x - p.x, c.y - p.y, c.z - p.z]);
    return {
      x: c.x, y: c.y, z: c.z,
      lx: l[0], ly: l[1], lz: l[2],
      fx: c.fx, fy: c.fy, fz: c.fz,
      nx: c.nx, ny: c.ny, nz: c.nz,
      jn: c.jn, jt: c.jt,
      fn: Math.max(0, c.jn),
      friction: c.friction,
      solverContacts: c.solverContacts,
      colliderFriction: c.colliderFriction,
    };
  });
  const supportPolygonArea = polygonArea(hull);
  let wfx = 0, wfy = 0, wfz = 0, wmx = 0, wmy = 0, wmz = 0;
  for (const c of contactPoints) {
    wfx += c.fx; wfy += c.fy; wfz += c.fz;
    const rx = c.x - p.x, ry = c.y - p.y, rz = c.z - p.z;
    wmx += ry * c.fz - rz * c.fy;
    wmy += rz * c.fx - rx * c.fz;
    wmz += rx * c.fy - ry * c.fx;
  }
  const contactWrench = { fx: wfx, fy: wfy, fz: wfz, mx: wmx, my: wmy, mz: wmz };
  const vals = [fz, s.fzLp, p.x, p.y, p.z, v.x, v.z, copValid ? cop[0] : 0, copValid ? cop[1] : 0, copMarginX, copMarginZ, copMarginNorm, s.copVXLp, s.copVZLp, parts.foot, parts.arch, parts.mfoot];
  const reading: FootSensorReading = {
    side,
    time: w.clock,
    valid: vals.every(Number.isFinite),
    contact: s.contact,
    state,
    fz,
    fzHeld,
    copXHeld,
    copZHeld,
    loadValid,
    fzFiltered: s.fzLp,
    fzTarget: 0.5 * W,
    normalError: 0.5 * W - fz,
    copValid,
    copX: copValid ? cop[0]! : 0,
    copZ: copValid ? cop[1]! : 0,
    copTargetX: target.copX,
    copTargetZ: target.copZ,
    copErrorX: copValid ? cop[0]! - target.copX : 0,
    copErrorZ: copValid ? cop[1]! - target.copZ : 0,
    copInside,
    copXFiltered: s.copXLp,
    copZFiltered: s.copZLp,
    copMarginX,
    copMarginZ,
    copMarginNorm,
    copVelX: s.copVXLp,
    copVelZ: s.copVZLp,
    copSpeed: Math.hypot(s.copVXLp, s.copVZLp),
    copHalfX,
    copHalfZ,
    supportMinX: hasPoly ? minX : p.x - copHalfX,
    supportMaxX: hasPoly ? maxX : p.x + copHalfX,
    supportMinZ: hasPoly ? minZ : p.z - copHalfZ,
    supportMaxZ: hasPoly ? maxZ : p.z + copHalfZ,
    supportPolygon: hull,
    supportPolygonArea,
    contactPoints,
    contactWrench,
    footX: p.x,
    footY: p.y,
    footZ: p.z,
    footSpeed,
    contactSlipSpeed,
    parts,
    contactEnterFz: enter,
    contactExitFz: exit,
    contactCount,
    contactArea,
    footTilt,
    soleNormal,
    flat,
  };
  cm.set(side, { clock: w.clock, reading });
  return reading;
}
