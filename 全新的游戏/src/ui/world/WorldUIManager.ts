// ============================================================
// WorldUIManager.ts —— 世界 UI 管理器
// 封装 HUD、小地图、准星、交互提示、浮动文字、对话气泡。
// 继承 BaseInteractionUI 统一管理弹窗栈。
// ★ 它取代了旧的 services/ui/UILayer（那份已随重构删除，不再保留空壳）。
// ============================================================

import { BaseInteractionUI } from '../BaseInteractionUI';
import type { GameSession } from '../../core/Session';
import { computeCombatStats } from '../../core/Session';
import { RELIC_ITEM_CONFIG, relicKindOf } from '../../config/relics';
import type { WorldUIState } from '../../core/WorldUIState';
import { ItemManager } from '../../systems/inventory/ItemManager';
import { InteractionManager } from '../../systems/interaction/InteractionManager';
import { InventoryPanel, type QuickSlotPort } from '../shared/InventoryPanel';
import { CharacterStatsPanel, type CharacterStatsSnapshot } from '../shared/CharacterStatsPanel';
import { Minimap } from '../../services/ui/Minimap';
import { MapPanel } from './MapPanel';
import { MapMarkers } from '../../services/ui/MapMarkers';
import { NavHints } from '../../services/ui/NavHints';
import { PlayerHud } from '../../services/ui/PlayerHud';
import { Crosshair } from '../../services/ui/Crosshair';
import { QuickSlotPanel } from '../../services/ui/QuickSlotPanel';
import { AllyHud } from '../../services/ui/AllyHud';
import { AllyRosterPanel } from './AllyRosterPanel';
import { EnemyKillHud } from '../../services/ui/EnemyKillHud';
import { DayClockHud, type DayClockState } from '../../services/ui/DayClockHud';
import {RelaySupportHud} from '../../services/ui/RelaySupportHud';
import { RasterMap } from '../../services/map/RasterMap';
import { renderDialogBubble } from '../components/DialogBubble';
import { createButton } from '../components/Button';
import { createBackButton } from '../components/BackButton';
import { createCameraSensitivityControls } from '../components/CameraSensitivityControls';
import { CSS, promptHTML } from '../shared/UIConstants';
import { createInteractionPrompt } from '../shared/InteractionPrompt';
import { ItemIconRegistry } from '../../services/item/ItemIconRegistry';
import type { FinalStats } from '../../services/combat/FinalStats';
import { loadFtxCached } from '../../services/fx/AssetCache';
import { compositeFrameToCanvas } from '../shared/ftxFrameToCanvas';
import './sailGaugeResponsive.css';

export type FloatingTextType = 'normal' | 'crit' | 'hurt' | 'heal' | 'miss' | 'block' | 'pickup';


/** 一条「获得物品」播报条目（底图 + 图标槽 + 名字/数量两行） */
interface PickupToastRec {
  el: HTMLDivElement;
  iconEl: HTMLDivElement;
  nameEl: HTMLDivElement;
  countEl: HTMLDivElement;
  /** ★ 1000+ 连获的「镀彩」彩虹描边（默认隐藏） */
  rimEl: HTMLDivElement;
  /** ★ 5000+ 连获时出现的全屏「牛逼牛逼」字样（默认隐藏；随数量逐级放大铺满屏幕） */
  boastEl: HTMLDivElement;
  /** ★ 当前「牛逼」档位（0 = 5000 起；升级时播放一次放大脉冲） */
  boastTier: number;
  /** ★ 2000+ 连获的持续抖动动画（振幅随数量增强） */
  shakeAnim: Animation | null;
  shakeAmp: number;
  itemId: string;
  success: boolean;
  /** 累计数量（同一广播内同名合并） */
  num: number;
  /** ★ 本条广播自己的生命计时（各条独立） */
  timer: number;
  /** 是否已在退场（幂等） */
  dying: boolean;
}

/** ★ 获得物品播报底图（/ui/获得物品.ftx3.gz；实测 346×100 单帧）。
 *  模块级只合成一次 → dataURL，跨世界/跨次进场复用。 */
let _pickupPlatePromise: Promise<string | null> | null = null;
let _pickupPlateUrl: string | null = null;
function loadPickupPlate(): Promise<string | null> {
  _pickupPlatePromise ??= loadFtxCached('/ui/获得物品.ftx3.gz')
    .then((asset) => {
      _pickupPlateUrl = compositeFrameToCanvas(asset, 0).toDataURL();
      return _pickupPlateUrl;
    })
    .catch((err) => {
      console.warn('[WorldUIManager] 获得物品底图加载失败，退回纯色面板:', err);
      return null;
    });
  return _pickupPlatePromise;
}

export class WorldUIManager extends BaseInteractionUI {
  private minimap: Minimap;
  /** ★ 小地图可见（Q 开关；用户定 2026-09-30） */
  private minimapVisible = true;
  /** ★ 世界地图面板（M 键；读地形记录表，chunk 卸载不丢） */
  private mapPanel: MapPanel | null = null;
  /** ★ 玩家标记点（大地图放置；小地图 + 场景方位提示共用同一份实例） */
  private mapMarkers = new MapMarkers();
  /** ★ 地图数据变更回调（标记增删 → 世界状态立即落盘） */
  onMapChanged: (() => void) | null = null;
  /** ★ 场景方位提示（右下角：舰船 / 标记点的方向 + 距离） */
  private navHints = new NavHints();
  private hud: PlayerHud;
  private crosshair: Crosshair;
  private ammoPanel: QuickSlotPanel;
  /** ★ 左侧友军编队列表（方舟风：图标 + 血条） */
  private allyHud: AllyHud;
  private allyRoster: AllyRosterPanel | null = null;
  private interactPrompt: HTMLDivElement|HTMLButtonElement;
  private onContextInteract:((manual?:boolean)=>void)|null=null;
  setContextInteraction(action:(manual?:boolean)=>void):void{this.onContextInteract=action;}
  private readonly floatingPool: HTMLDivElement[] = [];
  private static readonly FLOAT_LIMIT = 64;
  private floatingTexts: {
    el: HTMLDivElement;
    life: number;
    maxLife: number;
    type: FloatingTextType;
    speed: number;    // 上浮速度
  }[] = [];
  private inventoryPanel: InventoryPanel;
  /** ★ 方舟风筛选条挂载点（横跨背包页整宽；2026-12-02） */
  private inventoryTopbar: HTMLDivElement;
  /** ★ 角色属性栏（背包面板左栏；橘色方舟风） */
  private characterStatsPanel = new CharacterStatsPanel();
  private flashItemId: string | null = null;
  private flashTimer: number | undefined = undefined;
  /** ★ 获得物品播报（右上角；尺寸贴近旧版，视觉换成 /ui/获得物品.ftx3.gz 底图：
   *  金菱形条（0~20.5%）放图标，标题「获得产物:」右侧（58%~95%）放名字 + 数量）。
   *  ★ 2026-11-28：**各条独立计时**——新的永远追加在最下面；旧的生命到点退场，
   *    下方条目平滑上移补位；同名物品合并到已有条目并只重置该条生命。 */
  private pickupStack: HTMLDivElement | null = null;
  private pickupToasts: PickupToastRec[] = [];
  /** 单条广播停留时长（ms；各条独立计时） */
  private static readonly PICKUP_TOAST_LIFE_MS = 1800;
  private iconRegistry: ItemIconRegistry | null = null;

  /** ★ 注入共享图标服务（背包/加工台等复用同一份缓存） */
  setIconRegistry(reg: ItemIconRegistry): void {
    this.iconRegistry = reg;
  }
  /** ★ 死亡复活倒计时（屏幕中央；null = 隐藏） */
  private respawnEl: HTMLDivElement | null = null;
  /** ★ 玩家最终属性提供者（WorldMode 注入 queryFinalStats；面板实时显示含限时 buff） */
  private playerStatsProvider: (() => FinalStats) | null = null;
  /** ★ 飞船仓库可见性判定（WorldMode 注入：舰内/航行或靠近舰船 → true）。
   *  缺省 null = 恒可见（兼容旧调用）。 */
  private shipStashProvider: (() => boolean) | null = null;
  /** ★ 注入飞船仓库可见性判定（2026-12-01：战场远离舰船时只显示玩家背包） */
  setShipStashProvider(fn: () => boolean): void {
    this.shipStashProvider = fn;
  }
  /** ★ 航行期停靠按钮 */
  private dockBtn: HTMLButtonElement | null = null;
  /** ★ 航行期油表（飞机仪表盘式；仅 sail 阶段显示；满油 = 60s 航程，用户定 2026-11-28） */
  private sailFuelEl: HTMLDivElement | null = null;
  private sailFuelNeedle: SVGLineElement | null = null;
  private sailFuelVal: SVGTextElement | null = null;
  private sailFuelLamp: SVGGElement | null = null;
  /** ★ 航行期高度表（飞机仪表盘式；现实合理高度 0~10000m；仅 sail 阶段显示，用户定 2026-11-28） */
  private sailAltEl: HTMLDivElement | null = null;
  private sailAltNeedle: SVGLineElement | null = null;
  private sailAltVal: SVGTextElement | null = null;
  /** ★ 顶部状态条：左 = 敌人数量（击杀/当天总数），右 = 舰船生命（红字纯数字）
   *  素材《敌人数量和舰船生命》（644×68）等比缩到 46px 高、水平居中于屏幕最顶部。
   *  旧版"舰船 HP/油量"单行文本已废弃；油量改在舰内面板（ShipPanels）查看。 */
  private enemyKillHud = new EnemyKillHud();
  /** ★ 每日进度条（顶部）+ 计时/接敌/总攻时刻（右上角）；用户定 2026-09-30 */
  private dayClock = new DayClockHud();
  private relaySupportHud=new RelaySupportHud(this.dayClock.element,()=>!this.hasModalOpen);
  get isRelayHelpOpen():boolean{return this.relaySupportHud.helpOpen;}
  /** 舰船受击报警及共同通知栏（各通道独立时长） */
  private shipAlertEl: HTMLDivElement | null = null;
  private alertStack: HTMLDivElement | null = null;
  /** ★ 自爆单位逼近提醒（边框红晕；强度 0~1 驱动 + 脉冲） */
  private dangerVignetteEl: HTMLDivElement | null = null;
  private dangerNoticeEl: HTMLDivElement | null = null;
  /** ★ 爆炸闪光（近处爆炸全屏橙白闪） */
  private explosionFlashEl: HTMLDivElement | null = null;
  private shipAlertTimer = 0;
  /** ★ 敌袭预警/战报横幅（顶部居中；《Director》节奏播报） */
  private assaultBannerEl: HTMLDivElement | null = null;
  /** ★ 访客到访提示（金色横幅；独立于敌袭横幅，到时自动隐藏） */
  private visitorNoticeEl: HTMLDivElement | null = null;
  private visitorNoticeTimer = 0;
  /** ★ 通用临时通知（自动淡出；与敌袭横幅 / 访客提示三通道互不干扰） */
  private noticeEl: HTMLDivElement | null = null;
  private noticeTimer = 0;
  /** ★ 敌军攻势档位（顶部小字；systems/difficulty 难度画像） */
  /** ★ 舰船遇围警示横幅（顶部红色播报；WorldMode 统计近舰敌军数驱动） */
  private enemyGroupWarnEl: HTMLDivElement | null = null;
  private lastEnemyGroupWarnText = '';
  /** ★ 进舰提示（靠近舰船按 E） */
  private boardPromptEl: (HTMLDivElement|HTMLButtonElement)|null = null;
  private boardPromptAlt:(HTMLDivElement|HTMLButtonElement)|null=null;
  private boardPromptPair:HTMLDivElement|null=null;
  /** ★ 战斗 HUD 显隐（航行操船期隐藏：血条/准星/快捷栏/友军列表） */
  private combatHudVisible = true;

  constructor(
    private session: GameSession,
    private itemManager: ItemManager,
    _interactionManager: InteractionManager,
    private raster: RasterMap,
    /** ★ 当前出生点（世界持久化后每天随机；小地图预热中心校验用） */
    spawn?: { x: number; z: number },
    /** ★ 持久化探索记忆（2026-09-19 重构：小地图单一恢复路径） */
    initialExplored?: import('../../services/map/ExploredMask').ExploredMaskState | null,
  ) {
    super();
    // ★ 独立背包模块：地图模式只暴露玩家背包 + 飞船仓库（隐藏基地层）
    // ★ 方舟风筛选条挂载点（同一个 DOM 节点，每次刷新把它挪进新 content）
    this.inventoryTopbar = document.createElement('div');
    this.inventoryPanel = new InventoryPanel({
      session,
      itemManager,
      topbarRoot: this.inventoryTopbar,
      layers: [
        { key: 'player', label: '🎒 玩家背包' },
        { key: 'ship', label: '🚀 飞船仓库' },
      ],
      // 地图模式：玩家↔飞船 互通
      transferTargets: {
        player: ['ship'],
        ship: ['player'],
      },
      onDataChanged: () => {
        if (this.isInventoryOpen) this.renderInventoryPanel();
      },
    });

    // ★ 模态面板栈挂载到 body（新 PanelManager 拥有遮罩层）
    this.panels.mount(document.body);

    this.mapMarkers.onChange = () => this.onMapChanged?.();
    this.minimap = new Minimap(
      raster, undefined, undefined, undefined, undefined, undefined,
      spawn ? Math.floor(spawn.x) : undefined,
      spawn ? Math.floor(spawn.z) : undefined,
      initialExplored ?? null,
    );
    this.dayClock.dockToMap(this.minimap.hudRightEdge);
    this.hud = new PlayerHud();
    this.crosshair = new Crosshair();
    // ★ 左下角弹药槽（基础子弹 + 5 个可放槽；两列；点击/数字键切换）
    this.ammoPanel = new QuickSlotPanel(itemManager);
    // ★ 左侧友军编队列表（图标 + 血条）
    this.allyHud = new AllyHud(itemManager, () => this.toggleAllyRoster());

    // 交互提示
    this.interactPrompt = createInteractionPrompt(()=>{if(!this.hasModalOpen)this.onContextInteract?.();});
    this.interactPrompt.className = CSS.interactPrompt;
    this.interactPrompt.innerHTML = promptHTML('F', '拾取');
    document.body.appendChild(this.interactPrompt);
  }

  /** 每帧更新（高频调用） */
  update(dt: number, ctx: WorldUIState): void {
    this.minimap.update(
      dt, ctx.playerPosition.x, ctx.playerPosition.z, ctx.cameraYaw,
      ctx.entities, ctx.swarm, this.mapMarkers, ctx.shipPosition ?? null, ctx.relays, ctx.chests,
    );
    // ★ 场景方位提示（右下角）：舰船 + 标记点的方向/距离；与地图同源、零分配
    this.navHints.update(
      ctx.playerPosition.x, ctx.playerPosition.z, ctx.cameraYaw,
      ctx.shipPosition ?? null, this.mapMarkers,
    );
    // 舰船警告独立于角色受伤边缘反馈；仅在最后阶段淡出
    if (this.shipAlertTimer > 0) {
      this.shipAlertTimer -= dt;
      if (this.shipAlertEl) {
        this.shipAlertEl.style.opacity = String(Math.min(1, this.shipAlertTimer * 4));
        if (this.shipAlertTimer <= 0) this.shipAlertEl.style.display = 'none';
      }
    }
    // ★ 访客到访提示：到时淡出（最后一秒渐隐）
    if (this.visitorNoticeTimer > 0) {
      this.visitorNoticeTimer -= dt;
      const el = this.visitorNoticeEl;
      if (el) {
        if (this.visitorNoticeTimer <= 0) el.style.display = 'none';
        else if (this.visitorNoticeTimer < 1) el.style.opacity = String(Math.max(0, this.visitorNoticeTimer));
      }
    }
    // ★ 通用临时通知：到时淡出（最后一秒渐隐）
    if (this.noticeTimer > 0) {
      this.noticeTimer -= dt;
      const el = this.noticeEl;
      if (el) {
        if (this.noticeTimer <= 0) el.style.display = 'none';
        else if (this.noticeTimer < 1) el.style.opacity = String(Math.max(0, this.noticeTimer));
      }
    }
    // ★ 世界地图面板（打开时才重绘）
    if (this.mapPanel?.isOpen) {
      this.mapPanel.update(dt, ctx.playerPosition.x, ctx.playerPosition.z, ctx.cameraYaw, ctx.entities, ctx.swarm, ctx.relays, ctx.chests);
    }
    // ★ 航行操船期：战斗 HUD（血条/快捷栏/友军列表）不绘制也不更新
    if (this.combatHudVisible) {
      if(ctx.allySupport)this.relaySupportHud.update(ctx.connectedRelays??0,ctx.allySupport);
      this.hud.update(ctx.playerStats.hp, ctx.playerStats.maxHp, dt);
      this.hud.updateEffects(ctx.playerEffects);
      this.ammoPanel.update(ctx.quickSlots);
      this.allyHud.update(ctx.allies);
      if (this.isAllyRosterOpen) this.allyRoster?.update(ctx.playerPosition.x,ctx.playerPosition.z);
    }
    // ★ 背包打开时：实时刷新属性栏生命（关着零开销）
    if (this.isInventoryOpen) {
      this.characterStatsPanel.updateHp(ctx.playerStats.hp, ctx.playerStats.maxHp);
    }

    // 交互提示
    if (ctx.nearbyItem && ctx.nearbyItem.distance < 2) {
      const label = `拾取 ${ctx.nearbyItem.itemId}`;
      if (this.interactPrompt.dataset.label !== label) {
        this.interactPrompt.dataset.label = label;
        this.interactPrompt.innerHTML = promptHTML('F', label);
      }
      this.interactPrompt.style.display = 'inline-flex';
    } else {
      this.interactPrompt.style.display = 'none';
    }

    this.tickFloatingTexts(dt);
  }
  private tickFloatingTexts(dt:number):void{
    // Active float count is bounded; only transform/opacity are changed per frame.
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const ft = this.floatingTexts[i];
      ft.life -= dt;
      if (ft.life <= 0) {
        ft.el.remove();
        this.floatingPool.push(ft.el);
        this.floatingTexts.splice(i, 1);
      } else {
        const progress = 1 - ft.life / ft.maxLife;
        const rise = 1 - (1 - progress) * (1 - progress);
        const scale = progress < .18 ? 1 + (1 - progress / .18) * (ft.type === 'crit' ? .22 : .08) : 1;
        ft.el.style.opacity = String(Math.min(1, ft.life / .32));
        ft.el.style.transform = `translate(-50%,${-ft.speed * rise}px) scale(${scale})`;
      }
    }
  }

  /** Screen-space feedback; no changes to combat values or selection. */
  showFloatingText(screenX: number, screenY: number, text: string, type: FloatingTextType = 'normal'): void {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY) ||
        screenX < -40 || screenX > innerWidth + 40 || screenY < -40 || screenY > innerHeight + 40) return;
    if (this.floatingTexts.length >= WorldUIManager.FLOAT_LIMIT) {
      const old = this.floatingTexts.shift()!;
      old.el.remove();
      this.floatingPool.push(old.el);
    }
    const el = this.floatingPool.pop() ?? document.createElement('div');
    el.className = 'combat-float';
    el.dataset.type = type;
    el.dataset.numeric = /^[+−-]?\d+(?:\.\d+)?$/.test(text) ? 'true' : 'false';
    el.dataset.failed = type === 'pickup' && /满|失败|不足/.test(text) ? 'true' : 'false';
    el.textContent = text;
    el.style.cssText = `left:${screenX}px;top:${screenY}px;opacity:1;transform:translate(-50%,0)`;
    const life = type === 'crit' ? 1.20 : type === 'pickup' ? 1.35 : 1.05;
    document.body.appendChild(el);
    this.floatingTexts.push({el, life, maxLife: life, type, speed: type === 'crit' ? 58 : 44});
  }

  private createCombatNotice(channel: string, severity: string): HTMLDivElement {
    if (!this.alertStack) {
      this.alertStack = document.createElement('div');
      this.alertStack.className = 'combat-alert-stack';
      document.body.appendChild(this.alertStack);
    }
    const el = document.createElement('div');
    el.className = 'combat-alert';
    el.dataset.channel = channel;
    el.dataset.severity = severity;
    this.alertStack.appendChild(el);
    return el;
  }

  /** ★ 注入玩家最终属性提供者（打开属性面板时实时取；缺省回退装备配置计算） */
  setPlayerStatsProvider(fn: (() => FinalStats) | null): void {
    this.playerStatsProvider = fn;
  }

  /** ★ 航行期停靠按钮（点击/按 F 停靠）—— 方舟风：白底黑键帽，悬停反色 */
  setDockButton(onDock: () => void): void {
    if (this.dockBtn) return;
    const btn = document.createElement('button');
    btn.className = 'ui-dock-btn';
    btn.innerHTML = promptHTML('F', '停靠');
    btn.addEventListener('click', () => onDock());
    document.body.appendChild(btn);
    this.dockBtn = btn;
  }

  setDockButtonVisible(v: boolean): void {
    if (this.dockBtn) this.dockBtn.style.display = v ? 'inline-flex' : 'none';
  }

  /** ★ 航行期油表（飞机仪表盘同款，用户定 2026-11-28）：fuel=null → 隐藏；否则刷新指针。
   *  口径：满油 60 = 60 秒航程（travel.json fuelDrainPerSec = 1/s），表盘 E→F 覆盖 240°；
   *  左端红色弧 = 低油区（0~15s），≤25% 指针转红 + LOW FUEL 灯闪。
   *  每次出击（= 每天）在 WorldMode.enter 重置为满。 */
  setSailFuel(fuel: number | null, fuelMax = 60): void {
    if (fuel === null) {
      if (this.sailFuelEl) this.sailFuelEl.style.display = 'none';
      return;
    }
    if (!this.sailFuelEl) {
      // ---- 一次性建表盘（刻度 / 红区 / 指针 / LCD / 低油灯 / 铆钉）----
      const wrap = document.createElement('div');
      wrap.className = 'sail-gauge sail-gauge--fuel'; wrap.dataset.label = '燃油';
      wrap.style.cssText = [
        'position:fixed', 'left:16px', 'bottom:16px',
        'z-index:60', 'pointer-events:none',
        'filter:drop-shadow(0 4px 10px rgba(0,0,0,0.55))',
      ].join(';');
      // 表盘坐标：中心 (64,64)；0 = -120°（左下 E），60 = +120°（右下 F）
      const pt = (deg: number, r: number): [number, number] => {
        const rad = (deg * Math.PI) / 180;
        return [64 + r * Math.sin(rad), 64 - r * Math.cos(rad)];
      };
      let marks = '';
      for (let v = 0; v <= 60; v += 5) {
        const deg = -120 + 4 * v;
        const major = v % 15 === 0;
        const [x0, y0] = pt(deg, major ? 43 : 48.5);
        const [x1, y1] = pt(deg, 54);
        marks += `<line x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"`
          + ` stroke="${major ? '#cfe6ff' : '#5f7f9e'}" stroke-width="${major ? 1.7 : 0.9}" stroke-linecap="round"/>`;
        if (major) {
          const [tx, ty] = pt(deg, 35.5);
          const txt = v === 0 ? 'E' : v === 60 ? 'F' : String(v);
          const fill = v === 0 || v === 60 ? '#ffc24a' : '#9fc0dd';
          marks += `<text x="${tx.toFixed(2)}" y="${(ty + 2.6).toFixed(2)}" text-anchor="middle"`
            + ` font-size="${v === 0 || v === 60 ? 8.5 : 7.5}" font-family="sans-serif" fill="${fill}">${txt}</text>`;
        }
      }
      // 低油红弧：0~15s 对应的 60° 扇段
      const [ax, ay] = pt(-120, 56.5);
      const [bx, by] = pt(-60, 56.5);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 128 138');
      svg.setAttribute('width', '174');
      svg.setAttribute('height', '187.5');
      svg.innerHTML =
        `<defs><linearGradient id="fuelBezel" x1="0" y1="0" x2="1" y2="1">`
        + `<stop offset="0" stop-color="#42658a"/><stop offset="1" stop-color="#142434"/></linearGradient></defs>`
        + `<circle cx="64" cy="64" r="60" fill="url(#fuelBezel)" stroke="#0a1118" stroke-width="2.5"/>`
        + `<circle cx="64" cy="64" r="55.5" fill="#0b1826" stroke="#35506b" stroke-width="1.2"/>`
        + marks
        + `<path d="M ${ax.toFixed(2)} ${ay.toFixed(2)} A 56.5 56.5 0 0 1 ${bx.toFixed(2)} ${by.toFixed(2)}"`
        + ` fill="none" stroke="#ff5252" stroke-width="4.5" stroke-linecap="round" opacity="0.9"/>`
        + `<text x="64" y="40" text-anchor="middle" font-size="6" letter-spacing="2.4" font-family="sans-serif" fill="#6f93b4">FUEL</text>`
        + `<line id="fuelNeedle" x1="64" y1="72" x2="64" y2="20.5" stroke="#eaf6ff" stroke-width="2.4"`
        + ` stroke-linecap="round" transform="rotate(-120 64 64)"/>`
        + `<line x1="64" y1="64" x2="64" y2="75" stroke="#8fa9c2" stroke-width="3.2" stroke-linecap="round"/>`
        + `<circle cx="64" cy="64" r="4.2" fill="#dce9f6" stroke="#243b52" stroke-width="0.8"/>`
        + `<circle cx="64" cy="64" r="1.5" fill="#1a2a3a"/>`
        + `<ellipse cx="50" cy="41" rx="25" ry="13" fill="#ffffff" opacity="0.05"/>`
        + `<rect x="44" y="93" width="40" height="15" rx="3" fill="#06121a" stroke="#2b4a68"/>`
        + `<text id="fuelVal" x="64" y="104.3" text-anchor="middle" font-size="9" font-family="monospace" fill="#7fe0a0">60s</text>`
        + `<g id="fuelLamp" opacity="0.15">`
        + `<rect x="38" y="114" width="52" height="12" rx="6" fill="#401012" stroke="#a33"/>`
        + `<text x="64" y="122.6" text-anchor="middle" font-size="6.4" letter-spacing="1" font-family="sans-serif" fill="#ff9a9a">LOW FUEL</text>`
        + `</g>`
        + `<g fill="#3f5d7c">`
        + `<circle cx="23.7" cy="23.7" r="1.7"/><circle cx="104.3" cy="23.7" r="1.7"/>`
        + `<circle cx="23.7" cy="104.3" r="1.7"/><circle cx="104.3" cy="104.3" r="1.7"/>`
        + `</g>`;
      wrap.appendChild(svg);
      // ★ 仪表标注（用户定 2026-11-28）：表盘上方的中文铭牌
      const plate = document.createElement('div');
      plate.className = 'sail-gauge-plate';
      plate.textContent = '燃油';
      plate.style.cssText = [
        'position:absolute', 'top:-18px', 'left:50%', 'transform:translateX(-50%)',
        'padding:1px 9px', 'border:1px solid rgba(90,130,170,0.55)', 'border-radius:3px',
        'background:rgba(8,20,32,0.78)', 'color:#bcd8f2', 'font-size:10.5px',
        'letter-spacing:3px', 'font-family:sans-serif', 'white-space:nowrap',
        'text-shadow:0 1px 3px rgba(0,0,0,0.9)',
      ].join(';');
      wrap.appendChild(plate);
      document.body.appendChild(wrap);
      this.sailFuelEl = wrap;
      this.sailFuelNeedle = svg.querySelector('#fuelNeedle') as SVGLineElement | null;
      this.sailFuelVal = svg.querySelector('#fuelVal') as SVGTextElement | null;
      this.sailFuelLamp = svg.querySelector('#fuelLamp') as SVGGElement | null;
    }
    const max = fuelMax > 0 ? fuelMax : 60;
    const ratio = Math.max(0, Math.min(1, fuel / max));
    const low = ratio <= 0.25;
    this.sailFuelEl.style.display = 'block';
    // 指针：-120°（E）→ +120°（F）
    this.sailFuelNeedle?.setAttribute('transform', `rotate(${(-120 + 240 * ratio).toFixed(1)} 64 64)`);
    this.sailFuelNeedle?.setAttribute('stroke', low ? '#ff6b6b' : '#eaf6ff');
    if (this.sailFuelVal) {
      this.sailFuelVal.textContent = `${Math.ceil(fuel)}s`;
      if (this.sailFuelEl.dataset.value !== this.sailFuelVal.textContent) this.sailFuelEl.dataset.value = this.sailFuelVal.textContent;
      this.sailFuelEl.dataset.warning = low ? 'true' : 'false';
      this.sailFuelVal.setAttribute('fill', low ? '#ff8a8a' : '#7fe0a0');
    }
    if (this.sailFuelLamp) {
      // 低油灯：低油时按 ~1.3Hz 闪（10Hz 刷新节拍下采样足够）
      this.sailFuelLamp.style.opacity = low
        ? (Math.sin(performance.now() / 130) > 0 ? '1' : '0.2')
        : '0.15';
    }
  }

  /** ★ 航行期高度表（飞机仪表盘同款，用户定 2026-11-28）：agl=null → 隐藏。
   *  口径：**现实合理高度**（调用方已按比例换算，1 游戏米 ≈ 25 仪表米），表盘 0~10000m；
   *  刻度每 500m、每 2000m 标数字（单位 km）；>8000m 指针转黄；LCD 显示整数米。 */
  setSailAlt(agl: number | null): void {
    const ALT_MAX = 10000;
    if (agl === null) {
      if (this.sailAltEl) this.sailAltEl.style.display = 'none';
      return;
    }
    if (!this.sailAltEl) {
      // ---- 一次性建表盘（刻度 / 高空黄区 / 指针 / LCD / 气压基准 / 铆钉）----
      const wrap = document.createElement('div');
      wrap.className = 'sail-gauge sail-gauge--alt'; wrap.dataset.label = '高度';
      wrap.style.cssText = [
        'position:fixed', 'left:200px', 'bottom:16px',
        'z-index:60', 'pointer-events:none',
        'filter:drop-shadow(0 4px 10px rgba(0,0,0,0.55))',
      ].join(';');
      const pt = (deg: number, r: number): [number, number] => {
        const rad = (deg * Math.PI) / 180;
        return [64 + r * Math.sin(rad), 64 - r * Math.cos(rad)];
      };
      let marks = '';
      for (let v = 0; v <= ALT_MAX; v += 500) {
        const deg = -120 + (240 * v) / ALT_MAX;
        const major = v % 2000 === 0;
        const [x0, y0] = pt(deg, major ? 43 : 48.5);
        const [x1, y1] = pt(deg, 54);
        marks += `<line x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"`
          + ` stroke="${major ? '#cfe6ff' : '#5f7f9e'}" stroke-width="${major ? 1.7 : 0.9}" stroke-linecap="round"/>`;
        if (major) {
          const [tx, ty] = pt(deg, 34);
          marks += `<text x="${tx.toFixed(2)}" y="${(ty + 2.4).toFixed(2)}" text-anchor="middle"`
            + ` font-size="7" font-family="sans-serif" fill="#9fc0dd">${v / 1000}</text>`;
        }
      }
      // 高空黄弧：8000~10000m（接近仪表上限）
      const [ax, ay] = pt(-120 + (240 * 8000) / ALT_MAX, 56.5);
      const [bx, by] = pt(120, 56.5);
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 128 138');
      svg.setAttribute('width', '174');
      svg.setAttribute('height', '187.5');
      svg.innerHTML =
        `<defs><linearGradient id="altBezel" x1="0" y1="0" x2="1" y2="1">`
        + `<stop offset="0" stop-color="#42658a"/><stop offset="1" stop-color="#142434"/></linearGradient></defs>`
        + `<circle cx="64" cy="64" r="60" fill="url(#altBezel)" stroke="#0a1118" stroke-width="2.5"/>`
        + `<circle cx="64" cy="64" r="55.5" fill="#0b1826" stroke="#35506b" stroke-width="1.2"/>`
        + marks
        + `<path d="M ${ax.toFixed(2)} ${ay.toFixed(2)} A 56.5 56.5 0 0 1 ${bx.toFixed(2)} ${by.toFixed(2)}"`
        + ` fill="none" stroke="#ffc24a" stroke-width="4.5" stroke-linecap="round" opacity="0.85"/>`
        + `<text x="64" y="40" text-anchor="middle" font-size="6" letter-spacing="2.4" font-family="sans-serif" fill="#6f93b4">ALT</text>`
        + `<text x="64" y="31.5" text-anchor="middle" font-size="4.6" letter-spacing="0.6" font-family="sans-serif" fill="#4f6f8d">×1000 m</text>`
        + `<line id="altNeedle" x1="64" y1="72" x2="64" y2="20.5" stroke="#eaf6ff" stroke-width="2.4"`
        + ` stroke-linecap="round" transform="rotate(-120 64 64)"/>`
        + `<line x1="64" y1="64" x2="64" y2="75" stroke="#8fa9c2" stroke-width="3.2" stroke-linecap="round"/>`
        + `<circle cx="64" cy="64" r="4.2" fill="#dce9f6" stroke="#243b52" stroke-width="0.8"/>`
        + `<circle cx="64" cy="64" r="1.5" fill="#1a2a3a"/>`
        + `<ellipse cx="50" cy="41" rx="25" ry="13" fill="#ffffff" opacity="0.05"/>`
        + `<rect x="40" y="93" width="48" height="15" rx="3" fill="#06121a" stroke="#2b4a68"/>`
        + `<text id="altVal" x="64" y="104.3" text-anchor="middle" font-size="8.4" font-family="monospace" fill="#7fe0a0">0m</text>`
        + `<text x="64" y="122.6" text-anchor="middle" font-size="6.2" letter-spacing="0.4"`
        + ` font-family="sans-serif" fill="#6f93b4">BARO 1013</text>`
        + `<g fill="#3f5d7c">`
        + `<circle cx="23.7" cy="23.7" r="1.7"/><circle cx="104.3" cy="23.7" r="1.7"/>`
        + `<circle cx="23.7" cy="104.3" r="1.7"/><circle cx="104.3" cy="104.3" r="1.7"/>`
        + `</g>`;
      wrap.appendChild(svg);
      // ★ 仪表标注（用户定 2026-11-28）：表盘上方的中文铭牌
      const plate = document.createElement('div');
      plate.className = 'sail-gauge-plate';
      plate.textContent = '高度';
      plate.style.cssText = [
        'position:absolute', 'top:-18px', 'left:50%', 'transform:translateX(-50%)',
        'padding:1px 9px', 'border:1px solid rgba(90,130,170,0.55)', 'border-radius:3px',
        'background:rgba(8,20,32,0.78)', 'color:#bcd8f2', 'font-size:10.5px',
        'letter-spacing:3px', 'font-family:sans-serif', 'white-space:nowrap',
        'text-shadow:0 1px 3px rgba(0,0,0,0.9)',
      ].join(';');
      wrap.appendChild(plate);
      document.body.appendChild(wrap);
      this.sailAltEl = wrap;
      this.sailAltNeedle = svg.querySelector('#altNeedle') as SVGLineElement | null;
      this.sailAltVal = svg.querySelector('#altVal') as SVGTextElement | null;
    }
    const clamped = Math.max(0, Math.min(ALT_MAX, agl));
    this.sailAltEl.style.display = 'block';
    // 指针：-120°（0m）→ +120°（10000m）
    this.sailAltNeedle?.setAttribute('transform', `rotate(${(-120 + (240 * clamped) / ALT_MAX).toFixed(1)} 64 64)`);
    this.sailAltNeedle?.setAttribute('stroke', agl > 8000 ? '#ffd24a' : '#eaf6ff');
    if (this.sailAltVal) {
      this.sailAltVal.textContent = `${Math.round(agl)}m`;
      if (this.sailAltEl.dataset.value !== this.sailAltVal.textContent) this.sailAltEl.dataset.value = this.sailAltVal.textContent;
      this.sailAltEl.dataset.warning = agl > 8000 ? 'true' : 'false';
    }
  }


  /** ★ 顶部状态条刷新（左：今日击杀/今日上限；右：舰船生命红字纯数字）
   *  —— 用户定调 2026-09-16：素材图放在屏幕最顶部；舰船生命**不要血条**、只显示数字，
   *     ≥90% 白 / ≥30% 黄 / 更低红橙。旧版"舰船 HP/油量"单行文本已废弃（油量仍由独立渠道展示）。
   *  ★ 2026-09-20：左段口径 = 今天击杀 / 今天上限（蜂群引擎账本；存活只给引擎内部用）。 */
  setShipStatus(
    hp: number, maxHp: number,
    kills: number, total: number,
  ): void {
    this.enemyKillHud.update(kills, total, hp, maxHp);
  }

  /** ★ 顶部状态条显隐（舰内/结算时可收起） */
  setShipStatusVisible(v: boolean): void {
    this.enemyKillHud.setVisible(v);
  }

  /** 舰船受损仅显示独立紧凑警示，避免与玩家本人受伤的红边混淆。 */
  triggerShipAlert(damage: number, destroyed = false): void {
    this.shipAlertEl ??= this.createCombatNotice('ship', 'danger');
    this.shipAlertTimer = destroyed ? 3.0 : 1.8;
    this.shipAlertEl.textContent = destroyed
      ? '舰船已被摧毁'
      : `舰船受损  −${Math.ceil(damage)}`;
    this.shipAlertEl.style.display = 'block';
    this.shipAlertEl.style.opacity = '1';
  }

  /** ★ 自爆危急提醒（2026-09-19）：屏幕边框发红（强度 0~1，随距离逐强）。
   *  与舰船受击红晕分层（z-index 68 < 69）；intensity ≤ 0 → 隐藏。 */
  setDangerVignette(intensity: number): void {
    if (intensity <= 0.01) {
      if (this.dangerVignetteEl) this.dangerVignetteEl.style.opacity = '0';
      if (this.dangerNoticeEl) this.dangerNoticeEl.style.display = 'none';
      return;
    }
    if (!this.dangerVignetteEl) {
      const v = document.createElement('div');
      v.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:68', 'pointer-events:none',
        'box-shadow:inset 0 0 42px 3px rgba(255,178,70,0.85)',
        'opacity:0', 'transition:opacity 0.12s linear',
      ].join(';');
      document.body.appendChild(v);
      this.dangerVignetteEl = v;
    }
    // A distinct short amber label accompanies the edge warning only when meaningful.
    if (intensity >= .3) {
      this.dangerNoticeEl ??= this.createCombatNotice('proximity', 'warning');
      if (this.dangerNoticeEl.textContent !== '危险 · 近处威胁') this.dangerNoticeEl.textContent = '危险 · 近处威胁';
      if (this.dangerNoticeEl.style.display !== 'block') this.dangerNoticeEl.style.display = 'block';
    } else if (intensity < .18 && this.dangerNoticeEl) this.dangerNoticeEl.style.display = 'none';
    // Soft, low-frequency warning rather than a flashing red full screen.
    const pulse = 0.65 + 0.15 * Math.sin(performance.now() / 220);
    this.dangerVignetteEl.style.opacity = String(Math.min(1, intensity * pulse));
  }

  /** ★ 爆炸闪光（2026-09-19）：近处爆炸→全屏橙白闪（强度 0~1，随距离衰减）。
   *  实现：立即上到 intensity → 下一帧起 0.28s 淡出。 */
  flashExplosion(intensity: number): void {
    if (intensity <= 0.02) return;
    if (!this.explosionFlashEl) {
      const el = document.createElement('div');
      el.style.cssText = [
        'position:fixed', 'inset:0', 'z-index:67', 'pointer-events:none',
        'background:radial-gradient(circle at 50% 55%, rgba(255,240,200,0.95) 0%, ' +
          'rgba(255,140,40,0.55) 35%, rgba(255,60,20,0) 70%)',
        'opacity:0', 'transition:opacity 0.28s ease-out',
      ].join(';');
      document.body.appendChild(el);
      this.explosionFlashEl = el;
    }
    const el = this.explosionFlashEl;
    el.style.transition = 'none';
    el.style.opacity = String(Math.min(0.5, intensity));
    requestAnimationFrame(() => {
      el.style.transition = 'opacity 0.28s ease-out';
      el.style.opacity = '0';
    });
  }

  /** ★ 敌袭预警/战报横幅（顶部居中，打字机感描边；null = 隐藏）
   *  用法：倒计时期间每秒更新文案；开战换成"敌军来袭！"；结束传 null 清除。 */
  setAssaultBanner(text: string | null, danger = true): void {
    if (text === null) {
      if (this.assaultBannerEl) this.assaultBannerEl.style.display = 'none';
      return;
    }
    this.assaultBannerEl ??= this.createCombatNotice('assault', 'danger');
    const el = this.assaultBannerEl;
    el.style.display = 'block';
    el.dataset.severity = danger ? 'danger' : 'info';
    el.textContent = text;
  }

  /** ★ 访客到访提示（金色大横幅：停留 seconds 秒后淡出；与敌袭横幅互不干扰） */
  showVisitorNotice(text: string, seconds = 14): void {
    this.visitorNoticeEl ??= this.createCombatNotice('visitor', 'warning');
    this.visitorNoticeEl.textContent = text;
    this.visitorNoticeEl.style.display = 'block';
    this.visitorNoticeEl.style.opacity = '1';
    this.visitorNoticeTimer = seconds;
  }

  /** ★ 通用临时通知（青色横幅，停 seconds 秒后 1s 渐隐）
   *  用途：非战斗、非访客的状态播报，如「今日敌军已肃清」。
   *  通道独立于 setAssaultBanner（敌袭）与 showVisitorNotice（访客），三者互不覆盖。 */
  showNotice(text: string, seconds = 8): void {
    this.noticeEl ??= this.createCombatNotice('notice', 'info');
    this.noticeEl.textContent = text;
    this.noticeEl.style.display = 'block';
    this.noticeEl.style.opacity = '1';
    this.noticeTimer = seconds;
  }

  /** 隐藏访客到访提示（进舰/谈完/访客离开时调用） */
  clearVisitorNotice(): void {
    this.visitorNoticeTimer = 0;
    if (this.visitorNoticeEl) this.visitorNoticeEl.style.display = 'none';
  }

  /** ★ 敌军攻势档位（顶部小字；《systems/difficulty》统一口径：低/较低/中/较高/极高） */
  setThreatLabel(text: string, color = '#ffcf9a'): void {
    this.dayClock.setThreatLabel(text, color);
  }

  /** ★ 舰船遇围警示播报（顶部红色横幅，独立于敌袭预警/访客横幅）：
   *   count = 近舰敌军数；文本不变不重写（WorldMode 每帧驱动）；clear 隐藏。 */
  showEnemyGroupWarning(count: number): void {
    const text = `舰船周围敌情 · ${count} 名接近中`;
    if (text === this.lastEnemyGroupWarnText) return;
    this.lastEnemyGroupWarnText = text;
    this.enemyGroupWarnEl ??= this.createCombatNotice('group', 'warning');
    const el = this.enemyGroupWarnEl;
    el.textContent = text;
    el.style.display = 'block';
  }

  /** 隐藏舰船遇围警示（敌军散去 / 离探索 / 舰船被毁） */
  clearEnemyGroupWarning(): void {
    this.lastEnemyGroupWarnText = '';
    if (this.enemyGroupWarnEl) this.enemyGroupWarnEl.style.display = 'none';
  }

  /** ★ 小地图显隐（舰内房间隐藏；世界/航行保持显示）—— 场景方位提示同步收起 */
  /** ★ 小地图探索记忆（世界状态持久化用） */
  getMinimapExploredState(): import('../../services/map/ExploredMask').ExploredMaskState | null {
    return this.minimap?.exportExploredState() ?? null;
  }

  get isAllyRosterOpen(): boolean { return this.panels.isOpen('ally-roster'); }

  openCameraSettings():void{
    if(this.hasModalOpen)return;
    const {root}=createCameraSensitivityControls();
    root.style.width='min(320px,75vw)';root.style.maxHeight='55dvh';root.style.overflowY='auto';
    this.openPanel({id:'camera-settings',title:'镜头灵敏度',render:()=>root});
  }

  toggleAllyRoster(): void {
    if(this.isAllyRosterOpen){this.closePanel('ally-roster');return;}
    if(!this.combatHudVisible || this.hasModalOpen)return;
    const panel=this.allyRoster??=new AllyRosterPanel(this.allyHud,this.itemManager,()=>this.closePanel('ally-roster'));
    this.openPanel({id:'ally-roster',onOpen:()=>panel.open(),onClose:()=>panel.close(),render:()=>panel.root});
  }

  /** ★ 地图标记持久化面（世界状态持久化用） */
  getMapMarkersState(): import('../../core/WorldStateCache').MarkerRec[] {
    return this.mapMarkers.exportState();
  }

  /** ★ 恢复地图标记（进入世界时调用；替代"每天清空"） */
  loadMapMarkersState(list: import('../../core/WorldStateCache').MarkerRec[]): void {
    this.mapMarkers.importState(list);
  }

  setMinimapVisible(v: boolean): void {
    this.minimapVisible = v;
    this.minimap.setVisible(v);
    this.navHints.setVisible(v);
  }

  /** ★ 小地图开关（Q；用户定 2026-09-30） */
  toggleMinimap(): void {
    this.setMinimapVisible(!this.minimapVisible);
  }

  /** ★ 世界地图面板是否打开（输入门控：打开时丢弃视角/缩放） */
  get isMapPanelOpen(): boolean {
    return this.panels.isOpen('map-panel');
  }

  /** ★ 开关世界地图面板（M 键；地形记录表 + 探索记忆，chunk 卸载不丢） */
  toggleMapPanel(): void {
    if (this.panels.isOpen('map-panel')) {
      this.closePanel('map-panel');
      return;
    }
    this.mapPanel ??= new MapPanel(this.raster, this.minimap, this.mapMarkers);
    const panel = this.mapPanel;
    // ★ 面板遮罩是半透明 → 航行期停靠按钮（z60）会透出来；记下开图前的显隐，
    //   开图时藏掉、关图时恢复（2026-09-16 修复）
    const dockWasVisible = !!this.dockBtn && this.dockBtn.style.display !== 'none';
    this.openPanel({
      id: 'map-panel',
      onOpen: () => {
        if (this.dockBtn) this.dockBtn.style.display = 'none';
        panel.open(() => this.closePanel('map-panel'));
      },
      onClose: () => {
        if (this.dockBtn) this.dockBtn.style.display = dockWasVisible ? 'inline-flex' : 'none';
        panel.close();
      },
      render: () => panel.root,
    });
  }

  /** ★ 交互提示（靠近舰船/事件 NPC 按 E；探索期显示，其余隐藏；文案由调用方给） */
  setBoardPrompt(visible: boolean, text = '进入舰船',alternate=''): void {
    if (!visible) {
      if (this.boardPromptEl) this.boardPromptEl.style.display = 'none';
      if(this.boardPromptAlt)this.boardPromptAlt.style.display='none';
      if(this.boardPromptPair)this.boardPromptPair.hidden=true;
      return;
    }
    if (!this.boardPromptEl) {
      const el = createInteractionPrompt(()=>{if(!this.hasModalOpen)this.onContextInteract?.();});
      el.className = 'ui-interact-prompt';
      // 略低于交互提示的层级（面板打开时会被遮住）
      el.style.zIndex = '65';
      document.body.appendChild(el);
      this.boardPromptEl = el;
    }
    if (this.boardPromptEl.dataset.label !== text) {
      this.boardPromptEl.dataset.label = text;
      this.boardPromptEl.innerHTML = promptHTML('F', text);
    }
    this.boardPromptEl.style.display = 'inline-flex';
    if(alternate){
      if(!this.boardPromptPair){
        const pair=this.boardPromptPair=document.createElement('div');pair.className='board-prompt-pair';
        const alt=this.boardPromptAlt=createInteractionPrompt(()=>{if(!this.hasModalOpen)this.onContextInteract?.(true);});
        alt.className='ui-interact-prompt';alt.dataset.relayManual='true';
        document.body.append(pair);pair.append(this.boardPromptEl,alt);
      }else if(this.boardPromptEl.parentElement!==this.boardPromptPair){this.boardPromptPair.prepend(this.boardPromptEl);}
      const alt=this.boardPromptAlt!;
      if(alt.dataset.label!==alternate){alt.dataset.label=alternate;alt.innerHTML=promptHTML('Shift+F',alternate);}
      this.boardPromptPair.hidden=false;alt.style.display='inline-flex';
    }else if(this.boardPromptPair){
      if(this.boardPromptEl.parentElement===this.boardPromptPair)document.body.append(this.boardPromptEl);
      this.boardPromptPair.hidden=true;this.boardPromptAlt!.style.display='none';
    }
  }

  /** ★ 舰船被摧毁面板（真结局触发；按钮"复活"回调，暂不删档） */
  showShipDestroyedPanel(onRevive: () => void): void {
    const content = document.createElement('div');
    content.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:16px;padding:26px 40px;color:#f2e3d0;font-size:14px;text-align:center;';
    const title = document.createElement('div');
    title.textContent = '舰船已被摧毁';
    title.style.cssText = 'font-size:22px;font-weight:bold;color:#ff8a8a;letter-spacing:3px;text-shadow:0 0 12px rgba(255,80,80,0.5);';
    const body = document.createElement('div');
    body.textContent = '本次航行到此为止。';
    body.style.cssText = 'color:#c9b8a2;';
    const btn = createButton({ label: '复活', size: 'md', onClick: () => {
      this.closePanel('ship-destroyed');
      onRevive();
    } });
    content.append(title, body, btn);
    this.openPanel({ id: 'ship-destroyed', onOpen: () => {}, onClose: () => {}, render: () => content });
  }

  /** ★ 通关面板（击败普瑞赛斯；按钮回调 = 返回基地） */
  showVictoryPanel(onConfirm: () => void): void {
    const content = document.createElement('div');
    content.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:16px;padding:28px 44px;color:#f6ecd8;font-size:14px;text-align:center;';
    const title = document.createElement('div');
    title.textContent = '普瑞赛斯已被击败';
    title.style.cssText = 'font-size:24px;font-weight:bold;color:#ffd87a;letter-spacing:4px;text-shadow:0 0 14px rgba(255,200,90,0.55);';
    const body = document.createElement('div');
    body.textContent = '四维空间归于沉寂。这一切，结束了。';
    body.style.cssText = 'color:#d8c8a8;line-height:1.8;';
    const btn = createButton({ label: '返回基地', size: 'md', onClick: () => {
      this.closePanel('victory');
      onConfirm();
    } });
    content.append(title, body, btn);
    this.openPanel({ id: 'victory', onOpen: () => {}, onClose: () => {}, render: () => content });
  }

  /** ★ 死亡复活倒计时（屏幕中央大字；null = 隐藏） */
  setRespawnCountdown(seconds: number | null): void {
    if (seconds === null) {
      if (this.respawnEl) this.respawnEl.style.display = 'none';
      return;
    }
    if (!this.respawnEl) {
      const el = document.createElement('div');
      el.className = 'combat-respawn';
      document.body.appendChild(el);
      this.respawnEl = el;
    }
    this.respawnEl.style.display = 'block';
    this.respawnEl.textContent = `复活倒计时 ${seconds.toFixed(1)}s`;
  }

  /** 显示拾取结果：右上角「获得产物」播报。
   *  左侧金菱形条放物品图标，右侧放名字 + 数量；同名物品合并计数。
   *  背包满 → 名字红字 + 图标淡化 + 数量位改「背包已满」。
   *  ★ 各条广播独立计时：新的追加在最下面；同名合并只重置该条生命。 */
  showPickupResult(itemId: string, success: boolean, count = 1): void {
    const stack = this.ensurePickupStack();
    // 广播内已有同名同状态条目 → 累加并只重置该条
    const exist = this.pickupToasts.find(r => r.itemId === itemId && r.success === success && !r.dying);
    if (exist) {
      exist.num += count;
      this.paintPickupToast(exist);
      // ★ 连获越猛反馈越强（数字弹跳 / 金辉 / 图标弹 / 文字提亮）
      this.playPickupStreakFeedback(exist);
      exist.timer = this.armPickupToast(exist);
      if (success) this.flashBackpackIcon(itemId);
      return;
    }
    // ★ 新广播：永远追加到最下面（时间序）
    const rec = this.buildPickupToast(itemId, success, count);
    stack.appendChild(rec.el);
    // 入场：下一帧切终态触发过渡（右侧 14px 滑入 + 淡入）
    requestAnimationFrame(() => {
      rec.el.style.transform = 'translateX(0)';
      rec.el.style.opacity = '1';
    });
    this.pickupToasts.push(rec);
    rec.timer = this.armPickupToast(rec);
    // ★ 一次获得多个（count > 1）同样按累计量给强度
    this.playPickupStreakFeedback(rec);
    if (success) this.flashBackpackIcon(itemId);
  }

  /** 给单条广播上生命计时（重置/重排都走这里） */
  private armPickupToast(rec: PickupToastRec): number {
    if (rec.timer) clearTimeout(rec.timer);
    return window.setTimeout(
      () => this.dismissPickupToast(rec), WorldUIManager.PICKUP_TOAST_LIFE_MS,
    );
  }

  /** ★ 连续获得反馈（2026-11-28）：短时间内同一物品累计越多（上限 10000），
   *  数字弹跳 / 整条金辉脉冲 / 图标轻弹 / 数量文字提亮 越强（对数曲线，避免早期太弱）。 */
  private playPickupStreakFeedback(rec: PickupToastRec): void {
    if (!rec.success) return;
    const n = Math.min(rec.num, 10000);          // ★ 反馈强度上限 10000
    if (n <= 1) return;
    const t = Math.min(1, Math.log10(n + 1) / Math.log10(10001));

    // 数量弹跳：幅度 1.25 → 2.55
    rec.countEl.animate(
      [
        { transform: 'scale(1)' },
        { transform: `scale(${1.25 + t * 1.3})` },
        { transform: 'scale(1)' },
      ],
      { duration: 170 + t * 260, easing: 'cubic-bezier(.2,1.5,.4,1)' },
    );
    // 数量文字颜色/描边由 applyPickupStreakStyle 持久分级，这里只做瞬时脉冲
    // 整条播报金辉脉冲：亮度 + 光晕随强度放大
    rec.el.animate(
      [
        { filter: 'brightness(1) drop-shadow(0 0 0 rgba(255,205,90,0))' },
        {
          filter: `brightness(${1.12 + t * 0.55}) `
            + `drop-shadow(0 0 ${4 + t * 16}px rgba(255,205,90,${0.22 + t * 0.6}))`,
        },
        { filter: 'brightness(1) drop-shadow(0 0 0 rgba(255,205,90,0))' },
      ],
      { duration: 220 + t * 300, easing: 'ease-out' },
    );
    // 图标轻弹（只动图标本体，避免覆盖图标槽的定位位移）
    const icon = rec.iconEl.firstElementChild as HTMLElement | null;
    if (icon) {
      icon.animate(
        [
          { transform: 'scale(1.2)' },
          { transform: `scale(${1.2 + 0.12 + t * 0.28})` },
          { transform: 'scale(1.2)' },
        ],
        { duration: 180 + t * 180, easing: 'ease-out' },
      );
    }
  }

  /** ★ 记录闪烁物品 ID，下次渲染背包时格子闪黄光 */
  private flashBackpackIcon(itemId: string): void {
    this.flashItemId = itemId;
    setTimeout(() => { this.flashItemId = null; }, 700);
  }

  /** ★ 播报显示名：普通物品走 archetype；**遗物不在 items.json**（getArchetype 返回 null），
   *  回退查 relics.ts —— 否则对话给遗物会播报成 `获得了 black_crown` 这种原始 id。 */
  private displayNameOf(itemId: string): string {
    const arch = this.itemManager.getArchetype(itemId);
    if (arch) return arch.name;
    return RELIC_ITEM_CONFIG[itemId]?.name ?? itemId;
  }

  /** 惰性建播报栈容器：右上角，宽 20.3%（旧版尺寸），单条按底图 346:100 等比。
   *  底图异步就绪后统一补到所有在屏条目上（先给纯色兜底，绝不出现空面板）。 */
  private ensurePickupStack(): HTMLDivElement {
    if (this.pickupStack) return this.pickupStack;
    const stack = document.createElement('div');
    stack.className = 'combat-pickups';
    stack.style.cssText = [
      'position:fixed', 'top:8.97%', 'right:0.16%', 'width:20.3%',
      'z-index:70', 'display:flex', 'flex-direction:column', 'gap:8px',
      'align-items:stretch', 'pointer-events:none',
    ].join(';');
    document.body.appendChild(stack);
    this.pickupStack = stack;
    if (!_pickupPlateUrl) {
      void loadPickupPlate().then((url) => {
        if (!url) return;
        for (const rec of this.pickupToasts) {
          if (rec.el.isConnected) rec.el.style.backgroundImage = `url("${url}")`;
        }
      });
    }
    return stack;
  }

  /** 单条播报：底图（346:100）铺满，图标居中于金菱形条，名字/数量两行在标题右侧 */
  private buildPickupToast(itemId: string, success: boolean, count: number): PickupToastRec {
    const el = document.createElement('div');
    el.style.cssText = [
      'position:relative', 'width:100%', 'flex:0 0 auto', 'aspect-ratio:346 / 100',
      'background-image:linear-gradient(90deg,rgba(26,24,20,.94) 0%,rgba(20,20,22,.90) 45%,rgba(14,14,16,.92) 100%)',
      'background-size:100% 100%', 'background-repeat:no-repeat',
      'pointer-events:none',
      // 入场起点：右侧 14px + 全透明；位移/透明度统一由过渡驱动
      'transform:translateX(14px)', 'opacity:0',
      'transition:transform .22s ease,opacity .22s ease',
    ].join(';');
    if (_pickupPlateUrl) el.style.backgroundImage = `url("${_pickupPlateUrl}")`;

    // 图标槽：底图金菱形条（0~20.5%）
    const iconEl = document.createElement('div');
    iconEl.style.cssText = [
      'position:absolute', 'left:1.6%', 'width:17.5%', 'top:12%', 'bottom:12%',
      'display:flex', 'align-items:center', 'justify-content:center',
      'transform:translateX(8px)',
    ].join(';');

    // 名字 + 数量：底图标题右侧空白区（58%~95%），两行
    const textWrap = document.createElement('div');
    textWrap.style.cssText = [
      'position:absolute', 'left:58%', 'right:4%', 'top:0', 'bottom:0',
      'display:flex', 'flex-direction:column', 'justify-content:center',
      'align-items:flex-start',
      // 整体上移几像素：与底图「获得产物:」标题的视觉中线对齐
      'transform:translateY(-2.5px)',
    ].join(';');
    const nameEl = document.createElement('div');
    nameEl.style.cssText = [
      'font-weight:600', 'letter-spacing:.04em',
      'font-size:min(1.27vw,21px)', 'line-height:1.2', 'color:#f3e9d2',
      'text-shadow:0 1px 4px rgba(0,0,0,.85)', 'white-space:nowrap',
      'max-width:100%', 'overflow:hidden', 'text-overflow:ellipsis',
    ].join(';');
    const countEl = document.createElement('div');
    countEl.style.cssText = [
      'margin-top:1px', 'font-size:min(1.05vw,17.6px)', 'font-weight:700',
      'letter-spacing:.06em', 'color:#e8c46a',
      'text-shadow:0 1px 4px rgba(0,0,0,.85)',
    ].join(';');
    textWrap.appendChild(nameEl);
    textWrap.appendChild(countEl);
    el.appendChild(iconEl);
    el.appendChild(textWrap);

    // ★ 5000+ 的全屏「牛逼牛逼」：固定居中覆盖层，按累计量逐级放大（退场时移除）
    const boastEl = document.createElement('div');
    boastEl.textContent = '牛逼牛逼';
    boastEl.style.cssText = [
      'position:fixed', 'inset:0', 'display:none',
      'align-items:center', 'justify-content:center',
      'pointer-events:none', 'z-index:72',
      'font-weight:900', 'letter-spacing:.04em', 'line-height:1',
      'color:#fff', 'white-space:nowrap',
      'text-shadow:0 0 18px #fff,0 0 48px rgba(255,215,94,.9),0 0 90px rgba(255,120,60,.7)',
    ].join(';');
    document.body.appendChild(boastEl);

    // ★ 连获「镀彩」描边：彩虹渐变只保留边框（mask 挖空内部），1000+ 才显示
    const rimEl = document.createElement('div');
    rimEl.style.cssText = [
      'position:absolute', 'inset:0', 'border-radius:5px', 'pointer-events:none',
      'display:none', 'opacity:0', 'padding:2px',
      'background:conic-gradient(from 0deg,'
        + '#ff5f6d,#ffc371,#f7ff00,#5ff7a0,#5fd0ff,#b45fff,#ff5f6d)',
      '-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0)',
      '-webkit-mask-composite:xor',
      'mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0)',
      'mask-composite:exclude',
    ].join(';');
    el.appendChild(rimEl);

    const rec: PickupToastRec = {
      el, iconEl, nameEl, countEl, rimEl, boastEl, boastTier: -1,
      shakeAnim: null, shakeAmp: 0,
      itemId, success, num: count, timer: 0, dying: false,
    };
    this.paintPickupToast(rec);
    return rec;
  }

  /** 刷内容：图标 / 名字 / 数量（失败 = 红字 + 图标淡化 + 数量位「背包已满」） */
  private paintPickupToast(rec: PickupToastRec): void {
    this.iconRegistry ??= new ItemIconRegistry(this.itemManager);
    const icon = this.iconRegistry.createIconElement(rec.itemId);
    icon.style.cssText = [
      'width:100%', 'height:100%', 'object-fit:contain',
      'image-rendering:pixelated', 'transform:scale(1.2)',
      `opacity:${rec.success ? '1' : '0.3'}`,
    ].join(';');
    rec.iconEl.replaceChildren(icon);
    rec.nameEl.textContent = this.displayNameOf(rec.itemId);
    rec.nameEl.style.color = rec.success ? '#f3e9d2' : '#ff9a9a';
    rec.countEl.textContent = rec.success ? `×${rec.num}` : '背包已满';
    rec.countEl.style.color = rec.success ? '#e8c46a' : '#ff8a8a';
    // ★ 连获越高 → 数字/整块播报「镀彩」越明显（持久，不依赖瞬时动画）
    this.applyPickupStreakStyle(rec);
  }

  /** ★ 连获反馈分级：
   *  · <1000：仅数量文字金→橙→红渐强（不镀彩）；
   *  · ≥1000：UI **镀彩**（彩虹描边）+ 数量/名字变**白光**；
   *  · ≥2000：整条播报持续抖动（振幅随数量增强）；
   *  · ≥5000：播报里追加「牛逼牛逼」。 */
  private applyPickupStreakStyle(rec: PickupToastRec): void {
    if (!rec.success) return;
    const n = Math.min(rec.num, 10000);

    // ---- ≥1000：镀彩 + 白光 ----
    if (n >= 1000) {
      const k = Math.min(1, (Math.log10(n) - 3) / 1);   // 1000 → 0，10000 → 1
      rec.countEl.style.color = '#ffffff';
      rec.countEl.style.fontSize = `min(${(1.32 + k * 0.18).toFixed(2)}vw,${(21 + k * 3).toFixed(1)}px)`;
      rec.countEl.style.textShadow =
        `0 0 ${(5 + k * 9).toFixed(1)}px rgba(255,255,255,.95),`
        + `0 0 ${(12 + k * 16).toFixed(1)}px rgba(255,240,200,.75),`
        + '0 1px 4px rgba(0,0,0,.85)';
      rec.nameEl.style.color = '#ffffff';
      rec.rimEl.style.display = 'block';
      rec.rimEl.style.opacity = (0.62 + k * 0.38).toFixed(2);
      rec.el.style.borderRadius = '5px';
      rec.el.style.boxShadow =
        `0 0 ${(8 + k * 26).toFixed(1)}px rgba(255,255,255,${(0.18 + k * 0.37).toFixed(2)})`;
    } else {
      // ---- <1000：仅数字色阶（不镀彩） ----
      rec.rimEl.style.display = 'none';
      rec.el.style.boxShadow = '';
      const t = n <= 1 ? 0 : Math.min(1, Math.log10(n + 1) / Math.log10(10001));
      const hue = (45 - 55 * t + 360) % 360;
      const light = 64 + t * 14;
      rec.countEl.style.color = t > 0 ? `hsl(${hue.toFixed(1)},95%,${light.toFixed(1)}%)` : '#e8c46a';
      rec.countEl.style.fontSize = `min(${(1.05 + t * 0.35).toFixed(2)}vw,${(17.6 + t * 5).toFixed(1)}px)`;
      rec.countEl.style.textShadow = t > 0.12
        ? `0 0 ${(3 + t * 9).toFixed(1)}px hsla(${hue.toFixed(1)},95%,60%,${(0.45 + t * 0.4).toFixed(2)}),0 1px 4px rgba(0,0,0,.85)`
        : '0 1px 4px rgba(0,0,0,.85)';
      // 名字在接近 1000 时带一点同色调
      rec.nameEl.style.color = t > 0.5 ? `hsl(${hue.toFixed(1)},70%,86%)` : '#f3e9d2';
    }

    // ---- ≥2000：持续抖动（持续到退场；振幅 2000→10000 递增） ----
    const SHAKE_AT = 2000;
    if (n >= SHAKE_AT) {
      const k = Math.min(1, (Math.log10(n) - Math.log10(SHAKE_AT)) / (4 - Math.log10(SHAKE_AT)));
      const amp = 1 + 2.4 * k;
      // 振幅明显变化才重启动画（避免每次合并都重置抖动相位）
      if (!rec.shakeAnim || Math.abs(amp - rec.shakeAmp) > 0.3) {
        rec.shakeAnim?.cancel();
        rec.shakeAmp = amp;
        rec.shakeAnim = rec.el.animate(
          [
            { transform: 'translate(0,0) rotate(0deg)' },
            { transform: `translate(${amp.toFixed(2)}px,${(-amp * 0.6).toFixed(2)}px) rotate(${(amp * 0.25).toFixed(2)}deg)` },
            { transform: `translate(${(-amp).toFixed(2)}px,${(amp * 0.5).toFixed(2)}px) rotate(${(-amp * 0.2).toFixed(2)}deg)` },
            { transform: 'translate(0,0) rotate(0deg)' },
          ],
          { duration: Math.round(170 - k * 40), iterations: Infinity },
        );
      }
    } else if (rec.shakeAnim) {
      rec.shakeAnim.cancel();
      rec.shakeAnim = null;
      rec.shakeAmp = 0;
    }

    // ---- ≥5000：全屏「牛逼牛逼」逐级放大（5000→10000 六档，最终铺满屏幕） ----
    if (n >= 5000) {
      const TIERS = [5000, 6000, 7000, 8000, 9000, 10000];
      const SIZES_VH = [9, 16, 24, 32, 41, 50];
      let tier = 0;
      for (let i = 0; i < TIERS.length; i++) if (n >= TIERS[i]) tier = i;
      rec.boastEl.style.display = 'flex';
      if (tier !== rec.boastTier) {
        rec.boastTier = tier;
        // 4 个字铺满宽度：同时受 24vw 限制 → 最高档约 96vw 宽，几乎铺满全屏
        rec.boastEl.style.fontSize = `min(${SIZES_VH[tier]}vh,24vw)`;
        rec.boastEl.animate(
          [
            { transform: 'scale(.55)', opacity: 0.2 },
            { transform: 'scale(1.15)', opacity: 1 },
            { transform: 'scale(1)', opacity: 0.95 },
          ],
          { duration: 320, easing: 'cubic-bezier(.2,1.4,.4,1)' },
        );
      }
    } else {
      rec.boastEl.style.display = 'none';
      rec.boastTier = -1;
    }
  }

  /** 单条退场：停在原处右滑淡出并脱离文档流（让下方**立即**补位），
   *  余下条目用 FLIP 从旧位置平滑上移（不再瞬移）。 */
  private dismissPickupToast(rec: PickupToastRec): void {
    if (rec.dying) return;
    rec.dying = true;
    clearTimeout(rec.timer);
    rec.shakeAnim?.cancel();   // ★ 停抖，让退场位移/淡出生效
    rec.shakeAnim = null;
    // ★ 全屏「牛逼牛逼」随播报一起淡出收掉
    const boast = rec.boastEl;
    if (boast.style.display !== 'none') {
      boast.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: 'ease-out' })
        .finished.then(() => boast.remove(), () => boast.remove());
    } else {
      boast.remove();
    }
    const idx = this.pickupToasts.indexOf(rec);
    if (idx >= 0) this.pickupToasts.splice(idx, 1);

    // 下方条目：补位前的视觉位置
    const below = idx >= 0 ? this.pickupToasts.slice(idx) : [];
    const oldTops = below.map(r => r.el.getBoundingClientRect().top);

    // 退场条目脱离文档流，固定在原处淡出（腾出位置给下方补位）
    const el = rec.el;
    const rect = el.getBoundingClientRect();
    el.style.position = 'fixed';
    el.style.left = `${rect.left}px`;
    el.style.top = `${rect.top}px`;
    el.style.width = `${rect.width}px`;
    el.style.margin = '0';
    el.style.zIndex = '71';
    requestAnimationFrame(() => {
      el.style.transform = 'translateX(14px)';
      el.style.opacity = '0';
    });
    setTimeout(() => el.remove(), 300);

    // FLIP：下方条目从旧位置平滑上移补位
    if (below.length === 0) return;
    requestAnimationFrame(() => {
      below.forEach((r, j) => {
        const dy = oldTops[j] - r.el.getBoundingClientRect().top;
        if (!Math.abs(dy) || r.dying) return;
        r.el.style.transition = 'none';
        r.el.style.translate = `0 ${dy}px`;
        requestAnimationFrame(() => {
          r.el.style.transition = 'transform .22s ease,opacity .22s ease,translate .22s ease';
          r.el.style.translate = '0 0';
        });
      });
    });
  }

  /** 打开对话（世界轻量版，非模态 HUD 小部件） */
  openDialogue(npcId: string, text: string): void {
    const bubble = renderDialogBubble({ speaker: npcId, text, autoCloseMs: 3000 });
    this.widgets.add(bubble);
  }

  private spaceHudRestore:{minimap:boolean;combat:boolean}|null=null;
  /** Scene-only presentation: keep the ORIGINAL HP, ammo, crosshair, inventory and floating text widgets. */
  setSubspaceHud(active:boolean):void{
    if(active){
      if(this.spaceHudRestore)return;
      this.spaceHudRestore={minimap:this.minimapVisible,combat:this.combatHudVisible};
      this.setMinimapVisible(false);this.setCombatHudVisible(true);
      this.allyHud.setVisible(false);this.dayClock.setVisible(false);this.relaySupportHud.setVisible(false);
      this.setShipStatusVisible(false);this.interactPrompt.style.display='none';
      this.hud.setVisible(false);this.hud.setVisible(true);
    }else if(this.spaceHudRestore){
      const s=this.spaceHudRestore;this.spaceHudRestore=null;
      this.setMinimapVisible(s.minimap);this.setCombatHudVisible(s.combat);
      this.allyHud.setVisible(s.combat);this.dayClock.setVisible(s.combat);this.relaySupportHud.setVisible(s.combat);
      this.setShipStatusVisible(s.combat);
      this.hud.setVisible(false);this.hud.setVisible(s.combat);
    }
  }
  updateSubspaceHud(hp:number,maxHp:number,dt:number,slots:WorldUIState['quickSlots'],effects:WorldUIState['playerEffects']):void{
    this.hud.update(hp,maxHp,dt);this.hud.updateEffects(effects);this.ammoPanel.update(slots);
    if(this.isInventoryOpen)this.characterStatsPanel.updateHp(hp,maxHp);
    this.tickFloatingTexts(dt);
  }

  /** 准星显隐 */
  setCrosshairVisible(v: boolean): void {
    this.crosshair.setVisible(v);
  }

  /** ★ 战斗 HUD 整体显隐（航行操船期 false；停靠进入探索后 true） */
  setCombatHudVisible(v: boolean): void {
    if (this.combatHudVisible === v) return;
    this.combatHudVisible = v;
    this.hud.setVisible(v);
    this.ammoPanel.setVisible(v);
    this.allyHud.setVisible(v);
    if(!v && this.isAllyRosterOpen) this.closePanel('ally-roster');
    this.crosshair.setVisible(v);
    this.dayClock.setVisible(v);this.relaySupportHud.setVisible(v);   // ★ 每日进度条/计时随战斗 HUD 显隐（舰内/航行收起）
  }

  /** ★ 世界时钟 HUD（WorldMode 每 0.25s 推）：每日进度条 + 计时 + 接敌/总攻时刻 */
  updateDayClock(s: DayClockState): void {
    this.dayClock.update(s);
  }

  /** 打开/关闭背包面板（以弹窗栈内是否含 inventory-panel 为准） */
  toggleInventory(): void {
    if (this.isInventoryOpen) {
      this.closePanel('inventory-panel');
    } else {
      // ★ 每次打开都回到默认层（玩家背包）；页内刷新不重置
      this.inventoryPanel.resetLayer();
      this.renderInventoryPanel();
    }
  }

  /** ★ 弹药栏：点击切换回调（WorldMode 注入 → 更新当前弹药） */
  setAmmoSelector(cb: (index: number) => void): void {
    this.ammoPanel.setSelector(cb);
  }

  /** ★ 背包页的「弹药栏」端口（用户定 2026-12-14）：WorldMode 注入 6 格读写 */
  setQuickSlotPort(port: QuickSlotPort | null): void {
    this.inventoryPanel.setQuickSlots(port);
  }

  /** 背包面板是否打开（由弹窗栈实际状态推导，与手动关闭按钮保持同步） */
  get isInventoryOpen(): boolean {
    return this.panels.isOpen('inventory-panel');
  }

  private renderInventoryPanel(): void {
    const content = document.createElement('div');
    content.className = 'ui-panel-inner ak-dossier ak-inventory-page';
    // ★ 2026-12-01：面板高度封顶 90vh 并内部滚动 —— 飞船仓库 30 行也不会溢出屏幕，
    //   否则整块比视口还高、gridRoot 撑开不滚 → 卡在仓库页
    content.style.cssText = 'display:flex;flex-direction:column;max-height:90vh;'
      + 'overflow:hidden;box-sizing:border-box;';

    // ★ 标题栏：统一返回按钮（左上角）+ 标题
    const head = document.createElement('div');
    head.className = 'ak-dossier-header ak-dossier-header--embedded';
    head.style.cssText = 'display:flex;align-items:center;gap:10px;flex:none;';
    head.appendChild(createBackButton({
      onClick: () => this.closePanel('inventory-panel'),
    }));
    const title = document.createElement('div');
    title.className = CSS.panelTitle;
    title.style.marginBottom = '0';
    title.classList.add('ak-dossier-header-title');
    title.textContent = '背包';
    head.appendChild(title);
    content.appendChild(head);

    // ★ 方舟风深色筛选条：横跨背包页整宽（标题栏下方、左右分栏上方）
    content.appendChild(this.inventoryTopbar);

    // ★ 独立背包模块渲染（标签页 + 网格）—— 渲染进独立子容器，避免清空标题栏
    const gridRoot = document.createElement('div');
    // ★ 无横向滚动条：宽度交给分栏总宽，纵向可滚（min-height:0 才能在高面板里正常滚动）
    gridRoot.className = 'ak-inventory-content';

    // ★ 左右分栏：左 = 角色属性（橘色），右 = 背包；总宽加宽，避免横向滑块
    const columns = document.createElement('div');
    columns.className = 'ak-inventory-columns';
    const statsRoot = document.createElement('div');
    statsRoot.style.cssText = 'flex:0 0 auto;min-height:0;max-height:100%;overflow-y:auto;';
    this.iconRegistry ??= new ItemIconRegistry(this.itemManager);
    this.characterStatsPanel.render(statsRoot, this.buildStatsSnapshot(), this.iconRegistry);
    columns.appendChild(statsRoot);
    columns.appendChild(gridRoot);
    content.appendChild(columns);

    // ★ 2026-12-01 用户：战场里飞船仓库只在「舰内 / 航行中 / 舰船附近」可见，
    //   其余时候背包只显示玩家层（转移选项由 layers 推导，自动同步消失）
    const shipVisible = this.shipStashProvider?.() ?? true;
    this.inventoryPanel.setLayers(shipVisible
      ? [
          { key: 'player', label: '🎒 玩家背包' },
          { key: 'ship', label: '🚀 飞船仓库' },
        ]
      : [{ key: 'player', label: '🎒 玩家背包' }]);

    this.inventoryPanel.render(gridRoot, this.flashItemId ?? undefined);
    this.openPanel({
      id: 'inventory-panel',
      onOpen: () => {},
      onClose: () => {},
      render: () => content,
    });
  }

  /** ★ 角色属性快照（打开背包时组装一次；局内天数/死亡/遗物不变，生命由 update 实时刷）
   *  三段语义：base（原始）→ perm（基础+遗物，永久）→ current（+装备，临时） */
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
    // ★ 优先用实时最终属性（含限时 buff/遗物变化）；无提供者时回退装备配置计算
    const live = this.playerStatsProvider?.() ?? null;
    const curAtk = live ? live.attackPower : Math.floor(perm.attackPower * (1 + temp.attackPct)) + temp.attackPower;
    const curDef = live ? live.defense : Math.floor(perm.defense * (1 + temp.defensePct)) + temp.defense;
    const curMaxHp = live ? live.maxHp : perm.maxHp + temp.maxHp;
    const extras: { label: string; perm: number; temp: number; suffix?: string }[] = live
      ? [
          { label: '攻击速度', perm: 100, temp: live.attackSpeed },
          { label: '伤害减免', perm: 0, temp: Math.round(live.damageReduction * 100), suffix: '%' },
          { label: '生命回复', perm: 0, temp: +live.hpRegen.toFixed(2), suffix: '/s' },
        ]
      : [
          { label: '攻击速度', perm: 100, temp: temp.attackSpeed },
          { label: '伤害减免', perm: 0, temp: Math.round(temp.damageReduction * 100), suffix: '%' },
          { label: '生命回复', perm: 0, temp: temp.hpRegen, suffix: '/s' },
        ];
    if (live) {
      if (live.critRate > 0) extras.push({ label: '暴击率', perm: 0, temp: Math.round(live.critRate * 100), suffix: '%' });
      if (live.dodgeRate > 0) extras.push({ label: '闪避率', perm: 0, temp: Math.round(live.dodgeRate * 100), suffix: '%' });
      if (live.blockRate > 0) extras.push({ label: '格挡率', perm: 0, temp: Math.round(live.blockRate * 100), suffix: '%' });
    }
    if (temp.allyRegen > 0) extras.push({ label: '友军回复', perm: 0, temp: +temp.allyRegen.toFixed(2), suffix: '/s' });
    return {
      base: { maxHp: base.maxHp, attackPower: base.attackPower, defense: base.defense },
      perm: { maxHp: perm.maxHp, attackPower: perm.attackPower, defense: perm.defense },
      temp: { maxHp: curMaxHp - perm.maxHp, attackPower: curAtk - perm.attackPower, defense: curDef - perm.defense },
      current: {
        maxHp: curMaxHp,
        attackPower: curAtk,
        defense: curDef,
      },
      extras,
      day: this.session.meta.day,
      deaths: this.session.meta.deaths ?? 0,
      relics,
    };
  }

  /** ★ 地图风格切换按钮（右上角悬浮；标签由外部状态刷新） */
  /** 刷新背包面板（如果已打开）；★ 正在查看物品详情时就地刷新详情，不打断——
   *  详情关闭时（onClose → onDataChanged）再整面板刷新，把期间拾取的物品补上格子 */
  refreshIfOpen(): void {
    if (!this.isInventoryOpen) return;
    if (this.inventoryPanel.refreshOpenDetail()) return;
    this.renderInventoryPanel();
  }

  /** 拾取反馈：标记新增格子闪烁 + 刷新背包（若已打开）——子弹掉落直塞背包时保证实时可见 */
  flashItemAndRefresh(itemId: string): void {
    this.flashItemId = itemId;
    this.refreshIfOpen();
    clearTimeout(this.flashTimer);
    this.flashTimer = window.setTimeout(() => { this.flashItemId = null; }, 600);
  }

  override dispose(): void {
    super.dispose();
    this.minimap.dispose();
    this.mapPanel?.dispose();
    this.mapPanel = null;
    this.navHints.dispose();
    this.mapMarkers.clear();
    this.hud.dispose();
    this.crosshair.dispose();
    this.ammoPanel.dispose();
    this.allyHud.dispose();
    // ★ 舰船相关 DOM（停靠按钮/状态条/复活倒计时）跨局防残留
    this.dockBtn?.remove();
    this.dockBtn = null;
    this.sailFuelEl?.remove();
    this.sailFuelEl = null;
    this.sailFuelNeedle = null;
    this.sailFuelVal = null;
    this.sailFuelLamp = null;
    // ★ 航行高度表
    this.sailAltEl?.remove();
    this.sailAltEl = null;
    this.sailAltNeedle = null;
    this.sailAltVal = null;
    // ★ 顶部状态条（敌人数量 / 舰船生命）跨局防残留
    this.enemyKillHud.dispose();
    this.relaySupportHud.dispose();
    this.dayClock.dispose();
    // ★ 舰船受击报警 DOM（横幅 + 红晕）跨局防残留
    this.shipAlertEl?.remove();
    this.shipAlertEl = null;
    this.alertStack?.remove();
    this.alertStack = null;
    // ★ 自爆危急提醒（边框红晕）跨局防残留
    this.dangerVignetteEl?.remove();
    this.dangerVignetteEl = null;
    this.dangerNoticeEl = null;
    this.explosionFlashEl?.remove();
    this.explosionFlashEl = null;
    this.shipAlertTimer = 0;
    this.assaultBannerEl?.remove();
    this.assaultBannerEl = null;
    this.visitorNoticeEl?.remove();
    this.visitorNoticeEl = null;
    this.visitorNoticeTimer = 0;
    this.noticeEl?.remove();
    this.noticeEl = null;
    this.noticeTimer = 0;
    this.boardPromptEl?.remove();
    this.boardPromptEl = null;
    this.boardPromptPair?.remove();this.boardPromptPair=null;this.boardPromptAlt=null;
    this.respawnEl?.remove();
    this.respawnEl = null;
    this.interactPrompt.remove();
    for (const ft of this.floatingTexts) ft.el.remove();
    this.floatingTexts = [];
    this.floatingPool.length = 0;
    // ★ 获得物品播报栈（各条独立计时）
    for (const rec of this.pickupToasts) {
      clearTimeout(rec.timer);
      rec.shakeAnim?.cancel();
      rec.boastEl.remove();
    }
    this.pickupToasts = [];
    this.pickupStack?.remove();
    this.pickupStack = null;
    this.iconRegistry = null;
  }
}
