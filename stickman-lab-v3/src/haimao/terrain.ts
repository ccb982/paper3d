import { TerrainMap } from '../core/terrain/terrainMap';
import { METRES_PER_GAME_UNIT as unit, type HeightPatch } from './contract';

function sample(p: HeightPatch, x: number, z: number, clamp: boolean) {
  let i = Math.floor((x - p.x) / p.spacing), j = Math.floor((z - p.z) / p.spacing);
  if (clamp) {
    i = Math.max(0, Math.min(p.size - 1, i));
    j = Math.max(0, Math.min(p.size - 1, j));
  } else if (i < 0 || j < 0 || i >= p.size || j >= p.size) return undefined;
  return p.values[j * p.size + i];
}

/** 沿用地形的射线与越障判据。近景细采样覆盖远景，绝不在高度断面间插值造假坡。 */
export class TerrainWindow extends TerrainMap {
  private near?: HeightPatch;
  private far?: HeightPatch;
  constructor() { super({stepHeight: 0.6 * unit, queryStep: 0.5 * unit}); }
  patch(near?: HeightPatch, far?: HeightPatch) {
    if (near) this.near = near;
    if (far) this.far = far;
  }
  override heightAt(x: number, z: number): number {
    return (this.near && sample(this.near, x, z, false)) ?? (this.far && sample(this.far, x, z, true)) ?? 0;
  }
}
