import type { World } from '../world';
import { getStage0IfCurrent } from '../servo/stage0Frame';
import { updateRiseApplied } from './riseSession';

export interface StepFootRec {
  side: 'l' | 'r';
  fz: number;
  copValid: boolean;
  copX: number;
  copZ: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface StepReceipt {
  stamp: { stepId: number; t: number; dt: number };
  cmd: Float64Array;
  applied: Float64Array;
  passive: Float64Array;
  external: Float64Array;
  saturated: Uint8Array;
  limit: Float64Array;
  feet: [StepFootRec, StepFootRec];
  com: Float64Array;
  comVel: Float64Array;
}

const _receipts = new WeakMap<World, StepReceipt>();
const _cop = new Float64Array(3);

/**
 * ControlModule.project() 之后（物理步刚完成、下一次 beginStep 之前）缓存回执。
 * 只读 body/executor；不调用第二次 sensors.update / updateDofState / 接触滤波。
 */
export function captureStepReceipt(
  w: World,
  com: Float64Array | number[],
  comVel: Float64Array | number[],
): StepReceipt {
  const n = w.body.dofs.length;
  const prev = _receipts.get(w);
  const cmd = prev?.cmd?.length === n ? prev.cmd : new Float64Array(n);
  const applied = prev?.applied?.length === n ? prev.applied : new Float64Array(n);
  const passive = prev?.passive?.length === n ? prev.passive : new Float64Array(n);
  const external = prev?.external?.length === n ? prev.external : new Float64Array(n);
  const saturated = prev?.saturated?.length === n ? prev.saturated : new Uint8Array(n);
  const limit = prev?.limit?.length === n ? prev.limit : new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const l = w.executor.ledger[i]!;
    cmd[i] = l.cmd;
    applied[i] = l.applied;
    passive[i] = l.passive;
    external[i] = l.external;
    saturated[i] = l.saturated ? 1 : 0;
    limit[i] = l.limit;
  }
  const feet = ['l', 'r'].map((side) => {
    const s = side as 'l' | 'r';
    const bi = w.body.indexByKey.get(`foot_${s}`);
    const rb = bi !== undefined ? w.body.bodies[bi]! : null;
    const p = rb ? rb.translation() : { x: 0, y: 0, z: 0 };
    const v = rb ? rb.linvel() : { x: 0, y: 0, z: 0 };
    const st0 = getStage0IfCurrent(w);
    const sf = st0.feet[side === 'l' ? 0 : 1]!;
    return {
      side: s,
      fz: sf.sensor.fz,
      copValid: sf.copValid,
      copX: sf.copValid ? sf.copX : Number.NaN,
      copZ: sf.copValid ? sf.copZ : Number.NaN,
      x: p.x, y: p.y, z: p.z,
      vx: v.x, vy: v.y, vz: v.z,
    };
  }) as [StepFootRec, StepFootRec];
  const rec: StepReceipt = {
    // world.clock/steps 尚未自增：本步 = 已完成步号，t 取步末时间。
    stamp: { stepId: w.steps, t: w.clock + w.dt, dt: w.dt },
    cmd, applied, passive, external, saturated, limit, feet,
    com: Float64Array.from(com),
    comVel: Float64Array.from(comVel),
  };
  _receipts.set(w, rec);
  updateRiseApplied(w, applied, rec.stamp.stepId);
  return rec;
}

export function getStepReceipt(w: World): StepReceipt | null {
  return _receipts.get(w) ?? null;
}

/** 最近一次已完成物理步的回执；只允许匹配 stepId = 当前步 - 1。 */
export function getPreviousStepReceipt(w: World): StepReceipt | null {
  const r = _receipts.get(w);
  if (!r) return null;
  return r.stamp.stepId === w.steps - 1 ? r : null;
}
