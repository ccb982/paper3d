// ============================================================
// TurretAlly —— 炮台（洗衣机 / 吹风机 / 合体）
// ============================================================
// 用户定调（2026-12-14）：
//   · 洗衣机 = 莱伊、吹风机 = 提丰，都是「合成 + 放置」的炮台；
//   · 两者都发射紫色子弹，命中播粉色特效；
//   · 两者落点靠得很近（≤ TURRET_MERGE_R）→ 自动组装成更强的炮台：
//     上面吹风机纹理、下面洗衣机纹理；两块纹理都是**绕竖直轴转**——
//     洗衣机绕轴转向目标（无敌人时面向玩家），吹风机绕轴自转；
//   · 两个炮台都能被玩家 F 键收回背包（合体炮台返还两个道具）。
//
// 骨架 = GroundStationaryAlly（站桩友军）：
//   索敌/远程/血量/被敌人当成嘲讽目标（同祖宗）全部复用友军管线，
//   不另造一套实体系统。
// ============================================================

import type * as THREE from 'three';
import { GroundStationaryAlly } from '../ally/GroundStationaryAlly';
import { ALLY_ATTACK_AIM_Y } from '../ally/AllyBase';
import { TurretRenderer, type TurretFrameSource } from '../../services/render/TurretRenderer';
import type { FxRendererBase } from '../../services/render/FxRendererBase';
import type { EntityManager } from '../EntityManager';
import type { EntityBase } from '../EntityBase';
import { hasLineOfSight } from '../../services/combat/Targeting';
import { TURRET_MUZZLE_Y } from '../../modes/world/WorldConfig';
import type { FtxAsset } from '../../vendor/player/FtxAsset';

/** 炮台形态：单炮台两种 + 合体 */
export type TurretKind = 'dryer' | 'washer' | 'merged';

export interface TurretConfig {
  /** 显示名（收回提示 / 飘字用） */
  name: string;
  /** 索敌 / 射程（米） */
  range: number;
  /** 开火间隔（秒） */
  interval: number;
  /** 单发最低伤害 */
  minDamage: number;
  /** 主角最终攻击力系数（伤害 = max(下限, 主角攻击力 × 系数)） */
  atkRatio: number;
  /** 收回背包时返还的道具 id（合体炮台返还两个） */
  returnItems: string[];
}

/** ★ 三种形态的数值口径：合体 = 射程更远、射速更快、伤害更高 */
export const TURRET_CONFIG: Record<TurretKind, TurretConfig> = {
  dryer: {
    name: '吹风机',
    range: 26,
    interval: 0.55,
    minDamage: 6,
    atkRatio: 0.4,
    returnItems: ['hair_dryer'],
  },
  washer: {
    name: '洗衣机',
    range: 28,
    interval: 0.7,
    minDamage: 8,
    atkRatio: 0.5,
    returnItems: ['washing_machine'],
  },
  merged: {
    name: '提丰·莱伊',
    // ★ 2026-12-14 用户定调：合体炮台射程超大 —— 半径 100 米
    range: 100,
    interval: 0.28,
    minDamage: 10,
    atkRatio: 0.65,
    returnItems: ['hair_dryer', 'washing_machine'],
  },
};

/** 合体炮台血量倍率（比单炮台硬一倍） */
export const TURRET_MERGED_HP_SCALE = 2;

/** ★ 炮台索敌优先级档位（0 = 不作为目标；数字越小越优先）
 *  ① 敌人单位 ② 敌方子弹 ③ 敌方结构件/掩体 —— 用户 2026-12-14 定调 */
const TURRET_TARGET_TIER: Record<string, number> = {
  enemy: 1,
  bullet: 2,
  decoration: 3,
};

/** 敌方阵营 + 可打类别 → 档位；其余（item/npc/ship/ground/player/ally/neutral）返回 0 */
function turretTier(b: EntityBase): number {
  if (b.camp !== 'enemy') return 0;
  return TURRET_TARGET_TIER[b.entity.kind] ?? 0;
}

function isTurretTarget(b: EntityBase): boolean {
  return turretTier(b) > 0;
}

export interface TurretOptions {
  x: number;
  y: number;
  z: number;
  kind: TurretKind;
}

export class TurretAlly extends GroundStationaryAlly {
  override get mapPlacementType():string{return 'turret';}
  protected override mapPlacementDetails():Record<string,unknown>|null{const data=super.mapPlacementDetails();return data?{...data,variant:this.kind}:null;}
  readonly kind: TurretKind;
  readonly cfg: TurretConfig;
  /** 开火回调（WorldMode 注入：生成紫色子弹；炮台自己不碰子弹池） */
  onFire: ((from: TurretAlly, tx: number, ty: number, tz: number) => void) | null = null;

  constructor(
    em: EntityManager,
    scene: THREE.Scene,
    asset: FtxAsset,
    opts: TurretOptions,
  ) {
    super(em, scene, asset, { x: opts.x, y: opts.y, z: opts.z, scale: 1 });
    this.kind = opts.kind;
    this.cfg = TURRET_CONFIG[opts.kind];
    this.itemId = opts.kind === 'washer' ? 'washing_machine'
      : opts.kind === 'merged' ? 'washing_machine'
        : 'hair_dryer';
    // ★ 渲染器已在 attachToScene 里(createRenderer)建好空壳，这里按形态装配贴片
    //   （AllyBase 构造期就 attachToScene，那时子类字段还没赋值 → 只能延后装配）
    (this.renderer as TurretRenderer | null)?.configure(
      asset as unknown as TurretFrameSource, opts.kind,
    );
    this.anim?.setFlipX(false);
  }

  /** 空壳渲染器：形态装配延后到构造器末尾（见构造函数注释） */
  protected override createRenderer(scene: THREE.Scene): FxRendererBase {
    return new TurretRenderer(scene);
  }

  /** 站桩：原地索敌。
   *  ★ 2026-12-14 用户定调（两轮）：
   *    ① **不要长期锁一个目标** —— 每 0.12s 重扫一次，每拍重新挑；
   *    ② **要有优先级**：敌人 > 子弹 > 掩体（同档内取最近），扫描半径 = 炮台射程
   *       （合体炮台 = 100 米）。
   *  ★ 转向表现：洗衣机绕竖直轴转向"当前目标"，无目标时面向玩家；
   *    吹风机由渲染器自己绕轴自转（见 TurretRenderer）。 */
  protected think(dt: number): void {
    const p = this.entity.position;
    this.attackCd -= dt;
    this.relockTimer -= dt;

    // ---- ① 周期性重扫（不缓存长期锁定：每一拍按优先级重新挑）----
    if (this.relockTimer <= 0) {
      this.relockTimer = 0.12;
      this.target = this.pickTarget(this.cfg.range);
      if (this.target) {
        this.agentIdx = -1;
      } else {
        // ★ 代理池是 swap-remove ⇒ 下标随时失效，用之前必须重新取位置（下一帧会再验）
        this.agentIdx = this.worldPort?.findAgentTarget(p.x, p.z, this.cfg.range) ?? -1;
      }
    }
    // 目标消亡 / 被换成不可打的东西（道具、NPC、我方实体…）→ 立即丢弃
    if (this.target && (!this.targetAlive(this.target) || !isTurretTarget(this.target))) {
      this.target = null;
    }

    // ---- ② 瞄准 + 开火（实体敌人优先，目标位置每帧跟着刷新）----
    const t = this.target;
    if (t) {
      this.aimAt(t.position.x, t.position.z, true);
      if (this.attackCd <= 0) {
        this.attackCd = this.cfg.interval;
        this.onFire?.(this, t.position.x, t.aimAnchorY(), t.position.z);
      }
      this.holdStationY(p);
      return;
    }

    const ap = this.agentIdx >= 0 ? this.worldPort?.agentPosOf(this.agentIdx) ?? null : null;
    if (ap) {
      this.aimAt(ap.x, ap.z, true);
      if (this.attackCd <= 0) {
        this.attackCd = this.cfg.interval;
        this.onFire?.(this, ap.x, ap.y + ALLY_ATTACK_AIM_Y, ap.z);
      }
    } else {
      this.agentIdx = -1;
      // 无敌人：面向玩家（让"莱伊"看着你）
      this.aimAt(this.playerPos.x, this.playerPos.z, false);
    }
    this.holdStationY(p);
  }

  /** ★ 按优先级挑目标（同档内取最近），半径 = 炮台射程。
   *
   *  为什么不直接用 AllyBase.findNearestEnemy：
   *    EntityBase 所有实体都有 hp（stats.hp 恒为数字），`camp==='enemy' && hp>0`
   *    会把**敌方子弹**（kind='bullet'）和**敌方结构件/掩体**（kind='decoration'）
   *    与真正的敌人混成一档、只按距离挑 —— 于是炮台会对着飞来的子弹锁射。
   *  这里显式分档（用户定调）：
   *    ① kind='enemy'      真正的敌人单位（EnemyBase）
   *    ② kind='bullet'     敌方弹道（扩音术士法球 / 箭 / 火球…）
   *    ③ kind='decoration' 敌方结构件 / 掩体
   *  其余（item / npc / ship / ground / player / ally / neutral）一律不碰。
   *
   *  ★ 合体炮台额外做**射线检测**（射界）：子弹会被掩体/墙挡下甚至反弹，
   *    所以「被挡住的敌人」优先级往后 —— 让位给子弹，其次打掉挡路的掩体，
   *    实在没别的目标才继续压着被挡的敌人打（等掩体被削穿）。 */
  private pickTarget(radius: number): EntityBase | null {
    const p = this.entity.position;
    const r2 = radius * radius;
    const best = new Map<number, { e: EntityBase; d2: number }>();
    for (const b of this.em.querySphere(p.x, p.z, radius)) {
      const tier = turretTier(b);
      if (tier === 0 || !this.targetAlive(b)) continue;
      const dx = b.position.x - p.x, dz = b.position.z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > r2) continue;
      const cur = best.get(tier);
      if (!cur || d2 < cur.d2) best.set(tier, { e: b, d2 });
    }

    const enemy = best.get(1)?.e ?? null;
    const bullet = best.get(2)?.e ?? null;
    const cover = best.get(3)?.e ?? null;

    if (enemy) {
      // 单体炮台不做射线检测（26~28m 近距，保持原行为）；合体炮台才判射界
      if (this.kind !== 'merged') return enemy;
      if (hasLineOfSight(this.em, this, enemy, { originY: TURRET_MUZZLE_Y })) return enemy;
      // ★ 敌人被挡：子弹 > 掩体 > 仍然打它（子弹会被掩体吃/反弹，但总比停火强）
      return bullet ?? cover ?? enemy;
    }
    return bullet ?? cover;
  }

  /** 把朝向喂给渲染器：hasTarget 决定"转向敌人"还是"待机看向玩家/自转" */
  private aimAt(x: number, z: number, hasTarget: boolean): void {
    (this.renderer as TurretRenderer | null)?.setAim(x, z, hasTarget);
  }

  /** 影子：炮台比人形矮胖一点 */
  protected override get shadowShape(): { w: number; h?: number; alpha?: number } | null {
    return { w: 1.5, h: 1.6, alpha: 0.34 };
  }
}
