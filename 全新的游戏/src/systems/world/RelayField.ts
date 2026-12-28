import { CHUNK_SIZE, hash2 } from '../../services/map/ChunkGenerator';
import type { RasterMap } from '../../services/map/RasterMap';
import type { GameSession } from '../../core/Session';
import { RELAY, type RelayNode } from './RelayRepair';

type Ground = Pick<RasterMap, 'getChunkData'|'tileDefAt'|'surfaceHeightAt'|'isWalkable'>;
type Point = { x: number; y: number; z: number };
type Spawn = (id: string, x: number, z: number, target: Point) => boolean;
const REGION = CHUNK_SIZE * RELAY.regionChunks;

function onLand(map: Ground, x: number, z: number): boolean {
  return !!map.getChunkData(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE)) &&
    map.tileDefAt(x, z).genRole === 'ground' && map.isWalkable(x, z) && map.surfaceHeightAt(x, z) >= -1.2;
}

/** 每个区域只选一个主块。在同一块内部按固定顺序找地面，不触发远处区块生成。 */
export function locateRelay(map: Ground, seed: number, rx: number, rz: number): RelayNode | null {
  const cx = rx * RELAY.regionChunks + Math.floor(hash2(rx, rz, seed + 107) * RELAY.regionChunks);
  const cz = rz * RELAY.regionChunks + Math.floor(hash2(rx, rz, seed + 331) * RELAY.regionChunks);
  if (!map.getChunkData(cx, cz)) return null;
  // 取地块中心，四周留出交互空间。
  const start = Math.floor(hash2(rx, rz, seed + 401) * 121);
  for (let i = 0; i < 121; i++) {
    const n = (start + i * 37) % 121;
    const x = cx * CHUNK_SIZE + 10 + n % 11 * 4;
    const z = cz * CHUNK_SIZE + 10 + Math.floor(n / 11) * 4;
    if (!onLand(map, x, z)) continue;
    const y = map.surfaceHeightAt(x, z);
    if ([[1,0],[-1,0],[0,1],[0,-1]].some(([a,b]) =>
      !onLand(map,x+a,z+b) || Math.abs(map.surfaceHeightAt(x+a,z+b) - y) > .75)) continue;
    return { id: rx + ',' + rz, x, y, z, online: false };
  }
  return null;
}

export class RelayField {
  nodes: RelayNode[] = [];
  private scanDelay = 0;
  constructor(private session: GameSession, private map: Ground) {}

  scan(dt: number, p: Point, ship: { x: number; z: number }): void {
    this.scanDelay -= dt;
    if (this.scanDelay > 0) return;
    this.scanDelay = .5;
    const old = new Map(this.nodes.map(n => [n.id, n]));
    const nodes: RelayNode[] = [];
    const r = RELAY.detection;
    for (let x = Math.floor((p.x-r)/REGION); x <= Math.floor((p.x+r)/REGION); x++) {
      for (let z = Math.floor((p.z-r)/REGION); z <= Math.floor((p.z+r)/REGION); z++) {
        const n = old.get(x + ',' + z) ?? locateRelay(this.map, this.session.meta.seed, x, z);
        if (!n || (n.x-p.x)**2 + (n.z-p.z)**2 > r*r ||
            (n.x-ship.x)**2 + (n.z-ship.z)**2 < 22**2 || !onLand(this.map,n.x,n.z)) continue;
        n.online = this.session.production.relays.includes(n.id);
        n.y = this.map.surfaceHeightAt(n.x, n.z);
        nodes.push(n);
      }
    }
    this.nodes = nodes;
  }

  /** 来袭方向按波次旋转。找不到陆地时缩圈再试，禁止直接刷在玩家脚下。 */
  raid(p: Point, waveIndex: number, spawn: Spawn): boolean {
    const wave = RELAY.waves[waveIndex];
    let count = 0;
    const angle = hash2(Math.floor(p.x), Math.floor(p.z), this.session.meta.seed) * 6.283185 + waveIndex * 2.1;
    for (let i = 0; i < wave.count; i++) {
      for (let j = 0; j < 36; j++) {
        const a = angle + (i * 2 * Math.PI / wave.count) + j * 2.4;
        const r = j < 12 ? 12 : j < 24 ? 9 : 6;
        const x = p.x + r * Math.cos(a), z = p.z + r * Math.sin(a);
        if (!onLand(this.map,x,z) || Math.abs(this.map.surfaceHeightAt(x,z) - p.y) > 2.5) continue;
        if (spawn(wave.enemy,x,z,p)) { count++; break; }
      }
    }
    return count > 0;
  }
}
