import * as THREE from 'three';
import {FxRuntime} from '../../fx';
import {FieldEffects,type ShotEffects} from '../../services/fx/FieldEffects';
import {getCloudNoiseFrame} from '../../services/fx/cloudNoise';
import {BulletRenderer,type BulletInstanceSource} from '../../services/render/BulletRenderer';
import {BulletEntity} from '../../services/combat/BulletEntity';
import {BulletVisual} from '../../services/combat/BulletVisual';
import {loadAssetCached} from '../../services/fx/AssetCache';
import {PLAYER_BULLET_SPEED} from '../../modes/world/WorldConfig';
import type {SpaceOpenOptions,SpaceProjectilePresentation} from './SpaceTypes';

type Shot=BulletInstanceSource&{position:THREE.Vector3;velocity:THREE.Vector3;isActive:boolean;end:THREE.Vector3;remaining:number;impact:boolean};
const CAPACITY=24;
/** Same field effects/player projectile renderer in every arena. Live instances
 * belong to this scene; textures/editor definitions are borrowed from the world. */
export class SpaceCombatEffects{
  readonly runtime:FxRuntime;
  private readonly field:FieldEffects;
  private readonly gun:ShotEffects;
  private readonly shots:Shot[]=Array.from({length:CAPACITY},()=>({position:new THREE.Vector3(),velocity:new THREE.Vector3(),end:new THREE.Vector3(),isActive:false,remaining:0,impact:false}));
  private presentation:SpaceProjectilePresentation|null=null;
  private disposed=false;
  private cursor=0;
  firedCount=0;
  impactCount=0;
  constructor(scene:THREE.Scene,opts:SpaceOpenOptions){
    this.runtime=opts.fxSource?.runtime(scene)??new FxRuntime({scene,renderer:opts.renderer,studioViewportHeight:()=>opts.renderer.domElement.height,studioCloud:getCloudNoiseFrame});
    this.field=new FieldEffects(this.runtime,scene,()=>!this.disposed);
    this.gun=this.field.gun('player');
    if(opts.fxSource)this.presentation=opts.fxSource.projectiles(scene,CAPACITY);
    else{
      // Standalone preview uses the actual game artwork and renderer too. It owns
      // its bake since there is no live world bullet manager to borrow.
      void loadAssetCached('/fx/bullets/维什戴尔子弹.scene.zip',{baseFormat:'u8'}).then(asset=>{
        if(this.disposed)return;
        const visual=new BulletVisual(opts.renderer,asset,{isolatedFluid:true});visual.init();
        const render=new BulletRenderer(scene,CAPACITY,BulletEntity.computeWorldSize(asset));
        render.setTexture(visual.getTexture());
        const fd=asset.getFrameRenderData?.(0);
        if(fd){render.setDistort({enabled:fd.distortEnabled,amplitude:fd.distortAmplitude,frequency:fd.distortFrequency,speed:fd.distortSpeed,rotation:fd.distortRotation});render.setTextureRotation(fd.textureRotation??0);}
        this.presentation={texture:visual.getTexture(),sync:(dt,sources,camera)=>{if(this.shots.some(q=>q.isActive))visual.step(dt);render.sync(sources,camera);},dispose:()=>{render.dispose();visual.dispose();}};
      }).catch(e=>console.warn('[子空间] 加载子弹表现失败:',e));
    }
  }
  get ready(){return !!this.presentation;}
  get projectileTexture(){return this.presentation?.texture??null;}
  fire(from:THREE.Vector3,to:THREE.Vector3,impact:boolean){
    let s=this.shots.find(v=>!v.isActive);
    if(!s){s=this.shots[this.cursor++%CAPACITY];this.gun.recycle(s);}
    s.position.copy(from);s.end.copy(to);s.velocity.subVectors(to,from);
    s.remaining=s.velocity.length()/PLAYER_BULLET_SPEED;
    s.velocity.normalize().multiplyScalar(PLAYER_BULLET_SPEED);s.impact=impact;s.isActive=true;
    this.firedCount++;
    this.gun.fired(s,{dirX:s.velocity.x,dirY:s.velocity.y,dirZ:s.velocity.z});
    // The score uses confirmed hits; play the authored impact at that exact
    // position now, not at an invented position after the target has moved.
    if(impact){this.gun.hit(s,to);this.impactCount++;}
  }
  update(dt:number,camera:THREE.Camera){
    for(const s of this.shots){
      if(!s.isActive)continue;
      s.remaining-=dt;
      if(s.remaining<=0){s.position.copy(s.end);s.isActive=false;this.gun.recycle(s);}
      else s.position.addScaledVector(s.velocity,dt);
    }
    this.presentation?.sync(dt,this.shots,camera);
    this.runtime.update(dt,camera);
  }
  dispose(){if(this.disposed)return;this.disposed=true;this.presentation?.dispose();this.presentation=null;this.field.dispose();this.runtime.dispose();}
}
