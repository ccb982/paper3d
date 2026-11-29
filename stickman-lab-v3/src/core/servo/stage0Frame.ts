import type { World } from '../world';
import type { Stage0State } from './pipelineTypes';
import { buildStage0, type Stage0Ctl } from './stage0';

const _last = new WeakMap<World, Stage0State>();

export function updateStage0(w: World, ctl: Stage0Ctl): Stage0State {
  const st = buildStage0(w, ctl);
  _last.set(w, st);
  (globalThis as { __SQC_STAGE0?: unknown }).__SQC_STAGE0 = st;
  return st;
}

export function getStage0(w: World, ctl: Stage0Ctl): Stage0State {
  return _last.get(w) ?? updateStage0(w, ctl);
}
