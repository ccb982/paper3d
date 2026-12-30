import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import type { Stage0MomentumSnapshot } from './momentumSnapshot';

export type CarryArmRole = 'free' | 'hold';
export interface CarryArmRoles { l: CarryArmRole; r: CarryArmRole; }

export interface WholeBodyState {
  active: boolean;
  kind: 'knife' | 'bomb';
  hand: 'l' | 'r';
  payloadMass: number;
  totalMass: number;
  weight: number;
  payload: { x: number; y: number; z: number; vx: number; vy: number; vz: number };
  bodyCom: { x: number; y: number; z: number };
  bodyVel: { x: number; y: number; z: number };
  com: { x: number; y: number; z: number };
  comVel: { x: number; y: number; z: number };
  armRoles: CarryArmRoles;
  momentum: Stage0MomentumSnapshot;
  yawInertia: number;
}

type Vec3 = { x: number; y: number; z: number };
const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const rateByWorld = new WeakMap<World, { t: number; L: Vec3; rate: Vec3 }>();

export function resetWholeBody(w: World): void {
  rateByWorld.delete(w);
}

function pointVelocity(w: World, key: string, p: Vec3): Vec3 | null {
  const i = w.body.indexByKey.get(key);
  if (i === undefined) return null;
  const rb = w.body.bodies[i]!;
  const c = rb.translation();
  const v = rb.linvel();
  const om = rb.angvel();
  const r: Vec3 = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
  const wv = cross(om, r);
  return { x: v.x + wv.x, y: v.y + wv.y, z: v.z + wv.z };
}

function payloadVelocity(w: World, kind: 'knife' | 'bomb', hand: 'l' | 'r', p: Vec3): Vec3 {
  if (kind === 'knife') {
    const l = pointVelocity(w, 'palm_l', p), r = pointVelocity(w, 'palm_r', p);
    if (l && r) return { x: 0.5 * (l.x + r.x), y: 0.5 * (l.y + r.y), z: 0.5 * (l.z + r.z) };
    return l ?? r ?? { x: 0, y: 0, z: 0 };
  }
  return pointVelocity(w, `palm_${hand}`, p) ?? { x: 0, y: 0, z: 0 };
}

export interface CarryKinematics {
  kind: 'knife' | 'bomb';
  hand: 'l' | 'r';
  mass: number;
  position: Vec3;
  velocity: Vec3;
}

/** 当前被持物件的质量/位置/速度（无持物返回 null）。供上层平衡、支撑与动量控制共用。 */
export function carryKinematics(w: World): CarryKinematics | null {
  const hl = w.heldLoad;
  if (!hl || !(hl.mass > 0)) return null;
  const kind: 'knife' | 'bomb' = hl.kind ?? 'knife';
  const hand: 'l' | 'r' = hl.hand ?? 'r';
  const position: Vec3 = { x: hl.x, y: hl.y, z: hl.z };
  return { kind, hand, mass: hl.mass, position, velocity: payloadVelocity(w, kind, hand, position) };
}

function armRoles(kind: 'knife' | 'bomb', hand: 'l' | 'r'): CarryArmRoles {
  if (kind === 'knife') return { l: 'hold', r: 'hold' };
  return hand === 'l' ? { l: 'hold', r: 'free' } : { l: 'free', r: 'hold' };
}

/** 把人体 + 手中物件视为一个整体系统，生成行走/转身控制层统一消费的有效状态。 */
export function computeWholeBody(w: World, st: Stage0State): WholeBodyState | undefined {
  const ck = carryKinematics(w);
  if (!ck) return undefined;
  const { kind, hand, mass: payloadMass, position: p, velocity: pv } = ck;
  const bodyMass = Math.max(1, w.sk.massTotal);
  const totalMass = bodyMass + payloadMass;
  const base = st.momentum;
  const bodyCom: Vec3 = { x: base?.com.x ?? st.comX, y: base?.com.y ?? st.comY, z: base?.com.z ?? st.comZ };
  const bodyVel: Vec3 = { x: base?.comVel.x ?? st.comVX, y: base?.comVel.y ?? st.comVY, z: base?.comVel.z ?? st.comVZ };
  const com: Vec3 = {
    x: (bodyMass * bodyCom.x + payloadMass * p.x) / totalMass,
    y: (bodyMass * bodyCom.y + payloadMass * p.y) / totalMass,
    z: (bodyMass * bodyCom.z + payloadMass * p.z) / totalMass,
  };
  const comVel: Vec3 = {
    x: (bodyMass * bodyVel.x + payloadMass * pv.x) / totalMass,
    y: (bodyMass * bodyVel.y + payloadMass * pv.y) / totalMass,
    z: (bodyMass * bodyVel.z + payloadMass * pv.z) / totalMass,
  };
  const Lb = base?.angular ?? { x: 0, y: 0, z: 0 };
  const shiftBody = cross(
    { x: bodyCom.x - com.x, y: bodyCom.y - com.y, z: bodyCom.z - com.z },
    { x: bodyMass * bodyVel.x, y: bodyMass * bodyVel.y, z: bodyMass * bodyVel.z },
  );
  const loadArm: Vec3 = { x: p.x - com.x, y: p.y - com.y, z: p.z - com.z };
  const loadL = cross(loadArm, { x: payloadMass * pv.x, y: payloadMass * pv.y, z: payloadMass * pv.z });
  const L: Vec3 = { x: Lb.x + shiftBody.x + loadL.x, y: Lb.y + shiftBody.y + loadL.y, z: Lb.z + shiftBody.z + loadL.z };
  const prev = rateByWorld.get(w);
  const dt = prev ? w.clock - prev.t : 0;
  let rate: Vec3 = { x: 0, y: 0, z: 0 };
  let nextRate = rate;
  if (prev && dt > 1e-5 && dt < 0.5) {
    const alpha = 1 - Math.exp(-dt / 0.08);
    const raw = { x: (L.x - prev.L.x) / dt, y: (L.y - prev.L.y) / dt, z: (L.z - prev.L.z) / dt };
    nextRate = {
      x: prev.rate.x + (raw.x - prev.rate.x) * alpha,
      y: prev.rate.y + (raw.y - prev.rate.y) * alpha,
      z: prev.rate.z + (raw.z - prev.rate.z) * alpha,
    };
    rate = nextRate;
  }
  rateByWorld.set(w, { t: w.clock, L: { ...L }, rate: { ...nextRate } });
  let fzSum = 0;
  for (const f of st.feet) if (f.contact) fzSum += Math.max(0, f.fz ?? f.sensor?.fz ?? 0);
  const fy = Math.max(0.25 * totalMass * 9.81, fzSum);
  const h = Math.max(0.3, com.y);
  const angularNorm = Math.hypot(L.x, L.y, L.z) / Math.max(1, totalMass * Math.sqrt(9.81 * h) * h);
  let yawInertia = 0;
  w.body.bodies.forEach((rb) => {
    const m = rb.mass();
    if (!(m > 0)) return;
    const c = rb.worldCom();
    const dx = c.x - com.x, dz = c.z - com.z;
    const I = rb.principalInertia();
    yawInertia += m * (dx * dx + dz * dz) + 0.5 * (I.x + I.z);
  });
  const pdx = p.x - com.x, pdz = p.z - com.z;
  yawInertia += payloadMass * (pdx * pdx + pdz * pdz);
  const momentum: Stage0MomentumSnapshot = {
    t: w.clock,
    mass: totalMass,
    com,
    comVel,
    angular: L,
    angularNorm,
    angularRate: rate,
    cmp: { x: com.x + rate.z / fy, z: com.z - rate.x / fy },
    upperMass: base?.upperMass ?? 0,
    upperCom: base?.upperCom ?? { x: 0, y: 0, z: 0 },
    upperVel: base?.upperVel ?? { x: 0, y: 0, z: 0 },
    upperAngular: base?.upperAngular ?? { x: 0, y: 0, z: 0 },
    lowerAngular: base?.lowerAngular ?? { x: 0, y: 0, z: 0 },
  };
  return {
    active: true,
    kind,
    hand,
    payloadMass,
    totalMass,
    weight: totalMass * 9.81,
    payload: { ...p, vx: pv.x, vy: pv.y, vz: pv.z },
    bodyCom,
    bodyVel,
    com,
    comVel,
    armRoles: armRoles(kind, hand),
    momentum,
    yawInertia,
  };
}

/** 控制器读取的整体系 Stage0：无持物时原样返回；持物时把 CoM/速度/动量替换为合系统值。 */
export function wholeStage0(st: Stage0State): Stage0State {
  const wb = st.whole;
  if (!wb) return st;
  return {
    ...st,
    comX: wb.com.x,
    comY: wb.com.y,
    comZ: wb.com.z,
    comVX: wb.comVel.x,
    comVY: wb.comVel.y,
    comVZ: wb.comVel.z,
    momentum: wb.momentum,
  };
}

export function wholeWeight(w: World, st: Stage0State): number {
  return st.whole ? st.whole.weight : w.sk.massTotal * 9.81;
}

export function armRolesOf(st: Stage0State | undefined): CarryArmRoles {
  return st?.whole?.armRoles ?? { l: 'free', r: 'free' };
}
