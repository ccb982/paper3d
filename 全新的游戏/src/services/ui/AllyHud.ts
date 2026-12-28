// ============================================================
// AllyHud —— 左侧友军编队列表（明日方舟风：头像 + 血条）
// ============================================================
// 数据 = WorldUIState.allies（WorldMode 每帧从编队实体构造）；
// 只做表现：按 id diff 复用行节点，逐帧仅改血条宽度/颜色与数字。
// 视觉（方舟风）：
//   · 深色斜切卡片（右缘切角）+ 金色左描边；
//   · 方框金边像素头像（复用 ItemIconRegistry）；
//   · 细血条（浅绿→深绿渐变、白描边）；低血量（≤35%）转红并呼吸闪烁；
//   · 编队槽号角标（slot 有效时显示 1-based 序号）。
// ============================================================

import type { ItemManager } from '../../systems/inventory/ItemManager';
import { ItemIconRegistry } from '../item/ItemIconRegistry';
import { eventBus } from '../../core/EventBus';
import { CONTROL_LABELS, createControlHint } from '../../ui/shared/KeyHints';
import type { FinalStats } from '../combat/FinalStats';

export const ALLY_WATCH_COUNT = 8;

export interface AllyHudEntry {
  /** 稳定身份（编队实体 entity.id，帧间不变） */
  id: string;
  itemId: string;
  hp: number;
  maxHp: number;
  /** 出击槽位（-1 = 道具召唤不入槽；≥0 显示 1-based 角标） */
  slot?: number;
  /** ★ 显示名覆盖（合体炮台：提丰·莱伊） */
  name?: string;
  /** ★ 头像来源覆盖（合体炮台：洗衣机 + 吹风机 双头像并排） */
  iconIds?: string[];
  /** 来源类别由世界投影确定，不由面板猜测。 */
  kind: 'following' | 'placed';
  dormant?: boolean;
  x?: number; y?: number; z?: number;
  stats?: Omit<FinalStats, 'hp' | 'maxHp'>;
}

interface Row {
  el: HTMLDivElement;
  fill: HTMLDivElement;
  hpText: HTMLDivElement;
  /** 槽号角标（左下序号；仅该行槽位值变化时重算） */
  badge: HTMLDivElement;
  /** 上一次写入的槽位（差值同步依据；-1 = 不入槽） */
  lastSlot: number;
  lastHp?: number;
  lastMaxHp?: number;
}

export class AllyHud {
  private root: HTMLDivElement;
  private rows = new Map<string, Row>();
  private iconRegistry: ItemIconRegistry;
  /** 待播放的装备变动闪效槽位（deployment_changed 事件驱动；每帧应用一次即清，绝不会循环闪） */
  private flashSlots = new Set<number>();
  private flashUnsub: (() => void) | null = null;
  private readonly grid = document.createElement('div');
  private readonly cells: HTMLDivElement[] = [];
  private readonly count = document.createElement('span');
  private roster: readonly AllyHudEntry[] = [];
  private readonly byId = new Map<string, AllyHudEntry>();
  private readonly watched: (string | null)[] = Array(ALLY_WATCH_COUNT).fill(null);

  /** Main view and roster share this one presentation-only slot selection. */
  get entries(): readonly AllyHudEntry[] { return this.roster; }
  get watchSlots(): readonly (string | null)[] { return this.watched; }
  getEntry(id: string): AllyHudEntry | undefined { return this.byId.get(id); }
  nameOf(a: AllyHudEntry): string { return a.name ?? this.itemManager.getArchetype(a.itemId)?.name ?? a.itemId; }

  constructor(private itemManager: ItemManager, openRoster: () => void = () => {}) {
    this.iconRegistry = new ItemIconRegistry(itemManager);
    this.root = document.createElement('div');
    this.root.className = 'combat-ally-watch';
    const header = document.createElement('div');
    header.className = 'combat-ally-watch-head';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'combat-ally-open';
    button.append(createControlHint(CONTROL_LABELS.allies));
    button.addEventListener('mousedown', e => e.stopPropagation());
    button.addEventListener('click', openRoster);
    this.count.className = 'combat-ally-count';
    this.count.textContent = '0 / 0';
    header.append(button, this.count);
    this.grid.className = 'combat-ally-grid';
    for (let i=0;i<ALLY_WATCH_COUNT;i++) {
      const cell = document.createElement('div');
      cell.className = 'combat-ally-watch-cell';
      cell.dataset.watchSlot = String(i+1);
      cell.dataset.empty = 'true';
      this.grid.appendChild(cell);
      this.cells.push(cell);
    }
    this.root.append(header,this.grid);
    document.body.appendChild(this.root);
    this.flashUnsub = eventBus.on('deployment_changed', payload => this.flashSlots.add(payload.slotIndex));
  }

  setVisible(v: boolean): void { this.root.style.display = v ? 'flex' : 'none'; }

  /** Only a newly registered ally fills a vacancy. Replaced/unpinned existing allies stay in the full roster. */
  update(allies: AllyHudEntry[]): void {
    if (allies !== this.roster) {
      const previous = new Set([...this.byId.values()].filter(a=>!a.dormant).map(a=>a.id));
      this.roster = allies;
      this.byId.clear();
      for (const a of allies) this.byId.set(a.id,a);
      for (let i=0;i<ALLY_WATCH_COUNT;i++) {
        const id=this.watched[i];
        if (id && (!this.byId.has(id)||this.byId.get(id)?.dormant)) this.watched[i]=null;
      }
      for (const a of allies) {
        if (a.dormant||previous.has(a.id)) continue;
        const i=this.watched.indexOf(null);
        if(i<0) break;
        this.watched[i]=a.id;
      }
      this.refresh();
    }
    for (const id of this.watched) {
      const a=id ? this.byId.get(id) : undefined;
      const row=id ? this.rows.get(id) : undefined;
      if (a && row && this.flashSlots.delete(a.slot ?? -1)) this.playFlash(row);
    }
    this.flashSlots.clear();
  }

  assign(slot: number, id: string): void {
    if (slot<0 || slot>=ALLY_WATCH_COUNT || !this.byId.has(id)||this.byId.get(id)?.dormant) return;
    const previous=this.watched.indexOf(id);
    if(previous===slot) return;
    if(previous>=0) this.watched[previous]=this.watched[slot];
    this.watched[slot]=id;
    this.refresh();
  }
  clear(slot: number): void {
    if(slot<0 || slot>=ALLY_WATCH_COUNT) return;
    this.watched[slot]=null; this.refresh();
  }

  private refresh(): void {
    const visible = new Set(this.watched);
    for (const [id,row] of this.rows) if (!visible.has(id)) {
      row.el.remove(); this.rows.delete(id);
    }
    let n=0;
    this.watched.forEach((id,i)=>{
      const cell=this.cells[i];
      const ally=id ? this.byId.get(id) : undefined;
      cell.dataset.empty=ally?'false':'true';
      if(!ally) return;
      n++;
      let row=this.rows.get(ally.id);
      if(!row) { row=this.buildRow(ally); this.rows.set(ally.id,row); this.playEnter(row.el); }
      if(row.el.parentElement!==cell) cell.appendChild(row.el);
      const slot=ally.slot??-1;
      if(row.lastSlot!==slot){
        row.lastSlot=slot; row.badge.textContent=String(slot+1); row.badge.style.display=slot>=0?'block':'none';
      }
      row.el.dataset.dormant=String(!!ally.dormant);
      if(row.lastHp===ally.hp && row.lastMaxHp===ally.maxHp) return;
      row.lastHp=ally.hp; row.lastMaxHp=ally.maxHp;
      const ratio=ally.maxHp>0?Math.max(0,Math.min(1,ally.hp/ally.maxHp)):0;
      const low=ratio<=.35;
      row.fill.style.width=`${(ratio*100).toFixed(1)}%`;
      row.fill.style.background=low?'linear-gradient(180deg,#ffd9d9,#e05555)':'linear-gradient(180deg,#eaffd2,#77cf47)';
      row.fill.dataset.low=String(low);
      row.hpText.textContent=`${Math.ceil(Math.max(0,ally.hp))}/${Math.ceil(ally.maxHp)}`;
      row.hpText.style.color=low?'#ff9c9c':'rgba(214,226,238,.88)';
    });
    this.count.textContent=`${n}/8 · 全部 ${this.roster.length}`;
  }

  /** 入场动画：新批同行淡入 + 左侧滑入（进入地图播一次；稳态/替换不播） */
  private playEnter(el: HTMLElement): void {
    el.animate(
      [
        { opacity: '0', transform: 'translateX(-14px)' },
        { opacity: '1', transform: 'translateX(0)' },
      ],
      { duration: 320, easing: 'ease-out' },
    );
  }

  /** 装备变动：角标弹跳缩放 + 卡片金色亮闪（一次性，事件驱动，绝不循环） */
  private playFlash(r: Row): void {
    r.badge.animate(
      [
        { transform: 'scale(1.7)', backgroundColor: '#ffe9a8' },
        { transform: 'scale(1)', backgroundColor: '#f0cf74' },
      ],
      { duration: 200, easing: 'ease-out' },
    );
    r.el.animate(
      [
        { filter: 'brightness(1.8)' },
        { filter: 'brightness(1)' },
      ],
      { duration: 480, easing: 'ease-out' },
    );
  }

  /** 单行：斜切卡片 + 金边头像（含槽号角标）+ 名称/血条/数值 */
  private buildRow(a: AllyHudEntry): Row {
    const slot = a.slot;
    const name = a.name ?? this.itemManager.getArchetype(a.itemId)?.name ?? a.itemId;
    // ★ 头像：缺省单图；合体炮台 = 两个道具头像并排（洗衣机 + 吹风机）
    const iconIds = a.iconIds && a.iconIds.length > 0 ? a.iconIds : [a.itemId];

    const el = document.createElement('div');
    el.className = 'combat-ally-card';
    el.dataset.allyId = a.id;
    el.style.cssText = [
      'display:flex', 'align-items:center',
      'box-sizing:border-box',
      'background:linear-gradient(90deg, rgba(9,13,19,0.90) 0%, rgba(9,13,19,0.68) 72%, rgba(9,13,19,0.10) 100%)',
      'border-left:3px solid #f0cf74',
      'box-shadow:0 1px 4px rgba(0,0,0,.45)',
      // 右缘斜切（方舟式卡片）
      'clip-path:polygon(0 0, 100% 0, calc(100% - 10px) 100%, 0 100%)',
    ].join(';');

    // ---- 头像框：金边 + 内阴影 + 像素化图标（多图并排） ----
    const iconBox = document.createElement('div');
    iconBox.className = 'combat-ally-icon';
    iconBox.style.cssText = [
      'position:relative', 'flex:0 0 auto', 'box-sizing:border-box',
      'display:flex', 'align-items:center', 'justify-content:center',
      'background:#0c1117', 'border:1px solid rgba(240,207,116,.78)',
      'box-shadow:inset 0 0 7px rgba(0,0,0,.85)',
    ].join(';');
    // ★ 双头像（合体炮台）：等分并排，各自 contain；单头像时占满
    const iconRow = document.createElement('div');
    iconRow.style.cssText = 'display:flex;align-items:center;justify-content:center;width:100%;height:100%;';
    for (const id of iconIds) {
      const iconEl = this.iconRegistry.createIconElement(id);
      iconEl.style.width = iconIds.length > 1 ? `${100 / iconIds.length}%` : '100%';
      iconEl.style.height = '100%';
      iconEl.style.objectFit = 'contain';
      iconEl.style.imageRendering = 'pixelated';
      iconRow.appendChild(iconEl);
    }
    iconBox.appendChild(iconRow);
    // ★ 槽号角标：建行即算一次（进入地图/换行时生效；后续仅出击槽变动时重算）
    const badge = document.createElement('div');
    badge.className = 'combat-ally-badge';
    badge.style.cssText = [
      'position:absolute', 'right:-4px', 'bottom:-4px',
      'padding:0 2px', 'box-sizing:border-box', 'text-align:center',
      'color:#0b0e13', 'background:#f0cf74', 'border-radius:2px',
      'font-weight:bold',
    ].join(';');
    const slotNow = slot ?? -1;
    badge.textContent = String(slotNow + 1);
    badge.style.display = slotNow >= 0 ? 'block' : 'none';
    iconBox.appendChild(badge);

    // ---- 右侧：名称 + 血条 + 数值 ----
    const col = document.createElement('div');
    col.className = 'combat-ally-copy';
    col.style.cssText = 'flex:1 1 auto;display:flex;flex-direction:column;min-width:0;';
    const nameEl = document.createElement('div');
    nameEl.className = 'combat-ally-name';
    nameEl.textContent = name;
    nameEl.style.cssText = [
      'line-height:1.1', 'letter-spacing:.35px',
      'color:#d6dee8', 'text-shadow:0 1px 2px rgba(0,0,0,.7)',
      'white-space:nowrap', 'overflow:hidden', 'text-overflow:ellipsis',
    ].join(';');
    const barWrap = document.createElement('div');
    barWrap.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';
    const bar = document.createElement('div');
    bar.className = 'combat-ally-bar';
    bar.style.cssText = [
      'flex:1 1 auto', 'min-width:0', 'position:relative', 'overflow:hidden',
      'background:rgba(0,0,0,.66)', 'border:1px solid rgba(255,255,255,.22)',
      'box-sizing:border-box',
    ].join(';');
    const fill = document.createElement('div');
    fill.className = 'combat-ally-fill';
    fill.style.cssText = [
      'position:absolute', 'left:0', 'top:0', 'bottom:0', 'width:100%',
      'background:linear-gradient(180deg,#eaffd2,#77cf47)',
      'transition:width .12s linear',
    ].join(';');
    bar.appendChild(fill);
    const hpText = document.createElement('div');
    hpText.className = 'combat-ally-hp';
    hpText.style.cssText = 'flex:0 0 auto;line-height:1.1;text-align:right;font-variant-numeric:tabular-nums;';
    barWrap.appendChild(bar);
    barWrap.appendChild(hpText);
    col.appendChild(nameEl);
    col.appendChild(barWrap);

    el.appendChild(iconBox);
    el.appendChild(col);
    const slotNum = slot ?? -1;
    return { el, fill, hpText, badge, lastSlot: slotNum };
  }

  dispose(): void {
    this.flashUnsub?.();
    this.flashUnsub = null;
    this.rows.clear();
    this.root.remove();
  }
}
