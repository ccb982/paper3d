// ============================================================
// InventoryPanel.ts —— 独立背包模块（纯 UI + 操作装配）
// ============================================================
// 封装"标签页 + 网格 + 物品操作窗"完整交互，不依赖宿主生命周期：
//   · 容器（overlay 弹窗 或 嵌入式面板）由宿主提供
//   · 物品点击 → 复用加工模块数量窗 UI 的操作覆盖层（ItemActionOverlay）
//   · 物品变更后通过 onDataChanged 通知宿主刷新
// ShipUIManager / WorldUIManager 均可复用；转移目标由配置的层
// 动态生成（源层取自其它层，地图模式仅暴露 ship/player）。
// ============================================================

import { wireTouchInventoryDrag } from './TouchInventoryDrag';
import { isTouchDevice } from '../../platform/input/TouchBinding';
import type { GameSession, InventoryGrid } from '../../core/Session';
import type { ItemManager, UseItemResult } from '../../systems/inventory/ItemManager';
import { SLOT_COUNT, SLOT_COLS } from '../../systems/inventory/ItemManager';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { InventoryGridRenderer, SLOT_CELL_SIZE } from './InventoryGridRenderer';
import { QUICK_SLOT_TOTAL } from '../../services/ui/QuickSlotPanel';
import { ItemActionOverlay } from './ItemActionOverlay';
import { CSS } from './UIConstants';

export interface InventoryLayerOption {
  key: keyof GameSession['inventories'];
  label: string;
}

/** ★ 弹药栏端口（用户定 2026-12-14）：背包页里也要能看见/摆放弹药栏那 6 格。
 *  数据真源在模式层（WorldMode），背包页只读 + 写回。 */
export interface QuickSlotPort {
  /** 当前 6 格内容（null = 空） */
  list(): (string | null)[];
  /** 该物品能否放进弹药栏（弹药 / 消耗品 / 可放置物） */
  canPut(itemId: string): boolean;
  /** 放到指定格（占用/覆盖该格） */
  putAt(index: number, itemId: string): void;
  /** 清空指定格 */
  clearAt(index: number): void;
}

export interface InventoryPanelOptions {
  session: GameSession;
  itemManager: ItemManager;
  /** 展示的层（顺序即标签顺序） */
  layers: InventoryLayerOption[];
  /** 默认选中的层；缺省 = layers[0] */
  defaultLayer?: keyof GameSession['inventories'];
  /**
   * 各源层可转移到的目标层（key → 目标列表）。
   * 缺省 = 除自己外的所有 layers；只列出此处配置的层。
   */
  transferTargets?: Partial<Record<keyof GameSession['inventories'], Array<keyof GameSession['inventories']>>>;
  /** ★ 可选注入共享图标服务（与加工台同路径）；缺省网格内部自建 */
  iconRegistry?: ItemIconRegistry;
  /** ★ 已废弃（2026-12-01）：格子尺寸固定为背包规格 SLOT_CELL_SIZE，不再按面板宽度缩小；
   *  仓库列多时由网格整格换行往下延。保留字段仅为兼容旧调用。 */
  minWidth?: number;
  /** 物品变更（使用/转移/丢弃）后宿主如何刷新 */
  onDataChanged: () => void;
  /**
   * ★ 方舟风深色筛选条的独立挂载点（可选，2026-12-02）。
   * 提供 = 筛选条横跨整个背包页宽（方舟仓库页那样顶到左右两边）；
   * 不提供 = 筛选条画在主容器顶部。
   */
  topbarRoot?: HTMLElement;
  /** ★ 弹药栏端口（可选）：提供 = 背包页顶部多一排「弹药栏」6 格 */
  quickSlots?: QuickSlotPort;
}

export class InventoryPanel {
  private gridRenderer: InventoryGridRenderer;
  /** ★ 物品操作窗（复用加工模块数量窗 UI：图标 / 数量 / 取消·确定 / 动作选择） */
  private actionOverlay: ItemActionOverlay;
  /** 当前选中的层（跨渲染保持，转移/丢弃后仍停留在当前标签） */
  private currentLayer: keyof GameSession['inventories'] | null = null;
  /** 最近一次渲染的挂载点（数据变更后就地刷新用） */
  private lastContainer: HTMLElement | null = null;

  constructor(private opts: InventoryPanelOptions) {
    this.gridRenderer = new InventoryGridRenderer(opts.itemManager, opts.iconRegistry);
    this.actionOverlay = new ItemActionOverlay({
      session: opts.session,
      itemManager: opts.itemManager,
      createIconElement: (itemId) => this.gridRenderer.createIconElement(itemId),
      transferTargetsFor: (layer) => this.targetsFor(layer),
      onChanged: () => {
        const prev = this.lastContainer;
        this.opts.onDataChanged?.();
        // ★ 宿主未重建背包（如舰内嵌入式背包页）时就地刷新网格，避免操作后显示残留
        //   宿主若已重建，lastContainer 会换成新容器 —— 跳过，避免重复渲染
        if (prev && prev === this.lastContainer && prev.isConnected) this.render(prev);
      },
      onToast: (text, ok) => this.flash(text, ok),
    });
  }

  /** ★ 物品操作窗是否打开 */
  get isDetailOpen(): boolean {
    return this.actionOverlay.isOpen;
  }

  /**
   * ★ 背景数据变化（如拾取新物品）：操作窗是独立覆盖层，无需重建背包，
   *   返回 true 让宿主跳过整面板刷新；真正关闭时由 onChanged 再刷新。
   */
  refreshOpenDetail(): boolean {
    return this.actionOverlay.isOpen;
  }

  /** 当前选中的层（宿主可读取用于刷新指示） */
  get activeLayer(): keyof GameSession['inventories'] | null {
    return this.currentLayer;
  }

  /**
   * ★ 重置回默认层（每次**打开**背包页时调用）。
   * 页内转移/丢弃后的刷新**不要**调用 —— 那会让用户操作完就跳回默认层。
   * 用途：避免"关掉再打开时，上次点的那个仓库（基地仓库）莫名其妙是选中态"。
   */
  resetLayer(): void {
    this.currentLayer = null;
  }

  /** ★ 宿主动态调整可见层（2026-12-01：战场远离飞船时只留玩家背包）。
   *  转移目标由 layers 推导 → 隐藏层自动从转移选项里消失。
   *  当前选中层被隐藏时，渲染会自动回落到第一期层。 */
  setLayers(layers: InventoryLayerOption[]): void {
    this.opts.layers = layers;
  }

  /**
   * 渲染完整背包视图（标签栏 + 网格）到指定容器。
   * @param container 宿主提供的挂载点（overlay 内容 或 嵌入式面板）
   * @param flashItemId 拾取后高亮该 itemId（可选）
   */
  render(container: HTMLElement, flashItemId?: string): void {
    this.lastContainer = container;
    const inv = this.opts.session.inventories;
    const layers = this.opts.layers;
    if (layers.length === 0) return;

    const defaultLayer = this.opts.defaultLayer ?? layers[0].key;
    const resolveLayer = () => {
      const active = this.currentLayer ?? defaultLayer;
      return layers.some(l => l.key === active) ? active : defaultLayer;
    };

    // ★ 方舟风筛选条（深色横条）：左 = 小方块 + 「仓库」，右 = 筛选标签
    //   选中态白底黑字（方舟「全部」标签），未选中暗底白字。
    const tabBar = document.createElement('div');
    tabBar.className = CSS.tabBar;
    const tabMark = document.createElement('div');
    tabMark.className = CSS.tabMark;
    tabMark.textContent = '▦';
    tabBar.appendChild(tabMark);
    const tabLabel = document.createElement('div');
    tabLabel.className = CSS.tabLabel;
    tabLabel.innerHTML = '物资管理 <small>LOGISTICS / STORAGE</small>';
    tabBar.appendChild(tabLabel);
    const tabList = document.createElement('div');
    tabList.className = CSS.tabList;
    tabBar.appendChild(tabList);
    // ★ 选中态（白底黑字）跟着点击走。
    //   之前只在 render 时算一次 → 点页签只换网格、白色高亮钉在原地不动。
    const tabButtons: { key: keyof GameSession['inventories']; el: HTMLButtonElement }[] = [];
    const updateTabState = (activeKey: keyof GameSession['inventories']) => {
      for (const t of tabButtons) {
        t.el.classList.toggle('ui-tab-btn-active', t.key === activeKey);
      }
    };
    for (const layer of layers) {
      const tab = document.createElement('button');
      tab.textContent = layer.label.replace(/^[^\p{L}\p{N}]+/u, '');
      tab.className = CSS.tabButton;
      tab.addEventListener('click', () => {
        this.currentLayer = layer.key;
        updateTabState(layer.key);   // ★ 高亮跟随点击
        showGrid(layer.key);
      });
      tabButtons.push({ key: layer.key, el: tab });
      tabList.appendChild(tab);
    }
    // ★ 用 resolveLayer：当前层被隐藏（如远离飞船）时高亮回落到默认层
    updateTabState(resolveLayer());

    // 网格容器
    const gridView = document.createElement('div');
    gridView.className = 'ak-inventory-grid';
    const workspace = document.createElement('div');
    workspace.className = 'ak-inventory-workspace';
    const inspection = document.createElement('aside');
    inspection.className = 'ak-item-inspection';
    const inspectLabel = document.createElement('small');
    inspectLabel.textContent = 'MATERIAL FILE / 物资档案';
    const inspectArt = document.createElement('div');
    inspectArt.className = 'ak-item-inspection-art';
    const inspectName = document.createElement('strong');
    const inspectDesc = document.createElement('div');
    const inspectCount = document.createElement('small');
    inspection.append(inspectLabel, inspectArt, inspectName, inspectCount, inspectDesc);
    let inspectedId: string | null = null;
    const inspect = (id: string | null, count = 0, source?: HTMLElement) => {
      if (id === inspectedId && id && inspectCount.textContent === `数量 / ${count}`) return;
      inspectedId = id;
      inspectArt.replaceChildren();
      const config = id ? this.opts.itemManager.getItemConfig(id) : null;
      inspectName.textContent = config?.name ?? '选择物资';
      inspectCount.textContent = id ? `数量 / ${count}` : 'STORAGE RECORD';
      inspectDesc.textContent = config?.description ?? (isTouchDevice()?'点击查看物资操作，长按拖动整理。':'悬停查看物资说明，点击打开操作面板。');
      // 只复制现有静态图标或当前画布帧，不再注册动态图标播放器。
      const icon = source?.querySelector<HTMLImageElement | HTMLCanvasElement>('.ui-slot-icon');
      if (icon instanceof HTMLImageElement) {
        const copy = document.createElement('img');
        copy.src = icon.src;
        inspectArt.appendChild(copy);
      } else if (icon instanceof HTMLCanvasElement) {
        const copy = document.createElement('canvas');
        copy.width = icon.width; copy.height = icon.height;
        copy.getContext('2d')?.drawImage(icon, 0, 0);
        inspectArt.appendChild(copy);
      }
    };
    const gridHeader = document.createElement('div');
    gridHeader.className = 'ak-inventory-section ak-inventory-grid-header';
    const gridHeading = document.createElement('span');
    const gridCapacity = document.createElement('span');
    gridHeader.append(gridHeading, gridCapacity);
    const refresh = () => this.render(container, flashItemId);
    // ★ 可拖拽集合：可部署友军（→ 友军槽位）+ 可装备（→ 装备栏），跨全部层
    const allItems = new Set<string>();
    for (const key of Object.keys(inv) as (keyof GameSession['inventories'])[]) {
      for (const it of this.opts.itemManager.getItems(key)) {
        if (this.opts.itemManager.isDeployable(it.itemId) || this.opts.itemManager.isEquip(it.itemId)) {
          allItems.add(it.itemId);
        }
      }
    }
    const showGrid = (layer: keyof GameSession['inventories']) => {
      const grid = inv[layer];
      if (!Array.isArray(grid)) return;
      const used = grid.reduce((n, row) => n + row.filter(Boolean).length, 0);
      const capacity = grid.reduce((n, row) => n + row.length, 0);
      gridHeading.textContent = (layers.find(l => l.key === layer)?.label ?? layer).replace(/^[^\p{L}\p{N}]+/u, '');
      gridCapacity.textContent = `SLOTS  ${used} / ${capacity}`;
      // ★ 已在弹药栏里的物品不再出现在玩家背包格子里（与装备栏一致，用户定 2026-12-14）
      const quickIds = new Set<string>();
      for (const id of this.opts.quickSlots?.list() ?? []) if (id) quickIds.add(id);
      // ★ 固定格子尺寸（用户 2026-12-01）：所有仓库层与背包同规格，放不下就往下延，不缩小
      const cellSize = isTouchDevice() ? 64 : SLOT_CELL_SIZE; // actual mobile layout size, not a CSS-only squeeze
      this.gridRenderer.render(gridView, grid, layer, (e) => {
        // ★ 点击图标 = 打开物品操作窗（复用加工模块 UI：图标/数量/取消·确定 + 动作选择）
        this.actionOverlay.openItem(
          e.layer as keyof GameSession['inventories'], e.row, e.col,
        );
      }, cellSize, flashItemId, {
        dragItemIds: allItems,
        hiddenItemIds: layer === 'player' ? quickIds : undefined,
        // ★ 右键同样进入物品操作窗（与左键统一）
        onSlotContextMenu: (e) => {
          this.actionOverlay.openItem(e.layer as keyof GameSession['inventories'], e.row, e.col);
        },
        // ★ 网格内自由整理（同层移动/交换；跨层走物品操作窗"转移"）
        onCellDrop: (src, dstLayer, dstRow, dstCol) => {
          const [sl, sr, sc] = src.split(',');
          if (sl !== dstLayer) return;
          const r1 = Number(sr), c1 = Number(sc);
          if (!Number.isInteger(r1) || !Number.isInteger(c1)) return;
          if (this.opts.itemManager.swapCells(
            dstLayer as keyof GameSession['inventories'], r1, c1, dstRow, dstCol,
          )) {
            this.opts.onDataChanged?.();
            refresh();
          }
        },
      });
      // 实际格子的顺序与原始网格一致（包含快捷栏隐藏格）。
      const flat = grid.flat();
      const cells = gridView.querySelectorAll<HTMLElement>('.ui-slot');
      inspectedId = null;
      inspect(null);
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const item = flat[i];
        if (!item || !cell.classList.contains('ui-slot--filled')) continue;
        cell.addEventListener('pointerenter', () => inspect(item.itemId, item.stackSize, cell));
      }
    };

    // ★ 出击槽池（SLOT_COUNT 格，2 行 × SLOT_COLS 列）：友军/装备任意混放。
    //   · 背包里的可部署/可装备物品拖入空槽 = 放入（装备在格即已穿戴，贴片全量叠加）
    //   · 槽位内物品拖回网格 = 放回玩家背包
    //   ★ 2026-12-02：改成方舟式模块卡片（白底黑边 + 下方模糊阴影；空槽虚线无阴影）
    const slotPool = document.createElement('div');
    slotPool.className = 'ak-inv-pool';
    slotPool.style.gridTemplateColumns = `repeat(${SLOT_COLS},64px)`;
    slotPool.title = `出击槽（${SLOT_COUNT} 格，2 行 × ${SLOT_COLS} 列：可部署友军 / 装备任意混放；在槽装备即已穿戴）`;
    const poolTitle = document.createElement('div');
    poolTitle.className = 'ak-inv-pool-title';
    poolTitle.innerHTML = '出击配置 <small>LOADOUT / 友军 · 装备</small>';
    slotPool.appendChild(poolTitle);
    const slots = this.opts.itemManager.getSlots();
    for (let s = 0; s < SLOT_COUNT; s++) {
      const itemId = slots[s];
      const cell = document.createElement('div');
      cell.className = itemId
        ? 'ak-inv-pool-cell ak-inv-pool-cell--filled'
        : 'ak-inv-pool-cell ak-inv-pool-cell--empty';
      if (itemId) {
        // 已放入：只显示图标（★ 2026-12-02 用户定调：装备的物品不显示名字）；
        //   名字挪到 hover 提示里，图标占满整格。
        try {
          // ★ 统一图标出口（与网格一致）：无人机 → 活动画布（翅膀持续抖动，非随机帧快照）
          const iconEl = this.gridRenderer.createIconElement(itemId);
          iconEl.style.cssText = 'width:84%;height:84%;object-fit:contain;';
          cell.appendChild(iconEl);
        } catch {
          cell.textContent = itemId.slice(0, 4);
        }
        cell.title = this.opts.itemManager.getItemConfig(itemId)?.name ?? itemId;
        cell.draggable = true;
        cell.addEventListener('dragstart', (ev) => {
          ev.dataTransfer?.setData('text/x-slot', String(s));
          if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
        });
        // ★ 点击已装备物品 = 打开同一物品操作窗（可选择卸载）
        cell.addEventListener('click', () => this.actionOverlay.openEquipped(s));
      } else {
        cell.textContent = '空';
      }
      // 接收拖入：背包物品 → 放入该槽；槽位物品 → 槽间移动/交换（一格一个，违规拒绝）
      cell.addEventListener('dragover', (ev) => ev.preventDefault());
      cell.addEventListener('drop', (ev) => {
        ev.preventDefault();
        const fromSlot = ev.dataTransfer?.getData('text/x-slot');
        const itemId2 = ev.dataTransfer?.getData('text/x-item');
        let result: UseItemResult | null = null;
        if (fromSlot) {
          // ★ 槽位间移动/交换：目标空 = 移动，目标占用 = 互换
          const fromIdx = Number(fromSlot);
          if (Number.isInteger(fromIdx)) {
            result = this.opts.itemManager.swapSlots(fromIdx, s);
          }
        } else if (itemId2) {
          const src = ev.dataTransfer?.getData('text/x-src');
          if (src) {
            const [l, r, c] = src.split(',');
            if (l && Number.isInteger(Number(r)) && Number.isInteger(Number(c))) {
              // ★ 空槽 = 放入；已占用 = 与槽内物品互换（可装备/可部署均支持）
              result = this.opts.itemManager.swapIntoSlot(s, l as keyof GameSession['inventories'], Number(r), Number(c));
            }
          }
        }
        if (result?.success) {
          this.opts.onDataChanged();
          refresh();
        }
      });
      slotPool.appendChild(cell);
    }

    // 网格兜底接收：出击槽 / 弹药栏拖出 → 放回背包（弹药栏只清格，物品本来就在背包里）
    gridView.addEventListener('dragover', (ev) => ev.preventDefault());
    gridView.addEventListener('drop', (ev) => {
      const quickStr = ev.dataTransfer?.getData('text/x-quick');
      if (quickStr !== undefined && quickStr !== '') {
        ev.preventDefault();
        const idx = Number(quickStr);
        const qs = this.opts.quickSlots;
        if (qs && Number.isInteger(idx)) {
          qs.clearAt(idx);
          refresh();
        }
        return;
      }
      const slotStr = ev.dataTransfer?.getData('text/x-slot');
      if (slotStr !== undefined && slotStr !== '') {
        ev.preventDefault();
        if (this.opts.itemManager.removeFromSlot(Number(slotStr))) {
          this.opts.onDataChanged();
          refresh();
        }
      }
    });

    showGrid(resolveLayer());

    // ★ 弹药栏（用户定 2026-12-14）：背包页也要有专门的弹药栏那一排。
    //   6 格 = 弹药 / 消耗品 / 可放置物（基础子弹不占栏）；
    //   从网格拖入 = 放入该格；点已放物品 = 移出；格与格可互换。
    const qs = this.opts.quickSlots;
    const quickPool = document.createElement('div');
    quickPool.className = 'ak-inv-pool';
    quickPool.style.gridTemplateColumns = `repeat(${QUICK_SLOT_TOTAL},64px)`;
    quickPool.title = '弹药栏（6 格：弹药 / 消耗品 / 可放置物；基础子弹不占栏；游戏内数字键 1-6 使用）';
    const quickTitle = document.createElement('div');
    quickTitle.className = 'ak-inv-pool-title';
    quickTitle.innerHTML = '快捷物资 <small>QUICK USE / 1–6</small>';
    quickPool.appendChild(quickTitle);
    if (qs) {
      const list = qs.list();
      for (let s = 0; s < list.length; s++) {
        const itemId = list[s];
        const cell = document.createElement('div');
        cell.className = itemId
          ? 'ak-inv-pool-cell ak-inv-pool-cell--filled'
          : 'ak-inv-pool-cell ak-inv-pool-cell--empty';
        // ★ 键帽（1-6）+ 数量角标：与左下角弹药栏同一套读法
        //   （用户 2026-12-14："看不出哪个是数量、按什么键"）
        //   ★ 键帽做成"键盘按键"的样子（白键面 + 下缘厚度 + 内高光）
        const keyTag = document.createElement('div');
        keyTag.textContent = String(s + 1);
        keyTag.style.cssText = [
          'position:absolute', 'left:2px', 'top:2px', 'min-width:15px', 'height:14px',
          'display:flex', 'align-items:center', 'justify-content:center',
          'padding:0 2px', 'box-sizing:border-box',
          'background:linear-gradient(180deg,#ffffff 0%,#e8ecf1 52%,#ccd3db 100%)',
          'border:1px solid #9ea7b1', 'border-bottom:2px solid #7b858f',
          'color:#1b222b', 'text-shadow:0 1px 0 rgba(255,255,255,.9)',
          'font:bold 10px/12px "Microsoft YaHei",sans-serif', 'border-radius:3px', 'z-index:2',
          'box-shadow:0 1px 2px rgba(0,0,0,.45)',
        ].join(';');
        cell.appendChild(keyTag);
        if (itemId) {
          try {
            const iconEl = this.gridRenderer.createIconElement(itemId);
            iconEl.style.cssText = 'width:84%;height:84%;object-fit:contain;';
            cell.appendChild(iconEl);
          } catch {
            const fallback = document.createElement('span');
            fallback.textContent = itemId.slice(0, 4);
            cell.appendChild(fallback);
          }
          const count = this.opts.itemManager.countItem('player', itemId);
          const countTag = document.createElement('div');
          countTag.textContent = `×${count}`;
          countTag.style.cssText = [
            'position:absolute', 'right:2px', 'bottom:1px', 'padding:0 3px',
            'background:rgba(49,49,49,.9)', 'color:#ffd87a',
            'font:bold 11px/14px "Microsoft YaHei",sans-serif', 'border-radius:2px', 'z-index:2',
          ].join(';');
          cell.appendChild(countTag);
          const name = this.opts.itemManager.getItemConfig(itemId)?.name ?? itemId;
          cell.title = `${name}（数量 ${count}；数字键 ${s + 1} 使用；点击 / 拖回背包 = 移出弹药栏）`;
          // 点击 = 移出（回基础子弹那条链路由模式层自愈）
          cell.addEventListener('click', () => {
            qs.clearAt(s);
            refresh();
          });
          cell.draggable = true;
          cell.addEventListener('dragstart', (ev) => {
            ev.dataTransfer?.setData('text/x-quick', String(s));
            if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
          });
        } else {
          const emptyLabel = document.createElement('span');
          emptyLabel.textContent = '空';
          cell.appendChild(emptyLabel);
          cell.title = `空槽（数字键 ${s + 1}；从背包把弹药 / 消耗品 / 放置物拖进来）`;
        }
        cell.addEventListener('dragover', (ev) => ev.preventDefault());
        cell.addEventListener('drop', (ev) => {
          ev.preventDefault();
          const fromQuick = ev.dataTransfer?.getData('text/x-quick');
          if (fromQuick !== undefined && fromQuick !== '') {
            // 格与格互换/移动
            const from = Number(fromQuick);
            if (!Number.isInteger(from) || from === s) return;
            const other = list[from] ?? null;
            if (other) qs.putAt(s, other);
            else qs.clearAt(s);
            if (itemId) qs.putAt(from, itemId);
            else qs.clearAt(from);
            refresh();
            return;
          }
          // ★ 从背包网格拖入：弹药 / 消耗品 / 放置物**不在**"可拖拽集合"里，
          //   不会携带 text/x-item —— 必须按源格坐标去背包里取物品 id
          //   （否则基地里根本放不进弹药栏，用户 2026-12-14 反馈）。
          const src = ev.dataTransfer?.getData('text/x-src')
            || ev.dataTransfer?.getData('text/x-grid') || '';
          let srcItemId = ev.dataTransfer?.getData('text/x-item') ?? '';
          let srcLayer = '';
          if (src) {
            const [l, r, c] = src.split(',');
            srcLayer = l ?? '';
            const g = l
              ? this.opts.session.inventories[l as keyof GameSession['inventories']]
              : null;
            if (Array.isArray(g)) {
              const cell2 = g[Number(r)]?.[Number(c)] ?? null;
              srcItemId = srcItemId || (cell2?.itemId ?? '');
            }
          }
          if (!srcItemId) return;
          // ★ 弹药栏挂在玩家身上（战场按玩家背包计数）⇒ 只认玩家背包里的物品，
          //   基地仓库 / 飞船仓库里的东西要先挪到玩家背包（否则出击后这格会自己空掉）
          if (srcLayer && srcLayer !== 'player') {
            this.flash('弹药栏只放玩家背包里的物品', false);
            return;
          }
          if (!qs.canPut(srcItemId)) {
            this.flash('该物品不能放进弹药栏', false);
            return;
          }
          qs.putAt(s, srcItemId);
          refresh();
        });
        quickPool.appendChild(cell);
      }
    }

    container.innerHTML = '';
    // ★ 筛选条：给了 topbarRoot 就横跨整页宽（方舟仓库页那样顶到左右两边），
    //   否则退回画在主容器顶部。
    const topHost = this.opts.topbarRoot;
    if (topHost) {
      topHost.innerHTML = '';
      topHost.appendChild(tabBar);
    } else {
      container.appendChild(tabBar);
    }
    const loadout = document.createElement('div');
    loadout.className = 'ak-inventory-loadout';
    loadout.appendChild(slotPool);
    if (qs) loadout.appendChild(quickPool);
    const storage = document.createElement('div');
    storage.className = 'ak-inventory-storage';
    storage.append(gridHeader, gridView);
    workspace.append(storage, inspection);
    container.append(loadout, workspace);
    if(isTouchDevice()){const wrap=document.createElement('div');wrap.className='touch-inventory-zone';wrap.append(loadout,workspace);container.append(wrap);wireTouchInventoryDrag(wrap);}
  }

  /** 转移目标：优先用 transferTargets 定制，否则 = 除自己外的所有层 */
  private targetsFor(layer: keyof GameSession['inventories']): InventoryLayerOption[] {
    const custom = this.opts.transferTargets?.[layer];
    if (custom && custom.length > 0) {
      return custom
        .map(key => this.opts.layers.find(l => l.key === key))
        .filter((l): l is InventoryLayerOption => !!l);
    }
    return this.opts.layers.filter((t) => t.key !== layer);
  }

  /** ★ 宿主动态注入弹药栏端口（WorldMode 在创建后接线） */
  setQuickSlots(port: QuickSlotPort | null): void {
    this.opts.quickSlots = port ?? undefined;
  }

  /** ★ 轻提示（操作结果）：底部居中浮一条，1.4s 自动消失 */
  private flash(text: string, ok: boolean): void {
    if (!text) return;
    for (const old of Array.from(document.querySelectorAll('.ui-inv-toast'))) old.remove();
    const el = document.createElement('div');
    el.className = 'ui-inv-toast';
    el.textContent = text;
    el.style.cssText = [
      'position:fixed', 'left:50%', 'bottom:64px', 'transform:translateX(-50%)',
      'z-index:500', 'pointer-events:none', 'white-space:pre-line',
      'padding:8px 18px', 'border-radius:0', 'font:13px/1.5 "Microsoft YaHei",sans-serif',
      'letter-spacing:1px',
      `color:${ok ? '#313131' : '#c02626'}`,
      'background:rgba(255,255,255,0.96)',
      `border:1px solid ${ok ? '#313131' : '#d92c2c'}`,
      'box-shadow:0 4px 16px rgba(0,0,0,0.25)',
    ].join(';');
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }
}
