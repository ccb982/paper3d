// ============================================================
// QuickSlotPanel —— 弹药槽（左下角，6 格，沿用旧弹药栏的行样式）
// ============================================================
// 用户定调（2026-12-14）：
//   · 「装太多弹药不现实」→ 只有 **6 个槽**，放弹药 / 消耗品 / 可放置物；
//   · **基础子弹不占栏**（不选中任何槽 = 基础子弹，∞ 隐式存在）；
//   · UI **沿用旧弹药栏的行样式**（金边行 + 图标 + 名称 + 数量），不是方格；
//   · 两列 × 三行（6 格）；点击 / 数字键 1-6 切换；裸滚轮前后切换（跳过空槽）。
// 渲染：DOM diff（图标变了才重建，数量/选中态只改文本与颜色）。

import type { ItemManager } from '../../systems/inventory/ItemManager';
import { ItemIconRegistry } from '../item/ItemIconRegistry';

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

/** ★ 槽位总数（不含基础子弹；用户定：6 格） */
export const QUICK_SLOT_TOTAL = 6;

/** 尺寸缩放（与旧弹药栏同口径：基准值 × S） */
const S = 4 / 3;
const px = (base: number): string => `${Math.round(base * S)}px`;

interface RowView {
  el: HTMLDivElement;
  iconBox: HTMLDivElement;
  keyEl: HTMLSpanElement;
  nameEl: HTMLSpanElement;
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
    this.root.style.cssText = [
      'position:fixed', 'left:8px', 'bottom:12px', 'z-index:998',
      // ★ 旧样式形状：列优先流，每列 3 行 → 6 格正好两列
      'display:grid', 'grid-auto-flow:column', `grid-auto-columns:${px(168)}`,
      'grid-template-rows:repeat(3,auto)', `gap:${px(4)} ${px(6)}`,
      'pointer-events:auto',
    ].join(';');
    document.body.appendChild(this.root);
    for (let i = 0; i < QUICK_SLOT_TOTAL; i++) {
      const row = this.buildRow(i);
      this.rows.push(row);
      this.root.appendChild(row.el);
    }
  }

  /** 由模式层注入切换回调（点击行 → 切换选中槽） */
  setSelector(cb: (index: number) => void): void {
    this.onSelect = cb;
  }

  /** ★ 显隐（航行操船期隐藏） */
  setVisible(v: boolean): void {
    this.root.style.display = v ? 'grid' : 'none';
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
      r.el.style.background = v.selected ? 'rgba(60,44,16,0.92)' : 'rgba(9,13,19,0.82)';
      r.el.style.borderLeftColor = v.selected ? '#ffd87a' : 'rgba(240,207,116,0.45)';
      r.el.style.boxShadow = v.selected ? `0 0 ${px(8)} rgba(240,207,116,0.45)` : 'none';
      r.el.style.opacity = empty ? '0.45' : '1';
      const text = empty ? '' : `${v.count}`;
      if (r.countEl.textContent !== text) r.countEl.textContent = text;
      r.countEl.style.color = v.selected ? '#ffd87a' : '#d6dee8';
      const name = empty ? '空槽' : v.name;
      if (r.nameEl.textContent !== name) r.nameEl.textContent = name;
    }
  }

  private buildRow(index: number): RowView {
    const el = document.createElement('div');
    el.style.cssText = [
      'display:flex', 'align-items:center', `gap:${px(7)}`,
      `padding:${px(3)} ${px(10)} ${px(3)} ${px(4)}`,
      `border-left:${px(3)} solid rgba(240,207,116,0.45)`,
      'background:rgba(9,13,19,0.82)', `border-radius:${px(2)}`,
      'cursor:pointer', 'user-select:none',
    ].join(';');
    const iconBox = document.createElement('div');
    iconBox.style.cssText = [
      'position:relative', `width:${px(26)}`, `height:${px(26)}`, 'flex:none',
      'display:flex', 'align-items:center', 'justify-content:center',
      `background:#0c1117`, `border:1px solid rgba(240,207,116,.6)`,
      `font-size:${px(10)};color:rgba(240,207,116,.7)`,
    ].join(';');
    el.appendChild(iconBox);
    const keyEl = document.createElement('span');
    keyEl.textContent = String(index + 1);
    keyEl.style.cssText =
      `font-size:${px(10)};color:rgba(240,207,116,.7);flex:none;width:${px(10)};`;
    el.appendChild(keyEl);
    const nameEl = document.createElement('span');
    nameEl.textContent = '空槽';
    nameEl.style.cssText =
      `font-size:${px(11)};color:#d6dee8;text-shadow:0 1px 2px rgba(0,0,0,.7);`
      + 'flex:1 1 auto;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;';
    el.appendChild(nameEl);
    const countEl = document.createElement('span');
    countEl.textContent = '';
    countEl.style.cssText =
      `font-size:${px(12)};font-weight:bold;color:#d6dee8;margin-left:${px(4)};flex:none;`;
    el.appendChild(countEl);
    el.addEventListener('click', () => this.onSelect?.(index + 1));
    return { el, iconBox, keyEl, nameEl, countEl, iconId: '\u0000' };
  }

  dispose(): void {
    this.rows.length = 0;
    this.root.remove();
  }
}
