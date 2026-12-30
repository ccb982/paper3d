import type { Scene } from 'three';
import type {EntityManager} from '../../entity/EntityManager';
import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import type { Player } from '../../entity/player/Player';
import type { RasterMap } from '../../services/map/RasterMap';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import { ChestField, chestName, canUnlockChest, chestRewards, inChestRange, openChest, type WorldChest } from '../../systems/world/WorldChests';
import {RELIC_ITEM_CONFIG} from '../../config/relics';
import type {DialogueGrant} from '../../systems/dialogue/DialogueSystem';
import { WorldChestView } from '../../entity/WorldChestView';

export class ChestEncounter {
  private field:ChestField;
  private view:WorldChestView;
  private nearby?:WorldChest;
  private enabled=false;
  constructor(scene:Scene,private session:GameSession,map:RasterMap,private items:ItemManager,em:EntityManager,
    private player:Player,private notify:(text:string)=>void,private onGrant?:(g:DialogueGrant)=>void) {
    this.field=new ChestField(session,map);this.view=new WorldChestView(scene,em);
  }
  get nodes(){ return this.enabled?this.field.nodes:undefined; }
  get prompt(){
    const c=this.nearby;if(!c)return '';
    return chestName(c)+(c.opened?' · 已领取':canUnlockChest(this.session,c)?(c.kind==='kaltsit'?' · 消耗 AMA-10的毛 ×1':' · 开启'):' · 权限校验');
  }
  scan(dt:number,interactive:boolean){
    this.enabled=true;const p=this.player.position;this.field.scan(dt,p);
    this.nearby=interactive&&!this.player.dead&&!this.player.controlLocked
      ?this.field.nodes.filter(n=>inChestRange(n,p)).sort((a,b)=>Math.hypot(a.x-p.x,a.z-p.z)-Math.hypot(b.x-p.x,b.z-p.z))[0]:undefined;
    this.view.update(this.field.nodes,dt);
  }
  interact(){
    const c=this.nearby;
    if(!this.enabled||!c||this.player.dead||this.player.controlLocked)return false;
    const r=openChest(this.session,this.items,c,this.player.position,s=>SaveSystem.save(s));
    switch(r){
      case 'out_of_range': return false;
      case 'locked':
        this.notify('权限不足，无法开启。需要 AMA-10的毛。　维维美：老女人！走了这么多年，连个箱子还要查权限！');break;
      case 'already_open': this.notify('这个物资箱已领取。');break;
      case 'full':this.notify('仓库已满，物资未领取。');break;
      case 'save_failed':this.notify('存档失败，物资未领取，请重试。');break;
      case 'unavailable':this.notify('宝箱奖励配置不可用，未消耗钥匙。');break;
      case 'opened':{
        const rewards=chestRewards(this.session.meta.seed,c);
        const loot=rewards.map(r=>(r.kind==='relic'?RELIC_ITEM_CONFIG[r.itemId]?.name:this.items.getArchetype(r.itemId)?.name)??r.itemId)
          .map((name,i)=>name+' ×'+rewards[i].count).join('、');
        for(const r of rewards)this.onGrant?.({kind:r.kind==='relic'?'relic':'item',id:r.itemId,count:r.count,success:true});
        this.notify((c.kind==='kaltsit'?'校验通过，已消耗 AMA-10的毛 ×1。凯尔希曾在大地上行走多年，这些是她留下的遗物和补给。　':'道具和补给已领取。　')+loot);
        break;
      }
    }
    return true;
  }
  leave(){this.enabled=false;this.nearby=undefined;this.view.update([],0);}
  dispose(){this.leave();this.view.dispose();}
}
