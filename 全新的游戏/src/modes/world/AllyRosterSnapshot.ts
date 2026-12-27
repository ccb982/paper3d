import type { EntityBase } from '../../entity/EntityBase';
import { AllyBase } from '../../entity/ally/AllyBase';
import { GroundStationaryAlly } from '../../entity/ally/GroundStationaryAlly';
import { TurretAlly, TURRET_CONFIG } from '../../entity/turret/TurretAlly';
import { CoverEntity } from '../../entity/CoverEntity';
import type { MapPlacementRegistry } from '../../entity/MapPlacementRegistry';
import { queryFinalStats } from '../../services/combat/FinalStats';
import type { WorldUIState } from '../../core/WorldUIState';

/** One read-only 10Hz projection of following equipment and owned world placements. */
export function buildAllyRoster(allies: readonly AllyBase[], placements: MapPlacementRegistry): WorldUIState['allies'] {
  const list: WorldUIState['allies'] = [];
  const added = new Set<number>();
  const append = (d: EntityBase, itemId: string, kind: 'following' | 'placed', slot = -1, name?: string, iconIds?: string[], dormant = false) => {
    if (d.lifeState !== 'active' || d.dead || d.hp <= 0 || added.has(d.entity.id)) return;
    added.add(d.entity.id);
    const p = d.position, st = queryFinalStats(d);
    list.push({ id: 'a'+d.entity.id, itemId, hp: st.hp, maxHp: st.maxHp, slot, name, iconIds, kind, dormant,
      x:p.x, y:p.y, z:p.z,
      stats: {attackPower:st.attackPower,defense:st.defense,attackSpeed:st.attackSpeed,damageReduction:st.damageReduction,
        hpRegen:st.hpRegen,critRate:st.critRate,critMult:st.critMult,dodgeRate:st.dodgeRate,blockRate:st.blockRate,blockMult:st.blockMult} });
  };
  const appendAlly=(d:AllyBase)=>{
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
    else if(d instanceof CoverEntity&&d.owner==='player') append(d,d.variant==='wall'?'tumu_laojie':'cover','placed');
  });
  list.sort((a,b)=>(a.slot!<0?Infinity:a.slot!)-(b.slot!<0?Infinity:b.slot!)||0);
  return list;
}
