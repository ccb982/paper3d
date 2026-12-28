import { hash2 } from '../../services/map/TerrainNoise';
import { landHeight, type ExplorationGround } from '../../services/map/ExplorationTerrain';

export { landHeight, type ExplorationGround };
/** 区域坐标参与永久 ID，固定世界米数，不能受区块分辨率或材质版本影响。 */
export const SITE_REGION = 120;
const quadrant = SITE_REGION / 2;
export type SitePosition = { x: number; y: number; z: number };

/** 首选区与旧版顺序一致。仅在已确认没有落点时换区，未加载须等待，不能让节点随加载次序移动。 */
export function locateExplorationSite(map: ExplorationGround, seed: number, rx: number, rz: number,
  reject?: (p: SitePosition)=>boolean, heightAt=landHeight): SitePosition | null | undefined {
  const first = Math.floor(hash2(rx, rz, seed + 107) * 2) + 2 * Math.floor(hash2(rx, rz, seed + 331) * 2);
  const start = Math.floor(hash2(rx, rz, seed + 401) * 121);
  for (let offset = 0; offset < 4; offset++) {
    const q = first ^ offset;
    const x0 = rx * SITE_REGION + (q & 1) * quadrant;
    const z0 = rz * SITE_REGION + (q >> 1) * quadrant;
    for (let i = 0; i < 121; i++) {
      const n = (start + i * 37) % 121;
      const x = x0 + 10 + n % 11 * 4, z = z0 + 10 + Math.floor(n / 11) * 4;
      const y = heightAt(map, x, z);
      if (y === undefined) return undefined;
      if (y === null) continue;
      const neighbors = [heightAt(map,x+1,z), heightAt(map,x-1,z), heightAt(map,x,z+1), heightAt(map,x,z-1)];
      if (neighbors.includes(undefined)) return undefined;
      if (neighbors.some(h => h == null || Math.abs(h - y) > .75)) continue;
      const p = { x, y, z };
      if (!reject?.(p)) return p;
    }
  }
  return null;
}
