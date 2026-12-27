// 敌方施工记录仍独立，玩家墙统一由 MapPlacementRegistry 恢复。
import type * as THREE from 'three';
import type {EntityManager} from '../../entity/EntityManager';
import {EnemyCoverEntity} from '../../entity/enemy/EnemyCoverEntity';
import type {WallRec} from '../../core/WorldStateCache';
export function restoreEnemyWalls(entities:EntityManager,scene:THREE.Scene,records:readonly WallRec[]):void{
  for(const w of records)new EnemyCoverEntity(entities,scene,{x:w.x,y:w.y,z:w.z,heading:w.heading,variant:w.variant,hp:Math.max(1,Math.round(w.hp)),buildTime:0});
}
