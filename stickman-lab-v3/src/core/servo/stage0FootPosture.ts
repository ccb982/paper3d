import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';

/** 所有命令层共用：Stage0 只读接触/平贴诊断生成足底姿态修正，命令层加到脚踝目标上。 */
export function applyStage0FootPosture(w: World, qRef: Float64Array, gain = 1, shared?: Stage0State): void {
  const st0 = shared ?? (globalThis as { __SQC_STAGE0?: Stage0State }).__SQC_STAGE0;
  if (!st0?.feet) return;
  for (const side of ['l', 'r'] as const) {
    const f = st0.feet[side === 'l' ? 0 : 1];
    if (!f.contact || !f.footRefReady) continue;
    const off0 = (f.footTarget?.[0] ?? 0) * gain;
    const off2 = (f.footTarget?.[2] ?? 0) * gain;
    if (Math.abs(off0) < 1e-5 && Math.abs(off2) < 1e-5) continue;
    const i0 = w.body.dofByName(`foot_${side}`, 0);
    const i2 = w.body.dofByName(`foot_${side}`, 2);
    if (i0 >= 0 && Math.abs(off0) >= 1e-5) {
      const d = w.body.dofs[i0]!;
      qRef[i0] = Math.max(d.min, Math.min(d.max, qRef[i0]! + off0));
    }
    if (i2 >= 0 && Math.abs(off2) >= 1e-5) {
      const d = w.body.dofs[i2]!;
      qRef[i2] = Math.max(d.min, Math.min(d.max, qRef[i2]! + off2));
    }
  }
}
