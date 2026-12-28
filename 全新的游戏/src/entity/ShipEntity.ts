// ============================================================
// ShipEntity —— 舰船（世界内实体，占位版）
// ============================================================
// 阶段语义（WorldMode）：
//   sail    ：**飞行驾驶**——鼠标 = 姿态（俯仰/转向），W/S = 油门，A/D = 方向舵；
//             机体永远沿机头方向前进（真正飞行手感），不做地形碰撞，
//             仅对停靠点做坑判定（飞行中地形只提供最低净空限制）。
//   explore ：停靠后静止，作为敌人**优先攻击目标**（camp='player'）；
//             受击走 ShipState.applyShipDamage（护盾→装甲→HP）。
// 视觉：ShipRenderer（GLB `public/models/ship.glb` 优先 + 程序化军武运输舰兜底；
//       机头朝 +Z，姿态 YXZ，喷口随油门增亮）。
// 物理：fixed 刚体 = **分段长方体复合体**（`ship/hullShape.ts` 唯一数据源；
//       每段取视觉截面最小宽/高 → 物理体积恒 ≤ 渲染体积；机翼不参与物理）。
//       角色碰撞：停靠期把同组分段登记进 JS 静态障碍索引（定向矩形 OBB；
//       顶面可站 → 站在甲板上不再被推）。敌人近战经 querySphere（空间索引）命中。

import * as THREE from 'three';
import { EntityBase } from './EntityBase';
import type { EntityManager } from './EntityManager';
import type { GameSession } from '../core/Session';
import { damageShip } from '../systems/ship/ShipState';
import { RasterMap } from '../services/map/RasterMap';
import { addStaticObstacleRect, removeStaticObstacle } from '../services/physics/StaticObstacleRegistry';
import { SHIP_HULL_SEGMENTS, hullSegmentAt } from './ship/hullShape';
import { FxRendererBase } from '../services/render/FxRendererBase';
import { ShipRenderer } from './ship/ShipRenderer';
import type { InputActions } from '../platform/input/InputActions';
import type { CameraFrame } from '../services/camera/CameraController';
import travelConfig from '../config/travel.json';
import { resolveShipDockSpawn, shipGroundSupport, type DockSpawn } from '../services/ship/DockResolver';

/** 停靠后舰体中心离地高度（贴地摆放视觉用；= 船底局部 -0.99 × MODEL_SCALE 的一半量级）
 *  ★ 4× 模型：船底局部 ≈ -1.98 → 中心 2.0 时船底贴地 */
export const SHIP_LANDED_HEIGHT = 2.0;
const LANDED_HEIGHT = SHIP_LANDED_HEIGHT;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 姿态同步临时对象（避免每次 setFromEuler 分配） */
const _tmpEuler = new THREE.Euler();
const _tmpQuat = new THREE.Quaternion();

/**
 * ★ 降落下降速率（m/s；唯一判据源）
 *   高空快、近地慢：alt × flightLandingSinkRate，夹在 [Sink, SinkMax]。
 *   ★ 落点预测（LandingCamera）与实际下降（landingStep）必须同公式，
 *     否则预测的落点与真实落点会偏 —— 故只此一处定义。
 *   ★ 速率刻意压低（SinkMax 5、SinkRate 0.22）：降落段拉长 → 落点精细
 *     地块有更多帧完成装配（每帧 1 块），落地时不再缺地块。
 */
export function landingSinkRate(alt: number): number {
  return Math.min(
    travelConfig.flightLandingSinkMax,
    Math.max(travelConfig.flightLandingSink, alt * travelConfig.flightLandingSinkRate),
  );
}

export class ShipEntity extends EntityBase {
  /** ★ 是否处于可操控航行（false = 已停靠，静止目标） */
  sailable = true;
  /** ★ 飞行姿态：航向 / 俯仰 / 滚转（弧度） */
  private heading = 0;
  private pitch = 0;
  private roll = 0;
  /** ★ 油门（当前速度 m/s） */
  private speed = travelConfig.flightThrottleStart;
  /** 转向角速度平滑（滚转视觉用） */
  private yawVelSmoothed = 0;
  private readonly session: GameSession;
  private dockTarget: DockSpawn | null = null;
  get landingTarget(): DockSpawn | null { return this.dockTarget; }
  get headingValue(): number { return this.heading; }
  groundSupportAt(x: number, z: number): number {
    const raster = RasterMap.current;
    return raster ? shipGroundSupport(raster,x,z,this.heading).y : LANDED_HEIGHT;
  }
  beginLanding(): void { this.dockTarget = null; this.groundSmY = NaN; }

  constructor(em: EntityManager, scene: THREE.Scene, session: GameSession, x: number, z: number) {
    super(em, {
      kind: 'ship',
      x,
      y: (RasterMap.current?.surfaceHeightAt(x, z) ?? 0) + travelConfig.flightStartClearance,
      z,
      // ★ 船体实体（2026-09-12 用户点题：舰船必须有实体）：fixed 刚体 =
      //   **分段长方体复合体**（ship/hullShape.ts）——楔形船体单盒会在首尾形成
      //   远超视觉的"空气墙"；分段后每段取保守宽/高 → 物理 ≤ 视觉。
      //   机翼不参与物理；子弹命中船体；姿态同步见 syncBody（航行/落稳每帧）。
      physics: {
        type: 'fixed',
        options: {
          shape: {
            type: 'cuboid',
            hx: SHIP_HULL_SEGMENTS[2]!.hw, hy: SHIP_HULL_SEGMENTS[2]!.hy, hz: SHIP_HULL_SEGMENTS[2]!.hz,
          },
          shapeOffset: { x: 0, y: SHIP_HULL_SEGMENTS[2]!.cy, z: SHIP_HULL_SEGMENTS[2]!.cz },
          extraColliders: SHIP_HULL_SEGMENTS
            .filter((_, i) => i !== 2)
            .map((s) => ({
              shape: { type: 'cuboid' as const, hx: s.hw, hy: s.hy, hz: s.hz },
              offset: { x: 0, y: s.cy, z: s.cz },
            })),
        },
      },
    });
    this.session = session;
    this.camp = 'player';   // 敌方索敌/受击；同阵营过滤保证玩家子弹不伤舰船
    this.lodExempt = true;  // 始终更新/渲染（全图唯一舰船）
    this.attachToScene(scene);
    this.hp = session.ship.hp;
    this.maxHp = session.ship.maxHp;
  }

  /** ★ 机头方向单位向量（相机/推进用） */
  get forward(): { x: number; y: number; z: number } {
    const cp = Math.cos(this.pitch);
    return { x: Math.sin(this.heading) * cp, y: Math.sin(this.pitch), z: Math.cos(this.heading) * cp };
  }

  /**
   * ★ 甲板顶面高度（世界 Y）；不在舰体俯视投影内 → null。
   *   供角色贴地（CharacterClamp）判断"站在甲板上"。
   *   仅停靠期有效；用航向做水平投影（俯仰/滚转的倾斜忽略，碰撞体近似）。
   *   仅当角色脚底接近甲板面（caller 自行判断）时才应采纳，避免船下角色被抬穿船体。
   */
  deckTopAt(x: number, z: number): number | null {
    if (this.sailable) return null;
    const p = this.entity.position;
    const seg = hullSegmentAt(x, z, p.x, p.z, this.heading);
    if (!seg) return null;
    return p.y + seg.cy + seg.hy;
  }

  protected override createRenderer(scene: THREE.Scene): FxRendererBase {
    return new ShipRenderer(scene, undefined, this.session.ship.techTree);
  }

  override get minimapInfo(): { kind: string; moving: boolean } {
    return { kind: 'ship', moving: this.sailable };
  }

  /** ★ 飞行驾驶输入（WorldMode 每帧在实体管线前调用；look 为消费前的鼠标增量）
   *   鼠标 = 姿态杆：上下 = 俯仰（抬头爬升/低头俯冲），左右 = 转向；
   *   W/S = 油门加/减（moveY），A/D = 方向舵（moveX）。 */
  steer(lookX: number, lookY: number, moveX: number, moveY: number, dt: number): void {
    if (!this.sailable) return;
    const sens = travelConfig.flightMouseSens;
    // 姿态：鼠标直接驱动（与 FPS look 同量纲）
    // ★ 转向符号：相机在机后看向 +forward，屏幕右 = 机体右侧（-X 系）→ 鼠标右应减小 heading
    this.pitch = clamp(this.pitch - lookY * sens, -travelConfig.flightPitchMax, travelConfig.flightPitchMax);
    const prevHeading = this.heading;
    this.heading -= lookX * sens;
    this.heading -= moveX * travelConfig.flightRudderRate * dt; // 方向舵（与鼠标同向）
    // 油门：W 加速 / S 减速
    this.speed = clamp(
      this.speed + (-moveY) * travelConfig.flightAccel * dt,
      travelConfig.flightThrottleMin,
      travelConfig.flightThrottleMax,
    );
    // 滚转视觉：跟随转向角速度（平滑），松手自动回正
    // ★ 右转 = yawVel 负 → 需要正 roll（右翼下沉视觉），故取反
    const yawRate = dt > 0 ? (this.heading - prevHeading) / dt : 0;
    this.yawVelSmoothed += (yawRate - this.yawVelSmoothed) * Math.min(1, dt * 6);
    const targetRoll = clamp(-this.yawVelSmoothed * travelConfig.flightRollGain, -travelConfig.flightRollMax, travelConfig.flightRollMax);
    this.roll += (targetRoll - this.roll) * Math.min(1, dt * 8);
  }

  /** ★ 停靠：转为静止目标（位置由 WorldMode 设为安全落点）；
   *  同步刚体位置 + 登记船体挡人索引（仅停靠期）
   *  ★ 姿态回正：视觉（onUpdate）停靠期恒为 (heading,0,0)，碰撞体必须同口径——
   *    否则飞行残留的 pitch/roll 会把长方体掀翻/埋地，表现为"可见船体没有碰撞"。 */
  land(): void {
    this.sailable = false;
    this.pitch = 0;
    this.roll = 0;
    const p = this.entity.position;
    p.y = this.groundSupportAt(p.x,p.z);
    this.renderer?.setPosition(p.x, p.y, p.z); // 停靠当帧就位（下一帧起骨架接管同步）
    this.syncBody();
    this.registerHullBlock();
  }

  /** 同步 fixed 刚体到当前船体位置与姿态（停靠/落稳；航行期物理步不跑无需逐帧）
   *  ★ 欧拉序必须与 ShipRenderer 完全一致（order='YXZ'：y=heading, x=-pitch, z=roll） */
  private syncBody(): void {
    const rb = this.entity.rigidBody;
    const p = this.entity.position;
    const phys = this.em.physics;
    if (!rb || !phys) return;
    phys.setPosition(rb.handle, p.x, p.y, p.z);
    _tmpEuler.set(-this.pitch, this.heading, this.roll, 'YXZ');
    _tmpQuat.setFromEuler(_tmpEuler);
    phys.setRotation(rb.handle, { x: _tmpQuat.x, y: _tmpQuat.y, z: _tmpQuat.z, w: _tmpQuat.w });
  }

  /** ★ 船体挡人（静态障碍 JS 索引；仅停靠期）：**与物理/视觉同源的分段定向矩形**。
   *   walkableTop = 顶面可站：脚底在顶面以上（站/跳在甲板上）不再被推。 */
  private hullBlockIds: number[] = [];
  private registerHullBlock(): void {
    this.clearHullBlock();
    const p = this.entity.position;
    const f = this.forward;
    for (let k = 0; k < SHIP_HULL_SEGMENTS.length; k++) {
      const s = SHIP_HULL_SEGMENTS[k]!;
      const id = -(this.entity.id * 16 + k + 1); // 负 id：与实体/地面/装饰 id 不冲突
      addStaticObstacleRect(
        id, p.x + f.x * s.cz, p.y + s.cy, p.z + f.z * s.cz,
        s.hw, s.hz, s.hy, this.heading,
      );
      this.hullBlockIds.push(id);
    }
  }

  private clearHullBlock(): void {
    for (const id of this.hullBlockIds) removeStaticObstacle(id);
    this.hullBlockIds.length = 0;
  }

  override dispose(): void {
    this.clearHullBlock();
    super.dispose();
  }

  /** ★ 降落进近步进（WorldMode 降落状态机驱动）：
   *  · 保留前进速度（自动收油到 `flightLandingSpeed`），继续向前飞；
   *  · 高空仍保留 25% 操控权限；接近地形后锁定安全停靠点，末段回正和自动下降。
   *  返回 true = 已触地（WorldMode 进入落稳段）。 */
  landingStep(dt: number, lookX: number, lookY: number, moveX: number): boolean {
    const p = this.entity.position;
    const raster = RasterMap.current;
    const k = 0.25;
    if (!this.dockTarget) {
      this.pitch = clamp(this.pitch - lookY*k*travelConfig.flightMouseSens,
        -travelConfig.flightPitchMax,travelConfig.flightPitchMax);
      this.heading -= lookX*k*travelConfig.flightMouseSens + moveX*k*travelConfig.flightRudderRate*dt;
      this.speed = Math.max(travelConfig.flightLandingSpeed,this.speed-16*dt);
      const f = this.forward;
      p.x += f.x*this.speed*dt; p.z += f.z*this.speed*dt;
    }
    const support = this.groundSupportAt(p.x,p.z);
    // 降落高度由自动下降控制。飞行俯仰不能抵消下降速度；低通只服务高空表现。
    if (!this.dockTarget && p.y-support <= 43 && raster) {
      this.dockTarget = resolveShipDockSpawn(raster,p.x,p.z,this.heading);
    }
    if (this.dockTarget) {
      // 最后进近：锁定实际可停靠地点，收平姿态，水平减速与垂直降落分离。
      const target = this.dockTarget;
      const dx=target.x-p.x,dz=target.z-p.z,dist=Math.hypot(dx,dz);
      const step=Math.min(dist,Math.max(4,Math.min(18,dist*1.3))*dt);
      if(dist>0){p.x+=dx*step/dist;p.z+=dz*step/dist;}
      this.pitch *= Math.max(0,1-dt*3); this.roll *= Math.max(0,1-dt*3);
      const floor = this.groundSupportAt(p.x,p.z);
      // 在横移途中保持净空，避免从山脊中穿过，再垂直落向实际支撑面。
      const goal = dist>step+.05 ? Math.max(target.y+8,floor+8) : floor;
      const alt=p.y-goal;
      p.y=alt>0?Math.max(goal,p.y-landingSinkRate(alt)*dt):Math.min(goal,p.y+travelConfig.flightLandingSinkMax*dt);
      p.y=Math.max(p.y,floor);
      this.speed=dist>step+.05?step/Math.max(dt,1e-6):0;
    } else {
      const gy=this.smoothGround(support,dt,12,6);
      const alt=p.y-gy;
      p.y=alt>0?Math.max(gy,p.y-landingSinkRate(alt)*dt):Math.max(p.y,support);
      p.y=Math.max(p.y,support);
    }
    this.renderer?.setPosition(p.x, p.y, p.z);
    this.syncBody(); // ★ 航行期刚体跟随（否则碰撞体留在起飞点 → "碰撞体不在船上"）
    const sr = this.renderer as ShipRenderer | null;
    sr?.setAttitude?.(this.heading, this.pitch, this.roll);
    sr?.setThrottle?.(0.35);
    // ★ 到位收敛才判触地（消除"瞬移接地"的跳变）
    return this.dockTarget !== null && Math.hypot(p.x-this.dockTarget.x,p.z-this.dockTarget.z)<=.05
      && Math.abs(p.y-this.groundSupportAt(p.x,p.z))<=.15;
  }

  /** ★ 起飞前设定（登船后调用）：恢复可操控、水平姿态、进近速度起步 */
  beginTakeoff(): void {
    this.sailable = true;
    this.dockTarget = null;
    this.pitch = 0;
    this.roll = 0;
    this.speed = travelConfig.flightLandingSpeed;
    this.groundSmY = NaN; // 起飞重置低通（立即贴合当前地形）
    this.clearHullBlock(); // 起飞：船体挡人索引撤除（航行期不挡路）
  }

  /** 当前速度（m/s；降落预测/镜头调度用） */
  get speedValue(): number { return this.speed; }

  /** ★ 地形高度低通值（贴下限巡航/落体目标防抖：地形逐块高差噪声不直接进高度） */
  private groundSmY = NaN;
  /** 低通：上升跟手（防穿地）、下降更缓（防掉高抖动）；rate 单位 m/s */
  private smoothGround(raw: number, dt: number, upRate = 10, downRate = 5): number {
    if (Number.isNaN(this.groundSmY)) this.groundSmY = raw;
    const lim = (raw > this.groundSmY ? upRate : downRate) * dt;
    this.groundSmY += Math.max(-lim, Math.min(lim, raw - this.groundSmY));
    return this.groundSmY;
  }

  /** ★ 起飞段步进（WorldMode 状态机驱动）：自动爬升到最低净空 + 油门渐增；
   *  姿态/航向保持不动；到位返回 true（交还驾驶） */
  takeoffStep(dt: number): boolean {
    const p = this.entity.position;
    const f = this.forward;
    this.speed = Math.min(travelConfig.flightThrottleStart, this.speed + 18 * dt);
    p.x += f.x * this.speed * dt;
    p.z += f.z * this.speed * dt;
    p.y += travelConfig.flightTakeoffClimb * dt;
    const gy = this.groundSupportAt(p.x,p.z) - LANDED_HEIGHT;
    const minY = gy + travelConfig.flightMinClearance;
    p.y = Math.max(p.y, gy + LANDED_HEIGHT);
    const arrived = p.y >= minY;
    if (arrived) p.y = minY;
    this.renderer?.setPosition(p.x, p.y, p.z);
    this.syncBody(); // ★ 起飞段刚体跟随
    const sr = this.renderer as ShipRenderer | null;
    sr?.setAttitude?.(this.heading, this.pitch, this.roll);
    sr?.setThrottle?.(0.85);
    return arrived;
  }

  /** ★ 落稳段步进：固定已选安全点与支撑面；
   *  同步刚体（落稳结束时刚体正好在最终落点） */
  settleStep(x: number, y: number, z: number, pitchOffset=0, rollOffset=0, visualThrottle=.15): void {
    const p = this.entity.position;
    p.x = x; p.y = y; p.z = z;
    this.renderer?.setPosition(x, y, z);
    this.syncBody();
    const sr = this.renderer as ShipRenderer | null;
    sr?.setAttitude?.(this.heading, this.pitch+pitchOffset, this.roll+rollOffset);
    sr?.setThrottle?.(visualThrottle);
  }

  /** ★ 航行推进（WorldMode 航行帧直接调用——航行期实体管线全免，不进 EntityBase.update）
   *  ★ 注意：跳过了骨架的 syncRender，必须自己同步网格位置（否则船体网格留在世界原点） */
  stepFlight(dt: number): void {
    if (!this.sailable) return;
    const p = this.entity.position;
    const f = this.forward;
    p.x += f.x * this.speed * dt;
    p.z += f.z * this.speed * dt;
    p.y += f.y * this.speed * dt;
    // 地形净空（不撞地：最低离地；上限防飞出天外）
    // ★ 下限用低通后的地形高度：贴下限巡航时不再随逐块高差"台阶式"抖动
    const rawGy = this.groundSupportAt(p.x,p.z) - LANDED_HEIGHT;
    const gy = this.smoothGround(rawGy, dt);
    p.y = clamp(p.y, Math.max(gy + travelConfig.flightMinClearance,rawGy+LANDED_HEIGHT), rawGy + travelConfig.flightMaxClearance);
    this.renderer?.setPosition(p.x, p.y, p.z);
    this.syncBody(); // ★ 航行每帧同步刚体（碰撞体始终贴在船上）
    const sr = this.renderer as ShipRenderer | null;
    sr?.setAttitude?.(this.heading, this.pitch, this.roll);
    // ★ 喷口随油门（0..1 归一化）
    const span = Math.max(1e-3, travelConfig.flightThrottleMax - travelConfig.flightThrottleMin);
    sr?.setThrottle?.((this.speed - travelConfig.flightThrottleMin) / span);
  }

  /** 每帧（探索期实体管线会调用；航行期由 stepFlight 接管） */
  protected override onUpdate(_dt: number, _input?: InputActions, _cameraFrame?: CameraFrame): void {
    const p = this.entity.position;
    if (this.sailable) return;
    const y = this.groundSupportAt(p.x,p.z);
    if(Math.abs(p.y-y)>.001){p.y=y;this.syncBody();this.registerHullBlock();}
    const sr = this.renderer as ShipRenderer | null;
    sr?.setAttitude?.(this.heading, 0, 0);
    sr?.setThrottle?.(0); // 停靠：喷口熄灭
  }

  /** ★ 受击：舰船结算（护盾→装甲→HP）；同步实体血量 + `ship_damaged` 事件由 damageShip 统一发。
   *  不调用 super（避免走通用 killed/onDeath 流程） */
  override onTakeDamage(dmg: number, _source: EntityBase | null): void {
    damageShip(this.session, dmg);
    this.hp = this.session.ship.hp;
  }
}
