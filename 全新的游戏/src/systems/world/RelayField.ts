import { hash2 } from '../../services/map/TerrainNoise';
import type { GameSession } from '../../core/Session';
import { RELAY, type RelayNode } from './RelayRepair';

import { locateExplorationSite, landHeight, SITE_REGION as REGION, type ExplorationGround as Ground, type SitePosition as Point } from './ExplorationSite';

type Spawn = (id: string, x: number, z: number, target: Point) => boolean;
export function locateRelay(map: Ground, seed: number, rx: number, rz: number): RelayNode | null {
  const p = locateExplorationSite(map, seed, rx, rz);
  return p ? { ...p, id: rx + ',' + rz, online: false } : null;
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
            (n.x-ship.x)**2 + (n.z-ship.z)**2 < 22**2) continue;
        const height = landHeight(this.map, n.x, n.z);
        if (height == null) continue;
        n.online = this.session.production.relays.includes(n.id);
        n.y = height;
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
        const height = landHeight(this.map, x, z);
        if (height == null || Math.abs(height - p.y) > 2.5) continue;
        if (spawn(wave.enemy,x,z,p)) { count++; break; }
      }
    }
    return count > 0;
  }
}
