// ============================================================
// InventoryGridRenderer —— 共享背包网格渲染器（纯展示）
// ============================================================
// 职责：接收网格数据（InventoryGrid）+ 物品图标服务 → 渲染为
// HTML 网格。不持有任何 Session 引用，只负责展示。
// ShipUIManager 和 WorldUIManager 均可复用。
// ============================================================

import type { InventoryGrid, ItemInstance } from '../../core/Session';
import type { ItemManager } from '../../systems/inventory/ItemManager';
import { ItemIconRegistry } from '../../services/item/ItemIconRegistry';

export interface InventorySlotClickEvent {
  layer: string;
  row: number;
  col: number;
  item: ItemInstance | null;
}

export class InventoryGridRenderer {
  private iconRegistry: ItemIconRegistry;

  constructor(itemManager: ItemManager, iconRegistry?: ItemIconRegistry) {
    // ★ 共享图标服务：注入则与加工台同路径；缺省内部自建（战斗 UI 体系）
    this.iconRegistry = iconRegistry ?? new ItemIconRegistry(itemManager);
  }

  /**
   * 渲染一个网格到容器
   * @param container 目标 HTMLElement
   * @param grid 数据网格
   * @param layerName 层级名（用于事件回调）
   * @param onSlotClick 点击回调
   * @param cellSize 格子大小（px）
   * @param flashItemId 闪烁的物品 ID（拾取后高亮）
   * @param opts.dragItemIds 这些物品的格子可拖拽（可部署友军 → 拖入友军槽位；装备 → 拖入装备栏）
   */
  render(
    container: HTMLElement,
    grid: InventoryGrid,
    layerName: string,
    onSlotClick?: (e: InventorySlotClickEvent) => void,
    cellSize = 48,
    flashItemId?: string,
    opts?: {
      dragItemIds?: Set<string>;
      /** ★ 网格内自由整理：把源格拖到目标格（同层）时回调（源 "layer,row,col"） */
      onCellDrop?: (src: string, layer: string, row: number, col: number) => void;
      /** ★ 右键单击格子（打开详情：转移 / 丢弃；左键留给"直接使用"） */
      onSlotContextMenu?: (e: InventorySlotClickEvent) => void;
    },
  ): void {
    container.innerHTML = '';
    const rows = grid.length;
    const cols = grid[0]?.length || 0;

    const gridDiv = document.createElement('div');
    gridDiv.style.cssText = `display:grid;grid-template-columns:repeat(${cols},${cellSize}px);gap:2px;justify-content:center;`;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const slot = grid[r][c];
        const cell = this.createCell(slot, cellSize, layerName, r, c, onSlotClick, flashItemId, opts);
        gridDiv.appendChild(cell);
      }
    }
    container.appendChild(gridDiv);
  }

  /** ★ 公开图标获取（友军槽位渲染用） */
  getIcon(itemId: string): HTMLCanvasElement {
    return this.iconRegistry.getIcon(itemId);
  }

  /** ★ 统一图标出口（活动画布 / 静态 img；部署槽与网格同一路径） */
  createIconElement(itemId: string): HTMLCanvasElement | HTMLImageElement {
    return this.iconRegistry.createIconElement(itemId);
  }

  private createCell(
    slot: ItemInstance | null,
    size: number,
    layer: string,
    row: number,
    col: number,
    onSlotClick?: (e: InventorySlotClickEvent) => void,
    flashItemId?: string,
    opts?: {
      dragItemIds?: Set<string>;
      onCellDrop?: (src: string, layer: string, row: number, col: number) => void;
      onSlotContextMenu?: (e: InventorySlotClickEvent) => void;
    },
  ): HTMLElement {
    const el = document.createElement('div');
    // ★ 方舟风：直角方块 + 细灰边；有物品时描边更深
    el.style.cssText = [
      `width:${size}px`, `height:${size}px`,
      `background:${slot ? '#f2f2f3' : 'transparent'}`,
      `border:1px solid ${slot ? '#a8a8ad' : '#d4d4d8'}`,
      'border-radius:0',
      'display:flex', 'align-items:center', 'justify-content:center',
      'font-size:10px', 'color:#313131', 'position:relative',
      `cursor:${slot ? 'pointer' : 'default'}`,
      'overflow:hidden',
      'transition:border-color 0.1s,background 0.1s',
    ].join(';');
    if (slot) {
      el.addEventListener('mouseenter', () => { el.style.borderColor = '#313131'; el.style.background = '#e7e7ea'; });
      el.addEventListener('mouseleave', () => { el.style.borderColor = '#a8a8ad'; el.style.background = '#f2f2f3'; });
    }

    if (slot) {
      // ★ 拾取闪烁：如果该格子物品匹配 flashItemId，添加闪烁类
      if (flashItemId && slot.itemId === flashItemId) {
        el.classList.add('ui-slot-flash');
      }

      // ★ 显示物品图标（统一出口 createIconElement：静态 img / 无人机活动画布）
      try {
        const iconEl = this.iconRegistry.createIconElement(slot.itemId);
        iconEl.style.cssText = 'width:80%;height:80%;object-fit:contain;';
        el.appendChild(iconEl);
      } catch {
        // 降级显示文字缩写
        el.textContent = slot.itemId.slice(0, 3);
      }

      // 数量角标
      if (slot.stackSize > 1) {
        const count = document.createElement('span');
        count.style.cssText = [
          'position:absolute', 'bottom:1px', 'right:3px',
          'font-size:9px', 'color:#313131', 'text-shadow:0 0 3px rgba(255,255,255,0.9)',
        ].join(';');
        count.textContent = `x${slot.stackSize}`;
        el.appendChild(count);
      }

      el.addEventListener('click', () => {
        onSlotClick?.({ layer, row, col, item: slot });
      });

      // ★ 左键 / 右键 = 打开物品操作窗（使用/装备/转移/卸载，统一加工模块 UI）
      el.title = '点击：使用 / 装备 / 转移';
      el.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        opts?.onSlotContextMenu?.({ layer, row, col, item: slot });
      });

      // ★ 所有有物品的格子可拖拽：网格内自由整理（同层移动/交换）
      el.draggable = true;
      el.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/x-grid', `${layer},${row},${col}`);
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
      });
      // ★ 可部署友军 / 可装备：额外携带物品数据 → 拖入出击槽（部署）/ 装备栏（穿戴）
      if (opts?.dragItemIds?.has(slot.itemId)) {
        el.addEventListener('dragstart', (ev) => {
          ev.dataTransfer?.setData('text/x-item', slot.itemId);
          // ★ 源格子坐标（装备栏 drop 用：精确到源 cell 执行使用，避免跨层歧义）
          ev.dataTransfer?.setData('text/x-src', `${layer},${row},${col}`);
        });
      }
    }

    // ★ 目标格接收（含空格 = 移动）：把源格拖到本格
    el.addEventListener('dragover', (ev) => {
      if (ev.dataTransfer?.types.includes('text/x-grid')) ev.preventDefault();
    });
    el.addEventListener('drop', (ev) => {
      const src = ev.dataTransfer?.getData('text/x-grid');
      if (!src) return;
      ev.preventDefault();
      opts?.onCellDrop?.(src, layer, row, col);
    });

    return el;
  }
}