import type { GameSession } from '../../core/Session';
import type { RasterMap } from '../../services/map/RasterMap';
import { locateChest, chestOpened } from './WorldChests';
import { locateRelay } from './RelayField';
import { SITE_REGION } from './ExplorationSite';
import type { ExplorationSite } from '../swarm/engine/ExplorationPressure';

/** Reuses authoritative exploration locations, independent of player discovery/UI.
 * One already-loaded region per 2s, no terrain generation. */
export class ExplorationGuardSites {
  private center='';
  private cells:{x:number;z:number}[]=[];
  private cursor=0;
  private next=0;
  private sites=new Map<string,ExplorationSite[]>();
  constructor(private session:GameSession,private map:RasterMap){}
  scan(now:number,ship:{x:number;z:number}):ExplorationSite[]{
    const cx=Math.floor(ship.x/SITE_REGION),cz=Math.floor(ship.z/SITE_REGION),key=cx+','+cz;
    if(key!==this.center){
      this.center=key;this.cells=[];this.sites.clear();this.cursor=0;this.next=0;
      for(let x=-2;x<=2;x++)for(let z=-2;z<=2;z++)this.cells.push({x:cx+x,z:cz+z});
      this.cells.sort((a,b)=>Math.hypot((a.x+.5)*SITE_REGION-ship.x,(a.z+.5)*SITE_REGION-ship.z)-Math.hypot((b.x+.5)*SITE_REGION-ship.x,(b.z+.5)*SITE_REGION-ship.z));
    }
    if(now>=this.next&&this.cells.length){
      this.next=now+2;const cell=this.cells[this.cursor++%this.cells.length],seed=this.session.meta.seed;
      const chest=locateChest(this.map,seed,cell.x,cell.z),relay=locateRelay(this.map,seed,cell.x,cell.z);
      const found:ExplorationSite[]=[];
      if(chest)found.push({x:chest.x,z:chest.z,id:chest.id,kind:'chest'});
      if(relay)found.push({x:relay.x,z:relay.z,id:relay.id,kind:'relay'});
      this.sites.set(cell.x+','+cell.z,found);
    }
    const out:ExplorationSite[]=[];
    for(const sites of this.sites.values())for(const s of sites){
      if(s.kind==='chest'?chestOpened(this.session,s.id):this.session.production.relays.includes(s.id))continue;
      if(Math.hypot(s.x-ship.x,s.z-ship.z)<=215)out.push(s);
    }
    return out;
  }
}
