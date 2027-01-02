import type * as THREE from 'three';
import type {EntityManager} from '../../entity/EntityManager';
import {CoverEntity} from '../../entity/CoverEntity';
import type {SentinelAlly} from '../../entity/ally/SentinelAlly';
import type {TurretAlly,TurretKind} from '../../entity/turret/TurretAlly';
/** 只登记常驻物的创建工厂；新增类型不改 WorldPersistence、WorldStateCache 或自动保存。 */
export function registerWorldPlacementFactories(entities:EntityManager,scene:THREE.Scene,playerCovers:CoverEntity[],
  spawnSentinelAt:(x:number,z:number,surfaceY:number,dormant?:boolean)=>SentinelAlly|null,
  spawnTurret:(kind:TurretKind,x:number,z:number,surfaceY:number)=>TurretAlly|null,configureCover?:(wall:CoverEntity)=>void):void{
  const registry=entities.mapPlacements;
  registry.registerFactory('wall',r=>{
    const variant=r.data.variant,heading=r.data.heading,baseHp=r.data.baseMaxHp;
    if(variant!=='wall'&&variant!=='cover'&&variant!=='slab')return null;
    const wall=new CoverEntity(entities,scene,{x:r.x,y:r.y,z:r.z,owner:'player',variant,anchored:r.data.anchored===true,heading:typeof heading==='number'&&Number.isFinite(heading)?heading:0,hp:typeof baseHp==='number'&&Number.isFinite(baseHp)&&baseHp>0?baseHp:r.maxHp??r.hp,buildTime:0});
    configureCover?.(wall);playerCovers.push(wall);return wall;
  });
  registry.registerFactory('sentinel',r=>spawnSentinelAt(r.x,r.z,r.y-.5,true));
  registry.registerFactory('turret',r=>{const kind=r.data.variant;return kind==='dryer'||kind==='washer'||kind==='merged'?spawnTurret(kind,r.x,r.z,r.y-.5):null;});
}
