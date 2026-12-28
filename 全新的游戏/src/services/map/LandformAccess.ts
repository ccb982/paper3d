import { landformForChunk, REGION_CHUNKS } from './WorldLandforms';
import { routePlan } from './LandformRoutes';

/** 选址与区块使用相同的双向通路。没有加载邻块的副作用，动态破坏仍交给运行时。 */
export function connectedLandform(seed: number, bx: number, bz: number, side: number, walkOnly=false): boolean {
  const span = REGION_CHUNKS * side;
  const rx = Math.floor(bx / span), rz = Math.floor(bz / span);
  const region = landformForChunk(seed, rx * REGION_CHUNKS, rz * REGION_CHUNKS, side);
  if (!region) return true;
  const plan=routePlan(seed,rx,rz,span,region);
  return plan.access[(bz-rz*span)*span+(bx-rx*span)] >= (walkOnly ? 2 : 1);
}
