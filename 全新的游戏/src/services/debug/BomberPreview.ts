import * as THREE from 'three';
import { ENEMY_BY_ID, enemyAssetUrl } from '../../config/enemyRoster';
import type { FxRuntime } from '../../fx';
import { BOMBER_BLAST } from '../../systems/ai/aiconfig';
import { BomberBursts } from '../combat/BomberBursts';
import { loadFtxCached } from '../fx/AssetCache';
import { SceneFirePool } from '../fx/SceneFirePool';
import { FTXQuad } from '../render/FTXQuad';

const floor=-2.3;
const ground=()=>floor;
const emptySwarm={count:0,agentAlive:()=>false,agentX:()=>0,agentY:()=>0,agentZ:()=>0,damageAgent:()=>0};

/** 仅供特效验收页。走实战的爆炸、下坠及火场通道，不创建角色或结算伤害。 */
export class BomberPreview {
  private readonly def=ENEMY_BY_ID.get('bomber')!;
  private readonly bursts=new BomberBursts();
  private readonly fires=new SceneFirePool();
  private readonly grid=new THREE.GridHelper(22,22,0x396275,0x233847);
  private unit?:FTXQuad;
  private frames=1;
  private fired=false;
  private cause:'fuse'|'destroyed'='destroyed';
  private elapsed=0;

  constructor(scene:THREE.Scene,private readonly fx:FxRuntime){
    this.grid.position.y=floor;
    this.grid.visible=false;
    scene.add(this.grid);
    void loadFtxCached(enemyAssetUrl(this.def),{baseFormat:'u8'}).then(asset=>{
      this.frames=Math.max(1,asset.frameCount);
      const unit=this.unit=new FTXQuad(scene,asset);
      unit.setScaleKeepAspect(this.def.scale);
      unit.setAnchorBottom(true);
      unit.setVisible(false);
    }).catch(err=>console.warn('爆炸飞行怪预览素材加载失败',err));
  }

  reset(cause?:'fuse'|'destroyed'){
    this.bursts.clear();
    this.fires.clear();
    this.unit?.setVisible(false);
    this.grid.visible=!!cause;
    if(cause)this.cause=cause;
    this.fired=false;
    this.elapsed=0;
  }

  update(dt:number){
    this.elapsed+=dt;
    const t=this.elapsed;
    if(!this.fired){
      const y=floor+(this.def.airAltitude??1.8)+.095*Math.sin(6*t);
      const x=-.48*Math.max(0,1-t/.5)**2;
      const detonate=.55+(this.cause==='fuse'?BOMBER_BLAST.fuse:0);
      if(t<detonate){
        this.unit?.setVisible(true);
        this.unit?.setPosition(x,y);
        this.unit?.render({frameIndex:Math.floor(t*12)%this.frames});
      }else{
        this.fired=true;
        this.unit?.setVisible(false);
        this.bursts.enqueue(this.cause,x,y,0,this.def.attackPower);
      }
    }
    this.bursts.update(dt,opts=>{
      if(opts.type==='aoe')this.fx.spawn({kind:'explosion',x:opts.x,y:opts.y,z:opts.z,radius:opts.radius});
    },emptySwarm,ground,this.fires,this.fx);
    this.fires.update(dt,this.fx);
    return t<(this.cause==='fuse'?2.4:3.1);
  }
}
