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
import { loadFtxCached } from '../../services/fx/AssetCache';
import { compositeFrameToCanvas } from '../../fx/tex/ftxComposite';

/** ★ 统一格子尺寸（用户 2026-12-01）：所有仓库层都用背包的格子大小，
 *  放不下就按整格换行往下延（不缩小）。 */
export const SLOT_CELL_SIZE = 84;
/** 格子间距（px）；与 render 里 grid 的 gap 保持一致 */
const SLOT_GAP = 4;

/**
 * ★ 背包格子美术（用户 2026-12-01 提供）：/ui/背包格子ui.ftx3.gz
 *   单帧 254×256：顶部深色带 = 物品名、中部浅色区 = 图标、底部深色带 = 数量。
 *   整张位图只解码一次，写进 CSS 变量 --ak-slot-img，所有格子（含多面板）共享。
 */
const SLOT_ART_URL = '/ui/背包格子ui.ftx3.gz';
let slotArtStarted = false;
function ensureSlotArt(): void {
  if (slotArtStarted) return;
  slotArtStarted = true;
  void loadFtxCached(SLOT_ART_URL)
    .then((asset) => {
      const canvas = compositeFrameToCanvas(asset, 0);
      document.documentElement.style.setProperty('--ak-slot-img', `url(${canvas.toDataURL()})`);
    })
    .catch((err) => console.warn('[背包格子] 美术加载失败，降级为纯色格:', err));
}

export interface InventorySlotClickEvent {
  layer: string;
  row: number;
  col: number;
  item: ItemInstance | null;
}

export class InventoryGridRenderer {
  private iconRegistry: ItemIconRegistry;
  private itemManager: ItemManager;

  constructor(itemManager: ItemManager, iconRegistry?: ItemIconRegistry) {
    this.itemManager = itemManager;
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
    cellSize = SLOT_CELL_SIZE,
    flashItemId?: string,
    opts?: {
      dragItemIds?: Set<string>;
      /** ★ 网格内自由整理：把源格拖到目标格（同层）时回调（源 "layer,row,col"） */
      onCellDrop?: (src: string, layer: string, row: number, col: number) => void;
      /** ★ 右键单击格子（打开详情：转移 / 丢弃；左键留给"直接使用"） */
      onSlotContextMenu?: (e: InventorySlotClickEvent) => void;
      /** ★ 这些物品的格子不绘制内容（用户定 2026-12-14：已放进弹药栏的物品，
       *  背包里不再画出来，与装备栏一致）。位置仍占着，只是画成空格且不可交互。 */
      hiddenItemIds?: Set<string>;
    },
  ): void {
    container.innerHTML = '';
    ensureSlotArt();
    const rows = grid.length;
    const cols = grid[0]?.length || 0;

    const gridDiv = document.createElement('div');
    // ★ 固定整格尺寸（用户 2026-12-01）：本层原本有多少列就最多占多少列宽；
    //   面板放不下时按整格换行、整体往下延，绝不缩小格子。
    //   auto-fill 按容器实际宽度装列 —— 背包 6 列、飞船 10 列各自保持原布局，
    //   基地 30 列则自动折成每行可容纳的列数（纵向滚动）。
    const maxW = cols * cellSize + Math.max(0, cols - 1) * SLOT_GAP;
    gridDiv.style.cssText = [
      'display:grid',
      `grid-template-columns:repeat(auto-fill,${cellSize}px)`,
      `gap:${SLOT_GAP}px`,
      'justify-content:center',
      `max-width:${maxW}px`,
      'margin:0 auto',
    ].join(';');

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const slot = grid[r][c];
        // ★ 已在弹药栏里的物品：格子照画（保持布局与列宽），但不画物品、不接收交互
        if (slot && opts?.hiddenItemIds?.has(slot.itemId)) {
          const blank = document.createElement('div');
          blank.className = 'ui-slot ui-slot--empty';
          blank.style.width = `${cellSize}px`;
          blank.style.height = `${cellSize}px`;
          gridDiv.appendChild(blank);
          continue;
        }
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
    const itemName = slot ? this.itemManager.getItemConfig(slot.itemId)?.name ?? slot.itemId : '';
    const el = document.createElement('div');
    // ★ 格子外观全部交给美术（.ui-slot 背景 = 背包格子ui.ftx3.gz）：
    //   顶部深色带放物品名、中部浅色区放图标、底部深色带放数量。
    el.className = slot ? 'ui-slot ui-slot--filled' : 'ui-slot ui-slot--empty';
    el.style.width = `${size}px`;
    el.style.height = `${size}px`;

    if (slot) {
      // ★ 拾取闪烁：如果该格子物品匹配 flashItemId，添加闪烁类
      if (flashItemId && slot.itemId === flashItemId) {
        el.classList.add('ui-slot-flash');
      }

      // ★ 中部浅色区 = 物品图标（统一出口 createIconElement：静态 img / 无人机活动画布）
      const iconBox = document.createElement('div');
      iconBox.className = 'ui-slot-art';
      try {
        const iconEl = this.iconRegistry.createIconElement(slot.itemId);
        iconEl.classList.add('ui-slot-icon');
        iconEl.style.cssText = 'width:100%;height:100%;object-fit:contain;';
        iconBox.appendChild(iconEl);
      } catch {
        // 降级显示文字缩写
        iconBox.textContent = slot.itemId.slice(0, 3);
      }
      el.appendChild(iconBox);

      // ★ 底部深色带 = 数量（白字；只有 1 个时不显示）
      if (slot.stackSize > 1 && size >= 40) {
        const count = document.createElement('div');
        count.className = 'ui-slot-count';
        count.style.fontSize = `${Math.max(9, Math.round(size * 0.12))}px`;
        count.textContent = `x${slot.stackSize}`;
        el.appendChild(count);
      }

      // ★ 顶部深色带 = 物品名（白字；格子太小时不画，避免糊成噪点）
      if (size >= 56) {
        const name = document.createElement('div');
        name.className = 'ui-slot-name';
        name.style.fontSize = `${Math.max(8, Math.round(size * 0.11))}px`;
        name.textContent = itemName;
        el.appendChild(name);
      }

      el.addEventListener('click', () => {
        onSlotClick?.({ layer, row, col, item: slot });
      });

      // ★ 左键 / 右键 = 打开物品操作窗（使用/装备/转移/卸载，统一加工模块 UI）
      el.title = itemName ? `${itemName}（点击：使用 / 装备 / 转移）` : '点击：使用 / 装备 / 转移';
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