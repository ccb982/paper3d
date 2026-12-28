// ============================================================
// QuickSlotPanel —— 弹药栏（左下角，6 格）
// ============================================================
// 用户定调（2026-12-14）：
//   · 「装太多弹药不现实」→ 只有 **6 个槽**，放弹药 / 消耗品 / 可放置物；
//   · **基础子弹不占栏**（不选中任何槽 = 基础子弹，∞ 隐式存在）；
//   · 两列 × 三行（6 格）；点击 / 数字键 1-6 切换；裸滚轮前后切换（跳过空槽）。
// ★ 2026-12-14 二次改版（用户反馈"看不出哪个是数量、按什么键"）：
//   · 每行加**键帽**（1-6，方形金边，一眼看出按哪个键）；
//   · 数量单独一列，上方写「数量」，下方 `×N`（金色加粗）；
//   · 顶部标题条写清操作方式；底部「当前装填」实时显示选中的那一格。
// 渲染：DOM diff（图标变了才重建，数量/选中态只改文本与颜色）。

import type { ItemManager } from '../../systems/inventory/ItemManager';
import { ItemIconRegistry } from '../item/ItemIconRegistry';
import { AMMO_SLOT_COUNT } from '../../core/Session';
import { CONTROL_LABELS, createControlHint } from '../../ui/shared/KeyHints';

/** 一格弹药槽的视图数据（空槽 id = ''） */
export interface QuickSlotView {
  id: string;
  name: string;
  /** 数量（槽内物品剩余数） */
  count: number;
  /** 图标物品 id；'' = 空槽 */
  iconId: string;
  selected: boolean;
  /** 行首键位提示（1..6） */
  key: string;
}

/** ★ 槽位总数（不含基础子弹；用户定：6 格 = Session.AMMO_SLOT_COUNT 同一真源） */
export const QUICK_SLOT_TOTAL = AMMO_SLOT_COUNT;

/** 尺寸缩放（与旧弹药栏同口径：基准值 × S） */
const S = 4 / 3;
const px = (base: number): string => `${Math.round(base * S)}px`;
const FONT = `"Microsoft YaHei",sans-serif`;

interface RowView {
  el: HTMLDivElement;
  iconBox: HTMLDivElement;
  nameEl: HTMLSpanElement;
  tagEl: HTMLSpanElement;
  countEl: HTMLSpanElement;
  iconId: string;
}

export class QuickSlotPanel {
  private root: HTMLDivElement;
  private rows: RowView[] = [];
  private iconRegistry: ItemIconRegistry;
  private onSelect: ((index: number) => void) | null = null;

  constructor(itemManager: ItemManager) {
    this.iconRegistry = new ItemIconRegistry(itemManager);
    this.root = document.createElement('div');
    this.root.className='combat-ammo-panel';
    this.root.style.cssText = [
      'position:fixed', 'left:8px', 'bottom:12px', 'z-index:56', 'max-width:calc(100vw - 16px)',
      'display:flex', 'flex-direction:column', `gap:${px(4)}`,
      'pointer-events:auto',
    ].join(';');

    // 标题单独保留；快捷键说明统一放在鼠标图标右侧。
    const head = document.createElement('div');head.className='combat-ammo-title';
    head.style.cssText = [
      'display:flex', 'align-items:center', `gap:${px(5)}`,
      `padding:0 0 0 ${px(3)}`, `font-family:${FONT}`,
    ].join(';');
    const title = document.createElement('span');
    title.textContent = '弹药栏';
    title.style.cssText =
      `font-size:${px(12)};font-weight:bold;color:#ffd87a;letter-spacing:${px(2)};`
      + 'text-shadow:0 1px 3px rgba(0,0,0,.85);';
    head.appendChild(title);
    const shortcutLine = document.createElement('div');
    shortcutLine.className = 'combat-ammo-shortcuts';
    shortcutLine.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;align-self:flex-end;margin-left:14px;min-width:0;';
    const backpack = createControlHint(CONTROL_LABELS.inventory);
    shortcutLine.appendChild(backpack);
    const keys = document.createElement('span');
    keys.style.cssText = 'display:inline-flex;align-items:center;gap:2px;flex:none;';
    for (let i = 1; i <= QUICK_SLOT_TOTAL; i++) keys.appendChild(this.buildKeycap(String(i), true));
    shortcutLine.appendChild(keys);
    const hint = document.createElement('span');
    hint.textContent = '切换弹药';
    hint.style.cssText =
      `font-size:${px(9)};color:#ffffff;letter-spacing:${px(1)};`
      + 'text-shadow:0 1px 3px rgba(0,0,0,.9),0 0 6px rgba(0,0,0,.6);';
    shortcutLine.appendChild(hint);
    this.root.appendChild(head);

    // ★ 操作提示：SVG 鼠标（左键 / 滚轮 / 右键 = 棕黄色）+ 对应说明
    const useRow = document.createElement('div');useRow.className='combat-ammo-guide';
    useRow.style.cssText = [
      'display:flex', 'align-items:center', 'flex-wrap:wrap', `gap:${px(6)}`,
      `padding:${px(2)} 0 0 ${px(3)}`, `font-family:${FONT}`,
      `font-size:${px(9)}`, 'letter-spacing:1px',
      'text-shadow:0 1px 3px rgba(0,0,0,.9),0 0 6px rgba(0,0,0,.6)',
    ].join(';');
    useRow.appendChild(this.buildMouseIcon());
    const mouseText = document.createElement('div');
    mouseText.style.cssText = 'display:flex;flex-direction:column;gap:2px;line-height:1.25;flex:none;';

    const line = (parts: [string, boolean][]) => {
      const el = document.createElement('div');
      for (const [text, gold] of parts) {
        const s = document.createElement('span');
        s.textContent = text;
        s.style.color = gold ? '#e8b258' : '#ffffff';
        el.appendChild(s);
      }
      return el;
    };
    mouseText.appendChild(line([['左键', true], [' 使用 / 发射', false]]));
    mouseText.appendChild(line([['滚轮', true], [' 换弹 · ', false], ['右键', true], [' 取消使用', false]]));
    useRow.append(mouseText, shortcutLine);
    this.root.appendChild(useRow);

    // 6 格：列优先两列 × 三行
    const grid = document.createElement('div');grid.className='combat-ammo-grid';
    grid.style.cssText = [
      'display:grid', 'grid-auto-flow:column', `grid-auto-columns:${px(178)}`,
      'grid-template-rows:repeat(3,auto)', `gap:${px(4)} ${px(6)}`,
      `margin-top:${px(2)}`,
    ].join(';');
    for (let i = 0; i < QUICK_SLOT_TOTAL; i++) {
      const row = this.buildRow(i);
      this.rows.push(row);
      grid.appendChild(row.el);
    }
    this.root.appendChild(grid);

    document.body.appendChild(this.root);
  }

  /** 由模式层注入切换回调（点击行 → 切换选中槽） */
  setSelector(cb: (index: number) => void): void {
    this.onSelect = cb;
  }

  /** ★ 显隐（航行操船期隐藏） */
  setVisible(v: boolean): void {
    this.root.style.display = v ? 'flex' : 'none';
  }

  /** 每帧更新（DOM diff：图标/选中/数量变化才写） */
  update(views: readonly QuickSlotView[]): void {
    for (let i = 0; i < this.rows.length; i++) {
      const r = this.rows[i];
      const v = views[i];
      if (!v) continue;
      if (r.iconId !== v.iconId) {
        r.iconId = v.iconId;
        r.iconBox.textContent = '';
        if (v.iconId) {
          try {
            const icon = this.iconRegistry.createIconElement(v.iconId);
            icon.style.width = '100%';
            icon.style.height = '100%';
            icon.style.objectFit = 'contain';
            r.iconBox.appendChild(icon);
          } catch {
            r.iconBox.textContent = v.name.slice(0, 2);
          }
        }
      }
      const empty = v.id === '';
      // 选中态：金色左边框 + 深色高亮底 + 外发光；空槽压暗
      r.el.dataset.selected=String(v.selected);
      r.el.style.background = v.selected ? 'rgba(60,44,16,0.92)' : 'rgba(9,13,19,0.82)';
      r.el.style.borderLeftColor = v.selected ? '#ffd87a' : 'rgba(240,207,116,0.45)';
      r.el.style.boxShadow = v.selected ? `0 0 ${px(8)} rgba(240,207,116,0.45)` : 'none';
      r.el.style.opacity = empty ? '0.45' : '1';
      // 数量：`×N`（只有数量变化才写，避免每帧重排）
      const text = empty ? '' : `×${v.count}`;
      if (r.countEl.textContent !== text) r.countEl.textContent = text;
      r.countEl.style.color = v.selected ? '#ffd87a' : '#ffffff';
      const name = empty ? '空槽' : v.name;
      if (r.nameEl.textContent !== name) r.nameEl.textContent = name;
      // 选中标签：直接写"装填中"，不用猜
      r.tagEl.style.display = v.selected ? 'inline-block' : 'none';
    }
  }

  /** ★ 键帽：白键面 + 渐变 + 下缘厚度 + 内高光，做成"键盘按键"的样子 */
  private buildKeycap(label: string, small = false): HTMLSpanElement {
    const el = document.createElement('span');
    el.textContent = label;
    el.style.cssText = [
      'flex:none', `min-width:${px(small ? 14 : 17)}`, `height:${px(small ? 14 : 16)}`,
      'display:inline-flex', 'align-items:center', 'justify-content:center',
      'padding:0 2px', 'box-sizing:border-box',
      'background:linear-gradient(180deg,#fff 0%,#f2f2f2 52%,#d0d0d0 100%)',
      'border:1px solid #aaa',
      `border-bottom:${px(2)} solid #777`,
      `border-radius:${px(3)}`,
      'box-shadow:0 1px 2px rgba(0,0,0,.65), inset 0 1px 0 rgba(255,255,255,.95)',
      'color:#171717',
      `font:bold ${px(small ? 9 : 10)}/${px(small ? 11 : 13)} ${FONT}`,
      'text-shadow:0 1px 0 rgba(255,255,255,.9)',
    ].join(';');
    return el;
  }

  /** ★ SVG 鼠标：左键 / 滚轮 / 右键涂成棕黄色（对应这三个操作） */
  private buildMouseIcon(): HTMLSpanElement {
    const wrap = document.createElement('span');
    wrap.style.cssText =
      `flex:none;display:inline-flex;width:${px(17)};height:${px(24)};`
      + 'filter:drop-shadow(0 1px 2px rgba(0,0,0,.75));';
    wrap.innerHTML = `
      <svg width="100%" height="100%" viewBox="0 0 24 34" preserveAspectRatio="xMidYMid meet">
        <path d="M12 1.6c6 0 9.4 3.8 9.4 9v13.2c0 5.2-3.4 9-9.4 9s-9.4-3.8-9.4-9V10.6c0-5.2 3.4-9 9.4-9z"
              fill="#10151c" stroke="#e9edf2" stroke-width="1.5"/>
        <path d="M12 2.5c-5.3 0-8.2 3.3-8.2 8.1v5H12V2.5z" fill="#c08a2e"/>
        <path d="M12 2.5c5.3 0 8.2 3.3 8.2 8.1v5H12V2.5z" fill="#c08a2e"/>
        <rect x="10.4" y="4.8" width="3.2" height="7.4" rx="1.6"
              fill="#8a5d12" stroke="#f4d9a2" stroke-width="0.9"/>
        <path d="M12 2.5v12.9M3.8 15.4h16.4" stroke="#e9edf2" stroke-width="1.1"/>
      </svg>`;
    return wrap;
  }

  private buildRow(index: number): RowView {
    const el = document.createElement('div');el.className='combat-ammo-cell';el.dataset.slot=String(index+1);
    el.style.cssText = [
      'display:flex', 'align-items:center', `gap:${px(5)}`,
      `padding:${px(3)} ${px(8)} ${px(3)} ${px(4)}`,
      `border-left:${px(3)} solid rgba(240,207,116,0.45)`,
      'background:rgba(9,13,19,0.82)', `border-radius:${px(2)}`,
      'cursor:pointer', 'user-select:none',
    ].join(';');

    // 图标
    const iconBox = document.createElement('div');iconBox.className='combat-ammo-icon';
    iconBox.style.cssText = [
      'position:relative', `width:${px(26)}`, `height:${px(26)}`, 'flex:none',
      'display:flex', 'align-items:center', 'justify-content:center',
      'background:#0c1117', 'border:1px solid rgba(240,207,116,.6)',
      `font-size:${px(10)};color:rgba(240,207,116,.7)`,
    ].join(';');
    el.appendChild(iconBox);

    // ★ 键帽（1-6）
    el.appendChild(this.buildKeycap(String(index + 1)));

    // 名称 + "装填中"标签
    const nameWrap = document.createElement('div');nameWrap.className='combat-ammo-name';
    nameWrap.style.cssText =
      'flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:flex-start;';
    const nameEl = document.createElement('span');
    nameEl.textContent = '空槽';
    nameEl.style.cssText =
      `font-size:${px(11)};color:#ffffff;text-shadow:0 1px 3px rgba(0,0,0,.85);`
      + 'max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;';
    const tagEl = document.createElement('span');
    tagEl.textContent = '装填中 右键取消装填';
    tagEl.style.cssText =
      `display:none;font-size:9.5px;line-height:${px(10)};color:#ffd87a;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere;white-space:normal;`
      + `border:1px solid rgba(255,216,122,.6);padding:0 1px;border-radius:${px(2)};`;
    nameWrap.append(nameEl, tagEl);
    el.appendChild(nameWrap);

    // ★ 数量列：上方小字「数量」，下方 `×N`
    const countWrap = document.createElement('div');countWrap.className='combat-ammo-count';
    countWrap.style.cssText =
      'flex:none;display:flex;flex-direction:column;align-items:flex-end;'
      + `min-width:${px(30)};`;
    const countLabel = document.createElement('span');countLabel.className='combat-ammo-count-label';
    countLabel.textContent = '数量';
    countLabel.style.cssText =
      `font-size:${px(8)};line-height:${px(9)};color:rgba(255,255,255,.8);letter-spacing:1px;`
      + 'text-shadow:0 1px 2px rgba(0,0,0,.85);';
    const countEl = document.createElement('span');
    countEl.textContent = '';
    countEl.style.cssText =
      `font-size:${px(12)};font-weight:bold;color:#d6dee8;line-height:${px(14)};`;
    countWrap.append(countLabel, countEl);
    el.appendChild(countWrap);

    el.title = `数字键 ${index + 1} 切换（同一格再按一次 = 回基础子弹）`;
    el.addEventListener('click', () => this.onSelect?.(index + 1));
    return { el, iconBox, nameEl, tagEl, countEl, iconId: '\u0000' };
  }

  dispose(): void {
    this.rows.length = 0;
    this.root.remove();
  }
}
