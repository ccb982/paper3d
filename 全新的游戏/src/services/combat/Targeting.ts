// ============================================================
// Targeting —— 瞄准/射线检测（公共服务，任何发射者共用）
// ============================================================
// 主角/敌人/友军射击前的"准星射线 → 落点"判定统一走这里：
//   ① 实体优先：射线路径分块遍历（RasterMap.queryRay）→ 3D 射线-碰撞体测试
//      → 命中目标必中（辅助瞄准，不受几何盲区影响）
//   ② 物理兜底：rapier castRay（地面/墙落点）
// 输出命中信息（落点/目标/距离），发射系统据此定向/结算。

import type { EntityManager } from '../../entity/EntityManager';
import type { EntityBase } from '../../entity/EntityBase';
import { estimateRadius } from '../physics/Collision';

export interface AimHit {
  /** 落点（世界坐标） */
  point: { x: number; y: number; z: number };
  /** 命中实体（null = 静态世界：地面/墙） */
  target: EntityBase | null;
  /** 距离（沿射线） */
  distance: number;
}

export interface AimOptions {
  /** 射线起点（世界） */
  origin: { x: number; y: number; z: number };
  /** 射线方向（单位向量） */
  dir: { x: number; y: number; z: number };
  /** 最大距离 */
  maxDist?: number;
  /** 排除实体（发射者自身） */
  exclude?: EntityBase;
  /** 附加过滤（如只锁定敌对阵营）；默认排除飞行中的子弹 */
  filter?: (e: EntityBase) => boolean;
  /** ★ 物理兜底忽略的实体（如友军/舰船）：命中它不算落点，越过它继续投。
   *  典型用例：TPS 准星射线不被自己的舰船/友军劫持。 */
  skipPhysics?: (e: EntityBase) => boolean;
  /** Extra game sprite selection tolerance, only for weak cursor assistance. */
  actorMargin?:number;
  actorRadiusCap?:number;
}

/** ★ 公共射线检测：实体优先 → 物理兜底（见文件头注释） */
export function aimRaycast(em: EntityManager, opts: AimOptions): AimHit | null {
  const maxDist = opts.maxDist ?? 200;
  const o = opts.origin;
  const d = opts.dir;
  const filter = opts.filter ?? ((e) => e.entity.kind !== 'bullet' && e.visible);

  // ① 实体优先（分块遍历射线路径上的块 → 3D 射线-碰撞体测试）
  let bestPoint: { x: number; y: number; z: number } | null = null;
  let bestTarget: EntityBase | null = null;
  let bestT = maxDist;
  const candidates = em.queryRay({ x: o.x, z: o.z }, { x: d.x, z: d.z }, maxDist);
  for (const b of candidates) {
    if (b === opts.exclude) continue;
    if (!filter(b) || b.articulated) continue;
    const cv = b.collisionVolume;
    if (!cv) continue;
    // 球近似（公共规则库：按碰撞体类型估半径，保守不漏判）
    const center = { x: b.position.x, y: b.position.y + cv.offsetY, z: b.position.z };
    const radius = Math.min(opts.actorRadiusCap??Infinity,estimateRadius(cv.shape)+(opts.actorMargin??0));
    const t = raySphereHit(o, d, center, radius);
    if (t !== null && t > 0.1 && t < bestT) {
      bestT = t;
      bestTarget = b;
      bestPoint = {
        x: o.x + d.x * t,
        y: o.y + d.y * t,
        z: o.z + d.z * t,
      };
    }
  }
  if (bestPoint) {
    // ★ 遮挡校验：物理射线确认目标之前无遮挡（墙后目标不算命中；友军不算遮挡）
    const rb = opts.exclude?.entity.rigidBody;
    const wallHit = castRayPast(em, o, d, bestT + 0.1, rb?.handle, opts.skipPhysics);
    if (wallHit) {
      const dWall = Math.hypot(wallHit.point.x - o.x, wallHit.point.y - o.y, wallHit.point.z - o.z);
      if (dWall < bestT) {
        // 墙/其他实体挡在目标前 → 落点 = 遮挡物
        const actor=em.baseOf(wallHit.handle);
        return { point: wallHit.point, target: actor?.articulated&&filter(actor)?actor:null, distance: dWall };
      }
    }
    return { point: bestPoint, target: bestTarget, distance: bestT };
  }

  // ② 物理兜底（地面/墙）：子弹/友军实体不算落点 → 越过继续投
  const rb = opts.exclude?.entity.rigidBody;
  const hit = castRayPast(em, o, d, maxDist, rb?.handle, opts.skipPhysics);
  if (!hit) return null;
  const dist = Math.hypot(hit.point.x - o.x, hit.point.y - o.y, hit.point.z - o.z);
  // ★ 落点过近（射线起点在碰撞体内 → rapier 返回 TOI≈0）→ 视为无命中，
  //   由调用方走备用瞄准（相机射线远处落点），避免子弹朝自己/脚下打
  if (dist < 0.5) return null;
  const actor=em.baseOf(hit.handle);
  return { point: hit.point, target: actor?.articulated&&filter(actor)?actor:null, distance: dist };
}

/** ★ 物理射线（忽略子弹/友军/城墙实体）：命中 skip 实体 → 从命中点稍前继续投，最多 6 次。
 *  用于准星落点：子弹飞行中的弹体、自家舰船/友军都不能劫持准星。 */
function castRayPast(
  em: EntityManager,
  o: { x: number; y: number; z: number },
  d: { x: number; y: number; z: number },
  maxToi: number,
  excludeBody: number | undefined,
  skip?: (e: EntityBase) => boolean,
): { handle: number; point: { x: number; y: number; z: number } } | null {
  if (!em.physics) return null;
  const ADV = 0.05;
  let origin = o;
  let toi = maxToi;
  let excl = excludeBody;
  let hit = em.physics.castRay(origin, d, toi, excl);
  for (let i = 0; i < 6; i++) {
    if (!hit) return null;
    const record = em.get(hit.handle);
    const base = em.baseOf(hit.handle);
    const isBullet = record?.kind === 'bullet';
    const skipped = !!base && !!skip?.(base);
    if (!isBullet && !skipped) return hit;
    // 越过该实体：起点前移 命中距离+ADV，剩余距离扣减；刚体句柄作排除项
    const gone = Math.hypot(hit.point.x - origin.x, hit.point.y - origin.y, hit.point.z - origin.z) + ADV;
    toi -= gone;
    if (toi <= 0.5) return null;
    origin = { x: hit.point.x + d.x * ADV, y: hit.point.y + d.y * ADV, z: hit.point.z + d.z * ADV };
    excl = record?.rigidBody?.handle ?? excl;
    hit = em.physics.castRay(origin, d, toi, excl);
  }
  return null;
}

export interface LineOfSightOptions {
  /** 起点高度（相对发射者脚下的偏移，默认 1.2m ≈ 枪口/炮口高度） */
  originY?: number;
  /** 不计为遮挡的实体（默认：同阵营友军 camp='ally' 不挡视线） */
  skip?: (e: EntityBase) => boolean;
}

/** ★ 公共射界检测（视线是否通畅）：from → to 之间有没有墙/掩体挡着。
 *
 *  用途分工：
 *    · **实体子弹类**发射者（炮台等）：弹体是实体，会被掩体挡下甚至反弹 →
 *      必须先判射界，"被挡住的敌人"要降级（打子弹 / 打掉挡路掩体）；
 *    · **激光/直接命中类**（祖宗 SentinelAlly）：射线直达，不需要调用。
 *
 *  内部复用 aimRaycast（实体优先 + 物理兜底 + 命中前遮挡校验），
 *  把过滤收窄成"只认这一个目标"，命中它就是视线通畅。 */
export function hasLineOfSight(
  em: EntityManager,
  from: EntityBase,
  to: EntityBase,
  opts: LineOfSightOptions = {},
): boolean {
  const o = from.position;
  const oy = o.y + (opts.originY ?? 1.2);
  const ty = to.aimAnchorY();
  let dx = to.position.x - o.x, dy = ty - oy, dz = to.position.z - o.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 0.6) return true;
  dx /= len; dy /= len; dz /= len;
  const hit = aimRaycast(em, {
    origin: { x: o.x, y: oy, z: o.z },
    dir: { x: dx, y: dy, z: dz },
    maxDist: len,
    exclude: from,
    filter: (e) => e === to,
    skipPhysics: opts.skip ?? ((e) => e.camp === 'ally'),
  });
  return hit?.target === to;
}

/** ★ 射线 vs 球（二次方程）：返回 t（沿射线距离）；null = 不交 */export function raySphereHit(
  o: { x: number; y: number; z: number },
  d: { x: number; y: number; z: number },
  c: { x: number; y: number; z: number },
  r: number,
): number | null {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const a = d.x * d.x + d.y * d.y + d.z * d.z;
  const b = 2 * (ox * d.x + oy * d.y + oz * d.z);
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  const t1 = (-b - sqrtD) / (2 * a);
  const t2 = (-b + sqrtD) / (2 * a);
  if (t1 >= 0) return t1;
  if (t2 >= 0) return t2;
  return null;
}
