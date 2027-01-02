import { createButton } from './Button';
import { VISITORS } from '../../config/visitors';
import {listSpaces,getSpace} from '../../minigames/spaces';
import { developerEnabled, developerOptions, isDeveloperPanelOpen, setDeveloperEnabled, setDeveloperPanelOpen, type DeveloperKind, type DeveloperBoss, type DeveloperDisaster, type DeveloperResult } from '../../services/debug/DeveloperCommands';

interface DeveloperDeps {
  canOpen:()=>boolean;
  grant:(kind:DeveloperKind,id:string,count:number)=>DeveloperResult;
  disaster:(kind:DeveloperDisaster)=>DeveloperResult;
  canDisaster:()=>boolean;
  canNpc:()=>boolean;
  spawnNpc:(id:string)=>Promise<DeveloperResult>;
  canBoss:()=>boolean;
  enterBoss:(boss:DeveloperBoss)=>DeveloperResult;
  canSpace:()=>boolean;
  enterSpace:(spaceId:string)=>DeveloperResult;
}
export interface DeveloperUi { setAvailable(v:boolean):void; setEnabled(v:boolean):void; open():void; close():void; }

export function createDeveloperPanel(deps:DeveloperDeps):DeveloperUi {
  let available=false;
  const launcher=createButton({label:'DEV',size:'sm',style:'secondary',onClick:()=>open()});
  launcher.id='developer-launcher';
  launcher.title='开发者面板 (F8，关闭面板不会停用模式)';
  launcher.style.cssText+=';position:fixed;right:8px;top:40%;z-index:1190;display:none;pointer-events:auto;opacity:.9';
  const mask=document.createElement('div');
  mask.id='developer-panel';
  mask.style.cssText='position:fixed;inset:0;z-index:1210;display:none;place-items:center;background:#080a0dbb;pointer-events:auto';
  const card=document.createElement('section');
  card.setAttribute('role','dialog');card.setAttribute('aria-label','开发者面板');card.setAttribute('aria-modal','true');
  card.style.cssText='width:min(560px,94vw);max-height:88vh;overflow:auto;box-sizing:border-box;background:#f6f6f7;color:#24272b;border:2px solid #20252b;box-shadow:0 18px 70px #0009;padding:16px;display:grid;gap:12px;font:14px Microsoft YaHei,sans-serif';
  const header=document.createElement('div');
  header.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:8px;border-bottom:1px solid #bbb;padding-bottom:10px';
  const title=document.createElement('strong');title.textContent='DEVELOPER / 开发者工具';title.style.cssText='font-size:17px;letter-spacing:1px';
  const closeButton=createButton({label:'关闭 ×',size:'sm',style:'secondary',onClick:()=>close()});
  closeButton.id='developer-close';header.append(title,closeButton);
  const hint=document.createElement('div');hint.textContent='测试操作直接修改当前存档。道具不扣材料或配额；天灾执行真实预警、伤害和地形变化。';
  hint.style.cssText='font-size:12px;color:#59616a;line-height:1.6';
  const kind=document.createElement('select');kind.id='developer-kind';kind.setAttribute('aria-label','奖励类别');
  for(const [value,label] of [['item','道具 / 材料'],['relic','遗物'],['quota','制造配额']]){const o=new Option(label,value);kind.add(o);}
  const search=document.createElement('input');search.id='developer-search';search.placeholder='按名称或 ID 搜索';search.setAttribute('aria-label','搜索物品');
  const entry=document.createElement('select');entry.id='developer-item';entry.setAttribute('aria-label','选择奖励');
  const count=document.createElement('input');count.id='developer-count';count.type='number';count.min='1';count.max='99999';count.value='1';count.setAttribute('aria-label','数量');
  for(const el of [kind,search,entry,count])el.style.cssText='min-width:0;width:100%;box-sizing:border-box;border:1px solid #c0c3c7;background:white;color:#25292d;padding:8px;font:14px Microsoft YaHei,sans-serif';
  const grid=document.createElement('div');grid.style.cssText='display:grid;grid-template-columns:1fr 1fr;gap:8px';
  const add=createButton({label:'添加',onClick:()=>report(deps.grant(kind.value as DeveloperKind,entry.value,Number(count.value)))});
  add.id='developer-add';
  grid.append(kind,search,entry,count,add);
  const heading=document.createElement('strong');heading.textContent='天灾调试';
  const row=document.createElement('div');row.style.cssText='display:flex;flex-wrap:wrap;gap:8px';
  const meteor=createButton({label:'召唤陨石群',style:'secondary',onClick:()=>report(deps.disaster('meteor'))});meteor.id='developer-meteor';
  const blizzard=createButton({label:'召唤暴风雪',style:'secondary',onClick:()=>report(deps.disaster('blizzard'))});blizzard.id='developer-blizzard';
  const stop=createButton({label:'结束天灾',style:'secondary',onClick:()=>report(deps.disaster('stop'))});stop.id='developer-stop';
  row.append(meteor,blizzard,stop);
  const weatherHint=document.createElement('small');weatherHint.textContent='落地后可用。结束天灾会停止后续伤害，已造成的破坏保留。';
  const bossHeading=document.createElement('strong');bossHeading.textContent='首领战调试';
  const bossRow=document.createElement('div');bossRow.style.cssText=row.style.cssText;
  const priestess=createButton({label:'普瑞赛斯 · 四维空间',style:'secondary',onClick:()=>enterBoss('priestess')});
  const haimao=createButton({label:'海猫 · 夜战',style:'secondary',onClick:()=>enterBoss('haimao')});
  priestess.id='developer-boss-priestess';haimao.id='developer-boss-haimao';
  bossRow.append(priestess,haimao);
  const bossHint=document.createElement('small');bossHint.style.lineHeight='1.5';
  const npcHeading=document.createElement('strong');npcHeading.textContent='NPC 调试';
  const npcRow=document.createElement('div');npcRow.style.cssText='display:grid;grid-template-columns:1fr auto;gap:8px';
  const npc=document.createElement('select');npc.id='developer-npc';npc.setAttribute('aria-label','选择 NPC');npc.style.cssText=entry.style.cssText;
  for(const v of VISITORS)npc.add(new Option(v.name+' · '+v.id,v.id));
  let spawningNpc=false;
  const spawnNpc=createButton({label:'生成 NPC',style:'secondary',onClick:()=>{void spawnSelectedNpc();}});
  spawnNpc.id='developer-spawn-npc';npcRow.append(npc,spawnNpc);
  const npcHint=document.createElement('small');npcHint.textContent='落地：召唤到玩家附近驻足。舰内：直接登舰。重复召唤同一 NPC 不产生副本。';
  async function spawnSelectedNpc(){
    if(spawningNpc||!deps.canNpc())return;
    spawningNpc=true;spawnNpc.disabled=true;npc.disabled=true;
    report({ok:true,message:'正在加载 NPC…'});
    try{report(await deps.spawnNpc(npc.value));}
    catch(e){report({ok:false,message:'NPC 生成失败'});}
    finally{spawningNpc=false;spawnNpc.disabled=npc.disabled=!deps.canNpc();}
  }
  const spaceHeading=document.createElement('strong');spaceHeading.textContent='战场子空间';
  const spaceRow=document.createElement('div');spaceRow.style.cssText='display:flex;flex-wrap:wrap;gap:8px';
  const spaceButtons=listSpaces().map(id=>{
    const button=createButton({label:'进入'+(getSpace(id)?.title??id),style:'secondary',onClick:()=>enterSpace(id)});
    button.id='developer-space-'+id;spaceRow.append(button);return button;
  });
  const spaceHint=document.createElement('small');spaceHint.textContent='直接通过调试面板进入已注册战场子空间（不改变大世界位置）。';
  const status=document.createElement('div');status.id='developer-status';status.setAttribute('role','status');status.style.cssText='min-height:18px;color:#285a3a;font-size:13px';
  const returnButton=createButton({label:'返回游戏（F8）',style:'primary',size:'sm',onClick:()=>close()});
  returnButton.id='developer-return';
  const footer=document.createElement('div');footer.style.cssText='display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap';
  const modeState=document.createElement('small');modeState.textContent='开发者模式已开启 · 返回游戏不影响下次打开';modeState.style.color='#285a3a';
  footer.append(modeState,returnButton);
  card.append(header,hint,grid,bossHeading,bossRow,bossHint,heading,row,weatherHint,npcHeading,npcRow,npcHint,spaceHeading,spaceRow,spaceHint,status,footer);mask.append(card);
  document.body.append(launcher,mask);
  function report(r:DeveloperResult){status.textContent=r.message;status.style.color=r.ok?'#285a3a':'#b52e31';}
  function enterBoss(boss:DeveloperBoss) {
    const r=deps.enterBoss(boss);
    if (!r.ok) { report(r); return; }
    close();
  }
  function enterSpace(id:string){
    const r=deps.enterSpace(id);
    if(!r.ok){report(r);return;}
    close();
  }
  function refreshList(){
    const before=entry.value,q=search.value.trim().toLowerCase();
    entry.replaceChildren();
    for(const o of developerOptions)if(o.kind===kind.value && (!q||o.name.toLowerCase().includes(q)||o.id.toLowerCase().includes(q)))entry.add(new Option(o.name+' · '+o.id,o.id));
    if(Array.from(entry.options).some(o=>o.value===before))entry.value=before;
    add.disabled=entry.options.length===0;
  }
  kind.addEventListener('change',()=>{search.value='';refreshList();});
  search.addEventListener('input',refreshList);
  function sync(){launcher.style.display=available&&developerEnabled()?'block':'none';}
  function open(){
    if(!available||!developerEnabled()||!deps.canOpen()||isDeveloperPanelOpen())return;
    setDeveloperPanelOpen(true);mask.style.display='grid';status.textContent='';
    meteor.disabled=blizzard.disabled=stop.disabled=!deps.canDisaster();
    spawnNpc.disabled=npc.disabled=spawningNpc||!deps.canNpc();
    for(const button of spaceButtons)button.disabled=!deps.canSpace();
    priestess.disabled=haimao.disabled=!deps.canBoss();
    bossHint.textContent=haimao.disabled?'当前无法切换首领。请先结束战斗、转场或子空间。'
      :'直接落地开战，不授予通关标记。海猫在场时不能起飞或返航。';
    refreshList();
    if(document.pointerLockElement)document.exitPointerLock();
  }
  function close(){setDeveloperPanelOpen(false);mask.style.display='none';}
  function setEnabled(v:boolean){setDeveloperEnabled(v);if(!v)close();sync();}
  // The dialog owns its own inputs. Let native select/input defaults work, but do not bubble into gameplay.
  for(const el of [mask,launcher])for(const event of ['pointerdown','mousedown','click','mousemove','pointermove','wheel','contextmenu','keydown'])el.addEventListener(event,e=>e.stopPropagation());
  mask.addEventListener('click',e=>{if(e.target===mask)close();});
  window.addEventListener('keydown',e=>{
    if(!available)return;
    // Explicit recovery shortcut: after accidentally disabling in the field, no return to base is needed.
    if(e.code==='F8'&&e.shiftKey&&!developerEnabled()){
      e.preventDefault();e.stopImmediatePropagation();
      if(!e.repeat&&deps.canOpen()){setEnabled(true);open();}
      return;
    }
    if(!developerEnabled())return;
    if(e.code==='F8'){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat){if(isDeveloperPanelOpen())close();else open();}return;}
    if(isDeveloperPanelOpen()&&e.code==='Escape'){e.preventDefault();e.stopImmediatePropagation();close();}
    else if(isDeveloperPanelOpen()&&!mask.contains(e.target as Node))e.stopImmediatePropagation();
  },true);
  refreshList();sync();
  return {setAvailable(v){available=v;if(!v)close();sync();},setEnabled,open,close};
}
