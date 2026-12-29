// 世界持久化编排：地形 / 地图记忆 / 独立敌墙 / 玩家所有地图常驻物。
import type * as THREE from 'three';
import type {GameSession} from '../../core/Session';
import type {RasterMap} from '../../services/map/RasterMap';
import type {EntityManager} from '../../entity/EntityManager';
import type {WorldUIManager} from '../../ui/world/WorldUIManager';
import {snapshotCovers} from '../../entity/CoverEntity';
import {saveWorldState,pruneWorldStates,type WorldStateData} from '../../core/WorldStateCache';
import type {MapPlacementRecord} from '../../core/MapPlacementRecord';
import {restoreEnemyWalls} from './RestoreWalls';

export function saveWorldStateNow(session:GameSession|null,raster:RasterMap|null,worldUI:WorldUIManager|null,entities:EntityManager,pending:readonly MapPlacementRecord[]=[]):void{
  if(!session||!raster)return;
  try{
    const rs=raster.exportPersistState();
    saveWorldState({seed:session.meta.seed,levels:rs.levels,meteorBreaches:rs.meteorBreaches,roofDamage:rs.roofDamage,mapRecords:rs.mapRecords,enemyWalls:snapshotCovers('enemy'),
      placedObjects:[...entities.mapPlacements.snapshot(),...pending],
      explored:worldUI?.getMinimapExploredState()??null,markers:worldUI?.getMapMarkersState()??[]});
    pruneWorldStates();
  }catch(err){console.warn('[WorldPersistence] 世界状态保存失败:',err);}
}

/** IO 层不识别任何玩家放置物类型。 */
export function restoreWorldState(scene:THREE.Scene|null,entities:EntityManager,worldUI:WorldUIManager|null,data:WorldStateData):MapPlacementRecord[]{
  if(!scene)return [...data.placedObjects];
  if(data.markers.length)worldUI?.loadMapMarkersState(data.markers);
  restoreEnemyWalls(entities,scene,data.enemyWalls);
  // Walls remain static resident geometry; every other type stays data-only.
  return entities.mapPlacements.restore(data.placedObjects,r=>r.type==='wall');
}
