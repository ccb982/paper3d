import type * as THREE from 'three';
import { SHIP_TECH, SHIP_TECH_BRANCHES, shipTechBranch, type ShipTech, type TechNode } from '../../systems/ship/ShipTech';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { createBackButton } from '../components/BackButton';
import { ShipTechPreview } from './ShipTechPreview';
import {quotaCost} from '../../core/Production';
import {shipAllySupportProgression,RELAY_SUPPORT_RADIUS} from '../../systems/ally/AllyProgression';
import './shipTech.css';

const glyphs: Record<string, string> = {
  keel2: 'M5 3H27V29H5Z M10 3V29 M22 3V29 M10 8H22 M10 16H22 M10 24H22',
  keel_mid: 'M4 3H28V29H4Z M4 3L28 29 M28 3L4 29 M4 16H28 M16 3V29',
  keel3: 'M3 5H29V27H3Z M11 5V27 M21 5V27 M3 16H29 M6 10H8 M15 10H17 M25 10H27',
  shield_mid: 'M16 2 28 7V15C28 23 22 27 16 30 10 27 4 23 4 15V7Z M8 16H12L15 10 19 22 22 16H25',
  shield2: 'M16 2 28 7V15C28 23 22 27 16 30 10 27 4 23 4 15V7Z M16 8 23 11V16C23 21 20 23 16 25 12 23 9 21 9 16V11Z M12 16H20',
  cargo2: 'M3 5H29V27H3Z M3 16H29 M16 5V27 M7 8H12 M20 8H25 M7 19H12 M20 19H25',
  cargo_mid: 'M4 7H28V26H4Z M4 13H28 M11 7V26 M21 7V26 M8 3H24 M8 29H24',
  cargo3: 'M3 4H29V28H3Z M3 12H29 M3 20H29 M12 4V28 M21 4V28',
  tanks2: 'M5 6Q5 3 9 3H12Q16 3 16 6V27H5Z M19 9Q19 6 23 6H24Q28 6 28 9V27H19Z M5 11H16 M19 15H28',
  tanks_mid: 'M4 4H28V28H4Z M9 4V28 M23 4V28 M9 11H23 M9 21H23 M16 7V25',
  tanks3: 'M9 3H23V9L28 13V27H4V13L9 9Z M9 9H23 M4 16H28 M11 20H21 M11 24H21',
  training_lab: 'M16 3 26 9V22L16 29 6 22V9Z M16 10V22 M10 16H22',
  stimulant_lab: 'M11 3H21 M13 3V13L6 24Q5 28 9 28H23Q27 28 26 24L19 13V3 M8 21H24',
  medical_mid: 'M5 5H27V27H5Z M16 9V23 M9 16H23 M3 5H1 M31 27H29',
  medical_workshop: 'M3 5H29V27H3Z M10 5V27 M22 5V27 M16 10V22 M11 16H21',
  keel: 'M16 2 27 20 16 30 5 20Z M16 2V30 M10 13 4 10 2 19 7 22 M22 13 28 10 30 19 25 22 M12 21 16 17 20 21',
  foundry: 'M3 27V13L12 8V14L21 8V14H28V27Z M23 14V4H27V14 M8 19H11V22H8Z M15 19H18V22H15Z M22 19H25V22H22Z',
  assembly: 'M16 2 28 9V23L16 30 4 23V9Z M4 9 16 16 28 9 M16 16V30 M10 5.5 22 12.5V19L26 21 M10 13V19L6 21',
  plating: 'M16 2 28 7V14C28 21 21 27 16 30 11 27 4 21 4 14V7Z M16 7 23 10V14C23 18 19 22 16 24 13 22 9 18 9 14V10Z M16 7V24',
  shield: 'M3 15A13 13 0 0 1 29 15 M6 23A13 13 0 0 0 26 23 M16 6 24 10 22 19 16 24 10 19 8 10Z M17 10 13 15H19L15 20 M1 19H6 M26 19H31',
  cargo: 'M3 11 16 4 29 11V24L16 30 3 24Z M3 11 16 17 29 11 M16 17V30 M9 8 22 14V19L26 17V12L13 6 M7 21 11 23',
  support_link: 'M16 28V14 M9 28H23 M10 6A9 9 0 0 1 22 6 M6 3A14 14 0 0 1 26 3 M16 9A3 3 0 1 0 16 15A3 3 0 1 0 16 9',
  field_workshop: 'M3 9H29V25H3Z M7 13H13V21H7Z M18 13H25V21H18Z M16 3V9 M3 29H29',
  advanced_sync: 'M16 2 28 16 16 30 4 16Z M16 7 24 16 16 25 8 16Z M16 11V21 M11 16H21',
  tanks: 'M4 28H21 M6 28V6Q6 4 8 4H17Q19 4 19 6V28 M9 8H16V14H9Z M19 17H22V23C22 27 28 27 28 23V11L24 7 M24 8V13H28 M9 22H15',
};
const rootGlyph:Record<string,string>={research_l1:'foundry',research_l2:'assembly',research_l3:'field_workshop',research_l4:'foundry',research_l5:'advanced_sync',drone_workshop:'field_workshop',training_lab:'assembly'};
const nodeGlyph = (id:string):string => {
  if (glyphs[id]) return glyphs[id];
  if(rootGlyph[id])return glyphs[rootGlyph[id]];
  const n=SHIP_TECH.find(n=>n.id===id);
  return n?.requires ? nodeGlyph(n.requires) : glyphs[rootGlyph[id]]??glyphs.keel;
};
const icon = (id: string) => `<svg class="st-icon" aria-hidden="true" viewBox="0 0 32 32"><path d="${nodeGlyph(id)}"/></svg>`;
const settings = (v: boolean) => (globalThis as {setSettingsSuppressed?: (v:boolean)=>void}).setSettingsSuppressed?.(v);

export class ShipTechOverlay {
  private root = document.createElement('div');
  private preview: ShipTechPreview | null = null;
  private selected = SHIP_TECH[0];
  private branch = SHIP_TECH[0].branch;
  private onBack?: () => void;
  private currentOnly = false;
  private buttons = new Map<string, HTMLButtonElement>();

  constructor(private tech: ShipTech, private icons: ItemIconRegistry) {}
  get isOpen(): boolean { return this.root.isConnected; }

  show(onBack?: () => void): void {
    if (this.isOpen) return;
    this.onBack = onBack;
    this.root.className = 'ship-tech';
    this.root.style.setProperty('--st-tree-count',String(SHIP_TECH_BRANCHES.length));
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', '舰船科技');
    this.root.onwheel = e => e.stopPropagation();
    this.root.innerHTML = `
      <header>
        <h1>舰船科技</h1>
        <div class="st-counts"></div>
      </header>
      <main>
        <div class="st-left">
          <section class="st-route">
            <div class="st-route-head">
              <div class="st-route-heading"><h2 class="st-tree-title"></h2><span class="st-route-count"></span><span class="st-ship"><span></span></span></div>
              <details class="st-support-stat">
                <summary aria-label="据点增幅详情"></summary>
                <div class="st-support-breakdown"></div>
              </details>
              <button class="st-preview-toggle" type="button">舰体预览 <span aria-hidden="true">↗</span></button>
            </div>
            <div class="st-graph">
              <div class="st-tree-tabs" aria-label="科技分区"></div>
              <nav aria-label="全部科技树"></nav>
            </div>
            <div class="st-route-foot">
              <div class="st-legend"><span><i class="done"></i>已研发</span><span><i class="ready"></i>可研发</span><span><i class="locked"></i>未解锁</span></div>
            </div>
          </section>
          <div class="st-model" hidden>
            <div class="st-stage"></div>
            <div class="st-preview-header"><b>舰体预览</b><button class="st-preview-close" type="button">返回科技树 ×</button></div>
            <div class="st-compare"><button>当前舰体</button><button>改装预览</button></div>
            <div class="st-stats"></div>
          </div>
        </div>
        <article></article>
      </main>`;
    const back = createBackButton({ onClick: () => this.hide() });
    this.root.querySelector('header')!.prepend(back);
    this.root.querySelector<HTMLButtonElement>('.st-preview-toggle')!.onclick=()=>this.togglePreview(true);
    this.root.querySelector<HTMLButtonElement>('.st-preview-close')!.onclick=()=>this.togglePreview(false);
    this.root.querySelectorAll<HTMLButtonElement>('.st-compare button').forEach((button, i) => {
      button.onclick = () => { this.currentOnly = i === 0; this.showModel(); };
    });
    this.buildTree();
    this.showTree(this.branch);
    document.body.append(this.root);
    this.buttons.get(this.selected.id)?.focus({ preventScroll: true });
    window.addEventListener('keydown', this.key, true);
    settings(true);
  }

  /** 预览是二级功能；默认不创建模型、不占图谱面积、不增加每帧渲染。 */
  private togglePreview(open:boolean):void {
    this.root.querySelector<HTMLElement>('.st-model')!.hidden=!open;
    this.root.querySelector<HTMLElement>('.st-route')!.hidden=open;
    if(open){
      this.preview ??= new ShipTechPreview(this.root.querySelector('.st-stage')!);
      this.showModel();
      this.root.querySelector<HTMLButtonElement>('.st-preview-close')!.focus({preventScroll:true});
    }else{
      this.preview?.dispose();this.preview=null;
      this.root.querySelector<HTMLButtonElement>('.st-preview-toggle')!.focus({preventScroll:true});
    }
  }

  private updateTreeTabs():void{
    for(const button of this.root.querySelectorAll<HTMLButtonElement>('.st-tree-tabs button')){
      const tree=button.dataset.tree!;
      const nodes=shipTechBranch(tree),count=nodes.filter(n=>this.tech.installed.includes(n.id)).length;
      button.setAttribute('aria-pressed',String(tree===this.branch));
      button.querySelector('.st-tab-progress')!.textContent=count+'/'+nodes.length;
    }
    this.root.querySelector('.st-tree-title')!.textContent='研发总览';
    this.root.querySelector('.st-route-count')!.textContent=SHIP_TECH.filter(n=>this.tech.installed.includes(n.id)).length+' / '+SHIP_TECH.length;
  }
  /** A branch heading selects a useful node, never hides another tree. */
  private showTree(branch:string):void{
    if(this.preview)this.togglePreview(false);
    const nodes=shipTechBranch(branch);
    this.select(nodes.find(n=>!this.tech.inspect(n).reason)
      ??nodes.find(n=>!this.tech.installed.includes(n.id))??nodes[nodes.length-1]);
  }

  /** All four sectors share the same vertical tier axis. Each root occupies
   * one column; descendants permanently inherit that column. */
  private buildTree(): void {
    const nav = this.root.querySelector('nav')!;
    const headings=this.root.querySelector('.st-tree-tabs')!;
    nav.replaceChildren();headings.replaceChildren();this.buttons.clear();
    const laneCount=SHIP_TECH.filter(n=>n.requires===null).length;
    const maxTier=Math.max(...SHIP_TECH.map(n=>this.tech.inspect(n).tier));
    this.root.style.setProperty('--st-lanes',String(laneCount));
    const gap=.14,units=laneCount+gap*(SHIP_TECH_BRANCHES.length-1);
    const tracks:string[]=[];
    for(const [i,branch] of SHIP_TECH_BRANCHES.entries()){
      if(i)tracks.push(gap+'fr');
      tracks.push(...shipTechBranch(branch).filter(n=>!n.requires).map(()=> '1fr'));
    }
    headings.setAttribute('style','grid-template-columns:'+tracks.join(' '));
    const centers=new Map<string,{x:number;y:number;lane:number}>();
    const links:string[]=[];
    let lane=0;
    for(const [sector,branch] of SHIP_TECH_BRANCHES.entries()){
      const nodes=shipTechBranch(branch),roots=nodes.filter(n=>n.requires===null);
      const heading=document.createElement('button');heading.type='button';heading.dataset.tree=branch;
      heading.style.gridColumn=(lane+sector+1)+' / span '+roots.length;
      heading.innerHTML=icon(roots[0].id)+'<b>'+branch+'</b><small class="st-tab-progress"></small>';
      heading.onclick=()=>this.showTree(branch);headings.append(heading);
      for(const n of roots)centers.set(n.id,{x:0,y:0,lane:lane++});
      for(const node of nodes){
        const parent=node.requires?centers.get(node.requires):undefined;
        const col=parent?.lane??centers.get(node.id)!.lane;
        const tier=this.tech.inspect(node).tier;
        const x=(col+gap*sector+.30)*100/units,y=(tier-.5)*100/maxTier;
        centers.set(node.id,{x,y,lane:col});
        if(parent)links.push(`<path class="link" data-parent="${node.requires}" d="M ${parent.x} ${parent.y} V ${y}"/>`);
        const button=document.createElement('button');button.type='button';
        button.className='st-node';button.dataset.tech=node.id;button.dataset.branch=branch;button.title=node.name;
        button.style.cssText=`left:${x}%;top:${y}%;width:${84/units}%`;
        button.innerHTML=`<span class="st-node-head">${branch==='制造研发'?'L'+tier:'LV.'+tier}</span><span class="st-node-core">${icon(node.id)}</span><b class="st-node-name">${node.name}</b><span class="st-node-state" aria-hidden="true"></span><small></small>`;
        button.onclick=()=>this.select(node);this.buttons.set(node.id,button);
        nav.append(button);
      }
    }
    nav.insertAdjacentHTML('afterbegin', `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${links.join('')}</svg><div class="st-level-axis" aria-hidden="true">${Array.from({length:maxTier},(_,i)=>'<span style="top:'+((i+.5)*100/maxTier)+'%">'+String(i+1).padStart(2,'0')+'</span>').join('')}</div>`);
  }

  private select(node: TechNode, result?: {ok: boolean; message: string}): void {
    this.selected = node;
    this.branch=node.branch;
    const state = this.tech.inspect(node);
    const nodes=SHIP_TECH;
    this.updateTreeTabs();
    this.root.querySelector('.st-counts')!.innerHTML = `<div class="st-ledger"><span>制造配额</span><b>${this.tech.balance}</b></div>
      <div class="st-ledger st-progress"><span>维修节点</span><b>${this.tech.relays}</b></div>`;
    this.root.querySelector('.st-ship span')!.textContent = 'L0 默认解锁';
    this.root.querySelector<HTMLElement>('.st-ship')!.title='L0：墙、古米的蜂蜜糖、霜星的辣味糖、普通糖合成';
    this.updateSupportDisplay();
    for (const n of nodes) {
      const button = this.buttons.get(n.id)!;
      const info = this.tech.inspect(n);
      button.classList.toggle('done', info.installed);
      button.classList.toggle('locked', info.locked);
      button.setAttribute('aria-pressed', String(n === node));
      const label = info.installed ? '已研发' : info.relayLocked&&!info.prereqLocked ? this.tech.relays+'/'+info.requiredRelays+' 节点' : info.prereqLocked ? '' : info.missing ? '缺材料' : '可研发';
      button.classList.toggle('ready',!info.locked&&!info.installed);
      button.classList.toggle('affordable',!info.reason);
      button.querySelector('small')!.textContent = info.installed?'':label;
      button.querySelector('.st-node-state')!.textContent = info.installed?'✓':info.locked?'·':'+';
      button.setAttribute('aria-label',n.name+' '+(label||'未解锁'));
    }
    this.root.querySelectorAll<SVGPathElement>('path.link').forEach(line => {
      line.classList.toggle('on', this.tech.installed.includes(line.dataset.parent!));
    });
    this.currentOnly = state.installed;
    if(this.preview)this.showModel();
    this.showDetails(node, state, result);
  }

  private updateSupportDisplay():void {
    const {support,perRelay,repairedRelays}=this.tech.supportProgression, pct=(n:number)=>Number((n*100).toFixed(2))+'%';
    const root=this.root.querySelector('.st-support-stat')!;
    root.querySelector('summary')!.innerHTML=`<span class="st-support-label">${icon('support_link')}据点增幅</span><b>舰${support.radius}m · 点${RELAY_SUPPORT_RADIUS}m</b><i></i><b>攻 ${pct(support.bonus)}</b><span class="st-support-arrow">▾</span>`;
    const row=(name:string,key:keyof typeof perRelay):[string,string,string]=>[name,pct(support[key]),'每节点 +'+pct(perRelay[key])];
    const values:[string,string,string?][]=[
      ['舰船半径',support.radius+'m'],['节点半径',RELAY_SUPPORT_RADIUS+'m'],
      row('攻击继承','bonus'),row('生命继承','health'),row('防御 / 减伤 / 格挡继承','defense'),
      row('攻速继承','tempo'),row('回血继承','recovery'),row('暴击继承','critical'),row('闪避继承','avoidance')
    ];
    root.querySelector('.st-support-breakdown')!.innerHTML=`<div class="st-support-breakdown-head">已接入 ${repairedRelays} 个节点 · 全网共用增幅</div><div class="st-support-values">${values.map(([name,value,rate])=>`<div title="${rate??''}"><span>${name}${rate?`<small>${rate}</small>`:' '}</span><strong>${value}</strong></div>`).join('')}</div><p>10% 基础继承 + 修复节点数 × 单节点增幅；科技提升单节点系数。舰船与节点覆盖重叠不叠加。</p>`;
  }

  private showModel(): void {
    const node = this.selected;
    const state = this.tech.inspect(node);
    this.root.querySelectorAll<HTMLButtonElement>('.st-compare button').forEach((b, i) => {
      if (i === 1) b.textContent = state.installed ? '初始外观' : '改装预览';
      b.setAttribute('aria-pressed', String((i === 0) === this.currentOnly));
    });
    const prototype = state.installed && !this.currentOnly;
    this.preview?.show(prototype ? [] : this.tech.installed, this.currentOnly || prototype ? undefined : node.id);
    const stats = this.tech.stats;
    const e = node.effect;
    const cell = (name: string, value: number, gain = 0) =>
      `<div>${name}<b>${value}${gain && !state.installed && !this.currentOnly ? '<strong>+' + gain + '</strong>' : ''}</b></div>`;
    this.root.querySelector('.st-stats')!.innerHTML = [
      cell('耐久上限', stats.maxHp, e.maxHp),
      cell('装甲', stats.armor, e.armor),
      cell('护盾', stats.shield, Math.max(0, (e.shield ?? 0) - stats.shield)),
      cell('仓储格数', stats.cargo, state.cargoSlots),
      cell('燃油容量', stats.fuelMax, e.fuelMax),
      `<div>舰船支援<b>${this.tech.support.radius}m · 攻${Number((this.tech.support.bonus*100).toFixed(2))}%</b></div>`,

    ].join('');
  }

  private showDetails(node: TechNode, state: ReturnType<ShipTech['inspect']>, result?: { ok: boolean; message: string }): void {
    const article = this.root.querySelector('article')!;
    const { installed, parent, locked, cost, missing, unlocks, tier } = state;
    const e = node.effect;
    const benefits:[string,string][]=[];
    if(e.maxHp)benefits.push(['耐久上限','+'+e.maxHp]);
    if(e.armor)benefits.push(['装甲','+'+e.armor]);
    if(e.shield)benefits.push(['护盾容量','充至 '+e.shield]);
    if(e.fuelMax)benefits.push(['燃油容量','+'+e.fuelMax]);
    if(e.cargoRows)benefits.push(['仓储格数','+'+state.cargoSlots+' 格']);
    if(state.quotaGain)benefits.push(['每日制造配额','+'+state.quotaGain]);
    const prev=shipAllySupportProgression(this.tech.installed.filter(id=>id!==node.id),this.tech.relays);
    const next=shipAllySupportProgression([...new Set([...this.tech.installed,node.id])],this.tech.relays);
    const prevSupport=prev.support,nextSupport=next.support;
    const supportNames={radius:'舰船支援半径',bonus:'继承攻击',health:'继承生命',defense:'继承防御等',tempo:'继承攻速',recovery:'继承回血',critical:'继承暴击',avoidance:'继承闪避'} as const;
    for(const key of Object.keys(supportNames) as (keyof typeof supportNames)[]){
      const delta=nextSupport[key]-prevSupport[key];
      if(key==='radius'){if(delta>1e-6)benefits.push([supportNames[key],'+'+delta+'m']);continue;}
      const growth=next.perRelay[key]-prev.perRelay[key];
      if(growth>1e-6)benefits.push(['每节点·'+supportNames[key],'+'+Number((growth*100).toFixed(2))+'%']);
    }
    if(e.allyScaling)benefits.push(['提丰·莱伊终末共鸣','比例伤害解锁']);
    article.innerHTML = `<div class="st-info">
      <div class="st-selection"><span>${node.branch==='制造研发'?'L'+tier:'LV.'+tier}</span><span class="st-doc-state" data-state="${installed?'done':locked?'locked':'ready'}">${installed?'已安装':locked?'未解锁':'待研发'}</span></div>
      <div class="st-heading">${icon(node.id)}<h2>${node.name}</h2></div>
      ${state.requiredRelays?`<div class="st-gate"><span>维修配额节点</span><b>${this.tech.relays} / ${state.requiredRelays}</b><i><em style="width:${Math.min(100,100*this.tech.relays/state.requiredRelays)}%"></em></i></div>`:''}
      <div class="st-benefits">${benefits.map(v=>`<div class="st-benefit"><span>${v[0]}</span><strong>${v[1]}</strong></div>`).join('')}</div>
      ${unlocks.length?'<div class="st-line">解锁道具</div>':''}
      <div class="st-recipes"></div>${node.branch==='制造研发'&&!unlocks.length?'<div class="st-line st-placeholder">本级道具待设计</div>':''}
      ${!installed?'<div class="st-line">所需材料</div><div class="st-costs"></div>':'<div class="st-costs" hidden></div>'}
      <details class="st-more"><summary>详细说明</summary><p>${node.description}</p></details>
    </div><div class="st-action"><div class="st-status" role="status"></div><button class="st-install"></button></div>`;
    for (const r of unlocks) {
      const el = document.createElement('div');
      el.className = 'st-benefit';
      const unit=quotaCost(r.output.itemId);
      el.innerHTML = `<div><b>${r.name}</b>${unit?'<small>'+unit+' 制造配额</small>':''}</div>`;
      el.prepend(this.icons.createIconElement(r.output.itemId));
      article.querySelector('.st-recipes')!.append(el);
    }
    for (const c of installed?[]:cost) {
      const row = document.createElement('div');
      row.className = 'st-cost';
      row.innerHTML = installed ? `${c.name}<b>× ${c.count}</b>`
        : `${c.name}<b class="${c.have < c.count ? 'missing' : ''}">${c.have}</b><span>/ ${c.count}</span>`;
      row.prepend(this.icons.createIconElement(c.itemId));
      article.querySelector('.st-costs')!.append(row);
    }
    const status = article.querySelector<HTMLElement>('.st-status')!;
    const shortage = cost.filter(c => c.have < c.count).map(c => c.name + ' ×' + (c.count - c.have)).join('、');
    status.textContent = result?.message ?? (installed ? '' : locked ? state.reason : missing ? '还缺 ' + shortage : '');
    status.hidden=!status.textContent;
    status.classList.toggle('error', result ? !result.ok : missing && !locked && !installed);
    const action = article.querySelector<HTMLButtonElement>('.st-install')!;
    action.classList.toggle('done', installed);
    action.classList.toggle('jump', state.prereqLocked);
    action.textContent = state.prereqLocked && parent ? '查看前置科技' : installed?'已安装':locked?'未解锁':missing?'材料不足':state.reason || '研发';
    action.disabled = !state.prereqLocked && !!state.reason;
    action.onclick = () => {
      if (state.prereqLocked && parent) this.select(parent);
      else this.select(node, this.tech.install(node.id));
      this.buttons.get(this.selected.id)?.focus({ preventScroll: true });
    };
  }

  render(renderer: THREE.WebGLRenderer): void { this.preview?.render(renderer); }
  private key = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); const support=this.root.querySelector<HTMLDetailsElement>('.st-support-stat'); if(support?.open){support.open=false;return;} if(this.preview)this.togglePreview(false);else this.hide(); }
    if (e.key === 'Tab') {
      const enabled = [...this.root.querySelectorAll<HTMLElement>('button:not(:disabled),summary')].filter(b=>b.getClientRects().length);
      const first = enabled[0], last = enabled[enabled.length - 1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  };

  private hide(): void {
    const back = this.onBack;
    this.dispose();
    back?.();
  }

  dispose(): void {
    if (!this.isOpen) return;
    window.removeEventListener('keydown', this.key, true);
    this.preview?.dispose();
    this.preview = null;
    this.buttons.clear();
    this.onBack = undefined;
    this.root.remove();
    this.root.replaceChildren();
    settings(false);
  }
}
