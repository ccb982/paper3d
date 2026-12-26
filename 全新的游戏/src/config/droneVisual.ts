// Game presentation overrides for Closure's fictional deployable ally.
import type {FxBeamSpec} from '../fx/core/types';
export const DRONE_BEAM_VISUAL: Readonly<Pick<FxBeamSpec,'width'|'originSize'|'hitSize'>> =
  // DroneCompositeRender is set to 1.2 world units by the game.
  Object.freeze({width:1.2375,originSize:1.65,hitSize:3.8});
