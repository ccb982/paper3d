// ============================================================
// BaseMode.ts —— 基地模式（纯组装器；2026-09-12 从 ShipMode 独立归属）
// ============================================================
// 职责边界（2026-09-12 独立归属后）：
//   - IGameMode 生命周期实现（enter/exit/update/render）
//   - 组装协作者：BaseScene（基地 3D 剖切空间）/ MainButtons / ShipUIManager /
//     GachaOverlay / CraftingOverlay
//   - 业务装配：ItemManager / CraftingManager / InteractionManager
//   - 出击结算（doDepart）+ 按钮业务路由（onButtonPress）
// 不做的：
//   - 基地空间与角色行走细节 → ui/base/BaseScene
//   - 按钮覆盖层子系统 → ui/base/MainButtons
//   - 面板内部逻辑 → ui/base/ShipUIManager
//   - 抽卡/加工内部逻辑 → ui/base/GachaOverlay / CraftingOverlay
// 路由：main.ts（enterBaseMode）；WorldMode 返回 → BaseMode。
// ============================================================

import type { IGameMode, IGameModeContext } from '../core/IGameMode';
import { SaveSystem } from '../core/SaveSystem';
import { grantDeveloperReward,isDeveloperPanelOpen,type DeveloperKind,type DeveloperResult } from '../services/debug/DeveloperCommands';
import { eventBus } from '../core/EventBus';
import { ItemManager } from '../systems/inventory/ItemManager';
import {potatoAvailable,harvestPotato} from '../systems/inventory/GardenHarvest';
import { CraftingManager } from '../systems/inventory/CraftingManager';
import { ShipTech } from '../systems/ship/ShipTech';
import { ShipTechOverlay } from '../ui/base/ShipTechOverlay';
import { EcologyPanel } from '../ui/base/EcologyPanel';
import { ItemIconRegistry } from '../services/item/ItemIconRegistry';
import { InteractionManager } from '../systems/interaction/InteractionManager';
import { ShipUIManager } from '../ui/base/ShipUIManager';
import { GachaOverlay } from '../ui/base/GachaOverlay';
import { CraftingOverlay } from '../ui/base/CraftingOverlay';
import { BaseScene } from '../ui/base/BaseScene';
import { DepartureSequence } from '../ui/base/DepartureSequence';
import { RoomPostFx } from '../services/render/RoomPostFx';
import { MainButtons, type ButtonId } from '../ui/base/MainButtons';
import {collectedCare} from '../core/PriestessCare';
import { releaseBaseAssets } from '../services/fx/baseAssetScope';
import { DialogueView } from '../ui/shared/DialogueView';
import { DialogueSystem } from '../systems/dialogue/DialogueSystem';
import { closeMiniGame, isMiniGameRunning } from '../minigames';
import { tryStartPrintingFromFlags } from '../minigames/printing/startPrinting';
import { EventSystem } from '../systems/events/EventSystem';
import { getPlatformAdapter } from '../platform';
import { CharacterFxManager } from '../services/fx/CharacterFxManager';
import { renderManager } from '../services/render/RenderManager';

/**
 * ★ 出击提示音（点击「开始行动」/「开始突袭」后播放）
 *   素材：public/music/哈吉马路由.mp3。
 *   文件名含中文 → 先 encodeURI 再交给 Audio，避免个别服务器/小程序
 *   对未编码路径的解析差异（本地 vite dev 与 build 产物都走这一条）。
 */
const DEPART_SFX = encodeURI('/music/哈吉马路由.mp3');

export class BaseMode implements IGameMode {
  // 场景对象（由 ctx 注入，模式内只读）
  private scene: IGameModeContext['scene'] | null = null;
  private camera: IGameModeContext['camera'] | null = null;
  private renderer: IGameModeContext['renderer'] | null = null;

  // 数据
  private session: IGameModeContext['session'] | null = null;
  private onDepart: IGameModeContext['onDepart'] = undefined;

  // ★ 业务逻辑层（共享模块）
  private itemManager!: ItemManager;
  private craftingManager!: CraftingManager;
  private iconRegistry!: ItemIconRegistry;
  private interactionManager!: InteractionManager;

  // ★ UI 层（舰船专属）
  private uiManager!: ShipUIManager;

  // ★ 抽卡覆盖层（行动后默认显示）
  private gachaOverlay!: GachaOverlay;

  // ★ 加工台覆盖层（基地入口：编队面板 → 合成台）
  private craftingOverlay: CraftingOverlay | null = null;
  private techOverlay: ShipTechOverlay | null = null;
  private ecology: EcologyPanel | null = null;

  // ★ 基地内部 3D 剖切空间（固定侧视；返回后的界面）与主按钮
  private baseScene: BaseScene | null = null;

  private mainButtons: MainButtons | null = null;
  private careIds:readonly string[]|undefined;
  /** ★ 房间屏幕叠加（暗角；在场景直渲之后叠加） */
  private roomFx: RoomPostFx | null = null;
  private departure: DepartureSequence | null = null;
  private departing = false;
  /** ★ 出击槽变动订阅（基地内换装：装备贴片/无人机即时刷新） */
  private deploymentUnsub: (() => void) | null = null;

  // ★ 事件 / 对话模块（2026-09-14；基地与战斗共用同一套系统与 UI）
  private eventSystem!: EventSystem;
  private dialogue!: DialogueSystem;
  private dialogueView: DialogueView | null = null;

  // ============================================================
  // IGameMode 接口实现
  // ============================================================

  enter(ctx: IGameModeContext): void {
    this.scene = ctx.scene;
    this.camera = ctx.camera;
    this.renderer = ctx.renderer;
    this.session = ctx.session;
    this.onDepart = ctx.onDepart;

    // ★★ 死亡特效图集：**在基地按天预烘**（用户 2026-12-07）。
    //   每帧只推进 1~2 帧（<1ms），几乎无额外开销；出击时 WorldMode 只拿图集建实例。
    CharacterFxManager.init(ctx.scene, ctx.renderer);
    if (ctx.enemyAssets?.length) {
      CharacterFxManager.bakeClipsForDay(
        ctx.enemyAssets.map((e) => e.asset),
        ctx.session.meta.day,
      );
    }

    // ① 初始化业务逻辑层（共享模块）
    this.itemManager = new ItemManager(ctx.session, { baseAvailable: true });
    this.craftingManager = new CraftingManager(ctx.session, this.itemManager, s => SaveSystem.save(s));
    this.iconRegistry = new ItemIconRegistry(this.itemManager);
    this.interactionManager = new InteractionManager({
      session: ctx.session,
      itemManager: this.itemManager,
    });

    // ② 初始化 UI 层（舰船专属；图标服务与加工台/背包共享同一实例）
    this.uiManager = new ShipUIManager(
      ctx.session,
      this.itemManager,
      this.craftingManager,
      this.interactionManager,
      this.iconRegistry,
      () => this.doDepart(),
      // ★ 干员档案页立绘（与基地 3D 共用同一份素材，避免二次解码）
      ctx.protagonistAsset ?? null,
      ctx.bossAsset ?? null,
    );

    // ③ 基地内部 3D 剖切空间（三间打通 + 维维美行走 + 镜头跟随/缩放）
    //    角色身上绘制装备贴片（黍姐的XX/鱼生萌萌香…），出击槽里的无人机三帧合成跟随
    //    （祖宗是弹药消耗品，不在基地绘制）
    this.baseScene = new BaseScene(ctx.scene!, {
      gardenDay:ctx.session.meta.day,
      protagonistAsset: ctx.protagonistAsset,
      droneAsset: ctx.droneAsset,
      itemManager: this.itemManager,
      relicOwned: ctx.session.outOfRun?.owned,
      renderer: ctx.renderer,
      spaceBackdrop: true,        // ★ 基地背景：星空 + 自转地球
      bossAsset: ctx.bossAsset,   // ★ 彩蛋：地球转满 100 圈 → 普瑞赛斯出现
    });
    this.baseScene.setupCamera(ctx.camera!);
    // ★ 房间屏幕叠加（暗角；在场景渲染之后叠一层，不改色彩管线/深度关系）
    this.roomFx = new RoomPostFx();
    // ★ 加工台入口（2026-09-12 用户定调）：走到"加工站"房间按 F（原编队面板入口已移除）
    this.baseScene.onCraftStation(() => this.uiManager.openCrafting('ship'));
    this.techOverlay = new ShipTechOverlay(new ShipTech(ctx.session, this.itemManager), this.iconRegistry);
    this.baseScene.onRoomStation('control', '舰船科技', () => this.techOverlay?.show());
    this.ecology = new EcologyPanel(ctx.session, () => this.uiManager.openCrafting('ship'));
    this.baseScene.onRoomStation('hydroponics', '生态舱 · 制造配额', () => this.ecology?.show());
    const potatoes=potatoAvailable(ctx.session);
    if(potatoes)this.baseScene.showGardenPotato(potatoes,()=>harvestPotato(ctx.session,this.itemManager,s=>SaveSystem.save(s)));
    // ★ UI 遮挡：抽卡页/加工台/背包等任何覆盖层打开时，不绘制加工站提示且 F 不响应
    this.baseScene.setUiBlocking(() => this.isUiBlocking());
    this.baseScene.setUiPointerBlocking((x,y)=>this.mainButtons?.isButtonAt(x,y)??false);
    // ★ 出击槽变动（背包页穿脱/互换）：装备贴片与无人机三帧合成即时刷新
    this.deploymentUnsub = eventBus.on('deployment_changed', () => {
      this.baseScene?.refreshDeployment();
    });

    // ★ 事件 / 对话（基地固定位；锚点每天确定性轮换，站着的角色 F 交谈）
    this.eventSystem = new EventSystem(ctx.session, 10007);
    this.dialogueView = new DialogueView(document.body);
    this.dialogue = new DialogueSystem({
      session: ctx.session,
      itemManager: this.itemManager,
      view: this.dialogueView,
      onEnd: (eventId) => {
        if (eventId) {
          this.eventSystem.complete(eventId);
          SaveSystem.save(ctx.session);
        }
        if (tryStartPrintingFromFlags(ctx.session, this.itemManager, this.iconRegistry,
          tree => this.dialogue.start(tree))) return;
        this.refreshBaseEvents();
      },
    });
    this.refreshBaseEvents();

    // ④ 加载主页面按钮（FTX 纹理，梯形透视；异步不阻塞进入）
    this.mainButtons = new MainButtons();
    this.careIds=ctx.session.gacha?.priestessCareIds;
    this.mainButtons.setCareMessages(collectedCare(ctx.session.gacha??{}).map(line=>line.text));
    this.mainButtons.onPress(id => this.onButtonPress(id));
    this.mainButtons.init(ctx.renderer!).catch(err => {
      console.error('[BaseMode] 主页面按钮加载失败:', err);
    });

    // ⑤ 创建抽卡覆盖层（行动后触发；与背包/加工台共享图标服务）
    //   ★ 不再经 ShipUIManager 中转：本类直接持有并驱动（show / isOpen / dispose 都在这里），
    //     原先那句 `uiManager.setGachaOverlay(...)` 存进去后从没人读，属重构遗留（2026-09-17 清）。
    this.gachaOverlay = new GachaOverlay(ctx.session, this.iconRegistry, this.itemManager);
    void this.gachaOverlay.load().catch((err) => {
      console.error('[BaseMode] 抽卡覆盖层预加载失败:', err);
    });

    // ⑥ 创建加工台覆盖层（基地入口：编队面板 → 合成台；与背包共享图标服务）
    this.craftingOverlay = new CraftingOverlay(
      this.craftingManager,
      this.itemManager,
      this.iconRegistry,
      () => {
        this.craftingOverlay?.hide();
        this.techOverlay?.show(() => this.craftingOverlay?.show());
      },
    );
    this.craftingOverlay.load().then(() => {
      this.uiManager.setCraftingOverlay(this.craftingOverlay!);
    });

    // 触发存档事件
    eventBus.emit('save_complete', {});
  }

  exit(): void {
    this.departure?.dispose();
    this.departure=null;
    this.departing=false;
    (globalThis as { setSettingsSuppressed?: (v:boolean)=>void }).setSettingsSuppressed?.(false);
    renderManager.fxRuntime?.resetTransient();
    // ⓪ 退订出击槽变动
    this.deploymentUnsub?.();
    this.deploymentUnsub = null;
    // ① 销毁主页面按钮
    this.mainButtons?.dispose();
    this.mainButtons = null;
    this.careIds=undefined;

    // ② 销毁抽卡覆盖层
    this.gachaOverlay?.dispose();

    // ③ 销毁加工台覆盖层
    this.techOverlay?.dispose();
    this.ecology?.hide();
    this.ecology = null;
    this.techOverlay = null;
    this.craftingOverlay?.dispose();
    this.craftingOverlay = null;

    // ③.5 销毁对话模块
    closeMiniGame();
    this.dialogue?.close();
    this.dialogueView?.dispose();
    this.dialogueView = null;

    // ③ 销毁 UI 层
    this.uiManager?.dispose();

    // ④ 销毁基地 3D 空间（含暗角叠加层）
    this.roomFx?.dispose();
    this.roomFx = null;
    this.baseScene?.dispose();
    this.baseScene = null;

    // ⑤ 清空引用
    this.session = null;
    this.onDepart = undefined;

    // ⑥ ★ 出击后释放基地 UI 资产的 GPU 纹理（CPU 数据保留，回基地自动重传）
    releaseBaseAssets();
  }

  update(dt: number): void {
    if(this.departure){
      const done=this.departure.update(dt);
      CharacterFxManager.bakeClipStep();
      if(done)this.finishDepart();
      return;
    }
    // 基地：角色行走 + 帧动画 + 镜头跟随/缩放（UI 仍为事件驱动）
    this.baseScene?.syncRelicProps(this.session?.outOfRun?.owned);
    this.baseScene?.update(dt);
    const ids=this.session?.gacha?.priestessCareIds;
    if(ids!==this.careIds){
      this.careIds=ids;
      this.mainButtons?.setCareMessages(collectedCare(this.session?.gacha??{}).map(line=>line.text));
    }
    this.mainButtons?.updateCare(dt,!this.isUiBlocking());
    renderManager.fxRuntime?.update(dt,this.camera??undefined);
    // ★ 死亡特效图集：每帧烘 1~2 帧（跨帧增量，不卡基地）
    CharacterFxManager.bakeClipStep();
  }

  /** 是否有 UI 遮挡（模态面板 / 抽卡 / 加工台 / 全屏背包页 / 对话） */
  canOpenDeveloper():boolean{return !!this.session&&!this.isUiBlocking();}
  developerGrant(kind:DeveloperKind,id:string,count:number):DeveloperResult {
    if(!this.session||this.departing)return {ok:false,message:'当前无法添加'};
    return grantDeveloperReward(this.session,this.itemManager,kind,id,count);
  }
  private isUiBlocking(): boolean {
    if(isDeveloperPanelOpen())return true;
    if(this.departing)return true;
    if (this.techOverlay?.isOpen || this.ecology?.isOpen) return true;
    if (this.uiManager?.hasModalOpen) return true;
    if (this.uiManager?.craftingOpen) return true;   // ★ 改查 ShipUIManager 的加工台实例
    if (this.craftingOverlay?.isOpen()) return true; // 兜底：本地另建的那份
    if (this.gachaOverlay?.isOpen()) return true;
    if (this.dialogue?.isActive || isMiniGameRunning()) return true;
    return false;
  }

  /** ★ 事件站点与 NPC 立绘刷新（进入基地 + 每次事件完成后） */
  private refreshBaseEvents(): void {
    if (!this.baseScene || !this.eventSystem || !this.dialogue) return;
    const fixed = this.eventSystem.fixedEvents('base');
    this.baseScene.setEventStations(fixed.map((f) => ({
      x: f.x, z: f.z, rx: 2.4, rz: 2.0,
      label: this.eventSystem.label(f.event),
      cb: () => {
        if(this.dialogue.start(f.event.dialogue, {eventId:f.event.id}))
          this.baseScene?.focusDialogue(this.dialogue,f.x,f.z);
      },
    })));
    this.baseScene.setEventNpcs(fixed.map((f) => ({ x: f.x, z: f.z, assetUrl: f.event.npc.portrait })));
  }

  render(): void {
    if(this.departure && this.renderer){this.mainButtons?.hide();this.departure.render(this.renderer);return;}
    if (this.techOverlay?.isOpen && this.renderer) { this.mainButtons?.hide();this.techOverlay.render(this.renderer); return; }
    if (this.scene && this.camera && this.renderer) {
      // ★ 场景照旧直渲（材质色彩空间 / 立绘深度关系零改动），随后叠暗角
      this.renderer.render(this.scene, this.camera);
      this.roomFx?.render(this.renderer);
      // 主页面按钮覆盖层（不清除背景；autoClear 配对在组件内部）
      if (this.dialogue?.isActive) this.mainButtons?.hide();
      else this.mainButtons?.render(this.renderer);
    }
  }

  /**
   * 出击：回调主流程（战斗属性由 WorldMode 进图时统一刷新）
   * ★ 出击提示音在这里播（一次性，不循环）：抽卡页的行动按钮有
   *   「开始行动」/「开始突袭」两张脸，但点击后都汇到本方法，
   *   所以只需挂这一处就同时覆盖两者（含素材缺失时的「确定」兜底路径）。
   */
  private doDepart(): void {
    if (!this.session || !this.onDepart || this.departing) return;
    this.departing=true;
    // 原有提示音保持，不增加新的音乐。
    getPlatformAdapter()?.audio.playSfx(DEPART_SFX);
    const backdrop=this.baseScene?.getDepartureBackdrop();
    if(backdrop && this.renderer){
      try{
        this.departure=new DepartureSequence(backdrop, 'outbound', this.session.ship?.techTree);
        (globalThis as { setSettingsSuppressed?: (v:boolean)=>void }).setSettingsSuppressed?.(true);
        return;
      }catch(err){console.warn('[BaseMode] 出击镜头不可用，直接进入战场',err);}
    }
    this.finishDepart();
  }

  private finishDepart(): void {
    const session=this.session, cb=this.onDepart;
    if(!session || !cb || !this.departing)return;
    this.departure?.dispose();
    this.departure=null;
    session.dayProgress.hasDepartedToday = true;
    SaveSystem.save(session);
    this.onDepart=undefined;
    cb(session.meta.day);
  }

  /** 主页面按钮业务路由（action→抽卡覆盖层；其余→面板开关）——原逻辑不变 */
  private onButtonPress(id: ButtonId): void {
    if(this.departing)return;
    if (id === 'action') {
      const gacha = this.gachaOverlay;
      if (gacha) {
        gacha.show(() => this.doDepart());
      }
    } else {
      this.uiManager.togglePanel(id as 'operator' | 'formation');
    }
  }
}
