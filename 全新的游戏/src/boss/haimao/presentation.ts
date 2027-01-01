import type { Scene,Camera } from 'three';
import type { FxBeamHandle,FxStudioHandle } from '../../fx';
import { renderManager } from '../../services/render/RenderManager';
import { PLAYER_RANGE_M, type Frame,type Point,type CombatSignal } from '@haimao/contract';
import type { HaimaoEntity } from './haimaoEntity';
import type { SceneAdapter } from './sceneAdapter';
import { PaperModel, paperTextures } from './paperModel';
import './night.css';

const moves:Record<string,string> = {
  crouch:'冲刺蓄力', charge:'冲刺蓄力', approach:'掠空', aim:'冲撞预警', strike:'冲撞',
  equip:'取武器', jump:'大跳', hop:'小跳', scatter:'重组', converge:'重组',
  swordWave:'剑气', bombThrow:'投弹', punch:'直拳', elbow:'肘击', swordSlash:'挥砍',
};

export class HaimaoView {
  private root=document.createElement('div');
  private status=document.createElement('span');
  private detail=document.createElement('span');
  private hp=document.createElement('i');
  private marker?:FxStudioHandle;
  private warning?:FxBeamHandle;
  private shots=new Map<number,FxStudioHandle>();
  private latest?:Frame;
  private attached=false;
  private visible=true;

  static async create(scene:Scene,adapter:SceneAdapter) {
    const model=new PaperModel(adapter,await paperTextures());
    return new HaimaoView(scene,adapter,model);
  }
  private constructor(private scene:Scene, private adapter:SceneAdapter,private model:PaperModel) {
    this.root.className='night-haimao';
    const name=document.createElement('strong');
    name.textContent='海猫';
    const bar=document.createElement('div');
    bar.append(this.hp);
    this.root.append(name,this.status,this.detail,bar);
  }
  setVisible(v:boolean) {
    this.visible=v;
    this.root.hidden=!v;
    this.model.root.visible=v&&!!this.latest;
  }

  update(dt:number,_camera:Camera,f:Frame|undefined,actor:HaimaoEntity,d:number,speed:number) {
    if(!this.attached) {
      this.scene.add(this.model.root);
      document.body.append(this.root);
      this.attached=true;
    }
    const ratio=actor.hp/actor.maxHp;
    this.hp.style.transform='scaleX('+ratio+')';
    const state=f?(moves[f.attack??f.motion]??'追击'):'入场';
    const label=state+'  ·  '+Math.ceil(actor.hp)+' / '+actor.maxHp;
    if(this.status.textContent!==label) this.status.textContent=label;
    const detail=Math.ceil(d)+' m  ·  移速 '+Math.round(speed*100)+'%'+(d>PLAYER_RANGE_M?'  ·  射程外':'');
    if(this.detail.textContent!==detail) this.detail.textContent=detail;
    this.detail.dataset.slow=String(speed<1);
    if(!f || !this.visible)return;
    this.model.update(f.pose,dt,this.adapter.groundY(actor.position));
    if(f===this.latest)return;
    this.latest=f;
    const fx=renderManager.fxRuntime;
    if(!fx)return;
    const w=f.warning;
    if(w && (w.kind==='dash'||w.kind==='swordWave')) {
      const start=this.adapter.world(w.from),end=this.adapter.world(w.to);
      if(!this.warning?.active) this.warning=fx.spawn({kind:'beam',groupId:'sentinel-beam',start,end,
        lifetime:.65,width:w.kind==='dash'?2:.65,originSize:.2,hitSize:.25});
      else this.warning.setEndpoints(start,end);
    } else { this.warning?.dispose(); this.warning=undefined; }
    if(w && (w.kind==='jump'||w.kind==='bombThrow'||w.kind==='dash')) {
      const at=this.adapter.world(w.to);
      if(!this.marker?.active) this.marker=fx.spawn({kind:'studio',groupId:'bloom',...at,space:'ground',scale:1.55});
      else this.marker.setPosition(at.x,at.y,at.z);
    } else { this.marker?.dispose(); this.marker=undefined; }
    for(const [id,shot] of this.shots) if(!f.projectiles.some(p=>p.id===id)) {
      shot.dispose();
      this.shots.delete(id);
    }
    for(const shot of f.projectiles) {
      const at=this.adapter.world(shot),prev=this.shots.get(shot.id);
      if(prev?.active)prev.setPosition(at.x,at.y,at.z);
      else this.shots.set(shot.id,fx.spawn({kind:'studio',groupId:shot.kind==='bomb'?'bomber-embers':'lunar',
        ...at, scale:shot.kind==='bomb'?.65:1.3,angle:Math.atan2(shot.vz,shot.vx)*180/Math.PI}));
    }
  }

  wound(bone:number,point:Point) {
    this.model.wound(bone,point);
  }

  event(s:CombatSignal) {
    const fx=renderManager.fxRuntime;
    if(!fx)return;
    const at=this.adapter.world(s.at);
    if(s.type==='hit') fx.spawn({kind:'studio',groupId:'field-hit-turret',...at,y:at.y+1,scale:.9});
    else if(s.type==='reassemble') fx.spawn({kind:'studio',groupId:'bloom',...at,y:at.y+1.5,scale:2});
    else if(s.type==='explode' && s.kind==='bombThrow') fx.spawn({kind:'explosion',...at,radius:4.65});
    else fx.spawn({kind:'studio',groupId:s.kind==='swordWave'?'lunar':'field-fire-fireball',...at,scale:1});
  }
  dispose() {
    this.root.remove();
    this.marker?.dispose();
    this.warning?.dispose();
    for(const shot of this.shots.values())shot.dispose();
    this.shots.clear();
    this.model.dispose();
  }
}
