// ============================================================
// AllyBase —— 友军基类（EntityBase 子类）
// ============================================================
// 公共职责（《实体架构.md》§6）：
//   - 世界端口：索敌（实体优先 + 代理兜底）/ 攻击结算 / 挖矿回调
//   - 攻击节奏：冷却 + 目标维持 + 光束表现统一入口 playBeam
//   - 槽位与存活：slotIndex/itemId/owner；损毁即彻底消失
//   - 更新模板：think(dt)【子类】→ 光束推进 → 左右朝向
// 三种骨架：
//   AirAlly（飞天）/ GroundFollowAlly（陆地跟随）/ GroundStationaryAlly（陆地站桩）
// ★ 代理目标绝不跨帧缓存 index（AgentPool 是 swap-remove）
// ★ 飞天/站桩友军不背 CharacterController（无地形/推挤需求）；
//   陆地跟随的运动层迁移（CharacterBase）在接入兵种时再定（见《实体架构.md》§6.6）
// ============================================================

import * as THREE from 'three';
import { EntityBase, type EntityBaseOptions } from '../EntityBase';
import type { EntityManager } from '../EntityManager';
import type { Asset } from '../../vendor/player';
import type { FtxAsset } from '../../vendor/player/FtxAsset';
import { DroneCompositeRender } from '../../services/render/DroneCompositeRender';
import type { FxRendererBase } from '../../services/render/FxRendererBase';
import { renderManager } from '../../services/render/RenderManager';
import type { FxBeamHandle,FxBeamSpec } from '../../fx';
import { executeAttack } from '../../services/combat/Attack';
import { allyDamageProfile, type AllyAuraFlat } from '../../systems/ally/AllyProgression';
import {effectSystem} from '../../services/combat/EffectSystem';
import type { ShadowFrameSource } from '../../services/render/SilhouetteShadow';
import { playSfx } from '../../services/audio/Sfx';
import { HealthBar, FRIENDLY_HEALTH_COLOR } from '../../services/fx/HealthBar';



/** 友军通用参数 */
export interface AllyOptions extends Omit<EntityBaseOptions, 'kind'> {
  /** 贴片放大（缺省 1.2） */
  scale?: number;
}

/** 攻击瞄准高度：敌人身体（脚部 + 0.9m 躯干），不追脚、不擦角 */
export const ALLY_ATTACK_AIM_Y = 0.9;

/**
 * ★★ 共享剪影合成缓冲（2026-12-12 内存修正）。
 *   合成结果只取决于「资产前 3 帧的 alpha + frame0 的 bbox」——与实体身份 /
 *   位置 / 血量全无关 ⇒ 同一兵种的 N 个友军本该共用一份。
 *   ★ 原实现每个友军各持一份 `Float32Array(W*H*4)`（441×300×4 ≈ **2.1MB/实体**），
 *     而下游 `extractSilhouette` 只把它压成 20px 宽的影子剪影（远处 8px）
 *     ⇒ 纯白占。改为：① 按资产共享（WeakMap 键 = FrameAssetSource）；
 *     ② 存储降为 RGBA8（只读 alpha，float 完全没必要）⇒ 单份 2.1MB → 0.53MB。
 *   所有权：归本缓存常驻（键随资产一起回收），实体 dispose 不得释放。
 */
const _shdBaseCache = new WeakMap<object, { width: number; height: number; data: Uint8Array }>();
/** 激光音效的听距（米；玩家超出这个距离就不响） */
const LASER_SFX_RANGE = 40;

/**
 * ★ 友军世界端口 —— AllyBase 与外部世界（模式层 / 蜂群 / 掉落）的唯一交互面。
 *   由 WorldMode 实现一次、经 AllySystem 注入所有友军（不再逐个体回调）。
 */
/** One confirmed game hit owns its presentation, including after proxy promotion. */
export type AllyBeamShot={point:{x:number;y:number;z:number}}|{entity:EntityBase;uid:number;point:{x:number;y:number;z:number}};
export interface AllyWorldPort {
  /** Current explicitly selected fictional actor, including stable proxy uid; never weak assist. */
  playerSelection?:()=>Readonly<import('../../services/combat/TargetLock').TargetLock>|null;
  /** 远程攻击（实体目标；from = 发起友军，模式层据此算伤害/命中点） */
  rangedAttack(from: AllyBase, target: EntityBase): AllyBeamShot|null;
  attackDamage?(from: AllyBase): number;
  supportAura?(from:AllyBase):AllyAuraFlat|null;
  /** 代理层索敌（返回池下标；-1 = 无） */
  findAgentTarget(x: number, z: number, radius: number): number;
  /** 代理坐标（无效/已死 = null） */
  agentPosOf(idx: number): { x: number; y: number; z: number } | null;
  /** 对代理结算伤害 */
  rangedAgentAttack(from: AllyBase, idx: number): AllyBeamShot|null;
  /** 自动挖矿（无敌人时；模式层选点/结算，实体只播光束） */
  mineAttack(from: AllyBase): void;
}

export abstract class AllyBase extends EntityBase {
  // ---- 锚点 / 身份 ----
  /** 跟随目标（WorldMode 每帧喂入：玩家侧上方偏移 / 编队偏移） */
  readonly followTarget = { x: 0, y: 0, z: 0 };
  /** 玩家位置（WorldMode 每帧喂入；锁定/返回判定用） */
  readonly playerPos = { x: 0, y: 0, z: 0 };
  /** 友军槽位号（-1 = 道具召唤不入槽；回收/损毁时按槽位精确联动） */
  slotIndex = -1;
  /** 道具 ID（HUD 图标/名称用；WorldMode 生成时写入） */
  itemId = '';
  /** 主人实体（WorldMode 生成时写入；攻击瞬间实时查询其最终攻击力） */
  owner: EntityBase | null = null;

  // ---- 世界端口（WorldMode 实现、AllySystem 一次性注入；见 AllyWorldPort） ----
  worldPort: AllyWorldPort | null = null;
  playerFocus?:()=>EntityBase|null;
  /** Current game camera visibility of a character sprite. */
  gameActorInView?:(e:EntityBase)=>boolean;

  /** 当前代理目标下标（-1 = 无；与 target 互斥：有实体目标时优先打实体） */
  agentIdx = -1;
  /** 当前锁定目标（敌人；null = 无） */
  protected target: EntityBase | null = null;
  /** 挥击/射击冷却计时 */
  protected attackCd = 0;
  private supportRefresh=0;
  private supportFlat:AllyAuraFlat|null=null;
  /** Existing cooldown uses attack-speed points, not movement speed. */
  protected attackCooldownElapsed(dt:number):number{return dt*Math.max(.1,1+this.attackSpeed/100);}
  updateSupportAura(dt:number,active=true):void{
    if(this.dead||this.hp<=0)return;
    this.supportRefresh-=dt;
    if(!active||this.supportRefresh<=0){
      this.supportRefresh=.20;
      const next=active?this.worldPort?.supportAura?.(this)??null:null;
      const prev=this.supportFlat;
      const changed=!!next!==!!prev||!!next&&!!prev&&Object.keys(next).some(key=>next[key as keyof AllyAuraFlat]!==prev[key as keyof AllyAuraFlat]);
      if(changed){
        const ratio=this.maxHp>0?Math.max(0,Math.min(1,this.hp/this.maxHp)):1;
        const oldMax=this.maxHp;
        effectSystem.setSourceEffects(this,'aura',next?[{id:'allied_support',flat:next}]:[]);
        this.supportFlat=next;
        // Preserve health fraction, preventing gain from crossing a support boundary.
        if(this.maxHp!==oldMax)this.hp=this.maxHp*ratio;
      }
    }
    if(active&&this.supportFlat)effectSystem.tickEntity(this,dt);
  }
  override snapshotMapPlacement(){
    const record=super.snapshotMapPlacement();
    // A temporary maximum is never written into the permanent placement record.
    const base=this.statBase?.maxHp;
    if(record&&this.supportFlat&&base&&base>0&&this.maxHp>0){
      record.hp=Math.min(base,this.hp/this.maxHp*base);record.maxHp=base;
    }
    return record;
  }
  /** 索敌扫描节流 */
  protected relockTimer = 0;
  /** 常驻相位（悬浮摆动/环绕用） */
  protected phase = 0;
  /** 是否站桩（子类覆写；WorldMode 共享流体步进判定用） */
  stationary = false;

  // ---- 渲染 / 表现 ----
  protected readonly sceneRef: THREE.Scene;
  /** ★ 光束句柄（统一特效播放器 src/fx 的实例；每帧刷新端点） */
  private beamHandle: FxBeamHandle | null = null;
  private visualShot:{entity:EntityBase;uid:number}|null=null;
  private visualShotBound=false;
  protected readonly beamVisualOptions: Readonly<Pick<FxBeamSpec,'groupId'|'width'|'originSize'|'hitSize'>> = {};
  protected lastCamera: THREE.Camera | null = null;
  private _beamEnd = new THREE.Vector3();
  /** 传给播放器的纯数据点（复用，零分配） */
  private readonly _beamStartPt = { x: 0, y: 0, z: 0 };
  private readonly _beamEndPt = { x: 0, y: 0, z: 0 };
  private _lastX = 0;
  private _lastZ = 0;
  private _camRight = new THREE.Vector3();

  constructor(em: EntityManager, scene: THREE.Scene, asset: Asset | FtxAsset, opts: AllyOptions) {
    super(em, {
      kind: 'decoration',
      x: opts.x, y: opts.y, z: opts.z,
      asset,
      physics: opts.physics,
      animInitial: opts.animInitial,
    });
    this.sceneRef = scene;
    this.camp = 'ally';
    this.billboard = true;
    // ★ 豁免视锥裁剪 + 距离 LOD：VAT 连续时钟（localTime）不因距离/视野冻结
    this.lodExempt = true;
    this.attachToScene(scene);
    // 按画布宽高比设贴片尺寸（宽 = scale；不压扁）
    const r = this.renderer as unknown as { setScaleKeepAspect?: (s: number) => void } | null;
    r?.setScaleKeepAspect?.(opts.scale ?? 1.2);
    // All allied sprites share the existing health effect slot and batch; no per-unit meshes.
    if (!this.getEffect('health')) this.attachEffect('health', new HealthBar(scene, this, {
      width: 0.9, height: 0.08, color: FRIENDLY_HEALTH_COLOR,
      offsetY: () => (this.renderer?.healthBarTopOffset() ?? .5) + this.heightOffset() + .18,
    }));
  }

  /** 渲染器统一为无人机复合渲染（主体 FTX + 双翼 VAT）
   *  ★ 声明成 FxRendererBase：允许子类（如炮台 TurretAlly）换成自己的贴片渲染器 */
  protected createRenderer(scene: THREE.Scene): FxRendererBase {
    return new DroneCompositeRender(scene, this.anim!.source as Asset | FtxAsset, this.anim);
  }

  /** ★ 注入主渲染器：翅膀 VAT 离屏 RT 需与主渲染器共享上下文 */
  setRenderer(renderer: THREE.WebGLRenderer): void {
    const r = this.renderer as DroneCompositeRender | null;
    if (r) r.setRenderer(renderer);
  }

  /** 友军位置由 updateAI/think 手动维护；这里不跑额外行为逻辑（原 DroneEntity 同款） */
  protected override onUpdate(_dt: number): void {}

  /**
   * ★ 每帧由 WorldMode 调用（喂完 followTarget/playerPos 后）：
   *   think（子类行为）→ 光束推进 → 左右朝向
   * @param camera 相机（攻击射线 billboard 朝向用）
   */
  updateAI(dt: number, camera?: THREE.Camera | null): void {
    this.lastCamera = camera ?? this.lastCamera;
    this.phase += dt * 2.2;
    this.think(dt);
    this.updateBeam();
    this.updateFacing();
  }

  /** 子类行为（跟随 / 站桩） */
  protected abstract think(dt: number): void;

  /** 目标是否仍存活（敌人 hp>0；非敌人/已销毁 = 无效） */
  protected targetAlive(t: EntityBase | null): boolean {
    return !!t&&t.camp==='enemy'&&t.hp>0&&!t.dead&&!t.tierStashed&&t.lifeState==='active';
  }

  /** ★ 半径内最近的存活敌人（默认绕玩家；站桩模式传自身坐标） */
  protected findNearestEnemy(radius: number, px = this.playerPos.x, pz = this.playerPos.z,accept?:(e:EntityBase)=>boolean): EntityBase | null {
    let best: EntityBase | null = null;
    let bestD2 = Infinity;
    for (const b of this.em.querySphere(px, pz, radius)) {
      if (!this.targetAlive(b)|| (accept&&!accept(b))) continue;
      const dx = b.position.x - px, dz = b.position.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = b; }
    }
    return best;
  }

  /** One game balance profile for both attack resolution and the roster. */
  get damageProfileId():string {return this.itemId;}
  relicBaseAttackMultiplier=1;
  attackDamage():number {return this.worldPort?.attackDamage?.(this)??Math.max(1,Math.round(allyDamageProfile(this.damageProfileId).damage*this.relicBaseAttackMultiplier));}

  /** 近战表现与伤害结算复用同一友军固定档位/舰船支援入口。 */
  protected swing(t: EntityBase, range: number): void {
    const dmg = this.attackDamage();
    // Capture the game entity and rendered hit anchor before damage can retire/recycle it.
    const point={x:t.position.x,y:t.hitAnchorY(),z:t.position.z};
    const uid=(t as EntityBase&{swarmUid?:number}).swarmUid??0;
    let resolved=false;
    executeAttack(this.em, null, {
      type: 'melee',
      // Single-character game hit: no collateral damage to neutral scenery.
      onlyActor:t,
      onResolved:(entity)=>{if(entity===t)resolved=true;},
      source: this,
      x: t.position.x, y: t.position.y + ALLY_ATTACK_AIM_Y, z: t.position.z,
      range: range + 0.8,
      damage: dmg,
      camp: 'ally',
      dmgType: 'physical',
    });
    if(resolved)this.playBeam({entity:t,uid,point});
  }

  /**
   * ★ 播放红色激光光束（**唯一入口**：近战挥击 / 远程 / 挖矿 都走这里；
   *   上一束未播完先销毁）。激光音效也挂在这里，三处自动都有声。
   *   ★ 音效带距离门：射程远，玩家不在附近时不响（否则远处自动开火会很吵）。
   *   ★ 节流 60ms：多只同帧开火只响一次，避免叠加成噪音。
   */
  /** 资源表现只绑定已确认的地图位置，不跟随其它对象或上一次残留坐标。 */
  playResourceEffect(point:{x:number;y:number;z:number}):void{this.playBeam({point});}

  playBeam(shot?:AllyBeamShot): void {
    // ★ 上一束未播完先撤销（与旧实现同语义）；实例由统一播放器池化复用
    this.beamHandle?.dispose();
    this.beamHandle = null;
    this.visualShotBound=!!shot;
    this.visualShot=shot&&'entity' in shot?{entity:shot.entity,uid:shot.uid}:null;
    const fx = renderManager.fxRuntime;
    if (fx) {
      const p = this.entity.position;
      if(shot)this._beamEnd.set(shot.point.x,shot.point.y,shot.point.z);
      else this.resolveBeamEnd(this._beamEnd);
      this._beamStartPt.x = p.x;
      this._beamStartPt.y = p.y;
      this._beamStartPt.z = p.z;
      this._beamEndPt.x = this._beamEnd.x;
      this._beamEndPt.y = this._beamEnd.y;
      this._beamEndPt.z = this._beamEnd.z;
      this.beamHandle = fx.spawn({ kind: 'beam', start: this._beamStartPt, end: this._beamEndPt, ...this.beamVisualOptions });
    }
    const dx = this.entity.position.x - this.playerPos.x;
    const dz = this.entity.position.z - this.playerPos.z;
    if (dx * dx + dz * dz <= LASER_SFX_RANGE ** 2) {
      playSfx('laserFire', 60);
    }
  }

  /** 解析光束终点（目标受击点 / 代理当前位置；都没有 → 保持上一帧值） */
  private resolveBeamEnd(out: THREE.Vector3): THREE.Vector3 {
    if (this.target && this.targetAlive(this.target)) {
      return out.set(
        this.target.position.x,
        this.target.position.y + ALLY_ATTACK_AIM_Y,
        this.target.position.z,
      );
    }
    if (this.agentIdx >= 0) {
      // ★ 代理目标：光束终点跟着代理当前位置（代理会移动，每帧刷新）
      const ap = this.worldPort?.agentPosOf(this.agentIdx);
      if (ap) return out.set(ap.x, ap.y + ALLY_ATTACK_AIM_Y, ap.z);
      this.agentIdx = -1;   // 代理已死/被回收 → 断锁
    }
    return out;
  }

  /** 光束端点刷新（推进/回收由 FxRuntime 统一负责，这里只管终点跟随） */
  private updateBeam(): void {
    const handle = this.beamHandle;
    if (!handle) return;
    if (!handle.active) {
      this.beamHandle = null;
      this.visualShot=null;this.visualShotBound=false;
      return;
    }
    const p = this.entity.position;
    if(this.visualShotBound){
      // The visual belongs to the event that created it, never a new selection.
      // A point-only resource event keeps its fixed world position.
      // If the game entity is gone or recycled, retain the last confirmed hit point.
      const shot=this.visualShot,e=shot?.entity;
      if(shot&&e&&this.targetAlive(e)&&!e.dead&&!e.tierStashed&&e.lifeState==='active'
        &&((e as EntityBase&{swarmUid?:number}).swarmUid??0)===shot.uid){
        this._beamEnd.set(e.position.x,e.hitAnchorY(),e.position.z);
      }else this.visualShot=null;
    }else this.resolveBeamEnd(this._beamEnd);
    this._beamStartPt.x = p.x;
    this._beamStartPt.y = p.y;
    this._beamStartPt.z = p.z;
    this._beamEndPt.x = this._beamEnd.x;
    this._beamEndPt.y = this._beamEnd.y;
    this._beamEndPt.z = this._beamEnd.z;
    handle.setEndpoints(this._beamStartPt, this._beamEndPt);
  }

  /** 左右两个方向的朝向：水平位移投影到相机 right → 向左翻转 / 向右正立
   *  （镜像两态；静止保持上次朝向，不来回抖） */
  private updateFacing(): void {
    const p = this.entity.position;
    if (this.lastCamera) {
      const vx = p.x - this._lastX, vz = p.z - this._lastZ;
      this._lastX = p.x; this._lastZ = p.z;
      if (Math.hypot(vx, vz) > 0.02) {
        this._camRight.set(1, 0, 0).applyQuaternion(this.lastCamera.quaternion);
        const along = vx * this._camRight.x + vz * this._camRight.z;
        this.anim?.setFlipX(along < 0);
      }
    } else {
      this._lastX = p.x; this._lastZ = p.z;
    }
  }

  /** ★ 剪影源：多层（主体 + 双翼）alpha 按各自 bbox 合成到整画布 →
   *  影子包含翅膀，不再只有主体轮廓。合成结果**按资产共享**（见 _shdBaseCache），
   *  引用稳定 → SilhouetteShadow 侧零重采。 */
  protected override getShadowFrameData(): ShadowFrameSource | null {
    const source = this.anim?.source as unknown as {
      getFtxFrame?: (i: number) => { bbox: { x: number; y: number; w: number; h: number } } | null;
      getFramePair?: (i: number) => { base?: { image?: unknown } } | null;
    } | null;
    if (!source?.getFtxFrame || !source.getFramePair) return null;
    const cached = _shdBaseCache.get(source);
    if (cached) return { base: cached };

    const f0 = source.getFtxFrame(0);
    if (!f0) return null;
    // 画布尺寸（与渲染器同源：frame0 的 width/height）
    const W = (f0 as { width?: number }).width ?? 441;
    const H = (f0 as { height?: number }).height ?? 300;
    const data = new Uint8Array(W * H * 4);
    for (let i = 0; i < 3; i++) {
      const f = source.getFtxFrame(i);
      const img = source.getFramePair(i)?.base?.image as { width?: number; height?: number; data?: Float32Array | Uint8Array } | undefined;
      if (!f || !img?.data) continue;
      const bw = img.width ?? 0, bh = img.height ?? 0;
      // ★ 2026-12-11：base 已改为 RGBA8（0~255），归一化后再比较
      const aScale = img.data instanceof Uint8Array ? 1 / 255 : 1;
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const a = img.data[(y * bw + x) * 4 + 3] * aScale;
          if (a <= 0.5) continue;
          const px = f.bbox.x + x, py = f.bbox.y + y;
          if (px >= 0 && py >= 0 && px < W && py < H) data[(py * W + px) * 4 + 3] = Math.round(a * 255);
        }
      }
    }
    const base = { width: W, height: H, data };
    _shdBaseCache.set(source, base);
    return { base };
  }

  override dispose(): void {
    this.beamHandle?.dispose();
    this.beamHandle = null;
    this.visualShot=null;this.playerFocus=undefined;this.gameActorInView=undefined;
    super.dispose();
  }
}
