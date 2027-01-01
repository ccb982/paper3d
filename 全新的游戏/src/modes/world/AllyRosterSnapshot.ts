import type { EntityBase } from '../../entity/EntityBase';
import { AllyBase } from '../../entity/ally/AllyBase';
import { GroundStationaryAlly } from '../../entity/ally/GroundStationaryAlly';
import { TurretAlly, TURRET_CONFIG } from '../../entity/turret/TurretAlly';
import { buildItem } from '../../config/coverGeometry';
import { CoverEntity } from '../../entity/CoverEntity';
import type { MapPlacementRegistry } from '../../entity/MapPlacementRegistry';
import { queryFinalStats } from '../../services/combat/FinalStats';
import type { WorldUIState } from '../../core/WorldUIState';
import type { MapPlacementRecord } from '../../core/MapPlacementRecord';
const dormantIds=new WeakMap<MapPlacementRecord,string>();
let dormantSerial=0;

/** One read-only 10Hz projection of following equipment and owned world placements. */
export function buildAllyRoster(allies: readonly AllyBase[], placements: MapPlacementRegistry, pending: readonly MapPlacementRecord[]=[]): WorldUIState['allies'] {
  const list: WorldUIState['allies'] = [];
  const added = new Set<number>();
  const append = (d: EntityBase, itemId: string, kind: 'following' | 'placed', slot = -1, name?: string, iconIds?: string[], dormant = false) => {
    if (d.lifeState !== 'active' || d.dead || d.hp <= 0 || added.has(d.entity.id)) return;
    added.add(d.entity.id);
    const p = d.position, st = queryFinalStats(d);
    list.push({ id: 'a'+d.entity.id, itemId, hp: st.hp, maxHp: st.maxHp, slot, name, iconIds, kind, dormant,
      x:p.x, y:p.y, z:p.z,
      stats: {attackPower:d instanceof AllyBase?d.attackDamage():st.attackPower,defense:st.defense,attackSpeed:st.attackSpeed,damageReduction:st.damageReduction,
        hpRegen:st.hpRegen,critRate:st.critRate,critMult:st.critMult,dodgeRate:st.dodgeRate,blockRate:st.blockRate,blockMult:st.blockMult} });
  };
  const appendAlly=(d:AllyBase)=>{
    if(d.itemId==='morton')return; // temporary relic summons do not occupy equipment roster
    const kind=d instanceof GroundStationaryAlly || d.stationary ? 'placed' : 'following';
    const dormant=d instanceof GroundStationaryAlly&&d.dormant;
    if(d instanceof TurretAlly) append(d,d.itemId,kind,d.slotIndex,TURRET_CONFIG[d.kind].name,
      d.kind==='merged'?['washing_machine','hair_dryer']:[d.itemId],dormant);
    else append(d,d.itemId,kind,d.slotIndex,undefined,undefined,dormant);
  };
  for(const d of allies) appendAlly(d);
  // Registry is also the authority for persistent placements; no new world scan or duplicate turret entry.
  placements.forEachActive(d=>{
    if(d instanceof AllyBase) appendAlly(d);
    else if(d instanceof CoverEntity&&d.owner==='player') append(d,buildItem(d.variant),'placed');
  });
  for(const r of pending){
    if(r.type!=='sentinel'&&r.type!=='turret')continue;
    const variant=r.data.variant;
    const turret=r.type==='turret'&&(variant==='dryer'||variant==='washer'||variant==='merged')?variant:null;
    if(r.type==='turret'&&!turret)continue;
    let id=dormantIds.get(r);if(!id){id='sleep'+(++dormantSerial);dormantIds.set(r,id);}
    const itemId=turret?(turret==='dryer'?'hair_dryer':'washing_machine'):(typeof r.data.itemId==='string'?r.data.itemId:'zuzong');
    list.push({id,itemId,kind:'placed',dormant:true,hp:r.hp,maxHp:r.maxHp??r.hp,slot:-1,x:r.x,y:r.y,z:r.z,
      name:turret?TURRET_CONFIG[turret].name:undefined,iconIds:turret==='merged'?['washing_machine','hair_dryer']:undefined});
  }
  list.sort((a,b)=>(a.slot!<0?Infinity:a.slot!)-(b.slot!<0?Infinity:b.slot!)||0);
  return list;
}
