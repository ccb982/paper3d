import { advanceCooldown } from '../../services/SimClock';
import * as THREE from 'three';
import {AllyBase} from '../../entity/ally/AllyBase';
import type {EntityBase} from '../../entity/EntityBase';
import type {EntityManager} from '../../entity/EntityManager';
import {FTXQuad} from '../../services/render/FTXQuad';
import type {FtxAsset} from '../../vendor/player/FtxAsset';
import {loadFtxCached} from '../../services/fx/AssetCache';
import {applyDamage} from '../../services/combat/DamagePipeline';
import {queryFinalStats} from '../../services/combat/FinalStats';
import type {SwarmSystem} from '../swarm/SwarmSystem';
import type {FxRuntime,FxPoint} from '../../fx';
import {allySystem} from './AllySystem';
import type {EquipmentLayer} from '../itemPlayback/EquipmentLayer';
import {createMortonMaskLayer,MORTON_SPIN_RAD_PER_SECOND,applyMortonSpin} from '../itemPlayback/MortonAppearance';
import {RABBIT_MASK_ID} from '../../services/render/FtxRegion';

export const MORTON=Object.freeze({
  asset:'/fx/莫尔顿.ftx3.gz', attackRange:12, attackInterval:1.2,
  attackRatio:.35, blastRatio:1.6, rabbitBlastBonus:.5, radius:5, maxActive:48, spin:MORTON_SPIN_RAD_PER_SECOND,
});
type Spawn={point:FxPoint;copies:number; rabbitMasks:number};
const liveEnemy=(e:EntityBase)=>e.camp==='enemy'&&e.hp>0&&!e.dead&&!e.tierStashed&&e.lifeState==='active';
const near=(a:FxPoint,b:FxPoint)=>Math.abs(a.y-b.y)<=3&&(a.x-b.x)**2+(a.z-b.z)**2<=MORTON.radius**2;

/** Neutral damageable summon; reuses the ally target list, not the persistent placement system. */
export class Morton extends AllyBase {
  override stationary=true;
  override readonly playerTargetable=true;
  private spinAngle=0;
  private pendingBlast=false;
  private maskLayer:EquipmentLayer|null=null;
  private maskBackLayer:EquipmentLayer|null=null;
  constructor(em:EntityManager,scene:THREE.Scene,asset:FtxAsset,point:FxPoint,
    readonly copies:number,readonly rabbitMasks:number,private readonly attack:(m:Morton)=>boolean) {
    super(em,scene,asset,{...point,scale:1.8,physics:{type:'fixed',options:{shape:{type:'ball',radius:.88}}}});
    this.camp='neutral';this.itemId='morton';this.hp=this.maxHp=1;
    this.billboard=false; // True local-axis spin, not camera-facing roll.
    this.collisionVolume={shape:{type:'ball',radius:.88},offsetY:0};
    this.lodExempt=false;
    this.spinAngle=(this.entity.id*.618)% (2*Math.PI);
    const host=(this.renderer as FTXQuad).meshObject;
    if(host)applyMortonSpin(host,this.spinAngle);
    if(rabbitMasks>0&&host){
      // Same original FTX/UV crop as player equipment. Own normalized face anchor.
      this.maskLayer=createMortonMaskLayer(scene,host);
      const rear=new THREE.Group();rear.name='morton:rear-face';rear.rotation.y=Math.PI;host.add(rear);
      this.maskBackLayer=createMortonMaskLayer(scene,rear,1,1,0,true);
      void this.maskLayer.apply([RABBIT_MASK_ID]);void this.maskBackLayer.apply([RABBIT_MASK_ID]);
    }
  }
  override createRenderer(scene:THREE.Scene){
    const source=this.anim!.source as FtxAsset,quad=new FTXQuad(scene,source),frame=source.getFtxFrame(0);
    quad.setAnchorBottom(false);
    const mat=quad.meshObject?.material;
    if(mat&&!Array.isArray(mat)){mat.side=THREE.DoubleSide;mat.needsUpdate=true;}
    if(frame)quad.setFrameMapping({width:frame.width,height:frame.height},frame.bbox);
    return quad;
  }
  override render(camera:THREE.Camera){super.render(camera);if(this.visible){this.maskLayer?.update(0,camera);this.maskBackLayer?.update(0,camera);}}
  override dispose(){this.maskLayer?.dispose();this.maskBackLayer?.dispose();this.maskLayer=this.maskBackLayer=null;super.dispose();}
  blastDamage(playerAttack:number){return Math.max(1,Math.round(playerAttack*MORTON.blastRatio*this.multiplier*(1+this.rabbitMasks*MORTON.rabbitBlastBonus)));}
  override hitAnchorY(){return this.position.y;}
  override aimAnchorY(){return this.position.y;}
  override canBeHitBy(source:EntityBase|null){return this.hp>0&&!!source&&(source.camp==='player'||source.camp==='enemy');}
  override updateSupportAura(_dt:number,_active=true){} // one-hit relic, independent of deployment aura
  override attackDamage(){return Math.max(1,Math.round((this.owner?queryFinalStats(this.owner).attackPower:1)*MORTON.attackRatio*this.multiplier));}
  get multiplier(){return 1+.25*Math.max(0,this.copies-1);}
  get triggered(){return this.pendingBlast;}
  override onTakeDamage(dmg:number,source:EntityBase|null){
    if(dmg<=0||!this.canBeHitBy(source))return;
    // Mark immediately, but settle the blast outside the physics collision callback.
    this.hp=0;this.pendingBlast=true;
  }
  protected think(dt:number){
    if(this.hp<=0)return;
    this.spinAngle=(this.spinAngle+dt*MORTON.spin)%(2*Math.PI);
    const host=(this.renderer as FTXQuad|null)?.meshObject;
    if(host)applyMortonSpin(host,this.spinAngle);
    this.attackCd=advanceCooldown(this.attackCd,dt);
    if(this.attackCd<=0){this.attackCd=this.attack(this)?MORTON.attackInterval:.28;}
  }
  override get minimapInfo(){return {kind:'decoration',moving:false,hideOnMap:true};}
}

export class MortonSystem {
  private asset:FtxAsset|null=null;
  private loading=false;
  private readonly pending:Spawn[]=[];
  private readonly active:Morton[]=[];
  private serial=0;
  private flash(fx:FxRuntime|null,at:FxPoint,groupId:string,scale:number,space:'billboard'|'ground'='billboard'){
    fx?.spawn({kind:'studio',groupId,...at,scale,space,seed:++this.serial});
  }
  preload(){
    if(this.asset||this.loading)return;
    this.loading=true;
    void loadFtxCached(MORTON.asset).then(asset=>{this.asset=asset;}).catch(e=>console.error('Morton FTX',e)).finally(()=>{this.loading=false;});
  }
  enqueue(point:FxPoint,copies:number,rabbitMasks=0){
    if(copies<=0||![point.x,point.y,point.z].every(Number.isFinite))return;
    this.pending.push({point:{...point},copies,rabbitMasks:Math.max(0,Math.floor(rabbitMasks))});this.preload();
  }
  get count(){return this.active.length;}
  private remove(m:Morton){
    allySystem.remove(m);
    if(m.lifeState==='active')m.retire('despawned');
  }
  private attack(em:EntityManager,swarm:SwarmSystem,fx:FxRuntime|null,m:Morton):boolean {
    const p=m.position,r=MORTON.attackRange;
    let d2=r*r,best:EntityBase|null=null,agent=-1;
    for(const e of em.querySphere(p.x,p.z,r)){
      if(!liveEnemy(e)||Math.abs(e.hitAnchorY()-p.y)>3)continue;
      const d=(e.position.x-p.x)**2+(e.position.z-p.z)**2;
      if(d<d2){d2=d;best=e;}
    }
    for(let i=0;i<swarm.count;i++){
      if(!swarm.agentAlive(i)||Math.abs(swarm.agentAimY(i)-p.y)>3)continue;
      const d=(swarm.agentX(i)-p.x)**2+(swarm.agentZ(i)-p.z)**2;
      if(d<d2){d2=d;agent=i;best=null;}
    }
    if(!best&&agent<0)return false;
    const point=best?{x:best.position.x,y:best.hitAnchorY(),z:best.position.z}:{x:swarm.agentX(agent),y:swarm.agentAimY(agent),z:swarm.agentZ(agent)};
    const damage=m.attackDamage();
    if(best)applyDamage(damage,m,best,{type:'magic',ignoreDefense:true,hitPoint:point});
    else swarm.damageAgent(agent,damage,true);
    fx?.spawn({kind:'beam',groupId:'morton-magic-beam',start:p,end:point,width:.26,originSize:.55,hitSize:.8,lifetime:.26});
    this.flash(fx,point,'morton-magic-hit',1.35);
    return true;
  }
  update(em:EntityManager,scene:THREE.Scene,owner:EntityBase,swarm:SwarmSystem,fx:FxRuntime|null){
    // Resolve existing blasts first; kills enqueue new summons without mutating the active iteration.
    for(let i=this.active.length-1;i>=0;i--){
      const m=this.active[i];
      if(m.lifeState!=='active'){this.active.splice(i,1);continue;}
      if(!m.triggered)continue;
      const p={...m.position},damage=m.blastDamage(queryFinalStats(owner).attackPower);
      this.active.splice(i,1);this.remove(m);
      this.flash(fx,p,'morton-magic-burst',MORTON.radius,'billboard');
      this.flash(fx,{x:p.x,y:p.y-.9+.06,z:p.z},'morton-ground-wave',MORTON.radius,'ground');
      // Magical damage only; never crater/burn terrain.
      for(const e of em.querySphere(p.x,p.z,MORTON.radius)){
        if(liveEnemy(e)&&near(p,{...e.position,y:e.hitAnchorY()}))applyDamage(damage,owner,e,{type:'magic',ignoreDefense:true,hitPoint:p});
      }
      for(let j=0;j<swarm.count;j++)if(swarm.agentAlive(j)&&near(p,{x:swarm.agentX(j),y:swarm.agentAimY(j),z:swarm.agentZ(j)}))swarm.damageAgent(j,damage,true);
    }
    if(!this.asset)return;
    for(const {point,copies,rabbitMasks} of this.pending.splice(0)){
      if(this.active.length>=MORTON.maxActive){const oldest=this.active.shift();if(oldest)this.remove(oldest);}
      // Death location stays on its own floor. Sprite center and sphere are at the same point.
      const p={x:point.x,y:point.y+.94,z:point.z};
      const m=new Morton(em,scene,this.asset,p,copies,rabbitMasks,(a)=>this.attack(em,swarm,fx,a));m.owner=owner;
      this.active.push(m);allySystem.add(m);
    }
  }
  clear(){
    this.pending.length=0;
    for(const m of this.active)this.remove(m);
    this.active.length=0;
  }
}
