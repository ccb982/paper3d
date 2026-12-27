// ============================================================
// ShipUIManager.ts —— 舰船 UI 管理器
// 封装所有舰船 UI（三面板 + 背包 + 合成 + 抽卡 + 对话）
// 继承 BaseInteractionUI 统一管理弹窗栈。
// ============================================================

import { BaseInteractionUI, Panel } from '../BaseInteractionUI';
import type { GameSession } from '../../core/Session';
import { ItemManager } from '../../systems/inventory/ItemManager';
import { CraftingManager } from '../../systems/inventory/CraftingManager';
import { InteractionManager } from '../../systems/interaction/InteractionManager';
import { InventoryPanel } from '../shared/InventoryPanel';
import { renderDialogBubble } from '../components/DialogBubble';
import type { CraftingOverlay } from './CraftingOverlay';
import type { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import { ActionPanel } from './ShipPanels';
import { computeCombatStats } from '../../core/Session';
import { RELIC_ITEM_CONFIG, relicKindOf } from '../../config/relics';
import { CharacterStatsPanel, type CharacterStatsSnapshot } from '../shared/CharacterStatsPanel';
import type { FtxAsset } from '../../vendor/player/FtxAsset';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import { compositeFrameToCanvas } from '../shared/ftxFrameToCanvas';
import { loadFtxCached } from '../../services/fx/AssetCache';

type ShipPanel = 'action' | 'formation' | 'operator' | 'none';

import { mountKeyHints } from '../shared/KeyHints';

export class ShipUIManager extends BaseInteractionUI {
  private currentPanel: ShipPanel = 'none';
  /** ★ 编队 → 完整背包页（2026-09-12）：角色属性 + 背包网格 + 出击槽 */
  private characterStatsPanel = new CharacterStatsPanel();
  private inventoryPageOpen = false;
  /** ★ 背包页左栏（角色属性）挂载点：换装后就地刷新用 */
  private inventoryStatsRoot: HTMLDivElement | null = null;
  /** ★ 干员档案页（2026-11-30 用户定）：角色页签（主角 / 普瑞赛斯 Boss 态），不含遗物 */
  private operatorPageOpen = false;
  private operatorCleanup: (() => void) | null = null;
  private root: HTMLDivElement;
  private panelContainer: HTMLDivElement;
  private titleEl: HTMLDivElement;
  private inventoryPanel: InventoryPanel;
  /** ★ 方舟风筛选条挂载点（横跨背包页整宽；2026-12-02） */
  private inventoryTopbar: HTMLDivElement;
  private _craftingOverlay: CraftingOverlay | null = null;

  /** 设置加工台覆盖层（替代原简单合成台弹窗） */
  setCraftingOverlay(overlay: CraftingOverlay): void {
    this._craftingOverlay = overlay;
  }

  /** ★ 快捷键说明条（主页面/舰船共用；用户定 2026-09-30） */
  private readonly keyHints = mountKeyHints();

  constructor(
    private session: GameSession,
    private itemManager: ItemManager,
    _craftingManager: CraftingManager,
    _interactionManager: InteractionManager,
    private iconRegistry: ItemIconRegistry,
    private onDepart: (() => void) | null,
    /** ★ 角色立绘素材（BaseMode 注入：与基地 3D 同一份，避免二次解码） */
    private heroAsset: FtxAsset | null = null,
    private bossAsset: FrameAssetSource | null = null,
  ) {
    super();
    // ★ 独立背包模块：舰船模式显示全部三层 + 支持"转移到基地"
    //   图标服务注入共享实例（与加工台同一路径）
    // ★ 方舟风筛选条挂载点（同一个 DOM 节点，每次开页把它挪进新 content）
    this.inventoryTopbar = document.createElement('div');
    this.inventoryPanel = new InventoryPanel({
      session,
      itemManager,
      iconRegistry,
      topbarRoot: this.inventoryTopbar,
      layers: [
        { key: 'base', label: '🏠 基地仓库' },
        { key: 'ship', label: '🚀 飞船仓库' },
        { key: 'player', label: '🎒 玩家背包' },
      ],
      // 互相全通：基地↔飞船↔玩家 各自可转去另外两个
      transferTargets: {
        base: ['ship', 'player'],
        ship: ['base', 'player'],
        player: ['base', 'ship'],
      },
      defaultLayer: 'player',
      onDataChanged: () => {
        // ★ 背包数据变化（换装/转移/丢弃）→ 属性面板就地刷新：
        //   基地内刚装备/卸下的加成立刻可见（此前要重开页面或出击往返才更新）
        this.refreshInventoryStats();
        if (this.currentPanel !== 'none') this.refreshPanelContent();
      },
    });
    // ★ 弹药栏（用户定 2026-12-14）：基地背包页显示与战场左下角同一份 6 格
    //   （数据真源 = session.player.ammoSlots，存档持久）。
    this.inventoryPanel.setQuickSlots({
      list: () => this.itemManager.getAmmoSlots(),
      canPut: (id) => this.itemManager.isQuickSlotItem(id),
      putAt: (i, id) => {
        if (this.itemManager.putAmmoSlot(i, id)) this.itemManager.markAmmoKnown(id);
      },
      clearAt: (i) => {
        const id = this.itemManager.getAmmoSlots()[i] ?? null;
        this.itemManager.clearAmmoSlot(i);
        // ★ 基地里手动移出同样记进存档：出击后不会被"自动填充"塞回来
        if (id) this.itemManager.markAmmoKnown(id);
      },
    });
    this.root = document.createElement('div');
    this.root.id = 'ship-ui-root';
    this.root.style.cssText = [
      'position:fixed', 'top:0', 'left:0', 'width:100%', 'height:100%',
      'pointer-events:none', 'font-family:Microsoft YaHei,sans-serif', 'z-index:100',
    ].join(';');
    document.body.appendChild(this.root);

    // 标题
    this.titleEl = document.createElement('div');
    this.titleEl.style.cssText = [
      'position:absolute', 'top:12px', 'left:50%', 'transform:translateX(-50%)',
      'color:#f9f9f9', 'font-size:18px', 'font-weight:bold', 'letter-spacing:5px',
      'text-shadow:0 0 14px rgba(255,255,255,0.22)', 'pointer-events:none',
    ].join(';');
    this.titleEl.textContent = `罗德岛本舰 · 第 ${this.session.meta.day} 天`;
    this.root.appendChild(this.titleEl);

    // 面板容器（★ 方舟风：白底黑字 + 细灰边 + 顶部黑高光 + 直角）
    this.panelContainer = document.createElement('div');
    this.panelContainer.id = 'ship-panel-container';
    this.panelContainer.style.cssText = [
      'position:absolute', 'top:60px', 'left:50%', 'transform:translateX(-50%)',
      'width:600px', 'max-height:calc(100vh - 160px)', 'overflow-y:auto',
      'background:#f9f9f9', 'border:1px solid #c4c4c8', 'border-top-color:#313131',
      'border-radius:0', 'padding:16px', 'display:none',
      'pointer-events:auto',
      'color:#313131', 'box-shadow:0 24px 80px rgba(0,0,0,0.35)',
      // ★ 滚动条隐藏（内容仍可滚轮滚动）
      'scrollbar-width:none', '-ms-overflow-style:none',
    ].join(';');;
    if (!document.getElementById('ship-panel-scroll-style')) {
      const st = document.createElement('style');
      st.id = 'ship-panel-scroll-style';
      st.textContent = '#ship-panel-container::-webkit-scrollbar{width:0;height:0;display:none;}';
      document.head.appendChild(st);
    }
    this.root.appendChild(this.panelContainer);

    // ★ 模态面板栈挂载到 body（新 PanelManager 拥有遮罩层）
    this.panels.mount(document.body);
  }

  /** 更新标题（换天时调用） */
  updateTitle(): void {
    this.titleEl.textContent = `罗德岛本舰 · 第 ${this.session.meta.day} 天`;
  }

  // ============================================================
  // 面板切换
  // ============================================================

  /** 切换面板（公开供按钮点击调用）；★ 编队 → 直接打开完整背包页 */
  togglePanel(panel: ShipPanel): void {
    if (panel === 'formation') {
      this.toggleInventoryPage();
      return;
    }
    // ★ 干员 → 角色档案页（2026-11-30 用户定：不再是遗物清单）
    if (panel === 'operator') {
      this.toggleOperatorPage();
      return;
    }
    if (this.currentPanel === panel) {
      this.closeCurrentPanel();
      return;
    }
    this.currentPanel = panel;
    this.renderPanel(panel);
  }

  private closeCurrentPanel(): void {
    this.currentPanel = 'none';
    this.panelContainer.style.display = 'none';
    this.panelContainer.innerHTML = '';
  }

  private renderPanel(panel: ShipPanel): void {
    this.panelContainer.style.display = 'block';
    this.panelContainer.innerHTML = '';
    let content: HTMLElement | null = null;
    switch (panel) {
      case 'action': {
        const p = new ActionPanel({
          session: this.session,
          onDepart: this.onDepart,
        });
        content = this.buildSidePanel(p);
        break;
      }
      case 'none':
        break;
    }
    if (content) this.panelContainer.appendChild(content);
  }

  // ============================================================
  // 干员 → 角色档案页（2026-11-30 用户定）
  //   左：动态立绘（主角 / 普瑞赛斯）；右：角色介绍
  //   「普瑞赛斯」页签仅在 Boss 态出现（已拥有且未通关）
  //   页签 = 角色列表：后续新增友军只需往 defs 里追加一条
  // ============================================================

  private toggleOperatorPage(): void {
    if (this.operatorPageOpen) {
      this.closePanel('base-operator');
      return;
    }
    this.ensureOperatorStyle();

    const content = document.createElement('div');
    content.className = 'ak-op-page ak-dossier';

    // ★ 方舟风筛选条（与背包页同一套）：左 = 小方块 + 「干员」，右 = 角色页签
    const tabs = document.createElement('div');
    tabs.className = 'ui-tab-bar';
    const tabMark = document.createElement('div');
    tabMark.className = 'ui-tab-mark';
    tabMark.textContent = '▦';
    tabs.appendChild(tabMark);
    const tabLabel = document.createElement('div');
    tabLabel.className = 'ui-tab-label';
    tabLabel.innerHTML = '干员档案 <small>OPERATOR FILE</small>';
    tabs.appendChild(tabLabel);
    const tabList = document.createElement('div');
    tabList.className = 'ui-tab-list';
    tabs.appendChild(tabList);
    const bodyHost = document.createElement('div');
    bodyHost.className = 'ak-op-body';
    content.append(tabs, bodyHost);

    type OpTab = 'hero' | 'boss';
    const owned = this.session.outOfRun?.owned ?? {};
    const bossActive = !!owned.priestess && !this.session.meta?.bossCleared;
    const defs: { id: OpTab; label: string }[] = [
      { id: 'hero', label: '维维美' },
      ...(bossActive ? [{ id: 'boss' as const, label: '普瑞赛斯' }] : []),
    ];

    let cleanup: (() => void) | null = null;
    const buttons: HTMLButtonElement[] = [];
    const showTab = (id: OpTab) => {
      cleanup?.();
      cleanup = null;
      bodyHost.innerHTML = '';
      for (let i = 0; i < buttons.length; i++) {
        // ★ 方舟风：选中 = 白底黑字反色（与背包筛选条一致）；未选中 = 暗底白字
        buttons[i].classList.toggle('ui-tab-btn-active', defs[i].id === id);
      }
      const r = this.buildOperatorProfile(id);
      bodyHost.appendChild(r.el);
      cleanup = r.cleanup;
    };

    for (const d of defs) {
      const btn = document.createElement('button');
      btn.textContent = d.label;
      btn.className = 'ui-tab-btn';
      btn.onclick = () => showTab(d.id);
      buttons.push(btn);
      tabList.appendChild(btn);
    }

    showTab('hero');
    this.operatorPageOpen = true;
    this.operatorCleanup = () => { cleanup?.(); cleanup = null; };
    this.openPanel({
      id: 'base-operator',
      title: '干员',
      render: () => content,
      onClose: () => {
        this.operatorPageOpen = false;
        cleanup?.();
        cleanup = null;
        this.operatorCleanup = null;
      },
    });
  }

  /** 单个角色档案：左动态立绘舞台 + 右介绍 */
  private buildOperatorProfile(kind: 'hero' | 'boss'): { el: HTMLElement; cleanup: () => void } {
    const row = document.createElement('div');
    row.className = 'ak-op-profile';
    row.dataset.profile = kind;

    const stage = document.createElement('div');
    // ★ 方舟风立绘舞台：浅底 + 顶部黑高光条 + 底部深色渐隐 + 卡片下方模糊阴影
    stage.className = 'ak-op-stage';
    const backdrop = document.createElement('div');
    backdrop.className = 'ak-op-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');
    backdrop.innerHTML = `<span>RHODES ISLAND / PERSONNEL</span><b>${kind === 'hero' ? '01' : '02'}</b><i></i><small>VISUAL RECORD • ${kind === 'hero' ? 'OPERATOR' : 'BOSS'}</small>`;
    stage.appendChild(backdrop);

    const floatWrap = document.createElement('div');
    floatWrap.className = 'ak-op-portrait';
    stage.appendChild(floatWrap);

    const info = document.createElement('div');
    info.className = 'ak-op-info';
    row.append(stage, info);

    const isHero = kind === 'hero';
    const nameEl = document.createElement('div');
    nameEl.className = 'ak-op-name';
    nameEl.textContent = isHero ? '维维美' : '普瑞赛斯';
    // ★ 身份标签：干员 = 黑底白字；BOSS = 深红底（与抽卡结果卡 / 遗物面板的 BOSS 标识一致）
    const badge = document.createElement('span');
    badge.className = isHero ? 'ak-op-badge' : 'ak-op-badge ak-op-badge--boss';
    badge.textContent = isHero ? '干员' : 'BOSS';
    nameEl.appendChild(badge);
    const subEl = document.createElement('div');
    subEl.className = 'ak-op-sub';
    subEl.textContent = isHero ? '罗德岛本舰 · 干员' : '四维空间 · 唯一的 6★';
    const rule = document.createElement('div');
    rule.className = 'ak-op-rule';
    const descEl = document.createElement('div');
    descEl.className = 'ak-op-desc';
    descEl.textContent = isHero
      ? '罗德岛本舰的干员，也是你在这片废土上操控的人。\n\n'
        + '话不多，枪很稳。比起说漂亮话，她更习惯先确保所有人都能活着回来。\n\n'
        + '每天清晨，她都在同一张出击台前检查装备；每天夜里，她把还没打完的子弹一颗颗压回弹匣。'
      : '四维空间的访客，这条路的尽头。\n\n'
        + '她不会先动手——她只是把时间折成一条回廊，看着你一步一步走过来。\n\n'
        + '击败她，这一场循环才会真正结束。';
    const kicker = document.createElement('div');
    kicker.className = 'ak-op-kicker';
    kicker.textContent = isHero ? 'PERSONNEL RECORD / 01' : 'SPECIAL RECORD / 02';
    const section = document.createElement('div');
    section.className = 'ak-op-section';
    section.textContent = '基础档案  /  PROFILE';
    info.append(kicker, nameEl, subEl, rule, section, descEl);
    if (!isHero) {
      // ★ 档案卡：黑底标题条 + 白底正文 + 下方模糊阴影
      const card = document.createElement('div');
      card.className = 'ak-op-card';
      const cardHead = document.createElement('div');
      cardHead.className = 'ak-op-card-head';
      cardHead.textContent = '档案';
      const cardBody = document.createElement('div');
      cardBody.className = 'ak-op-card-body';
      cardBody.textContent = RELIC_ITEM_CONFIG.priestess?.description ?? '';
      card.append(cardHead, cardBody);
      info.appendChild(card);
    }

    let alive = true;
    let timer: number | null = null;
    const putCanvas = (canvas: HTMLCanvasElement) => {
      if (!alive) return;
      canvas.className = 'ak-op-art';
      floatWrap.appendChild(canvas);
    };

    if (isHero) {
      const paintHero = (asset: FtxAsset) => {
        const i0 = asset.resolveFrame('前0') ?? asset.resolveFrame('前') ?? 0;
        const i1 = asset.resolveFrame('前1') ?? i0;
        let c0: HTMLCanvasElement;
        let c1: HTMLCanvasElement;
        try {
          c0 = compositeFrameToCanvas(asset, i0);
          c1 = i1 !== i0 ? compositeFrameToCanvas(asset, i1) : c0;
        } catch (e) {
          console.warn('[干员] 主角立绘合成失败:', e);
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = c0.width;
        canvas.height = c0.height;
        putCanvas(canvas);
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        let f = 0;
        const draw = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(f === 0 ? c0 : c1, 0, 0);
        };
        draw();
        // ★ "动态"口径：待机两帧 2fps 交替 + CSS 浮动/呼吸光（与基地行走同一套帧）
        timer = window.setInterval(() => { f ^= 1; draw(); }, 520);
      };
      if (this.heroAsset) paintHero(this.heroAsset);
      else {
        void loadFtxCached('/characters/protagonist/维维美.ftx3.gz')
          .then((a) => { if (alive) paintHero(a); })
          .catch((e) => console.warn('[干员] 主角素材载入失败:', e));
      }
    } else if (this.bossAsset) {
      try {
        const idx = this.bossAsset.resolveFrame('前') ?? 0;
        putCanvas(compositeFrameToCanvas(this.bossAsset as unknown as FtxAsset, idx));
      } catch (e) {
        // 兜底：退回已注册的动态图标（小尺寸，等比放大）
        console.warn('[干员] 普瑞赛斯立绘合成失败，回退图标:', e);
        const icon = this.iconRegistry.createIconElement('priestess', 0);
        icon.className = 'ak-op-art ak-op-art--fallback';
        if (alive) floatWrap.appendChild(icon);
      }
    }

    return {
      el: row,
      cleanup: () => {
        alive = false;
        if (timer !== null) {
          clearInterval(timer);
          timer = null;
        }
        floatWrap.innerHTML = '';
      },
    };
  }

  private ensureOperatorStyle(): void {
    if (document.getElementById('ship-operator-style')) return;
    const st = document.createElement('style');
    st.id = 'ship-operator-style';
    st.textContent = '@keyframes opFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-10px)}}'
      + '@keyframes opGlow{0%,100%{filter:drop-shadow(0 10px 20px rgba(0,0,0,.22)) drop-shadow(0 0 10px rgba(49,49,49,.10))}'
      + '50%{filter:drop-shadow(0 14px 26px rgba(0,0,0,.28)) drop-shadow(0 0 20px rgba(49,49,49,.18))}}';
    document.head.appendChild(st);
  }

  /** 用统一 Panel 基类渲染侧边面板，返回其根元素 */
  private buildSidePanel<P>(panel: Panel<P>): HTMLElement {
    return panel.render({ root: this.panelContainer, close: () => this.closeCurrentPanel() });
  }

  /** ★ 数据变更后刷新当前面板内容，保持子视图停留 */
  private refreshPanelContent(): void {
    this.renderPanel(this.currentPanel);
  }

  // ============================================================
  // 编队 → 完整背包页（2026-09-12 用户定调：点击编队直接进入背包页面）
  // ============================================================

  private toggleInventoryPage(): void {
    if (this.inventoryPageOpen) {
      this.closePanel('base-inventory');
      return;
    }
    // ★ 每次打开都回到默认层（玩家背包）；否则会留着上次点的那个仓库当选中态
    this.inventoryPanel.resetLayer();
    const content = document.createElement('div');
    content.className = 'ui-panel-inner ak-dossier ak-inventory-page';

    // ★ 方舟风深色筛选条：横跨背包页整宽（上方是面板标题栏，下方是左右分栏）
    content.appendChild(this.inventoryTopbar);

    // 左右分栏：左 = 角色属性（橙色）；右 = 背包 + 出击槽
    const columns = document.createElement('div');
    columns.className = 'ak-inventory-columns';
    const statsRoot = document.createElement('div');
    this.inventoryStatsRoot = statsRoot;
    this.characterStatsPanel.render(statsRoot, this.buildStatsSnapshot(), this.iconRegistry);
    columns.appendChild(statsRoot);
    const gridRoot = document.createElement('div');
    gridRoot.className = 'ak-inventory-content';
    columns.appendChild(gridRoot);
    content.appendChild(columns);
    this.inventoryPanel.render(gridRoot);

    this.inventoryPageOpen = true;
    this.openPanel({
      id: 'base-inventory',
      title: '背包',
      render: () => content,
      onClose: () => {
        this.inventoryPageOpen = false;
        this.inventoryStatsRoot = null;
      },
    });
  }

  /** ★ 背包页属性面板就地刷新（换装后攻击/防御等立即更新，无需重开页面/出击往返） */
  private refreshInventoryStats(): void {
    const root = this.inventoryStatsRoot;
    if (!root) return;
    this.characterStatsPanel.render(root, this.buildStatsSnapshot(), this.iconRegistry);
  }

  /** ★ 角色属性快照（基地无实时实体：current = 永久 + 装备临时加成；不含限时 buff） */
  private buildStatsSnapshot(): CharacterStatsSnapshot {
    const base = this.session.player;
    const perm = computeCombatStats(this.session, RELIC_ITEM_CONFIG);
    const temp = this.itemManager.getEquipmentStats();
    const owned = this.session.outOfRun?.owned ?? {};
    const relics = Object.entries(owned)
      .filter(([, count]) => (count ?? 0) > 0)
      .map(([id, count]) => {
        const cfg = RELIC_ITEM_CONFIG[id];
        return {
          id,
          name: cfg?.name ?? id,
          count,
          // ★ BOSS（普瑞赛斯）不算遗物 → 面板单独挂「BOSS」区块
          kind: relicKindOf(id),
          iconFrame: cfg?.iconFrame ? cfg.iconFrame(count) : 0,
          description: cfg?.description ?? '',
        };
      });
    const curAtk = Math.floor(perm.attackPower * (1 + temp.attackPct)) + temp.attackPower;
    const curDef = Math.floor(perm.defense * (1 + temp.defensePct)) + temp.defense;
    const curMaxHp = perm.maxHp + temp.maxHp;
    const extras: { label: string; perm: number; temp: number; suffix?: string }[] = [
      { label: '攻击速度', perm: 100, temp: temp.attackSpeed },
      { label: '伤害减免', perm: 0, temp: Math.round(temp.damageReduction * 100), suffix: '%' },
      { label: '生命回复', perm: 0, temp: +temp.hpRegen.toFixed(2), suffix: '/s' },
    ];
    if (temp.critRate > 0) extras.push({ label: '暴击率', perm: 0, temp: Math.round(temp.critRate * 100), suffix: '%' });
    if (temp.dodgeRate > 0) extras.push({ label: '闪避率', perm: 0, temp: Math.round(temp.dodgeRate * 100), suffix: '%' });
    if (temp.blockRate > 0) extras.push({ label: '格挡率', perm: 0, temp: Math.round(temp.blockRate * 100), suffix: '%' });
    if (temp.allyRegen > 0) extras.push({ label: '友军回复', perm: 0, temp: +temp.allyRegen.toFixed(2), suffix: '/s' });
    return {
      base: { maxHp: base.maxHp, attackPower: base.attackPower, defense: base.defense },
      perm: { maxHp: perm.maxHp, attackPower: perm.attackPower, defense: perm.defense },
      temp: { maxHp: curMaxHp - perm.maxHp, attackPower: curAtk - perm.attackPower, defense: curDef - perm.defense },
      current: { maxHp: curMaxHp, attackPower: curAtk, defense: curDef },
      extras,
      day: this.session.meta.day,
      deaths: this.session.meta.deaths ?? 0,
      relics,
    };
  }

  // ============================================================
  // 加工台
  // ============================================================

  openCrafting(station: 'ship' | 'portable'): void {
    // ★ 复杂加工页面覆盖层（仿抽卡页面）；station 决定可用配方列表
    this._craftingOverlay?.show(station);
  }

  /** ★ 加工台覆盖层是否打开（2026-09-16 修：基地/舰内的交互站提示与 E/F 按键屏蔽都依赖它。
   *   此前上层各查各自的 craftingOverlay 字段，查的不是这个实例 → 加工台打开后
   *   "F · 打开加工台" 提示还盖在加工台页面上。） */
  get craftingOpen(): boolean {
    return this._craftingOverlay?.isOpen() ?? false;
  }

  // ============================================================
  // 对话
  // ============================================================

  openDialogue(npcId: string, text: string): void {
    const bubble = renderDialogBubble({
      speaker: npcId, text,
      onClose: () => {},
    });
    // ★ 非模态 HUD 小部件：由 WidgetManager 统一管理与清理
    this.widgets.add(bubble);
  }

  // ============================================================
  // 生命周期
  // ============================================================

  override dispose(): void {
    super.dispose();
    this.inventoryPageOpen = false;
    this.operatorPageOpen = false;
    this.operatorCleanup?.();
    this.operatorCleanup = null;
    if (this.root?.parentNode) this.root.parentNode.removeChild(this.root);
    this.panelContainer.innerHTML = '';
    this.keyHints?.parentNode?.removeChild(this.keyHints);
  }
}