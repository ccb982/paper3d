import type {Scene} from 'three';
import type {FxRuntime,FxStudioHandle} from '../../fx';
import type {Visibility} from '../../services/visibility';
import {VolcanicEncounter} from './VolcanicEncounter';
import {effectSystem} from '../../services/combat/EffectSystem';
import {SnowSurface} from '../../services/map/SnowSurface';
import {RegionalTerrainFx} from '../../services/fx/RegionalTerrainFx';
import type {EntityBase} from '../../entity/EntityBase';

import type {ChunkGroundHost} from '../../services/map/decor/MapEntityDecorBase';
import {COURT,HOIST_Z,SHEAVE_Y} from '../../services/map/decor/RegionalLandmarks';
import {buildFixture, releaseFixture} from '../../services/map/decor/RegionalFixtures';
import type {RegionalSite} from '../../services/map/RegionalSites';
import type {DisasterWorld} from './DisasterEncounter';

interface World extends Pick<DisasterWorld,'swarm'|'entities'|'player'|'chunks'|'fires'|'raster'|'notice'>{
  scene:Scene; host:ChunkGroundHost;
}
type Point={x:number;y:number;z:number};
type State=ReturnType<typeof initial>;
interface Device extends ReturnType<typeof buildFixture>,Point {
  id:string; focus?:FxStudioHandle; practice:number; cx:number; cz:number; guided:boolean;
  t:RegionalSite; s:State; body?:number; truck?:number; hold:number; side:number; beat:number;
}
const initial=()=>({active:0,cool:0,rest:0,spent:false,direction:0,fuel:24,mode:0,armed:0});
const distance2=(a:Point,b:Point)=>(a.x-b.x)**2+(a.z-b.z)**2;
const along=(d:Device,x:number,z:number)=>(x-d.x)*d.t.dx+(z-d.z)*d.t.dz;
const across=(d:Device,x:number,z:number)=>(x-d.x)*d.t.dz-(z-d.z)*d.t.dx;
const direction=(x:number,z:number)=>['北','东北','东','东南','南','西南','西','西北'][(Math.round(Math.atan2(x,-z)*4/Math.PI)+8)%8];
function nearShot(a:Point,b:Point,d:Device){
  const x=b.x-a.x,y=b.y-a.y,z=b.z-a.z;
  const t=Math.max(0,Math.min(1,((d.x-a.x)*x+(d.y+.68-a.y)*y+(d.z-a.z)*z)/(x*x+y*y+z*z||1)));
  return (a.x+x*t-d.x)**2+(a.z+z*t-d.z)**2<1.05 && Math.abs(a.y+y*t-d.y-.68)<.76;
}

/** Day-local mechanisms. Only inspect already resident data, never request
 * a chunk to populate a landmark. State outlives its graphics and collider. */
export class RegionalEncounter {
  private live=new Map<string,Device>();
  private memory=new Map<string,State>();
  private target?:Device;
  private actors:EntityBase[]=[];
  private boosted=new Set<EntityBase & {terrainTempo:number}>();
  private scanIn=0;
  private sampleIn=0;
  private music:Device[]=[];
  private lastEnemy=new Map<number,Point>();
  prompt='';
  private effects:RegionalTerrainFx;
  private cover?:SnowSurface;
  readonly volcano:VolcanicEncounter;
  constructor(private w:World){
    this.effects=new RegionalTerrainFx(w.raster,k=>w.chunks.water.blockLevelOf(k));
    this.volcano=new VolcanicEncounter(w,this.effects);
    if(w.raster.snow){
      w.raster.snow.active=true;
      w.player.snow=w.raster.snow;
      this.cover=new SnowSurface(w.raster,w.scene,(cx,cz)=>w.chunks.snowLighting(cx,cz));
    }
  }
  breach(x:number,z:number,hitY?:number){return this.volcano.breach(x,z,hitY);}
  step(p:Point){this.effects.powder(p);}
  snowContact(a:Point,b:Point,impact:boolean){
    const p=this.w.raster.snow.shoot(a,b,impact);
    if(p)this.effects.powder(p,true);
    return p;
  }
  present(dt:number,fx:FxRuntime|null,vis:Visibility|null){
    this.volcano.present();
    this.cover?.update(dt,this.w.player.position);
    this.effects.present(dt,fx,vis,this.w.player.position,this.live.values());
  }

  private detach(d:Device){
    this.effects.detach(d);
    if(d.body!==undefined)this.w.host.destroyGround(d.body);
    if(d.truck!==undefined)this.w.host.destroyGround(d.truck);
    releaseFixture(d.root);
  }
  private collider(d:Device){
    const {t,s}=d;
    if(d.body!==undefined){this.w.host.destroyGround(d.body);d.body=undefined;}
    const make=(u:number,v:number,w:number,h:number,l:number)=>{
      d.body=this.w.host.createPropBody?.(d.x+u*t.dz+v*t.dx,d.y+h*.5,d.z-u*t.dx+v*t.dz,
        w*.5,h,{hz:l*.5,yaw:d.root.rotation.y})??undefined;
    };
    if(t.kind==='winch'&&!s.spent)make(0,0,3.7,3.3,.31);
    if(t.kind==='cart'&&!s.active)make(0,s.spent?3:0,1.9,1.28,2.36);
    if(t.kind==='kjerag'&&s.fuel>18)make(-1.39,0,.26,1.74,2.8);
    if(t.kind==='pithead')make(0,-.55,2.52,1.8,1.85);
    if(t.kind==='fan')make(0,0,3.13,3.4,.56);
  }
  private stream(p:Point){
    const seen=new Set<string>(),cx=Math.floor(p.x/60),cz=Math.floor(p.z/60);
    for(let a=cx-2;a<=cx+2;a++)for(let b=cz-2;b<=cz+2;b++){
      const cd=this.w.raster.getChunkData(a,b);
      if(!cd?.regionalSites)continue;
      for(const t of cd.regionalSites){
        const lx=t.index%15*4+2,lz=Math.floor(t.index/15)*4+2;
        const offset=t.bankPost?1.42:0;
        const x=a*60+lx+t.dz*offset,z=b*60+lz-t.dx*offset,y=t.y;
        const id=x+'/'+z+'/'+t.kind;
        if((p.x-x)**2+(p.z-z)**2>108**2||cd.levels[lz*60+lx]>=2)continue;
        seen.add(id);
        if(this.live.has(id))continue;
        const s=this.memory.get(id)??initial();
        const d:Device={...buildFixture(t),id,t,s,x,y,z,hold:0,side:0,beat:0,practice:0,cx:0,cz:0,guided:false};
        d.root.position.set(x,y,z);
        this.collider(d);
        if(t.hopper){
          const {dx,dz}=t.hopper;
          d.truck=this.w.host.createPropBody?.(x+dx*8,y+.9,z+dz*8,1,1.8,{hz:1.31,yaw:Math.atan2(dx,dz)})??undefined;
        }
        this.live.set(id,d);
        this.w.scene.add(d.root);
      }
    }
    for(const [id,d] of this.live)if(!seen.has(id)){
      this.detach(d);this.live.delete(id);
    }
  }
  /** CombatSystem clips the real player trajectory to its first terrain hit.
   * In particular, a fast round cannot skip a plug between simulation ticks. */
  onShot(from:Point,to:Point){
    for(const d of this.live.values()){
      if(d.t.kind!=='siesta'||d.s.spent||!nearShot(from,to,d))continue;
      d.s.spent=true;d.s.armed=1.5;
      this.effects.cue(d,'siesta-pressure',0,1.07,0,1.48);
      this.w.notice('岩塞开裂，离开热缝！',2);
      return;
    }
  }
  nearHeater(x:number,y:number,z:number){
    for(const d of this.live.values())if(d.t.kind==='kjerag'&&d.s.mode&&Math.abs(d.y-y)<2.8&&
      (d.x-x)**2+(d.z-z)**2<16)return true;
    return false;
  }
  private tempo=(x:number,y:number,z:number)=>{
    for(const d of this.music){
      const v=along(d,x,z);
      if(v>=0&&v<=8&&Math.abs(across(d,x,z))<1.3&&Math.abs(d.y-y)<2.4)return 1-.2*d.s.mode;
    }
    return 1;
  };
  private clearTempo(){
    for(const e of this.boosted)e.terrainTempo=1;
    this.boosted.clear();
    if(this.w.swarm.terrainTempo===this.tempo)this.w.swarm.terrainTempo=undefined;
  }
  private sample(){
    this.clearTempo();
    const radar:Device[]=[],tracks:Device[]=[];
    for(const d of this.live.values()){
      if(d.t.kind==='aegir'&&d.s.active>0)radar.push(d);
      if(d.t.kind==='columbia'&&d.s.mode&&!d.s.spent)tracks.push(d);
    }
    if(!this.music.length&&!tracks.length&&!radar.length){this.lastEnemy.clear();return;}
    if(this.music.length)this.w.swarm.terrainTempo=this.tempo;
    const next=new Map<number,Point>();
    const scan=(id:number,p:Point)=>{
      for(const d of radar){
        if(Math.abs(p.y-d.y)>4||distance2(d,p)>42**2)continue;
        const old=this.lastEnemy.get(id);
        next.set(id,{x:p.x,y:p.y,z:p.z});
        if(!old||distance2(old,p)<.0025)continue;
        d.s.direction=Math.atan2(p.x-d.x,p.z-d.z);
        if(!d.s.mode){
          this.w.notice('水镜回波 · '+direction(p.x-d.x,p.z-d.z)+'岸有移动',2);
          this.effects.cue(d,'aegir-echo',across(d,p.x,p.z)<0?-1.37:1.37,2.67,0,1.06);
        }
        d.s.mode=1;
      }
      for(const d of tracks){
        const s=d.s,v=along(d,p.x,p.z);
        if(s.spent||v<1||v>8.8||Math.abs(across(d,p.x,p.z)-s.mode*.97)>.91||Math.abs(p.y-d.y)>2)continue;
        s.spent=true;s.active=.65;
        this.w.notice('试验配重已释放',2);
        // Sweep both materialized enemies and distant agents in the chosen lane.
        this.sweep(d);
      }
    };
    this.w.entities.fillBasesInto(this.actors);
    for(const e of this.actors){
      if(e.dead||e.tierStashed||e.lifeState!=='active')continue;
      const p=e.position;
      if(this.music.length && 'terrainTempo' in e && typeof e.terrainTempo==='number'){
        const factor=this.tempo(p.x,p.y,p.z);
        if(factor!==1){
          const unit=e as EntityBase & {terrainTempo:number};
          unit.terrainTempo=factor;this.boosted.add(unit);
        }
      }
      if(e.camp==='enemy'&&!(e as {isAir?:boolean}).isAir)scan(e.entity.id,p);
    }
    const swarm=this.w.swarm;
    if(radar.length||tracks.length)for(let i=0;i<swarm.count;i++)if(swarm.agentAlive(i)&&!swarm.pool.isAir[i])
      scan(-1-swarm.agentUid(i),{x:swarm.agentX(i),y:swarm.agentY(i),z:swarm.agentZ(i)});
    this.lastEnemy=next;
  }
  private sweep(d:Device){
    const {dx,dz}=d.t;
    this.effects.cue(d,'columbia-rail',d.s.mode*.97,.19,1.22,1.15);
    const onTrack=(x:number,y:number,z:number)=>Math.abs(d.y-y)<2&&Math.abs(across(d,x,z)-d.s.mode*.97)<.94&&
      along(d,x,z)>.8&&along(d,x,z)<9;
    for(const e of this.actors){
      const p=e.position;
      if(e.camp!=='enemy'||e.dead||e.tierStashed||!onTrack(p.x,p.y,p.z))continue;
      if(e.receiveImpact)e.receiveImpact({kind:'character',point:p,impulse:{x:dx*48,y:6,z:dz*48}});
      else if(e.entity.rigidBody)this.w.entities.physics?.applyImpulse(e.entity.rigidBody.handle,dx*48,6,dz*48);
    }
    const swarm=this.w.swarm,p=swarm.pool;
    for(let i=0;i<p.count;i++){
      if(!swarm.agentAlive(i)||p.isAir[i]||!onTrack(p.x[i],p.y[i],p.z[i]))continue;
      const delta=Math.min(2,9-along(d,p.x[i],p.z[i]));
      p.x[i]+=dx*delta;p.z[i]+=dz*delta;
    }
  }
  private label(d:Device):string{
    const s=d.s;
    if(s.cool>0||s.spent)return '';
    switch(d.t.kind){
      case 'rim':case 'survey':return '压下勘探杆';
      case 'victoria':return '敲响警钟，侦听来敌';
      case 'columbia':return s.mode<0?'切换右轨':s.mode?'收回道岔':'启用左轨';
      case 'kjerag':return s.fuel>0?(s.mode?'关闭暖炉':'点燃暖炉')+' · '+Math.ceil(s.fuel)+' 秒':'';
      case 'iberia':return '转动浅滩引航灯';
      case 'pithead':return '提起矿斗';
      case 'cart':return '释放矿车';
      case 'winch':return '提升侧廊闸门';
      case 'fan':return '启动通风机，查看回程方向';
      default:return '';
    }
  }
  interact(){
    const d=this.target;
    if(!d||!this.label(d))return false;
    const {s,t,x,y,z}=d,w=this.w;
    switch(t.kind){
      case 'rim':case 'survey':{
        this.effects.cue(d,'rim-drill',0,.26,.57,1.67);
        const q=w.chunks.queryPropsNear(x,z,52,'depleted_crystal',
          (px,py,pz)=>Math.abs(py-y)<4&&w.raster.canApproach(px,pz));
        if(q)s.direction=Math.atan2(q.x-x,q.z-z);
        w.notice(q?'矿脉在'+direction(q.x-x,q.z-z)+'侧':'附近没有探到同层矿脉',3);
        s.active=q?8:0;s.cool=15;break;
      }
      case 'victoria':{
        this.effects.cue(d,'victoria-bell',0,2.54,0,1.93);
        let dist=64**2,bearing='';
        const listen=(a:number,b:number,c:number)=>{
          const r=(a-x)**2+(c-z)**2;
          if(r<dist&&Math.abs(b-y)<5){dist=r;bearing=direction(a-x,c-z);}
        };
        w.entities.fillBasesInto(this.actors);
        for(const e of this.actors)if(!e.dead&&!e.tierStashed&&e.camp==='enemy')
          listen(e.position.x,e.position.y,e.position.z);
        for(let i=0;i<w.swarm.count;i++)if(w.swarm.agentAlive(i)&&!w.swarm.pool.isAir[i])
          listen(w.swarm.agentX(i),w.swarm.agentY(i),w.swarm.agentZ(i));
        w.notice(bearing?'警钟回响 · '+bearing+'侧有敌军':'警钟回响 · 城内暂时安静',3);
        s.active=3;s.cool=18;break;
      }
      case 'iberia':{
        for(let i=4;i<=t.reach;i+=4){
          const a=x+i*t.dx,b=z+i*t.dz;
          if(!w.raster.getChunkData(Math.floor(a/60),Math.floor(b/60))||Math.abs(w.raster.surfaceHeightAt(a,b)-y)>.75){
            w.notice('引航灯熄灭 · 浅滩未确认',2);return true;
          }
        }
        d.beat=0;s.active=12;s.cool=12;w.notice('浅滩通往'+direction(t.dx,t.dz)+'岸',3);break;
      }
      case 'columbia':
        s.mode=s.mode===0?-1:s.mode===-1?1:0;
        if(s.mode)this.effects.cue(d,'columbia-shunt',s.mode*.41,1.44,.33,.91);
        w.notice(s.mode<0?'左轨就绪':s.mode?'右轨就绪':'道岔空挡',2);break;
      case 'kjerag':s.mode=1-s.mode;break;
      case 'pithead':
        s.active=9;s.cool=12;d.beat=0;
        w.notice('提升机启动 · 矿斗正在上升',2);break;
      case 'cart':case 'winch':s.spent=true;s.active=1.2;this.collider(d);break;
      case 'fan':this.effects.cue(d,'rim-dust',0,.58,.62,1.8);s.active=10;s.cool=18;w.notice('回程标记在'+direction(t.dx,t.dz)+'侧',3);break;
    }
    this.memory.set(d.id,s);
    this.prompt='';this.target=undefined;
    return true;
  }
  private practice(d:Device,dt:number,p:Point,free:boolean,u:number,v:number){
    const player=this.w.player,s=d.s;
    const r2=u*u+(v-COURT)**2;
    const onFloor=free&&Math.abs(p.y-d.y)<.48&&!player.rideVehicle&&!player.airborne&&!player.fallen&&
      !player.isClimbing&&!player.isTerrainClimbing&&!player.controller?.isAirborne();
    if(r2>16)d.guided=false;
    if(onFloor&&r2<3.36**2&&!d.guided){
      d.guided=true;
      this.w.notice(s.rest?'乐庭休止 · '+Math.ceil(s.rest)+' 秒后恢复':'在阵心站稳 3 秒，修炼共鸣',2.4);
    }
    const inside=onFloor&&r2<1.17**2&&!s.rest;
    if(d.practice>0&&(!inside||(d.cx-p.x)**2+(d.cz-p.z)**2>.22**2)){
      d.practice=0;this.effects.stopCue(d.focus);d.focus=undefined;
    }
    if(inside&&dt>0){
      const last=d.practice;
      if(!last){d.cx=p.x;d.cz=p.z;}
      d.practice+=dt;
      // Do not play a full chord on every frame of a crossing or interruption.
      if(last<.22&&d.practice>=.22&&d.practice<3)
        d.focus=this.effects.cue(d,'leithanien-focus',0,.17,COURT,1.95);
      if(d.practice>=3-1e-8){
        effectSystem.addEffect(player,{id:'leithanien-practice',source:'aura',duration:30,
          stackMode:'refresh',label:'乐庭共鸣',flat:{attackSpeed:20}});
        d.practice=0;s.rest=60;
        this.effects.cue(d,'leithanien-concord',0,.22,COURT,3.8,true);
        this.w.notice('共鸣修炼完成 · 攻速 +20 点，持续 30 秒',3);
      }else if(Math.floor(last)!==Math.floor(d.practice)){
        this.w.notice('乐庭共鸣 · 保持站立 '+Math.ceil(3-d.practice)+' 秒',1.1);
      }
    }
    if(d.sigil){
      const power=Math.max(d.practice/3,Math.max(0,s.rest-59));
      d.sigil.rotation.y+=dt*(.137+1.63*power);
      d.sigil.position.y=.136+.024*Math.sin(5*d.sigil.rotation.y)+.67*power;
      d.sigil.scale.setScalar(1+power*.33);
    }
  }
  private update(d:Device,dt:number,p:Point,free:boolean){
    const {t,s,part}=d;
    const near=Math.abs(p.y-d.y)<2.5&&distance2(p,d)<3.6**2;
    if(near&&free&&this.label(d)&&(!this.target||distance2(p,d)<distance2(p,this.target)))this.target=d;
    const running=s.active>0;
    if(t.kind==='kjerag'){
      if(s.mode){
        const cold=s.fuel>18;
        s.fuel=Math.max(0,s.fuel-dt);
        if(s.fuel===0)s.mode=0;
        if(cold&&s.fuel<=18){
          this.collider(d);
          this.effects.cue(d,'kjerag-thaw',-1.39,.42,0,1.91);
        }
      }
      part.visible=s.fuel>18;
      if(d.heat)d.heat.visible=!!s.mode;
    }else if(t.kind==='leithanien'||t.kind==='aegir'){
      const organ=t.kind==='leithanien',u=across(d,p.x,p.z),v=along(d,p.x,p.z);
      const side=organ?Math.abs(u)>.17&&Math.abs(u)<1.62&&v>-.09&&v<1.68?Math.sign(u):0:distance2(d,p)<1.66?1:0;
      if(side!==d.side)d.hold=0;
      d.side=side;
      d.hold=near&&side&&free&&!s.cool?d.hold+dt:0;
      if(d.hold>=(organ?.5:1)){
        s.mode=organ?side:0;s.active=organ?8:3;s.cool=organ?20:30;d.hold=0;d.beat=0;this.sampleIn=0;
        if(!organ){
          this.effects.waterCue(d,'aegir-scan',4,2.25);d.beat=1;
        }
        this.w.notice(organ?(side<0?'短管快拍 · 移速 +20%':'长管慢拍 · 移速 −20%'):'水镜正在扫查岸线',2);
      }
      if(organ){
        this.practice(d,dt,p,free,u,v);
        part.position.x=s.active?s.mode*.83:0;
        if(d.heat){
          d.heat.visible=!!s.active;
          d.heat.position.z=1.69+((8-s.active)/(s.mode<0?.66:1.32)%1)*6.21;
        }
        if(s.active){
          this.music.push(d);
          const fast=s.mode<0,period=fast?.66:1.32;
          if((d.beat-=dt)<=0){
            this.effects.cue(d,fast?'leithanien-fast':'leithanien-slow',s.mode*1.02,fast?3.15:4.09,-.93,1.12);
            d.beat=period;
          }
        }
      }else{
        if(s.active&&d.beat<3&&3-s.active>=d.beat){
          this.effects.waterCue(d,'aegir-scan',4,2.25);d.beat++;
        }
        if(d.heat)d.heat.visible=!!s.active;
        part.position.y=s.active?-.08:0;
        part.rotation.y=s.active?(s.mode?s.direction-d.root.rotation.y:-s.active*Math.PI*2):0;
      }
    }else if(t.kind==='siesta'){
      if(s.armed>0){
        const prev=s.armed;
        let sections=0;
        s.armed=Math.max(0,s.armed-dt);
        part.position.y=Math.sin(s.armed*32)*.054;
        if(!s.armed){
          this.effects.cue(d,'siesta-eruption',0,.23,0,2.54);
          s.active=3;d.beat=3;
        }
        // The warning and the hazard use the very same five samples. Stop
        // before a missing chunk or a drop, even when a long frame skips a cue.
        for(let i=0;i<=4;i++){
          const v=i*1.75,x=d.x+t.dx*v,z=d.z+t.dz*v;
          const r=this.w.raster;
          if(!r.getChunkData(Math.floor(x/60),Math.floor(z/60)))break;
          const y=r.surfaceHeightAt(x,z);
          if(!Number.isFinite(y)||Math.abs(y-d.y)>.55)break;
          const threshold=1.5-.245*i;
          if(s.armed<threshold)sections=i+1;
          if(s.armed&&prev>=threshold&&s.armed<threshold)this.effects.cue(d,'siesta-fault',0,y-d.y+.06,v,.97,true);
          if(!s.armed)this.w.fires.ignite(x,d.y,z,1.13,undefined,0,3);
        }
        d.exposeFault?.(sections);
      }else if(d.beat>0&&!running){
        d.beat=0;this.effects.cue(d,'siesta-cooling',0,.22,0,1.85);
      }
      part.visible=!s.spent||s.armed>0;
      if(d.heat)d.heat.visible=s.active>0||s.armed>0;
    }else if(t.kind==='pithead'){
      const lift=Math.max(0,Math.min(1,(9-s.active)/3.6,s.active/3.6));
      const bottom=.36-t.reach;
      part.position.y=bottom+(2.11-bottom)*lift*lift*(3-2*lift);
      if(d.heat)d.heat.scale.y=SHEAVE_Y-1.69-part.position.y;
      if(running&&s.active<=5.4&&d.beat===0){
        d.beat=1;
        this.effects.cue(d,'rim-hoist',0,part.position.y+1.24,HOIST_Z,1.71);
        this.w.notice('矿斗到顶 · 沿折返矿道下行可采集矿石',2.5);
      }
    }else if(t.kind==='cart'){
      part.position.z=s.spent?3-2.5*s.active:0;
      if(s.spent&&!running&&d.body===undefined)this.collider(d);
    }else if(t.kind==='winch'){
      part.scale.y=s.spent?.17+.83*s.active/1.2:1;
      part.position.y=(1-part.scale.y)*4.63;
    }
    else if(t.kind==='fan'){part.position.y=1.8;if(running)part.rotation.z+=dt*8;}
    else if(t.kind==='victoria')part.rotation.z=running?.23*Math.sin(10*s.active):0;
    else if(t.kind==='columbia'){
      part.visible=!!s.mode&&(!s.spent||running);
      part.position.x=s.mode*.97;part.position.z=s.spent?8.3-s.active*11:1.15;
      if(d.heat){d.heat.visible=part.visible;d.heat.position.x=part.position.x;}
    }else if(t.kind==='iberia'){
      if(running){
        // Re-check the approach and far bank after explosions or streaming.
        for(let v=4;v<=t.reach;v+=4){
          const x=d.x+v*t.dx,z=d.z+v*t.dz,r=this.w.raster;
          if(!r.getChunkData(Math.floor(x/60),Math.floor(z/60))||Math.abs(r.surfaceHeightAt(x,z)-d.y)>.75){
            s.active=0;break;
          }
        }
        if(s.active){
          const n=t.reach/4-1;
          const step=Math.floor((12-s.active)/.32)%(n+6);
          if(step<n&&d.beat!==step+1)this.effects.waterCue(d,'iberia-guide',(step+1)*4,1.12);
          d.beat=step+1;
        }
      }
      part.visible=!!s.active;
    }
    else part.rotation.y=running?s.direction-d.root.rotation.y:0;
  }
  scan(dt:number,free:boolean){
    const p=this.w.player.position;
    this.volcano.scan(dt,free&&!this.w.player.dead);
    if((this.scanIn-=dt)<=0){this.stream(p);this.scanIn=.4;}
    this.target=undefined;this.music.length=0;
    for(const s of this.memory.values()){
      s.rest=Math.max(0,s.rest-dt);
      s.cool=Math.max(0,s.cool-dt);s.active=Math.max(0,s.active-dt);
    }
    for(const [id,d] of this.live){
      this.update(d,dt,p,free&&!this.w.player.dead);
      const s=d.s;
      if(s.rest||s.cool||s.spent||s.mode||s.fuel<24)this.memory.set(id,s);
    }
    if((this.sampleIn-=dt)<=0){this.sample();this.sampleIn=.12;}
    this.prompt=this.target?this.label(this.target):'';
  }
  leave(){
    this.volcano.clear();
    this.cover?.clear();
    this.w.raster.snow?.forget(this.w.player);
    this.effects.clear();
    for(const d of this.live.values())this.detach(d);
    this.live.clear();this.lastEnemy.clear();this.clearTempo();this.music.length=0;
    this.target=undefined;this.prompt='';this.scanIn=0;
  }
  dispose(){
    this.leave();this.cover?.dispose();this.memory.clear();this.actors.length=0;
    if(this.w.raster.snow){
      this.w.raster.snow.active=false;
      this.w.player.snow=undefined;
    }
  }
}
