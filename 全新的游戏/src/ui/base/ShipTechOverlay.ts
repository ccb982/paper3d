import type * as THREE from 'three';
import { SHIP_TECH, type ShipTech, type TechNode } from '../../systems/ship/ShipTech';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { createBackButton } from '../components/BackButton';
import { ShipTechPreview } from './ShipTechPreview';
import './shipTech.css';

const glyphs: Record<string, string> = {
  keel: 'M16 2 27 20 16 30 5 20Z M16 2V30 M10 13 4 10 2 19 7 22 M22 13 28 10 30 19 25 22 M12 21 16 17 20 21',
  foundry: 'M3 27V13L12 8V14L21 8V14H28V27Z M23 14V4H27V14 M8 19H11V22H8Z M15 19H18V22H15Z M22 19H25V22H22Z',
  assembly: 'M16 2 28 9V23L16 30 4 23V9Z M4 9 16 16 28 9 M16 16V30 M10 5.5 22 12.5V19L26 21 M10 13V19L6 21',
  plating: 'M16 2 28 7V14C28 21 21 27 16 30 11 27 4 21 4 14V7Z M16 7 23 10V14C23 18 19 22 16 24 13 22 9 18 9 14V10Z M16 7V24',
  shield: 'M3 15A13 13 0 0 1 29 15 M6 23A13 13 0 0 0 26 23 M16 6 24 10 22 19 16 24 10 19 8 10Z M17 10 13 15H19L15 20 M1 19H6 M26 19H31',
  cargo: 'M3 11 16 4 29 11V24L16 30 3 24Z M3 11 16 17 29 11 M16 17V30 M9 8 22 14V19L26 17V12L13 6 M7 21 11 23',
  tanks: 'M4 28H21 M6 28V6Q6 4 8 4H17Q19 4 19 6V28 M9 8H16V14H9Z M19 17H22V23C22 27 28 27 28 23V11L24 7 M24 8V13H28 M9 22H15',
};
const icon = (id: string) => `<svg class="st-icon" aria-hidden="true" viewBox="0 0 32 32"><path d="${glyphs[id] ?? glyphs.keel}"/></svg>`;
const settings = (v: boolean) => (globalThis as {setSettingsSuppressed?: (v:boolean)=>void}).setSettingsSuppressed?.(v);

export class ShipTechOverlay {
  private root = document.createElement('div');
  private preview: ShipTechPreview | null = null;
  private selected = SHIP_TECH[0];
  private onBack?: () => void;
  private currentOnly = false;
  private buttons = new Map<string, HTMLButtonElement>();

  constructor(private tech: ShipTech, private icons: ItemIconRegistry) {}
  get isOpen(): boolean { return this.root.isConnected; }

  show(onBack?: () => void): void {
    if (this.isOpen) return;
    this.onBack = onBack;
    this.root.className = 'ship-tech';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-modal', 'true');
    this.root.setAttribute('aria-label', '舰船科技');
    this.root.onwheel = e => e.stopPropagation();
    this.root.innerHTML = `
      <header><h1>舰船科技</h1><span class="st-en">Ship · Refit</span><div class="st-counts"></div></header>
      <main>
        <div class="st-left">
          <div class="st-model">
            <div class="st-stage"></div>
            <div class="st-ship"><b>RD-07</b><span></span></div>
            <div class="st-compare"><button>当前舰体</button><button>改装预览</button></div>
            <div class="st-hint">拖动旋转　·　滚轮缩放</div>
          </div>
          <div class="st-stats"></div>
          <div class="st-route">
            <div class="st-line">改装路线<small>选择节点查看部件与材料</small></div>
            <nav aria-label="科技树"></nav>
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
    this.buildTree();
    const next = SHIP_TECH.find(n => !this.tech.inspect(n).reason)
      ?? SHIP_TECH.find(n => !this.tech.inspect(n).locked && !this.tech.installed.includes(n.id));
    this.select(next ?? this.selected);
    document.body.append(this.root);
    this.buttons.get(this.selected.id)?.focus({ preventScroll: true });
    window.addEventListener('keydown', this.key, true);
    settings(true);
  }

  /** 前置决定列，配置顺序决定同列行。连线与按钮使用同一套归一化中心坐标。 */
  private buildTree(): void {
    const nav = this.root.querySelector('nav')!;
    const columns: TechNode[][] = [];
    for (const node of SHIP_TECH) (columns[this.tech.inspect(node).tier - 1] ??= []).push(node);
    const rows = Math.max(...columns.map(c => c.length));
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
      button.style.cssText = `left:${x}%;top:${y}%;width:${84 / columns.length}%;height:${84 / rows}%`;
      button.innerHTML = `${icon(node.id)}<div><b>${node.name}</b><small></small></div>`;
      button.onclick = () => this.select(node);
      this.buttons.set(node.id, button);
      nav.append(button);
    }));
    nav.insertAdjacentHTML('afterbegin', `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${links.join('')}</svg>`);
  }

  private select(node: TechNode, result?: {ok: boolean; message: string}): void {
    this.selected = node;
    const state = this.tech.inspect(node);
    const count = SHIP_TECH.filter(n => this.tech.installed.includes(n.id)).length;
    this.root.querySelector('.st-counts')!.innerHTML = `功能配额 <b>${this.tech.balance}</b><em></em>
      <span class="st-progress">改装进度</span><b>${count} / ${SHIP_TECH.length}</b>
      <div>${SHIP_TECH.map((_,i) => `<i class="${i < count ? 'on' : ''}"></i>`).join('')}</div>`;
    this.root.querySelector('.st-ship span')!.textContent = 'LV.0' + this.tech.level;
    for (const n of SHIP_TECH) {
      const button = this.buttons.get(n.id)!;
      const info = this.tech.inspect(n);
      button.classList.toggle('done', info.installed);
      button.classList.toggle('locked', info.locked);
      button.setAttribute('aria-pressed', String(n === node));
      const label = info.installed ? '已安装' : info.locked ? '未解锁' : info.missing ? '缺材料' : '可改装';
      button.querySelector('small')!.textContent = n.branch + ' · ' + label;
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
    ].join('');
  }

  private showDetails(node: TechNode, state: ReturnType<ShipTech['inspect']>, result?: { ok: boolean; message: string }): void {
    const article = this.root.querySelector('article')!;
    const { installed, parent, locked, cost, missing, unlocks, tier } = state;
    const e = node.effect;
    const benefit = e.maxHp ? ['舰体耐久上限', '+' + e.maxHp]
      : e.armor ? ['舰体装甲', '+' + e.armor]
      : e.shield ? ['返航护盾充能', '充至 ' + e.shield]
      : e.fuelMax ? ['燃油容量', '+' + e.fuelMax]
      : e.cargoRows ? ['飞船仓库', '+' + state.cargoSlots + ' 格']
      : e.utility ? ['每日功能配额', '+' + this.tech.daily] : null;
    article.innerHTML = `<div class="st-info">
      <div class="st-en">${node.branch}　/　需舰船 LV.0${tier}${parent ? '　·　前置 ' + parent.name : ''}</div>
      <div class="st-heading">${icon(node.id)}<h2>${node.name}</h2></div>
      <p>${node.description}</p>
      <div class="st-line">改装效果</div>
      ${benefit ? `<div class="st-benefit">${benefit[0]}<strong>${benefit[1]}</strong></div>` : ''}
      <div class="st-recipes"></div>
      <div class="st-line">${installed ? '已投入材料' : '改装材料'}<small>${installed ? '已结算' : '持有 / 需要'}</small></div>
      <div class="st-costs"></div>
    </div><div class="st-action"><div class="st-status" role="status"></div><button class="st-install"></button></div>`;
    for (const r of unlocks) {
      const el = document.createElement('div');
      el.className = 'st-benefit';
      el.innerHTML = `<div>解锁配方 · ${r.name}<small>加工台制作　每件消耗 ${r.utilityPerItem} 功能配额</small></div>`;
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
    action.classList.toggle('jump', locked);
    action.textContent = locked && parent ? '查看' + parent.name + '  ›' : state.reason || '确认改装';
    action.disabled = !locked && !!state.reason;
    action.onclick = () => {
      if (locked && parent) this.select(parent);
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
