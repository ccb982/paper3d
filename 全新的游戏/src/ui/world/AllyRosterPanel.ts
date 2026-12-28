import type { AllyHud, AllyHudEntry } from '../../services/ui/AllyHud';
import { ALLY_WATCH_COUNT } from '../../services/ui/AllyHud';
import { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import { createBackButton } from '../components/BackButton';

const kindLabel = (a: AllyHudEntry) => a.dormant ? '休眠 · 接近后激活' : a.kind === 'placed' ? '放置物' : '随行装备';
const number = (v?: number) => typeof v==='number' && Number.isFinite(v) ? Number(v.toFixed(1)).toString() : '—';
const percent = (v?: number) => typeof v==='number' && Number.isFinite(v) ? number(v*100)+'%' : '—';
const text = (el: HTMLElement, value: string) => { if(el.textContent!==value)el.textContent=value; };
function node<K extends keyof HTMLElementTagNameMap>(tag:K, cls:string, value=''):HTMLElementTagNameMap[K]{
  const el=document.createElement(tag); el.className=cls; if(value)el.textContent=value;return el;
}
interface RosterRow { el: HTMLButtonElement; info: HTMLElement; hp: HTMLElement; fill: HTMLElement; pinned: HTMLElement; }
type Filter = 'all' | 'following' | 'placed';

/** Read-only details; only the eight HUD presentation slots are editable. */
export class AllyRosterPanel {
  readonly root = node('section','ally-roster-page');
  private readonly overview = node('span','ally-roster-overview');
  private readonly list = node('div','ally-roster-list');
  private readonly detail = node('div','ally-roster-detail');
  private readonly slots = node('div','ally-roster-slot-grid');
  private readonly headerName = node('h3','ally-roster-detail-name');
  private readonly headerState = node('span','ally-roster-detail-state');
  private readonly detailIcon = node('div','ally-roster-detail-icon');
  private readonly life = node('strong','ally-roster-life');
  private readonly lifeFill = node('div','ally-roster-life-fill');
  private readonly location = node('strong','ally-roster-location');
  private readonly stats: HTMLElement[] = [];
  private readonly slotButtons: HTMLButtonElement[]=[];
  private readonly remove = node('button','ally-roster-remove','取消关注');
  private readonly rows = new Map<string,RosterRow>();
  private readonly filters = new Map<Filter,HTMLButtonElement>();
  private readonly icons: ItemIconRegistry;
  private selected: string|null=null;
  private lastDetailId='';
  private lastEntries: readonly AllyHudEntry[]|null=null;
  private filter:Filter='all';
  private playerX=0; private playerZ=0;
  private listKey:string|null=null;
  private empty=node('div','ally-roster-empty','暂无友军');
  private opened=false;

  constructor(private readonly hud:AllyHud, itemManager:ItemManager, close:()=>void){
    this.icons=new ItemIconRegistry(itemManager);
    const header=node('header','ally-roster-header');
    const titles=node('div','ally-roster-titles');
    titles.append(node('small','','RHODES ISLAND / PERSONNEL'),node('h2','','友军列表'));
    header.append(createBackButton({onClick:close}),titles,this.overview);
    const body=node('div','ally-roster-body');
    const left=node('div','ally-roster-left');
    const filterBar=node('div','ally-roster-filters');
    for(const [id,label] of [['all','全部'],['following','随行装备'],['placed','放置物']] as const){
      const btn=node('button','',label);btn.type='button';
      btn.onclick=()=>{this.filter=id;this.refresh();this.list.scrollTop=0;};
      this.filters.set(id,btn);filterBar.appendChild(btn);
    }
    left.append(filterBar,this.list);
    const identity=node('div','ally-roster-identity');
    const copy=node('div','ally-roster-identity-text');
    copy.append(this.headerName,this.headerState);identity.append(this.detailIcon,copy);
    const lifebar=node('div','ally-roster-life-bar');lifebar.appendChild(this.lifeFill);
    const hpHead=node('div','ally-roster-stat-title');hpHead.append(node('span','','生命值'),this.life);
    const position=node('div','ally-roster-position');position.append(node('small','','地图坐标 / 距离'),this.location);
    const statGrid=node('div','ally-roster-stat-grid');
    for(const label of ['自身攻击力','防御','攻速加成','庇护','生命回复 / s','暴击率','暴击倍率','闪避率','格挡率','格挡倍率']){
      const item=node('div','ally-roster-stat');const v=node('b','','—');
      item.append(node('span','',label),v);this.stats.push(v);statGrid.append(item);
    }
    this.detail.append(identity,hpHead,lifebar,position,node('div','ally-roster-section-label','当前属性'),statGrid);
    const right=node('aside','ally-roster-right');
    const slotHead=node('div','ally-roster-section-label','全局关注位');
    const slotHint=node('p','ally-roster-hint','八格全局共用；选中左侧友军，再点击位置即可替换或互换。');
    for(let i=0;i<ALLY_WATCH_COUNT;i++){
      const btn=node('button','ally-roster-slot');btn.type='button';btn.dataset.slot=String(i+1);
      btn.onclick=()=>{if(this.selected){this.hud.assign(i,this.selected);this.refresh();}};
      this.slotButtons.push(btn);this.slots.appendChild(btn);
    }
    this.remove.type='button';this.remove.onclick=()=>{
      if(!this.selected)return; const i=this.hud.watchSlots.indexOf(this.selected);
      if(i>=0)this.hud.clear(i);this.refresh();
    };
    right.append(slotHead,slotHint,this.slots,this.remove,node('small','ally-roster-note','仅改变 HUD 展示，不影响友军本身。'));
    body.append(left,this.detail,right);this.root.append(header,body);
    // UI input never propagates a mouse-down or scrolling action into the game.
    this.root.addEventListener('mousedown',e=>e.stopPropagation());
    this.root.addEventListener('wheel',e=>e.stopPropagation());
  }

  open():void{this.opened=true;this.lastEntries=null;this.refresh();}
  close():void{this.opened=false;}
  update(x:number,z:number):void{
    if(!this.opened)return;
    if(this.lastEntries===this.hud.entries)return;
    this.playerX=x;this.playerZ=z;this.refresh();
  }

  private addIcons(to:HTMLElement,a:AllyHudEntry):void{
    const ids=a.iconIds?.length?a.iconIds:[a.itemId];
    for(const id of ids){
      const img=this.icons.createIconElement(id);
      img.style.width=100/ids.length+'%';img.style.height='100%';img.style.objectFit='contain';
      to.appendChild(img);
    }
  }

  private newRow(a:AllyHudEntry):RosterRow{
    const el=node('button','ally-roster-row');el.type='button';el.dataset.allyId=a.id;
    const icon=node('div','ally-roster-row-icon');this.addIcons(icon,a);
    const body=node('div','ally-roster-row-copy');
    const name=node('strong','ally-roster-row-name',this.hud.nameOf(a));
    const info=node('small','ally-roster-row-info');
    const hp=node('span','ally-roster-row-hp');
    const fill=node('div','ally-roster-row-fill');
    const bar=node('div','ally-roster-row-bar');bar.appendChild(fill);
    body.append(name,info,bar);
    const tail=node('div','ally-roster-row-tail');
    const pinned=node('small','ally-roster-pinned');tail.append(hp,pinned);
    el.append(icon,body,tail);
    el.onclick=()=>{this.selected=a.id;this.refresh();};
    return {el,info,hp,fill,pinned};
  }

  private refresh():void{
    const all=this.hud.entries;this.lastEntries=all;
    const filtered=all.filter(a=>this.filter==='all'||a.kind===this.filter);
    for(const [id,btn] of this.filters) btn.dataset.active=String(id===this.filter);
    text(this.overview,(this.filter==='all'?'共 '+all.length:'当前 '+filtered.length+' / 全部 '+all.length)+' 个 · 已关注 '+this.hud.watchSlots.filter(Boolean).length+'/8');
    if(!filtered.some(a=>a.id===this.selected)) this.selected=filtered[0]?.id??null;
    const key=filtered.map(a=>a.id).join('|');
    if(this.listKey!==key){
      this.listKey=key;
      const ids=new Set(filtered.map(a=>a.id));
      for(const [id,row] of this.rows)if(!ids.has(id)){row.el.remove();this.rows.delete(id);}
      this.empty.remove();
      for(const a of filtered){
        let row=this.rows.get(a.id);
        if(!row){row=this.newRow(a);this.rows.set(a.id,row);}
        this.list.appendChild(row.el);
      }
    }
    if(!filtered.length&&!this.empty.parentElement)this.list.appendChild(this.empty);
    for(const a of filtered){
      const row=this.rows.get(a.id)!;
      row.el.dataset.selected=String(a.id===this.selected);
      const d=typeof a.x==='number'&&typeof a.z==='number' ? Math.hypot(a.x-this.playerX,a.z-this.playerZ) : undefined;
      text(row.info,kindLabel(a)+' · '+number(d)+' m');
      text(row.hp,Math.ceil(a.hp)+' / '+Math.ceil(a.maxHp));
      const pct=a.maxHp>0?Math.max(0,Math.min(100,a.hp/a.maxHp*100)):0;
      row.fill.style.width=pct.toFixed(1)+'%';row.fill.dataset.low=String(pct<=35);
      const slot=this.hud.watchSlots.indexOf(a.id);
      text(row.pinned,slot>=0?'关注 '+(slot+1):'');
    }
    const selected=this.selected?this.hud.getEntry(this.selected):undefined;
    this.detail.dataset.empty=String(!selected);
    if(selected){
      if(this.lastDetailId!==selected.id){this.lastDetailId=selected.id;this.detailIcon.replaceChildren();this.addIcons(this.detailIcon,selected);}
      text(this.headerName,this.hud.nameOf(selected));text(this.headerState,kindLabel(selected));
      text(this.life,Math.ceil(selected.hp)+' / '+Math.ceil(selected.maxHp));
      const hpPct=selected.maxHp>0?Math.max(0,Math.min(100,selected.hp/selected.maxHp*100)):0;
      this.lifeFill.style.width=hpPct.toFixed(1)+'%';this.lifeFill.dataset.low=String(hpPct<=35);
      const d=typeof selected.x==='number'&&typeof selected.z==='number'?Math.hypot(selected.x-this.playerX,selected.z-this.playerZ):undefined;
      text(this.location,'X '+number(selected.x)+'  ·  Y '+number(selected.y)+'  ·  Z '+number(selected.z)+'  |  '+number(d)+' m');
      const s=selected.stats;
      const values=[number(s?.attackPower),number(s?.defense),number(s?.attackSpeed),percent(s?.damageReduction),number(s?.hpRegen),percent(s?.critRate),number(s?.critMult),percent(s?.dodgeRate),percent(s?.blockRate),number(s?.blockMult)];
      this.stats.forEach((el,i)=>text(el,values[i]));
    }else{
      this.lastDetailId='';this.detailIcon.replaceChildren();text(this.headerName,'未选择友军');text(this.headerState,'—');text(this.life,'—');this.lifeFill.style.width='0%';text(this.location,'—');this.stats.forEach(el=>text(el,'—'));
    }
    this.slotButtons.forEach((btn,i)=>{
      const id=this.hud.watchSlots[i];const a=id?this.hud.getEntry(id):undefined;
      const other=!!a&&this.filter!=='all'&&a.kind!==this.filter;
      const title=other?'其他分类已占用':a?this.hud.nameOf(a):'空位';text(btn,String(i+1).padStart(2,'0')+'  '+title);
      btn.dataset.filled=String(!!a);btn.dataset.selected=String(!!id&&id===this.selected);btn.disabled=!selected||!!selected.dormant;
    });
    this.remove.disabled=!selected||!this.hud.watchSlots.includes(selected.id);
  }
}
