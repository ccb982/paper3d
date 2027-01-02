// ============================================================
// Player —— 主角实体（CharacterBase 子类：输入驱动）
// ============================================================
// 渲染：FTXQuad（纯纹理贴片，billboard 面相机）

import * as THREE from 'three';
import { CharacterBase, type CharacterBaseOptions } from '../CharacterBase';
import type { EntityBase, EntityHitPoint } from '../EntityBase';
import type { EntityManager } from '../EntityManager';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import type { SnowField } from '../../services/map/SnowField';
import { IceFooting } from '../../systems/player/IceFooting';
import { FTXQuad } from '../../services/render/FTXQuad';
import { VehicleRide } from '../../systems/itemPlayback/VehicleRide';
import { createInputActions, type InputActions } from '../../platform/input/InputActions';
import type { CameraFrame } from '../../services/camera/CameraController';
import type {CharacterAnimMap} from '../../systems/player/CharacterController';

/** 世界角色显示尺寸（宽度）；仅表现，物理碰撞体独立。 */
export const PLAYER_SPRITE_WIDTH = 2.4;
/** Avatar animation configuration is shared by actual world and isolated combat scenes. */
export const PLAYER_ANIM_MAP:CharacterAnimMap={
  states:{idle:{前:['前0','前1'],后:['后0','后1','后2']},walk:{前:['前0','前1'],后:['后0','后1','后2']},attack:{前:['前0','前1'],后:['后0','后1','后2']}},
  fps:{idle:2,walk:8,attack:8},
};

export class Player extends CharacterBase {
  /** ★ 载具乘骑（逻各斯的圆凳）：姿态/贴片/移速乘数都在此（装备 stats.vehicle 驱动） */
  readonly vehicleRide: VehicleRide;
  snow?:SnowField;
  footingLocked=false;
  private floorMotion=new IceFooting();
  private fallCenter:number|null=null;
  get fallen(){return this.floorMotion.fallen;}
  protected override traction=(dt:number,input:InputActions|undefined,speed:number)=>{
    const dir=this.controller.moveDir;
    const axis=input?Math.hypot(input.moveAxis.x,input.moveAxis.y):0;
    return this.floorMotion.move(this.snow,this.position,dt,dir.x,dir.y,speed,axis,!!input?.held.walk,
      this.dead||this.controlLocked||this.footingLocked||!!this.cold?.frozen||this.rideVehicle||
      this.airborne||this.controller.isAirborne()||this.isTerrainClimbing||this.isClimbing);
  };
  private fallPose(){
    const quad=this.renderer as FTXQuad|null;
    if(!quad||this.rideVehicle){this.fallCenter=null;return;}
    const amount=this.floorMotion.pose;
    if(amount>0){
      this.fallCenter??=quad.visBounds().centerH;
      quad.setRoll(-1.51*amount);quad.setLie(-1.16*amount);
      quad.setAnchorLift(this.fallCenter*(1-amount)+.48*amount);
    }else if(this.fallCenter!==null){
      this.fallCenter=null;
      quad.setRoll(0);quad.setLie(0);quad.setAnchorLift(null);
    }
  }

  constructor(
    em: EntityManager,
    scene: THREE.Scene,
    asset: FrameAssetSource,
    opts: Omit<CharacterBaseOptions, 'kind' | 'asset'>,
  ) {
    super(em, { ...opts, kind: 'player', asset });
    this.camp = 'player';
    // ★★ 玩家受击染料不占全局并发名额（3 个名额全留给敌人）：
    //   任何时候挨打都必须有反馈，不能被"周围正好有 3 个敌人在挨打"挤掉。
    this.hitDyeFx.bypassQuota = true;
    this.hitDyeFx.idleFadeSeconds = 60;
    // ★ 主角豁免视锥裁剪 + 距离 LOD：动画永不因远距离/出视野冻结
    this.lodExempt = true;
    this.attachToScene(scene);
    // bbox 映射（帧数据 → quad；★ 纹理已按 bbox 裁剪，尺寸 = bbox 尺寸，偏移归零，与 EnemyBase 一致）
    const source = asset as unknown as { frames: Array<{ bbox: { x: number; y: number; w: number; h: number } }> };
    const frame0 = source.frames[0];
    const b = frame0.bbox;
    (this.renderer as FTXQuad).setFrameMapping(
      { width: b.w, height: b.h },
      { x: 0, y: 0, w: b.w, h: b.h },
    );
    // ★ 按纹理宽高比缩放（角色站立比例）
    // ★ 贴片宽由 2.0 提至 2.4（2026-12-31，大地图跑图辨识度）；
    //   仅视觉放大，原角色碰撞体不变。
    this.applyRenderScale(PLAYER_SPRITE_WIDTH);
    // ★ 载具乘骑与角色采用同一视觉基准，避免换装后恢复旧比例。
    this.vehicleRide = new VehicleRide(scene, this.renderer as FTXQuad, PLAYER_SPRITE_WIDTH);
  }

  /** ★ 是否在乘骑载具（爬坡/过坑读取；状态唯一真源在 VehicleRide） */
  get rideVehicle(): boolean {
    return this.vehicleRide.riding;
  }

  /** ★ 应用装备统计（WorldMode 换装时调用）：
   *  躺乘姿态 + 移速乘数（VehicleRide）；爬坡/过坑 = 无视地形落差
   *  （过坑的贴地桥接在 WorldMode.clampVehicle） */
  applyVehicleStats(stats: { vehicle: boolean; moveSpeedPct: number }): void {
    this.climbAnyTerrain = stats.vehicle;
    this.wallJumpAssist = true;   // ★ 主角保留"贴墙跳→抬上墙顶"老手感（用户定 2026-09-30）
    this.vehicleRide.setStats(stats);
  }

  /** ★ 移速乘数（含载具加成；调用方 × 基础移速） */
  get moveSpeedMul(): number {
    return this.vehicleRide.moveSpeedMul;
  }

  override dispose(): void {
    this.vehicleRide.dispose();
    super.dispose();
  }

  protected createRenderer(scene: THREE.Scene): FTXQuad {
    // anim.source = 传入的 FrameAssetSource（FrameAnimatorBase 公共字段）
    const source = this.anim!.source;
    return new FTXQuad(scene, source);
  }


  get dialogueView(): FTXQuad | null { return this.renderer as FTXQuad | null; }

  /** 攻击（消费式按键由模式层转发） */
  attack(): void {
    this.controller.attack();
  }

  /** ★ 贴片 mesh（装备贴片子节点宿主；表现层只读引用） */
  get rendererMesh(): THREE.Mesh | null {
    return (this.renderer as unknown as { mesh?: THREE.Mesh | null })?.mesh ?? null;
  }

  /** ★ 当前朝向（前=脸朝相机 / 后=背向相机）；装备前后纹理展示判定用。
   *   判定以"当前真实绘制帧的帧名前缀"为准（如 前_xxx / 后_xxx），
   *   与按键无关——站定时跟随最后一帧实绘纹理，斜向/攻击亦如实。 */
  get facing(): '前' | '后' {
    const name = this.controller.anim.currentFrameName();
    return name.startsWith('后') ? '后' : '前';
  }

  /** ★ 致死前血量（复活回半用；掉坑等无伤致死时由 onDeath 现场补记） */
  preDeathHp = 0;
  /** ★ 操作锁（航行阶段由舰船操控；锁定时输入清零，位置随舰船同步） */
  controlLocked = false;

  /** ★ 受击：记录致死前血量（复活 = 死前一半，保底 10% 上限） */
  override onTakeDamage(dmg: number, source: EntityBase | null, hitPoint?: EntityHitPoint): void {
    if (this.dead) return; // 死亡等待复活：免伤
    if (this.hp > 0) this.preDeathHp = this.hp;
    super.onTakeDamage(dmg, source, hitPoint);
  }

  /** ★ 玩家死亡（不销毁主角；死亡动画 + 等待 WorldMode 倒计时复活）
   *   不再即时回血——复活血量/时机由 WorldMode 统一结算 */
  override onDeath(_source: EntityBase | null): void {
    this.floorMotion.reset();this.fallPose();
    this.hitDyeFx.dispose();
    this.playDeathAnim();
    if (this.preDeathHp <= 0) this.preDeathHp = this.hp > 0 ? this.hp : this.maxHp * 0.5;
    this.dead = true;
  }

  /** ★ 复活（WorldMode 倒计时结束时调用）：复位死亡状态并设置血量 */
  revive(hp: number): void {
    this.hp = Math.max(1, Math.min(this.maxHp, hp));
    this.preDeathHp = 0;
    this.dead = false;
  }

  /** ★ 死亡等待期 / 航行操船期：锁操作（输入清零；位置/物理骨架照常），恢复后接管 */
  private static _deadInput: InputActions | null = null;
  protected override onUpdate(dt: number, input?: InputActions, cameraFrame?: CameraFrame): void {
    if(this.isClimbing||this.rideVehicle)this.floorMotion.reset();
    if (this.dead || this.controlLocked || this.cold?.frozen || this.fallen) {
      if (!Player._deadInput) Player._deadInput = createInputActions();
      super.onUpdate(dt, Player._deadInput, cameraFrame);
    } else {
      super.onUpdate(dt, input, cameraFrame);
    }
    // ★ 躺乘恒正面朝上（不播背面纹理：躺姿就是为了不挡准星，背面翻转会翻走构图）
    this.fallPose();
    if (this.rideVehicle) this.anim?.setFacing('前');
  }
}
