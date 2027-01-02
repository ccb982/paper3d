import type { Scene,Camera } from 'three';
import { HaimaoEffects } from './haimaoEffects';
import { renderManager } from '../../services/render/RenderManager';
import { PLAYER_RANGE_M, type Frame,type Point,type Target,type CombatSignal } from '@haimao/contract';
import type { HaimaoEntity } from './haimaoEntity';
import type { SceneAdapter } from './sceneAdapter';
import { PaperModel, paperTextures } from './paperModel';
import './night.css';

const moves:Record<string,string> = {
  crouch:'冲刺蓄力', charge:'冲刺蓄力', approach:'掠空', aim:'冲撞预警', strike:'冲撞',
  equip:'取武器', jump:'大跳', hop:'小跳', scatter:'重组', converge:'重组', down:'倒地',
  walk:'追击', wait_ready:'调整姿势',wait_stop:'收步',idle:'寻找路线',stand:'站稳',cooldown:'收招',
  brake:'减速',settle:'落地',knife:'取剑',bomb:'取原石',
  swordWave:'剑气', bombThrow:'投掷原石', punch:'直拳', elbow:'肘击', swordSlash:'挥砍',
};

function describeAction(f?:Frame):string {
  if(!f) return '入场';
  if(f.attack) {
    const name=moves[f.attack]??'攻击';
    if(f.stage==='recover')return '收招';
    if(f.attack==='swordWave')return f.motion==='walk'?'行走蓄剑':'剑气蓄力';
    return name;
  }
  const key=f.motion==='idle'||f.motion==='equip' ? f.stage : f.motion;
  return moves[key]??moves[f.motion]??'追击';
}

export class HaimaoView {
  private root=document.createElement('div');
  private status=document.createElement('span');
  private detail=document.createElement('span');
  private hp=document.createElement('i');
  private effects?:HaimaoEffects;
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
    if(!v)this.effects?.clear();
    this.visible=v;
    this.root.hidden=!v;
    this.model.root.visible=v&&!!this.latest;
  }

  update(dt:number,camera:Camera,f:Frame|undefined,actor:HaimaoEntity,focus:Target,d:number,speed:number) {
    if(!this.attached) {
      this.scene.add(this.model.root);
      document.body.append(this.root);
      this.attached=true;
    }
    const ratio=actor.hp/actor.maxHp;
    this.hp.style.transform='scaleX('+ratio+')';
    const state=describeAction(f);
    const label=state+'  ·  '+Math.ceil(actor.hp)+' / '+actor.maxHp;
    if(this.status.textContent!==label) this.status.textContent=label;
    const detail=focus==='ship' ? '锁定舰船  ·  '+Math.ceil(d)+' m'
      : '锁定玩家  ·  '+Math.ceil(d)+' m  ·  移速 '+Math.round(speed*100)+'%'+(d>PLAYER_RANGE_M?'  ·  射程外':'');
    if(this.detail.textContent!==detail) this.detail.textContent=detail;
    this.detail.dataset.slow=String(focus==='player' && speed<1);
    if(!f || !this.visible)return;
    this.model.update(f.pose,dt,this.adapter.groundY(actor.position),f.projectiles);
    this.latest=f;
    const fx=renderManager.fxRuntime;
    if(fx) {
      this.effects??=new HaimaoEffects(fx,this.adapter);
      this.effects.update(camera,f,actor,focus,this.model.weapons.anchors(camera));
    }
  }

  wound(bone:number,point:Point) {
    this.model.wound(bone,point);
  }

  event(s:CombatSignal) {
    if(this.visible)this.effects?.event(s);
  }
  defeat() {
    if(this.visible)this.effects?.defeat();
  }
  dispose() {
    this.root.remove();
    this.effects?.clear();
    this.model.dispose();
  }
}
