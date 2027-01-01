// 玩家游戏准星唯一入口：共享明确选择；弱辅助只是本次游戏动作的私有数据。
// 以玩家看到的上一幅画面为本帧输入基准，队友与玩家动作读同一个惰性快照。
import * as THREE from 'three';
import type { EntityManager } from '../../entity/EntityManager';
import type { EntityBase } from '../../entity/EntityBase';
import type { SwarmSystem } from '../../systems/swarm/SwarmSystem';
import type { Visibility } from '../../services/visibility';
import type { BulletManager } from '../../services/combat/BulletManager';
import { aimRaycast, raySphereHit } from '../../services/combat/Targeting';
import { estimateRadius } from '../../services/physics/Collision';
import { BULLET_HIT_RADIUS } from '../../services/combat/BulletEntity';
import { resolveTargetLock, type TargetLock, type TargetLockRay } from '../../services/combat/TargetLock';
import { pickTerrainCursor, type SweepPoint } from '../../services/combat/TerrainSweep';
import { CROSSHAIR_CONVERGE_DIST, BULLET_LOCK_TURN } from './WorldConfig';

export type PlayerAimSelection = Readonly<TargetLock>;
export interface PlayerAimDeps {
  entities: EntityManager;
  swarm: SwarmSystem;
  player: EntityBase;
  entityByUid(uid:number): EntityBase|null|undefined;
  terrainAt(x:number,z:number):number|null;
  skipPhysics(e:EntityBase):boolean;
}
const WEAK_CURSOR_MARGIN=.35, WEAK_GAME_RADIUS=1, WEAK_GAME_RANGE=30, WEAK_GAME_TIME=.18;
export function gameCameraRay(camera:THREE.Camera):TargetLockRay {
  camera.updateMatrixWorld();
  const direction=camera.getWorldDirection(new THREE.Vector3());
  const position=camera.getWorldPosition(new THREE.Vector3());
  return {origin:{x:position.x,y:position.y,z:position.z},dir:{x:direction.x,y:direction.y,z:direction.z}};
}
function directionTo(from:SweepPoint,to:SweepPoint,fallback:SweepPoint){
  const x=to.x-from.x,y=to.y-from.y,z=to.z-from.z,len=Math.hypot(x,y,z);
  return {dir:len>1e-6?{x:x/len,y:y/len,z:z/len}:fallback,len};
}
export class PlayerAim {
  private ray:TargetLockRay|null=null;
  private vis:Visibility|null=null;
  private enabled=false;
  private selection:PlayerAimSelection|null|undefined;
  private groundPoint:SweepPoint|null=null;
  constructor(private readonly deps:()=>PlayerAimDeps){}
  beginFrame(camera:THREE.Camera|null,vis:Visibility|null,enabled:boolean){
    this.beginRay(camera?gameCameraRay(camera):null,vis,enabled);
  }
  /** Also used by the game's isolated selection regression page. */
  beginRay(ray:TargetLockRay|null,vis:Visibility|null,enabled=true){
    this.ray=ray;this.vis=vis;this.enabled=enabled;this.selection=undefined;this.groundPoint=null;
  }
  clear(){this.beginRay(null,null,false);}
  /** Only actual HUD selection is shared. Weak assist never appears here. */
  get locked():PlayerAimSelection|null {
    if(this.selection!==undefined)return this.selection;
    if(!this.enabled||!this.ray)return this.selection=null;
    const d=this.deps(),ray=this.ray;
    const lock=resolveTargetLock(d.entities,d.swarm,ray,d.player,CROSSHAIR_CONVERGE_DIST,d.skipPhysics,this.vis);
    // Terrain may be present visually before the corresponding physics partition.
    if(lock&&pickTerrainCursor(ray.origin,ray.dir,lock.distance,d.terrainAt))return this.selection=null;
    return this.selection=lock?Object.freeze({...lock}):null;
  }
  focusEntity():EntityBase|null {
    const selected=this.locked;if(!selected)return null;
    const e=selected.uid?this.deps().entityByUid(selected.uid)??selected.entity:selected.entity;
    return e&&!e.dead&&!e.tierStashed&&e.lifeState==='active'&&e.hp>0?e:null;
  }
  point():SweepPoint|null {
    const ray=this.ray;if(!ray)return null;
    const lock=this.locked;if(lock)return {x:lock.x,y:lock.y,z:lock.z};
    if(this.groundPoint)return this.groundPoint;
    const d=this.deps();
    const hit=aimRaycast(d.entities,{origin:ray.origin,dir:ray.dir,maxDist:CROSSHAIR_CONVERGE_DIST,exclude:d.player,filter:()=>false,skipPhysics:d.skipPhysics});
    const ground=pickTerrainCursor(ray.origin,ray.dir,Math.min(CROSSHAIR_CONVERGE_DIST,hit?.distance??Infinity),d.terrainAt);
    if(ground)return this.groundPoint=ground;
    if(hit&&Number.isFinite(hit.point.x)&&Number.isFinite(hit.point.y)&&Number.isFinite(hit.point.z))return this.groundPoint=hit.point;
    return this.groundPoint={x:ray.origin.x+ray.dir.x*CROSSHAIR_CONVERGE_DIST,y:ray.origin.y+ray.dir.y*CROSSHAIR_CONVERGE_DIST,z:ray.origin.z+ray.dir.z*CROSSHAIR_CONVERGE_DIST};
  }
  /** One game action, one authoritative selected actor or unmodified ground point. */
  plan(from:SweepPoint){
    const aim=this.point(),ray=this.ray;if(!aim||!ray)return null;
    const lock=this.locked,{dir,len}=directionTo(from,aim,ray.dir);
    const offset=Math.min(1.5,len*.5);
    let weakUid=0;
    // Selection help for fictional character sprites near this game's path only.
    // Do not widen the physical contact window or publish this as a HUD lock.
    if(!lock&&this.enabled&&len>1){
      const d=this.deps(),dist=Math.min(len,WEAK_GAME_RANGE);
      const path={origin:from,dir};
      const weak=resolveTargetLock(d.entities,d.swarm,path,d.player,dist,d.skipPhysics,this.vis,WEAK_CURSOR_MARGIN,WEAK_GAME_RADIUS);
      if(weak&&weak.uid>0&&weak.distance<dist&&!pickTerrainCursor(from,dir,weak.distance,d.terrainAt))weakUid=weak.uid;
    }
    return {aim,dir,offset,lock,weakUid,weakTime:weakUid?WEAK_GAME_TIME:0};
  }
  /** The established game's pooled animation/physics entity retains only its own captured identity. */
  updateProjectiles(dt:number,bullets:BulletManager){
    const deps=this.deps();
    bullets.forEachActive(b=>{
      if(!b.isActive||b.camp!=='player')return;
      const hard=b.lockUid>0;
      if(!hard&&(!b.weakAimUid||b.weakAimTime<=0))return;
      const uid=hard?b.lockUid:b.weakAimUid;
      const clear=()=>{if(hard)b.lockUid=0;else b.clearWeakAim();};
      const e=deps.entityByUid(uid);let p:SweepPoint,gameRadius=BULLET_HIT_RADIUS;
      if(e&&!e.dead&&e.hp>0&&!e.tierStashed){
        if(e.canBeHitBy?.(deps.player)===false){clear();return;}
        if(!hard&&(!e.visible||e.lifeState!=='active'||e.entity.kind!=='enemy')){clear();return;}
        p={x:e.position.x,y:e.aimAnchorY(),z:e.position.z};
        if(e.collisionVolume)gameRadius=estimateRadius(e.collisionVolume.shape);
      }else {const i=deps.swarm.agentIndexByUid(uid);if(i<0||deps.swarm.pool.hp[i]<=0||(!hard&&!deps.swarm.agentTargetable(i,this.vis))){clear();return;}
        p={x:deps.swarm.agentX(i),y:deps.swarm.agentAimY(i),z:deps.swarm.agentZ(i)};}
      const pos=b.entity.position,{dir,len}=directionTo(pos,p,{x:0,y:0,z:0});
      if(len<1.2){if(!hard)b.clearWeakAim();return;}
      const v=b.velocity;
      if(Math.hypot(v.x,v.y,v.z)<1e-3){if(!hard)b.clearWeakAim();return;}
      if(v.x*dir.x+v.y*dir.y+v.z*dir.z<=0){clear();return;}
      if(hard){b.steerToward(p.x,p.y,p.z,BULLET_LOCK_TURN,dt);return;}
      // Game-only weak selection expires when the live character leaves the same
      // narrow sprite-selection corridor; never scan for a replacement mid-flight.
      const travel=directionTo({x:0,y:0,z:0},v,{x:0,y:0,z:0}).dir;
      if(raySphereHit(pos,travel,p,Math.min(WEAK_GAME_RADIUS,gameRadius+WEAK_CURSOR_MARGIN))===null){clear();return;}
      const tick=Math.min(dt,b.weakAimTime);
      b.steerToward(p.x,p.y,p.z,BULLET_LOCK_TURN*.18,tick);
      b.weakAimTime-=tick;if(b.weakAimTime<=1e-6)b.clearWeakAim();
    });
  }
}
