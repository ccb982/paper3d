import type { World } from './world';
import type { ControlModule } from './control';
import type { CourtState } from './court';

export interface SquatCourtBinding {
  court: CourtState | null;
  control: ControlModule | null;
}

const byWorld = new WeakMap<World, SquatCourtBinding>();

export function squatCourtBinding(w: World): SquatCourtBinding {
  let b = byWorld.get(w);
  if (!b) { b = { court: null, control: null }; byWorld.set(w, b); }
  return b;
}

export function setSquatCourt(w: World, court: CourtState | null, control: ControlModule | null): void {
  const b = squatCourtBinding(w);
  b.court = court;
  b.control = control;
}

export function getSquatCourt(w: World): SquatCourtBinding {
  return squatCourtBinding(w);
}
