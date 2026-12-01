import type { World } from './world';

export interface HandoffState {
  handoff: { u: number; angles: Float64Array } | null;
  torque: Record<string, number> | null;
}

const byWorld = new WeakMap<World, HandoffState>();

export function handoffState(w: World): HandoffState {
  let s = byWorld.get(w);
  if (!s) { s = { handoff: null, torque: null }; byWorld.set(w, s); }
  return s;
}

export function setHandoff(w: World, handoff: { u: number; angles: Float64Array } | null): void {
  handoffState(w).handoff = handoff;
}

export function setHandoffTorque(w: World, torque: Record<string, number> | null): void {
  handoffState(w).torque = torque;
}
