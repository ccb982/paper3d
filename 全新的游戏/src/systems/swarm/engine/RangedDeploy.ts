// 引擎取部署点，队长执行行军、驻守和阵地内换位。缓存不跨总攻阶段复用。
import type { GarrisonSite } from './RangedManager';
import type { Pt } from '../CoverGeom';

export interface RangedSpot extends GarrisonSite {
  at: number;
  assault: boolean;
  player: Pt;
}

export interface RangedStepInput {
  squadId: number;
  from: Pt;
  player: Pt;
  now: number;
  assault: boolean;
  cached: RangedSpot | null;
  garrisonSpot(): GarrisonSite | null;
  holdR: number;
  canReach?(id: number, x: number, z: number): boolean;
  project(x: number, z: number): Pt;
}

export function rangedStep(i: RangedStepInput): { action: 'hold' | 'march' | 'fallback'; spot: RangedSpot | null } {
  let spot = i.cached;
  if (spot) {
    const q = i.project(spot.x, spot.z);
    const flank = Math.hypot(spot.player.x-i.player.x,spot.player.z-i.player.z);
    if (spot.assault !== i.assault || i.now-spot.at >= 10 || (flank > 8 && i.now-spot.at > 2) ||
        Math.hypot(q.x-spot.x,q.z-spot.z) > 0.6 ||
        (i.canReach && !i.canReach(i.squadId,spot.x,spot.z))) spot = null;
  }
  if (!spot) {
    const site = i.garrisonSpot();
    if (!site) return { action: 'fallback', spot: null };
    spot = { ...site, at: i.now, assault: i.assault, player: { ...i.player } };
  }
  const near = Math.hypot(spot.x-i.from.x,spot.z-i.from.z) <= i.holdR;
  return { action: near ? 'hold' : 'march', spot };
}
