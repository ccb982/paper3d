import { hash2 } from '../../services/map/TerrainNoise';
import type { GameSession } from '../../core/Session';
import { RELAY, relayRaidPlan, type RelayWave, type RelayNode } from './RelayRepair';

import { locateExplorationSite, landHeight, SITE_REGION as REGION, type ExplorationGround as Ground, type SitePosition as Point } from './ExplorationSite';

type Spawn = (id: string, x: number, z: number, target: Point) => boolean;
export function locateRelay(map: Ground, seed: number, rx: number, rz: number): RelayNode | null {
  const p = locateExplorationSite(map, seed, rx, rz);
  return p ? { ...p, id: rx + ',' + rz, online: false } : null;
}

export class RelayField {
  nodes: RelayNode[] = [];
  private scanDelay = 0;
  private scanEpoch=0;
  private onlineRef:readonly string[]|undefined;
  private onlineIds=new Set<string>();
  private readonly unresolvedAt=new Map<string,number>();
  constructor(private session: GameSession, private map: Ground) {}

  private syncOnline():void{
    const ids=this.session.production.relays;
    if(ids===this.onlineRef)return;
    this.onlineRef=ids;this.onlineIds=new Set(ids);
  }

  /** Repaired locations are authoritative, independent of the visible beacon list.
   * Old ID-only saves resolve lazily from already-loaded terrain, at most once
   * per region per scan interval. No synchronous chunk creation. */
  private onlinePosition(rx:number,rz:number):Point|null{
    const id=rx+','+rz;
    if(!this.onlineIds.has(id))return null;
    const production=this.session.production;
    const saved=production.relayPositions?.[id];
    if(saved)return saved;
    if(this.unresolvedAt.get(id)===this.scanEpoch)return null;
    const node=locateRelay(this.map,this.session.meta.seed,rx,rz);
    if(!node){this.unresolvedAt.set(id,this.scanEpoch);return null;}
    const p={x:node.x,y:node.y,z:node.z};
    (production.relayPositions??={})[id]=p;
    this.unresolvedAt.delete(id);
    return p;
  }

  /** Spatial key lookup (120m regions), using the ally's own position.
   * Includes remote repaired nodes even when the player cannot see them. */
  supportCenters(from:{x:number;z:number},radius:number):readonly Point[]{
    if(!(radius>0)||!Number.isFinite(radius)||!Number.isFinite(from.x)||!Number.isFinite(from.z))return [];
    this.syncOnline();
    if(!this.onlineIds.size)return [];
    const result:Point[]=[];
    const r2=radius*radius;
    for(let rx=Math.floor((from.x-radius)/REGION);rx<=Math.floor((from.x+radius)/REGION);rx++){
      for(let rz=Math.floor((from.z-radius)/REGION);rz<=Math.floor((from.z+radius)/REGION);rz++){
        const p=this.onlinePosition(rx,rz);
        if(p&&(p.x-from.x)**2+(p.z-from.z)**2<r2)result.push(p);
      }
    }
    return result;
  }

  scan(dt: number, p: Point, ship: { x: number; z: number }): void {
    this.scanDelay -= dt;
    if (this.scanDelay > 0) return;
    this.scanDelay = .5;
    this.scanEpoch++;this.syncOnline();
    const old = new Map(this.nodes.map(n => [n.id, n]));
    const nodes: RelayNode[] = [];
    const r = RELAY.detection;
    for (let x = Math.floor((p.x-r)/REGION); x <= Math.floor((p.x+r)/REGION); x++) {
      for (let z = Math.floor((p.z-r)/REGION); z <= Math.floor((p.z+r)/REGION); z++) {
        const id=x+','+z;
        const online=this.onlineIds.has(id);
        const saved=online?this.onlinePosition(x,z):null;
        const previous=old.get(id);
        // Offline nodes preserve the old placement restrictions; connected ones
        // stay at their saved coordinates, including if the ship lands nearby.
        const n:RelayNode|null=online
          ? (saved ? (previous??{...saved,id,online:true}) : null)
          : (previous??locateRelay(this.map,this.session.meta.seed,x,z));
        if (!n || (n.x-p.x)**2 + (n.z-p.z)**2 > r*r ||
            (!online&&(n.x-ship.x)**2 + (n.z-ship.z)**2 < 22**2)) continue;
        if(saved){n.x=saved.x;n.y=saved.y;n.z=saved.z;}
        const height=landHeight(this.map,n.x,n.z);
        if(height==null&&!online)continue;
        n.online=online;
        if(height!=null)n.y=height;
        nodes.push(n);
      }
    }
    this.nodes = nodes;
  }

  /** 来袭方向按波次旋转。找不到陆地时缩圈再试，禁止直接刷在玩家脚下。 */
  raid(p: Point, waveIndex: number, spawn: Spawn, wave:RelayWave=relayRaidPlan(this.session)[waveIndex]): boolean {
    if(!wave)return false;
    let count = 0;
    const angle = hash2(Math.floor(p.x), Math.floor(p.z), this.session.meta.seed) * 6.283185 + waveIndex * 2.1;
    for (let i = 0; i < wave.enemies.length; i++) {
      for (let j = 0; j < 36; j++) {
        const a = angle + (i * 2 * Math.PI / wave.enemies.length) + j * 2.4;
        const r = j < 12 ? 12 : j < 24 ? 9 : 6;
        const x = p.x + r * Math.cos(a), z = p.z + r * Math.sin(a);
        const height = landHeight(this.map, x, z);
        if (height == null || Math.abs(height - p.y) > 2.5) continue;
        if (spawn(wave.enemies[i],x,z,p)) { count++; break; }
      }
    }
    return count > 0;
  }
}
