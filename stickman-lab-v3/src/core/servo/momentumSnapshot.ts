import type { World } from '../world';
import { computeMomentum } from './momentum';
import type { Stage0State } from './pipelineTypes';

/**
 * Stage0 只读动量快照：全身线/角动量、上身 COM/速度/角动量、质心角动量枢轴 CMP。
 * 全部由真实刚体状态只读计算，不写控制目标。
 */
export interface Stage0MomentumSnapshot {
  t: number;
  mass: number;
  com: { x: number; y: number; z: number };
  comVel: { x: number; y: number; z: number };
  /** 全身绕 CoM 角动量 (kg·m²/s) */
  angular: { x: number; y: number; z: number };
  angularNorm: number;
  /** 绕 CoM 角动量变化率（低通，N·m） */
  angularRate: { x: number; y: number; z: number };
  /** 质心角动量枢轴（世界系地面投影；Ldot=0 时退回 CoM 水平位置） */
  cmp: { x: number; z: number };
  upperMass: number;
  upperCom: { x: number; y: number; z: number };
  upperVel: { x: number; y: number; z: number };
  upperAngular: { x: number; y: number; z: number };
  lowerAngular: { x: number; y: number; z: number };
}

interface RateState {
  t: number;
  L: { x: number; y: number; z: number };
  rate: { x: number; y: number; z: number };
}

const UPPER_SEGMENT = /^(head|spine\d+|arm_[lr]|hand_[lr]|palm_[lr])$/;
const rateByWorld = new WeakMap<World, RateState>();

export function resetMomentumSnapshot(w: World): void {
  rateByWorld.delete(w);
}

const zero = (): { x: number; y: number; z: number } => ({ x: 0, y: 0, z: 0 });

export function computeStage0Momentum(
  w: World,
  st?: Pick<Stage0State, 'comX' | 'comY' | 'comZ' | 'comVX' | 'comVY' | 'comVZ' | 'feet'>,
): Stage0MomentumSnapshot {
  const body = w.body;
  const mass = Math.max(1, body.sk.massTotal);
  const com = { x: st?.comX ?? 0, y: st?.comY ?? 0, z: st?.comZ ?? 0 };
  const comVel = { x: st?.comVX ?? 0, y: st?.comVY ?? 0, z: st?.comVZ ?? 0 };
  let L = zero();
  let upperAngular = zero();
  let lowerAngular = zero();
  let angularNorm = 0;
  try {
    const mm = computeMomentum(body);
    L = { x: mm.L.x, y: mm.L.y, z: mm.L.z };
    angularNorm = mm.norm;
    for (const [key, seg] of mm.segs) {
      if (UPPER_SEGMENT.test(key)) {
        upperAngular.x += seg.x; upperAngular.y += seg.y; upperAngular.z += seg.z;
      } else {
        lowerAngular.x += seg.x; lowerAngular.y += seg.y; lowerAngular.z += seg.z;
      }
    }
  } catch {
    L = zero();
  }

  let upperMass = 0;
  let ux = 0, uy = 0, uz = 0, uvx = 0, uvy = 0, uvz = 0;
  const names = new Map<number, string>();
  for (const [key, index] of body.indexByKey) names.set(index, key);
  body.bodies.forEach((b, index) => {
    const key = names.get(index) ?? '';
    if (!UPPER_SEGMENT.test(key)) return;
    const m = b.mass();
    if (!(m > 0)) return;
    const c = b.worldCom();
    const v = b.linvel();
    upperMass += m;
    ux += m * c.x; uy += m * c.y; uz += m * c.z;
    uvx += m * v.x; uvy += m * v.y; uvz += m * v.z;
  });
  if (upperMass > 0) {
    ux /= upperMass; uy /= upperMass; uz /= upperMass;
    uvx /= upperMass; uvy /= upperMass; uvz /= upperMass;
  }

  const dt = Math.max(1e-4, w.clock - (rateByWorld.get(w)?.t ?? w.clock - w.dt));
  const prev = rateByWorld.get(w);
  let rate = zero();
  if (prev) {
    const raw = {
      x: (L.x - prev.L.x) / dt,
      y: (L.y - prev.L.y) / dt,
      z: (L.z - prev.L.z) / dt,
    };
    const alpha = 1 - Math.exp(-dt / 0.08);
    rate = {
      x: prev.rate.x + (raw.x - prev.rate.x) * alpha,
      y: prev.rate.y + (raw.y - prev.rate.y) * alpha,
      z: prev.rate.z + (raw.z - prev.rate.z) * alpha,
    };
  }
  rateByWorld.set(w, { t: w.clock, L: { ...L }, rate: { ...rate } });

  const fzSum = st ? st.feet.reduce((sum, f) => sum + (f.contact ? f.fz : 0), 0) : 0;
  const fy = Math.max(0.25 * mass * 9.81, fzSum);
  // 地面竖直力作用在 CMP 上产生的绕 CoM 力矩 = Ldot：
  //   Mz = (cmp_x - c_x) * Fy → cmp_x = c_x + Ldot_z / Fy
  //   Mx = -(cmp_z - c_z) * Fy → cmp_z = c_z - Ldot_x / Fy
  const cmp = { x: com.x + rate.z / fy, z: com.z - rate.x / fy };

  return {
    t: w.clock,
    mass,
    com,
    comVel,
    angular: L,
    angularNorm,
    angularRate: rate,
    cmp,
    upperMass,
    upperCom: { x: ux, y: uy, z: uz },
    upperVel: { x: uvx, y: uvy, z: uvz },
    upperAngular,
    lowerAngular,
  };
}
