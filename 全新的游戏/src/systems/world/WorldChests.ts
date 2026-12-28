import type { GameSession } from '../../core/Session';
import { SIX_BROTHERS } from '../../config/sixBrothers';
import gachaPool from '../../config/gachaPool.json';
import itemCatalog from '../../config/items.json';
import { RELIC_ITEM_CONFIG } from '../../config/relics';
import { rollRandomRelic } from '../../core/RandomRelic';
import { hash2 } from '../../services/map/TerrainNoise';
import type { ItemManager } from '../inventory/ItemManager';
import cfg from '../../config/worldChests.json';
import { locateExplorationSite, SITE_REGION as REGION, type ExplorationGround, type SitePosition } from './ExplorationSite';

import {chestSiteHeight,regionMayHaveChest} from '../../services/map/ExplorationTerrain';
const SALT = 17641;
export const CHEST_KEY = 'ama10_hair';
export type ChestKind = 'ordinary' | 'kaltsit';
export type WorldChest = SitePosition & { id: string; kind: ChestKind; opened: boolean; rx: number; rz: number };
export const chestName = (c: WorldChest) => c.kind === 'kaltsit' ? '凯尔希遗留物资箱' : '物资宝箱';
export const chestOpened = (s: GameSession, id: string) => (s.story.events[id]?.count ?? 0) > 0;
export const canUnlockChest = (s: GameSession, c: WorldChest) =>
  c.kind === 'ordinary' || (s.outOfRun.owned[CHEST_KEY] ?? 0) > 0;

export function locateChest(map: ExplorationGround, seed: number, rx: number, rz: number): WorldChest | null {
  if(!regionMayHaveChest(map,rx,rz,REGION))return null;
  const relay = locateExplorationSite(map, seed, rx, rz);
  if (relay === undefined) return null;
  const p = locateExplorationSite(map, seed + SALT, rx, rz, point=>{
    return !!relay && (point.x-relay.x)**2+(point.z-relay.z)**2<6**2;
  },chestSiteHeight);
  if (!p) return null;
  return { ...p, rx, rz, id: 'world_chest:' + rx + ',' + rz,
    kind: hash2(rx, rz, seed + SALT + 1097) < cfg.kaltsitChance ? 'kaltsit' : 'ordinary', opened: false };
}
export type ChestReward={kind:'item'|'relic'|'material';itemId:string;count:number};
const chestItemPool=gachaPool.items.filter(e=>e.weight>0&&itemCatalog.items.some(i=>i.id===e.id&&i.type!=='material'));
export function chestRewards(seed: number, c: WorldChest):ChestReward[] {
  const spec = cfg[c.kind], rewards:ChestReward[]=[];
  const random=()=>hash2(c.rx,c.rz,seed+SALT+1501);
  if(c.kind==='ordinary'){
    const total=chestItemPool.reduce((sum,e)=>sum+e.weight,0);
    let roll=random()*total;
    for(const e of chestItemPool){roll-=e.weight;if(roll<0){rewards.push({kind:'item',itemId:e.id,count:1});break;}}
  }else{
    const id=rollRandomRelic(random);
    if(id&&RELIC_ITEM_CONFIG[id]?.kind!=='boss'&&!RELIC_ITEM_CONFIG[id]?.exclusiveSource)rewards.push({kind:'relic',itemId:id,count:1});
  }
  // 原材料物资保持为附带补给，不替代宝箱的主奖励。
  const start = Math.floor(hash2(c.rx,c.rz,seed+SALT+799) * SIX_BROTHERS.length);
  for(let i=0;i<spec.stacks;i++)rewards.push({kind:'material',
    itemId:SIX_BROTHERS[(start+i)%SIX_BROTHERS.length].id,
    count:spec.min+Math.floor(hash2(c.rx,c.rz,seed+SALT+850+i*211)*(spec.max-spec.min+1)),
  });
  return rewards;
}
export type ChestResult = 'opened' | 'already_open' | 'locked' | 'out_of_range' | 'full' | 'save_failed' | 'unavailable';
export function inChestRange(c: WorldChest, p: SitePosition) {
  return (c.x-p.x)**2+(c.z-p.z)**2 <= cfg.interaction**2 && Math.abs(c.y-p.y)<2.4;
}

/** Existing one-shot story ledger + existing material transaction. Both rewards and
 * opened state are saved together; full storage or failed saves rollback all grants.
 * A secure chest consumes exactly one hair only when rewards and the opened record commit. */
export function openChest(session: GameSession, items: ItemManager, c: WorldChest, p: SitePosition,
  save: (s: GameSession)=>boolean): ChestResult {
  if (!inChestRange(c,p)) return 'out_of_range';
  if (chestOpened(session,c.id)) return 'already_open';
  if (!canUnlockChest(session,c)) return 'locked';
  const rewards=chestRewards(session.meta.seed,c);
  if(!rewards.some(r=>r.kind===(c.kind==='kaltsit'?'relic':'item')))return 'unavailable';
  let failure: ChestResult = 'full';
  const result = items.withMaterialPayment([],()=>{
    for (const reward of rewards) {
      if (reward.kind!=='relic'&&!items.grantItem(reward.itemId,reward.count,'gather').ok) return null;
    }
    const event = {count:1,lastDay:session.meta.day};
    const story = {...session.story, events:{...session.story.events,[c.id]:event}};
    failure='save_failed';
    const owned = session.outOfRun.owned;
    const nextOwned = {...owned};
    for(const r of rewards)if(r.kind==='relic')nextOwned[r.itemId]=(nextOwned[r.itemId]??0)+r.count;
    if (c.kind === 'kaltsit') {
      const remaining = (owned[CHEST_KEY] ?? 0) - 1;
      if (remaining > 0) nextOwned[CHEST_KEY] = remaining;
      else delete nextOwned[CHEST_KEY];
    }
    if (!save({...session, story, outOfRun:{...session.outOfRun, owned:nextOwned}})) return null;
    for(const r of rewards)if(r.kind==='relic')owned[r.itemId]=nextOwned[r.itemId];
    if (c.kind === 'kaltsit') {
      if (nextOwned[CHEST_KEY] !== undefined) owned[CHEST_KEY] = nextOwned[CHEST_KEY];
      else delete owned[CHEST_KEY];
    }
    session.story.events[c.id]=event;
    c.opened=true;
    return 'opened' as const;
  });
  return result ?? failure;
}

export class ChestField {
  nodes: WorldChest[] = [];
  private delay = 0;
  constructor(private session: GameSession, private map: ExplorationGround) {}
  scan(dt: number, p: SitePosition) {
    this.delay -= dt;
    if(this.delay>0) return;
    this.delay=.5;
    const old=new Map(this.nodes.map(n=>[n.id,n]));
    const r=cfg.detection, nodes:WorldChest[]=[];
    for(let x=Math.floor((p.x-r)/REGION);x<=Math.floor((p.x+r)/REGION);x++){
      for(let z=Math.floor((p.z-r)/REGION);z<=Math.floor((p.z+r)/REGION);z++){
        const n=old.get('world_chest:'+x+','+z)??locateChest(this.map,this.session.meta.seed,x,z);
        if(!n || (n.x-p.x)**2+(n.z-p.z)**2>r*r)continue;
        const height=chestSiteHeight(this.map,n.x,n.z);
        if(height==null)continue;
        n.opened=chestOpened(this.session,n.id);
        n.y=height;
        nodes.push(n);
      }
    }
    this.nodes=nodes;
  }
}
