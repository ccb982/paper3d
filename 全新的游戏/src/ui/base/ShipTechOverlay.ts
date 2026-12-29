import type * as THREE from 'three';
import { SHIP_TECH, SHIP_TECH_BRANCHES, shipTechBranch, type ShipTech, type TechNode } from '../../systems/ship/ShipTech';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { createBackButton } from '../components/BackButton';
import { ShipTechPreview } from './ShipTechPreview';
import {weaponCost} from '../../core/Production';
import {shipAllySupport} from '../../systems/ally/AllyProgression';
import './shipTech.css';

const glyphs: Record<string, string> = {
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
        <div class="st-heading-title"><h1>舰船科技</h1><span class="st-en">R.I. / ENGINEERING DIVISION</span></div>
        <div class="st-header-tag"><i></i><span>舰载设施 / 改装许可<br><small>VESSEL REFIT TERMINAL</small></span></div>
        <div class="st-counts"></div>
      </header>
      <main>
        <aside class="st-sidebar">
          <div class="st-sidebar-head"><span class="st-en">TECHNOLOGY SECTORS</span><h2>研究分区</h2><span class="st-sidebar-index">01 — ${String(SHIP_TECH_BRANCHES.length).padStart(2,"0")}</span></div>
          <div class="st-tree-tabs" role="tablist" aria-label="科技分类"></div>
          <div class="st-sidebar-foot"><div class="st-overall"></div><span>独立前置 · 按需改装</span></div>
        </aside>
        <div class="st-left">
          <div class="st-model">
            <div class="st-stage"></div>
            <div class="st-ship"><small>VESSEL / RD-07</small><b>工程检视</b><span></span></div>
            <div class="st-compare"><button>当前舰体</button><button>改装预览</button></div>
            <div class="st-hint"><span>VIEW / 03</span>　拖动旋转 · 滚轮缩放</div>
            <div class="st-stage-corner"></div>
          </div>
          <div class="st-stats"></div>
          <div class="st-route">
            <div class="st-line"><span class="st-tree-title">独立科技树</span><small class="st-route-count">RESEARCH / 00—03</small></div>
            <nav aria-label="当前科技树"></nav>
          </div>
        </div>
        <article></article>
      </main>`;
    const back = createBackButton({ onClick: () => this.hide() });
    this.root.querySelector('header')!.prepend(back);
    this.preview = new ShipTechPreview(this.root.querySelector('.st-stage')!);
    this.root.querySelectorAll<HTMLButtonElement>('.st-compare button').forEach((button, i) => {
      button.onclick = () => { this.currentOnly = i === 0; this.showModel(); };
    });
    this.buildTreeTabs();
    this.showTree(this.branch);
    document.body.append(this.root);
    this.buttons.get(this.selected.id)?.focus({ preventScroll: true });
    window.addEventListener('keydown', this.key, true);
    settings(true);
  }

  private buildTreeTabs():void{
    const bar=this.root.querySelector('.st-tree-tabs')!;
    for(const [index,branch] of SHIP_TECH_BRANCHES.entries()){
      const button=document.createElement('button');button.type='button';button.dataset.tree=branch;button.setAttribute('role','tab');
      const root=shipTechBranch(branch)[0];
      button.innerHTML='<span class="st-tab-number">'+String(index+1).padStart(2,'0')+'</span>'+icon(root.id)
        +'<div class="st-tab-text"><b>'+branch+'</b><span class="st-tab-pips"></span></div><small class="st-tab-progress"></small>';
      button.onclick=()=>this.showTree(branch);
      bar.append(button);
    }
  }
  private updateTreeTabs():void{
    for(const button of this.root.querySelectorAll<HTMLButtonElement>('.st-tree-tabs button')){
      const tree=button.dataset.tree!;
      const nodes=shipTechBranch(tree),count=nodes.filter(n=>this.tech.installed.includes(n.id)).length;
      button.setAttribute('aria-selected',String(tree===this.branch));
      button.querySelector('.st-tab-progress')!.textContent=count+'/'+nodes.length;
      button.querySelector('.st-tab-pips')!.innerHTML=nodes.map(n=>'<i class="'+(this.tech.installed.includes(n.id)?'on':'')+'"></i>').join('');
    }
    this.root.querySelector('.st-tree-title')!.textContent=this.branch+'科技树';
    const done=SHIP_TECH.filter(n=>this.tech.installed.includes(n.id)).length;
    this.root.querySelector('.st-overall')!.innerHTML='<span>总研发进度</span><b>'+done+' / '+SHIP_TECH.length+'</b><i><em style="width:'+100*done/SHIP_TECH.length+'%"></em></i>';
    const branchNodes=shipTechBranch(this.branch);
    this.root.querySelector('.st-route-count')!.textContent='RESEARCH / '+String(branchNodes.filter(n=>this.tech.installed.includes(n.id)).length).padStart(2,'0')+'—'+String(branchNodes.length).padStart(2,'0');
  }
  private showTree(branch:string):void{
    this.branch=branch;this.buildTree();
    const nodes=shipTechBranch(branch);
    this.select(nodes.find(n=>!this.tech.inspect(n).reason)
      ??nodes.find(n=>!this.tech.installed.includes(n.id))??nodes[nodes.length-1]);
  }

  /** Each route draws only its own prerequisite graph. */
  private buildTree(): void {
    const nav = this.root.querySelector('nav')!;
    nav.replaceChildren();this.buttons.clear();
    const columns: TechNode[][] = [];
    for (const node of shipTechBranch(this.branch)) (columns[this.tech.inspect(node).tier - 1] ??= []).push(node);
    const rows = Math.max(...columns.map(c => c.length));
    this.root.dataset.lanes=String(rows);
    const centers = new Map<string, { x: number; y: number }>();
    const links: string[] = [];
    columns.forEach((col, i) => col.forEach((node, j) => {
      const x = (i + .5) * 100 / columns.length;
      const y = (j + .5) * 100 / col.length;
      centers.set(node.id, { x, y });
      if (node.requires) {
        const p = centers.get(node.requires)!;
        const d = `M ${p.x} ${p.y} H ${(p.x + x) / 2} V ${y} H ${x}`;
        links.push(`<path class="link" data-parent="${node.requires}" d="${d}"/>`);
      }
      const button = document.createElement('button');
      button.className = 'st-node';
      button.dataset.tech = node.id;
      button.title=node.name;
      button.style.cssText = `left:${x}%;top:${y}%;width:${84 / columns.length}%;height:${84 / rows}%`;
      button.innerHTML = `<div class="st-node-head"><span>${this.branch==='制造研发'?'L'+(i+1):'LV.'+String(i+1).padStart(2,"0")}</span><span class="st-node-state"></span></div><div class="st-node-core">${icon(node.id)}<b>${node.name}</b></div><small></small>`;
      button.onclick = () => this.select(node);
      this.buttons.set(node.id, button);
      nav.append(button);
    }));
    nav.insertAdjacentHTML('afterbegin', `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${links.join('')}</svg>`);
  }

  private select(node: TechNode, result?: {ok: boolean; message: string}): void {
    this.selected = node;
    const state = this.tech.inspect(node);
    const nodes=shipTechBranch(this.branch);
    const count=nodes.filter(n=>this.tech.installed.includes(n.id)).length;
    this.updateTreeTabs();
    this.root.querySelector('.st-counts')!.innerHTML = `<div class="st-ledger"><span>武器配额 / WEAPON</span><b>${this.tech.weapon}</b></div>
      <div class="st-ledger"><span>功能配额 / UTILITY</span><b>${this.tech.balance}</b></div>
      <div class="st-ledger st-progress"><span>维修节点 / RELAY</span><b>${this.tech.relays}</b></div>`;
    this.root.querySelector('.st-ship span')!.textContent = this.branch+' · '+count+'/'+nodes.length+(this.branch==='制造研发'?'　·　L0 默认解锁':'');
    for (const n of nodes) {
      const button = this.buttons.get(n.id)!;
      const info = this.tech.inspect(n);
      button.classList.toggle('done', info.installed);
      button.classList.toggle('locked', info.locked);
      button.setAttribute('aria-pressed', String(n === node));
      const label = info.installed ? '已安装' : info.relayLocked&&!info.prereqLocked ? '节点 '+this.tech.relays+'/'+info.requiredRelays : info.locked ? '未解锁' : info.missing ? '缺材料' : '可改装';
      button.querySelector('small')!.textContent = label;
      button.querySelector('.st-node-state')!.textContent = info.installed?'✓':info.locked?'LOCK':'READY';
    }
    this.root.querySelectorAll<SVGPathElement>('path.link').forEach(line => {
      line.classList.toggle('on', this.tech.installed.includes(line.dataset.parent!));
    });
    this.currentOnly = state.installed;
    this.showModel();
    this.showDetails(node, state, result);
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
      `<div class="st-support-stat">据点支援<b>${this.tech.support.radius}m · 攻${Math.round(this.tech.support.bonus*100)}%</b></div>`,

    ].join('');
  }

  private showDetails(node: TechNode, state: ReturnType<ShipTech['inspect']>, result?: { ok: boolean; message: string }): void {
    const article = this.root.querySelector('article')!;
    const { installed, parent, locked, cost, missing, unlocks, tier } = state;
    const e = node.effect;
    const benefits:[string,string][]=[];
    if(e.maxHp)benefits.push(['舰体耐久上限','+'+e.maxHp]);
    if(e.armor)benefits.push(['舰体装甲','+'+e.armor]);
    if(e.shield)benefits.push(['返航护盾充能','充至 '+e.shield]);
    if(e.fuelMax)benefits.push(['燃油容量','+'+e.fuelMax]);
    if(e.cargoRows)benefits.push(['飞船仓库','+'+state.cargoSlots+' 格']);
    if(state.utilityGain)benefits.push(['每日功能配额','+'+state.utilityGain]);
    const prevSupport=shipAllySupport(this.tech.installed.filter(id=>id!==node.id));
    const nextSupport=shipAllySupport([...new Set([...this.tech.installed,node.id])]);
    const supportNames={radius:'支援半径',bonus:'继承玩家攻击',health:'继承玩家生命',defense:'继承玩家防御/庇护/格挡',tempo:'继承玩家攻速',recovery:'继承玩家回血',critical:'继承玩家暴击',avoidance:'继承玩家闪避'} as const;
    for(const key of Object.keys(supportNames) as (keyof typeof supportNames)[]){
      const delta=nextSupport[key]-prevSupport[key];
      if(delta>1e-6)benefits.push([supportNames[key],'+'+(key==='radius'?delta+'m':Math.round(delta*100)+'%')]);
    }
    if(e.allyScaling)benefits.push(['提丰·莱伊终末共鸣','比例伤害解锁']);
    if(state.requiredRelays)benefits.push(['永久维修节点',installed?'已满足 / 已安装':this.tech.relays+' / '+state.requiredRelays]);
    article.innerHTML = `<div class="st-info">
      <div class="st-doc-header"><div><span class="st-en">REFIT ORDER / RD-07</span><b>技术改装档案</b></div><span class="st-doc-state" data-state="${installed?'done':locked?'locked':'ready'}">${installed?'已安装':locked?'未解锁':'待确认'}</span></div>
      <div class="st-en st-doc-path">${node.branch}　/　研究阶段 ${tier}${parent ? '　·　前置 ' + parent.name : ''}</div>
      <div class="st-heading">${icon(node.id)}<h2>${node.name}</h2></div>
      <p>${node.description}</p>
      <div class="st-line">改装效果</div>
      ${benefits.map(v=>`<div class="st-benefit">${v[0]}<strong>${v[1]}</strong></div>`).join('')}
      <div class="st-recipes"></div>${node.branch==='制造研发'&&!unlocks.length?'<div class="st-line">本级道具待设计</div>':''}
      <div class="st-line">${installed ? '已投入材料' : '改装材料'}<small>${installed ? '已结算' : '持有 / 需要'}</small></div>
      <div class="st-costs"></div>
    </div><div class="st-action"><div class="st-status" role="status"></div><button class="st-install"></button></div>`;
    for (const r of unlocks) {
      const el = document.createElement('div');
      el.className = 'st-benefit';
      const weapon=weaponCost(r.output.itemId),unit=weapon||r.utilityPerItem||0;
      el.innerHTML = `<div>解锁配方 · ${r.name}<small>加工台制作　${unit?'每件消耗 '+unit+' '+(weapon?'武器配额':'功能配额'):'不消耗配额'}</small></div>`;
      el.prepend(this.icons.createIconElement(r.output.itemId));
      article.querySelector('.st-recipes')!.append(el);
    }
    for (const c of cost) {
      const row = document.createElement('div');
      row.className = 'st-cost';
      row.innerHTML = installed ? `${c.name}<b>× ${c.count}</b>`
        : `${c.name}<b class="${c.have < c.count ? 'missing' : ''}">${c.have}</b><span>/ ${c.count}</span>`;
      row.prepend(this.icons.createIconElement(c.itemId));
      article.querySelector('.st-costs')!.append(row);
    }
    const status = article.querySelector<HTMLElement>('.st-status')!;
    const shortage = cost.filter(c => c.have < c.count).map(c => c.name + ' ×' + (c.count - c.have)).join('、');
    status.textContent = result?.message ?? (installed ? '已应用于本局飞船' : locked ? state.reason
      : missing ? '还缺 ' + shortage : '确认后消耗材料，改装在本局持续生效');
    status.classList.toggle('error', result ? !result.ok : missing && !locked && !installed);
    const action = article.querySelector<HTMLButtonElement>('.st-install')!;
    action.classList.toggle('done', installed);
    action.classList.toggle('jump', state.prereqLocked);
    action.textContent = state.prereqLocked && parent ? '查看' + parent.name + '  ›' : state.reason || '确认改装';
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
    if (e.key === 'Escape') { e.preventDefault(); this.hide(); }
    if (e.key === 'Tab') {
      const enabled = this.root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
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
