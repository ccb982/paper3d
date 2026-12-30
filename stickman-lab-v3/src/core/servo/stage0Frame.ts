import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import { buildStage0, type Stage0Ctl } from './stage0';
import { computeWholeBody } from './wholeBody';

const _last = new WeakMap<World, { clock: number; state: Stage0State }>();

export function updateStage0(w: World, ctl: Stage0Ctl): Stage0State {
  const hit = _last.get(w);
  // 同一世界时钟只构建一次 Stage0：所有阶段/命令共享同一份只读快照。
  if (hit && hit.clock === w.clock) {
    (globalThis as { __SQC_STAGE0?: unknown }).__SQC_STAGE0 = hit.state;
    return hit.state;
  }
  const st = buildStage0(w, ctl);
  const whole = computeWholeBody(w, st);
  if (whole) st.whole = whole;
  _last.set(w, { clock: w.clock, state: st });
  (globalThis as { __SQC_STAGE0?: unknown }).__SQC_STAGE0 = st;
  return st;
}

export function getStage0(w: World, ctl: Stage0Ctl): Stage0State {
  return updateStage0(w, ctl);
}

/** 读取最新 Stage0 快照（HUD/物理步后读取可落后半拍，但绝不重新采样/回退 raw）。 */
export function getStage0IfCurrent(w: World): Stage0State {
  const hit = _last.get(w);
  if (!hit) throw new Error('Stage0 not built yet');
  return hit.state;
}
