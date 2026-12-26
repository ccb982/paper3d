import type { World } from './world';
import { readSquatStanceFrame } from './squatStance';

export interface StanceFrame {
  midX: number;
  midZ: number;
  fwdX: number;
  fwdZ: number;
  latX: number;
  latZ: number;
  footL: { x: number; z: number; lx: number; lz: number };
  footR: { x: number; z: number; lx: number; lz: number };
  alongOffset: number;
  lateralOffset: number;
  staggered: boolean;
  symmetric: boolean;
}

/** 每帧从真实脚位/脚朝向读取站姿几何；世界坐标只读，不保存目标。 */
export function readStanceFrame(w: World): StanceFrame {
  const f = readSquatStanceFrame(w);
  const latX = -f.fwdZ, latZ = f.fwdX;
  const dx = f.footR.x - f.footL.x;
  const dz = f.footR.z - f.footL.z;
  const alongOffset = f.walkAlong;
  const lateralOffset = dx * latX + dz * latZ;
  // 脚体原点会随足跟/前掌滚动移动；2cm 会把行走末步/站立的正常滚动误判成分腿站姿，
  // 这里只在明显前后错步（>6cm）时才走分腿交接路径。
  const staggered = Math.abs(f.walkAlong) > 0.06;
  return {
    midX: f.midX, midZ: f.midZ,
    fwdX: f.fwdX, fwdZ: f.fwdZ,
    latX, latZ,
    footL: { x: f.footL.x, z: f.footL.z, lx: f.leftLocal.x, lz: f.leftLocal.z },
    footR: { x: f.footR.x, z: f.footR.z, lx: f.rightLocal.x, lz: f.rightLocal.z },
    alongOffset, lateralOffset,
    staggered,
    symmetric: !staggered,
  };
}
