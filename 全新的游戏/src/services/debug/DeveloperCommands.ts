import type { GameSession } from '../../core/Session';
import { SaveSystem } from '../../core/SaveSystem';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import type { DialogueGrant } from '../../systems/dialogue/DialogueSystem';
import items from '../../config/items.json';
import { RELIC_ITEM_CONFIG } from '../../config/relics';

export type DeveloperKind = 'item' | 'relic' | 'quota';
export type DeveloperBoss = 'priestess' | 'haimao';
export type DeveloperDisaster = 'meteor' | 'blizzard' | 'stop';
export interface DeveloperOption { id:string; name:string; kind:DeveloperKind; type:string }
export const developerOptions:readonly DeveloperOption[] = [
  ...items.items.map(x=>({id:x.id,name:x.name,kind:'item' as const,type:x.type})),
  ...Object.values(RELIC_ITEM_CONFIG).filter(x=>x.kind!=='boss').map(x=>({id:x.id,name:x.name,kind:'relic' as const,type:'relic'})),
  {id:'quota',name:'制造配额',kind:'quota',type:'quota'},
];
const storageKey='paper3d_developer_mode';
let enabled=false;
try{enabled=localStorage.getItem(storageKey)==='1';}catch{}
let open=false;
export const developerEnabled=()=>enabled;
export const isDeveloperPanelOpen=()=>open;
export function setDeveloperEnabled(value:boolean){
  enabled=value;
  if(!value)open=false;
  try{localStorage.setItem(storageKey,value?'1':'0');}catch{}
}
export function setDeveloperPanelOpen(value:boolean){open=enabled&&value;}

export interface DeveloperResult {ok:boolean; message:string}
export function grantDeveloperReward(session:GameSession,manager:ItemManager,kind:DeveloperKind,id:string,count:number,feedback?:(g:DialogueGrant)=>void):DeveloperResult {
  if(!enabled)return {ok:false,message:'开发者模式未开启'};
  const opt=developerOptions.find(x=>x.id===id&&x.kind===kind);
  if(!opt||!Number.isSafeInteger(count)||count<1||count>99999)return {ok:false,message:'请选择有效物品及数量（1–99999）'};
  if(kind==='item'){
    const result=manager.grantItem(id,count,'developer');
    if(!result.ok)return {ok:false,message:'背包已满，未添加'};
    feedback?.({kind:'item',id,count,success:true});
    SaveSystem.save(session);
    const dest={player:'玩家背包',ship:'飞船仓库',base:'基地仓库'}[result.layer??'player'];
    return {ok:true,message:opt.name+' × '+count+' → '+dest};
  }
  if(kind==='relic'){
    const owned=session.outOfRun.owned;
    owned[id]=(owned[id]??0)+count;
    feedback?.({kind:'relic',id,count,success:true});
  }else session.production.quota+=count;
  SaveSystem.save(session);
  return {ok:true,message:opt.name+' × '+count+' 已添加'};
}
