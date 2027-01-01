/**
 * 战斗靶场核心：乱动球靶 + 距离/武器选招 + 位移预测 + 范围伤害 + 投射物。
 * 不依赖渲染/控制层；main 负责面向转身、动作动画、特效与生命条显示。
 */

export type CombatWeapon = 'none' | 'knife' | 'bomb';
export type AttackKind = 'punch' | 'elbow' | 'swordSlash' | 'swordWave' | 'bombThrow' | 'dashImpact';
export const HAIMAO_RANGE = 100;
export type RangedKind = 'swordWave' | 'bombThrow';
export type AttackPlan = AttackKind | 'approach';

export interface CombatBounds { minX: number; maxX: number; minZ: number; maxZ: number; }

export interface AttackSpec {
  kind: AttackKind;
  label: string;
  weapon: CombatWeapon | 'any';
  minRange: number;
  maxRange: number;
  areaRadius: number;
  damage: number;
  windup: number;
  duration: number;
  cooldown: number;
  projectileSpeed?: number;
  projectileDuration?: number;
  bombRadius?: number;
}

/** 4 类武器形态、6 个攻击动作。 */
export const ATTACK_SPECS: Record<AttackKind, AttackSpec> = {
  punch: {
    kind: 'punch', label: '空手直拳', weapon: 'none',
    minRange: 0, maxRange: 1.05, areaRadius: 5.0, damage: 12,
    windup: 0.16, duration: 0.36, cooldown: 0.34,
  },
  elbow: {
    kind: 'elbow', label: '空手肘击', weapon: 'none',
    minRange: 0, maxRange: 0.92, areaRadius: 5.0, damage: 18,
    windup: 0.15, duration: 0.38, cooldown: 0.42,
  },
  swordSlash: {
    kind: 'swordSlash', label: '持剑挥砍', weapon: 'knife',
    minRange: 0, maxRange: 1.55, areaRadius: 5.0, damage: 26,
    windup: 0.42, duration: 0.86, cooldown: 0.5,
  },
  swordWave: {
    kind: 'swordWave', label: '蓄力剑气斩', weapon: 'knife',
    minRange: 1.15, maxRange: HAIMAO_RANGE, areaRadius: 0.95, damage: 22,
    windup: 2.4, duration: 3.4, cooldown: 1.8,
    projectileSpeed: 30.0, projectileDuration: 4.0,
  },
  bombThrow: {
    kind: 'bombThrow', label: '投掷炸弹', weapon: 'bomb',
    minRange: 0, maxRange: HAIMAO_RANGE, areaRadius: 1.55, damage: 48,
    windup: 0.62, duration: 1.16, cooldown: 1.0,
    projectileSpeed: 14.0, bombRadius: 1.55,
  },
  dashImpact: {
    kind: 'dashImpact', label: '冲刺撞击', weapon: 'any',
    minRange: 2.5, maxRange: 12.0, areaRadius: 0.46, damage: 32,
    windup: 0.22, duration: 0.46, cooldown: 1.15,
  },
};

/** 预瞄与实际飞行共用时间，避免百米外沿仍按旧靶场的 3 秒估计。 */
export function projectileTime(kind: RangedKind, distance: number, scale = 1): number {
  const speed = ATTACK_SPECS[kind].projectileSpeed! * scale;
  return kind === 'swordWave' ? Math.max(0.12, distance / speed)
    : Math.max(0.6, Math.min(6, 0.55 + distance / speed));
}

type Position = { x: number; y: number; z: number };
type Surface = (x: number, z: number, referenceY?:number) => number;
export function bombArc(from: Position, to: Position, ground?: Surface, clearance = .16): number {
  const distance = Math.hypot(to.x - from.x, to.z - from.z);
  let h = Math.max(0.5, Math.min(3.6, 0.45 + distance * 0.16));
  if (!ground) return h;
  const samples = Math.ceil(distance / 0.12);
  for (let i = 1; i < samples; i++) {
    const u = i / samples;
    const surface = ground(from.x + u * (to.x - from.x), from.z + u * (to.z - from.z));
    const base = from.y + (to.y - from.y) * u;
    h = Math.max(h, (surface + clearance - base) / (4 * u * (1 - u)));
  }
  return h;
}

export const MAX_BOMB_ARC = 12;
interface ShotTarget { id: number; origin: { x: number; z: number } }

export interface BallTarget {
  id: number;
  x: number; y: number; z: number;
  vx: number; vz: number;
  radius: number;
  hp: number; maxHp: number;
  alive: boolean;
  respawnT: number;
  wanderT: number;
  hitFlash: number;
  spawnT: number;
  color: number;
  frozen?: boolean;
  /** 外部移动目标（橙色巡游玩家）：不走 arena 边界反射/随机漫步；主线程每帧同步位置速度。 */
  external?: boolean;
  /** 外部目标并不与巨型骨架等比例缩放。 */
  height?: number;
}

export interface CombatProjectile {
  id: number;
  kind: 'swordWave' | 'bomb';
  x: number; y: number; z: number;
  sx: number; sy: number; sz: number;
  tx: number; ty: number; tz: number;
  t: number;
  duration: number;
  radius: number;
  areaRadius: number;
  damage: number;
  alive: boolean;
  arcHeight: number;
  spin: number;
  /** 追击投射物仅与本场玩家和地形交互，靶场用球不会截走它。 */
  target?: ShotTarget;
  trail: Array<{ x: number; y: number; z: number; t: number }>;
}

export interface CombatHit {
  kind: AttackKind | 'swordWave' | 'bombThrow';
  targetId: number;
  x: number; z: number;
  damage: number;
  hp: number;
  maxHp: number;
  killed: boolean;
}

export type CombatEvent =
  | { type: 'spawn'; targetId: number; x: number; z: number }
  | { type: 'respawn'; targetId: number; x: number; z: number }
  | { type: 'hit'; hit: CombatHit }
  | { type: 'kill'; targetId: number; x: number; z: number; by: AttackKind | 'swordWave' | 'bombThrow' }
  | { type: 'explode'; kind: AttackKind | 'swordWave' | 'bombThrow'; x: number; z: number; y?:number; radius: number }
  | { type: 'projectile'; projectile: CombatProjectile };

export interface CombatArenaOptions {
  bounds?: Partial<CombatBounds>;
  groundY?: number;
  autoRespawn?: boolean;
  respawnT?: number;
  rng?: () => number;
  groundAt?: Surface;
  /** 主游戏地图单位与物理世界缩放不同时，起手与命中必须共享同一个射程。 */
  rangedLimit?: number;
  /** 投射物的速度和伤害半径独立于骨架倍率。 */
  projectileScale?: number;
}

const DEFAULT_BOUNDS: CombatBounds = { minX: 0.85, maxX: 80.0, minZ: -0.42, maxZ: 0.42 };
const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export class CombatArena {
  readonly bounds: CombatBounds;
  readonly groundY: number;
  autoRespawn: boolean;
  readonly respawnDelay: number;
  readonly targets: BallTarget[] = [];
  readonly projectiles: CombatProjectile[] = [];
  readonly events: CombatEvent[] = [];
  time = 0;
  private readonly groundAt?: Surface;
  private readonly rangedLimit: number;
  private readonly projectileScale: number;
  rangeOf(kind: AttackKind): number {
    return kind === 'swordWave' || kind === 'bombThrow'
      ? Math.min(this.rangedLimit,ATTACK_SPECS[kind].maxRange) : ATTACK_SPECS[kind].maxRange;
  }
  private nextId = 1;
  private nextProjId = 1;
  private rng: () => number;

  constructor(opts: CombatArenaOptions = {}) {
    this.bounds = { ...DEFAULT_BOUNDS, ...(opts.bounds ?? {}) };
    this.groundY = opts.groundY ?? 0.16;
    this.autoRespawn = opts.autoRespawn ?? true;
    this.respawnDelay = opts.respawnT ?? 1.1;
    this.rng = opts.rng ?? Math.random;
    this.groundAt = opts.groundAt;
    this.rangedLimit = opts.rangedLimit ?? HAIMAO_RANGE;
    this.projectileScale = opts.projectileScale ?? 1;
  }

  aliveTargets(): BallTarget[] { return this.targets.filter(t => t.alive); }

  clearTargets(): void {
    this.targets.length = 0;
    this.projectiles.length = 0;
    this.events.length = 0;
  }

  private rand(a: number, b: number): number { return a + this.rng() * (b - a); }

  private randomVelocity(): { vx: number; vz: number; wanderT: number } {
    const ang = this.rand(0, TAU);
    const speed = this.rand(0.38, 0.82);
    return { vx: Math.cos(ang) * speed, vz: Math.sin(ang) * speed * 0.85, wanderT: this.rand(0.32, 0.85) };
  }

  spawnBall(opts: { x?: number; z?: number; hp?: number; radius?: number } = {}): BallTarget {
    const radius = opts.radius ?? 0.16;
    const x = clamp(opts.x ?? this.rand(1.2, 3.0), this.bounds.minX + 0.05, this.bounds.maxX - 0.05);
    const z = clamp(opts.z ?? this.rand(this.bounds.minZ * 0.65, this.bounds.maxZ * 0.65), this.bounds.minZ + 0.05, this.bounds.maxZ - 0.05);
    const v = this.randomVelocity();
    const hp = opts.hp ?? 100;
    const ball: BallTarget = {
      id: this.nextId++, x, y: this.groundY, z, vx: v.vx, vz: v.vz, radius,
      hp, maxHp: hp, alive: true, respawnT: 0, wanderT: v.wanderT, hitFlash: 0, spawnT: this.time,
      color: [0xff5a3c, 0xffb020, 0x36c5f0, 0xd95bff][this.targets.length % 4]!,
    };
    this.targets.push(ball);
    this.events.push({ type: 'spawn', targetId: ball.id, x: ball.x, z: ball.z });
    return ball;
  }

  /** 注册外部移动目标（橙色玩家）：占一个靶位，位置/速度由主线程每帧同步。 */
  spawnExternalTarget(opts: { x: number; z: number; hp?: number; radius?: number }): BallTarget {
    const hp = opts.hp ?? 100;
    const ball: BallTarget = {
      id: this.nextId++, x: opts.x, z: opts.z, y: this.groundY, vx: 0, vz: 0,
      radius: opts.radius ?? 0.16, hp, maxHp: hp, alive: true, respawnT: 0,
      wanderT: 1e9, hitFlash: 0, spawnT: this.time, color: 0xff7a1a, frozen: true, external: true,
    };
    this.targets.push(ball);
    return ball;
  }

  private respawnBall(b: BallTarget): void {
    b.alive = true;
    if (!b.external) {
      b.x = clamp(this.rand(1.2, 3.0), this.bounds.minX + 0.05, this.bounds.maxX - 0.05);
      b.z = clamp(this.rand(this.bounds.minZ * 0.65, this.bounds.maxZ * 0.65), this.bounds.minZ + 0.05, this.bounds.maxZ - 0.05);
      const v = this.randomVelocity();
      b.vx = v.vx; b.vz = v.vz; b.wanderT = v.wanderT;
    }
    b.hp = b.maxHp; b.respawnT = 0; b.hitFlash = 0; b.spawnT = this.time;
    this.events.push({ type: 'respawn', targetId: b.id, x: b.x, z: b.z });
  }

  /** 当前速度 + 墙面反射的位移预测（用于所有攻击预瞄）。 */
  predict(ball: BallTarget, lead: number): { x: number; z: number } {
    // 外部移动目标：线性预测，不受球靶场边界反射约束
    if (ball.external) return { x: ball.x + ball.vx * Math.max(0, lead), z: ball.z + ball.vz * Math.max(0, lead) };
    let x = ball.x, z = ball.z, vx = ball.vx, vz = ball.vz;
    let left = Math.max(0, lead);
    const b = this.bounds;
    const minX = b.minX + ball.radius, maxX = b.maxX - ball.radius;
    const minZ = b.minZ + ball.radius, maxZ = b.maxZ - ball.radius;
    for (let guard = 0; guard < 8 && left > 1e-6; guard++) {
      const tx = vx > 1e-6 ? (maxX - x) / vx : vx < -1e-6 ? (minX - x) / vx : Infinity;
      const tz = vz > 1e-6 ? (maxZ - z) / vz : vz < -1e-6 ? (minZ - z) / vz : Infinity;
      const dt = Math.min(left, tx, tz);
      if (dt > 0) { x += vx * dt; z += vz * dt; left -= dt; }
      if (tx <= dt + 1e-9) vx = -vx;
      if (tz <= dt + 1e-9) vz = -vz;
    }
    return { x: clamp(x, b.minX, b.maxX), z: clamp(z, b.minZ, b.maxZ) };
  }

  /** 预测点到原点的距离，选招用。 */
  distanceToPredicted(origin: { x: number; z: number }, ball: BallTarget, lead: number): number {
    const p = this.predict(ball, lead);
    return Math.hypot(p.x - origin.x, p.z - origin.z);
  }

  /** 求解剑气等匀速投射物的拦截点：|target(t)-origin| = speed*t。 */
  intercept(origin: { x: number; z: number }, ball: BallTarget, speed: number): { x: number; z: number; t: number } {
    let best: { x: number; z: number; t: number } | null = null;
    for (let t = 0.04; t <= 3.0; t += 0.02) {
      const p = this.predict(ball, t);
      const d = Math.hypot(p.x - origin.x, p.z - origin.z);
      if (d <= speed * t) { best = { x: p.x, z: p.z, t }; break; }
    }
    if (!best) {
      const p = this.predict(ball, 1.0);
      best = { x: p.x, z: p.z, t: Math.max(0.2, Math.hypot(p.x - origin.x, p.z - origin.z) / speed) };
    }
    return best;
  }

  nearestAlive(origin: { x: number; z: number }): BallTarget | null {
    let best: BallTarget | null = null, bd = Infinity;
    for (const t of this.targets) {
      if (!t.alive) continue;
      const d = Math.hypot(t.x - origin.x, t.z - origin.z);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  /** 武器/距离 → 攻击或移动（贴近）决策。 */
  selectAttack(weapon: CombatWeapon, dist: number): AttackPlan {
    const dash = ATTACK_SPECS.dashImpact;
    if (weapon === 'bomb') {
      // 玩家贴到脚下也要将手里的炸弹投出，不能改成空手拳击。
      return dist <= this.rangeOf('bombThrow') ? 'bombThrow' : 'approach';
    }
    if (weapon === 'knife') {
      if (dist <= ATTACK_SPECS.swordSlash.maxRange) return 'swordSlash';
      if (dist <= this.rangeOf('swordWave')) return 'swordWave';
      if (dist >= dash.minRange && dist <= dash.maxRange) return 'dashImpact';
      return 'approach';
    }
    if (dist <= ATTACK_SPECS.elbow.maxRange) return 'elbow';
    if (dist <= ATTACK_SPECS.punch.maxRange) return 'punch';
    if (dist >= dash.minRange && dist <= dash.maxRange) return 'dashImpact';
    return 'approach';
  }

  /**
   * 蓄力剑气预瞄：以当前球速/边界反射为模型，求 releaseDelay 秒后发射的拦截点。
   * releaseDelay = 剩余蓄力时间；返回的 t 为从当前到命中的总提前量。
   */
  aimSwordWave(origin: { x: number; z: number }, ball: BallTarget, releaseDelay: number, speed: number): { x: number; z: number; t: number } {
    const delay = Math.max(0, releaseDelay);
    speed *= this.projectileScale;
    let best: { x: number; z: number; t: number } | null = null;
    for (let tf = 0.04; tf <= 6.0; tf += 0.02) {
      const p = this.predict(ball, delay + tf);
      if (Math.hypot(p.x - origin.x, p.z - origin.z) <= speed * tf) {
        best = { x: p.x, z: p.z, t: delay + tf };
        break;
      }
    }
    if (!best) {
      const tf = Math.max(0.1, Math.hypot(ball.x - origin.x, ball.z - origin.z) / speed);
      const p = this.predict(ball, delay + tf);
      best = { x: p.x, z: p.z, t: delay + tf };
    }
    return best;
  }

  /** 预瞄：根据当前目标速度与墙面反射，预测攻击命中时的目标位置。 */
  aimFor(kind: AttackKind, origin: { x: number; z: number }, ball: BallTarget): { x: number; z: number; t: number } {
    const spec = ATTACK_SPECS[kind];
    if (kind === 'swordWave') {
      // 蓄力若干秒后再飞出：预瞄点按「剩余蓄力 + 弹道飞行」后的目标位移计算。
      return this.aimSwordWave(origin, ball, spec.windup, spec.projectileSpeed ?? 30);
    }
    if (kind === 'bombThrow') {
      const d = Math.hypot(ball.x - origin.x, ball.z - origin.z);
      const flight = projectileTime(kind, d, this.projectileScale);
      const lead = spec.windup + flight;
      const p = this.predict(ball, lead);
      return { x: p.x, z: p.z, t: lead };
    }
    const lead = spec.windup + (kind === 'dashImpact' ? 0.18 : 0.08);
    const p = this.predict(ball, lead);
    return { x: p.x, z: p.z, t: lead };
  }

  /** 冲刺自带撞击。只在身体实际接触活目标时扣血，由执行器据此立即裂解。 */
  resolveDashContact(targetId: number, at: { x: number; y: number; z: number }, stepHeight: number): CombatHit | null {
    const b = this.targets.find(b => b.id === targetId && b.alive);
    const spec = ATTACK_SPECS.dashImpact;
    if (!b || Math.abs(at.y - b.y) > stepHeight + 1e-6
      || Math.hypot(at.x - b.x, at.z - b.z) > spec.areaRadius + b.radius) return null;
    return this.damageTarget(b, 'dashImpact', spec.damage);
  }

  private damageTarget(b: BallTarget, by: AttackKind, damage: number): CombatHit {
    const dmg = Math.round(damage);
    b.hp = Math.max(0, b.hp - dmg);
    b.hitFlash = 1;
    // 巡游玩家由场景驱动。实验场只循环血条，不能让球靶的死亡流程移除目标或清空速度。
    const refill = b.external && this.autoRespawn;
    const killed = b.hp <= 0 && !refill;
    if (refill && b.hp <= 0 && b.respawnT <= 0) b.respawnT = this.respawnDelay;
    const hit: CombatHit = {
      kind: by, targetId: b.id, x: b.x, z: b.z, damage: dmg, hp: b.hp, maxHp: b.maxHp, killed,
    };
    this.events.push({ type: 'hit', hit });
    if (killed) {
      b.alive = false;
      b.respawnT = this.autoRespawn ? this.respawnDelay : Infinity;
      this.events.push({ type: 'kill', targetId: b.id, x: b.x, z: b.z, by });
    }
    return hit;
  }

  /** 范围伤害；中心由调用方根据预瞄/投射物落点提供。 */
  resolveArea(by: AttackKind | 'swordWave' | 'bombThrow', x: number, z: number, radius: number, damage: number, target?: ShotTarget, hitY?: number): CombatHit[] {
    const hits: CombatHit[] = [];
    for (const b of this.targets) {
      if (!b.alive) continue;
      if (target && (b.id !== target.id ||
        Math.hypot(b.x - target.origin.x, b.z - target.origin.z) > this.rangeOf(by) + 1e-6)) continue;
      if (Math.hypot(b.x - x, b.z - z) > radius + b.radius) continue;
      if (target && hitY !== undefined && (b.y > hitY + radius || b.y + (b.height ?? 1.8) < hitY - radius)) continue;
      hits.push(this.damageTarget(b, by, damage));
    }
    return hits;
  }

  spawnSwordWave(origin: Position, aim: { x: number; z: number }, target?: ShotTarget): CombatProjectile {
    const spec = ATTACK_SPECS.swordWave;
    const duration = projectileTime('swordWave', Math.hypot(aim.x - origin.x, aim.z - origin.z), this.projectileScale);
    const victim=target && this.targets.find(t=>t.id===target.id);
    const ground = target ? this.groundAt?.(aim.x, aim.z, victim?.y) ?? 0 : 0;
    const aimY=victim?.height ? Math.max(ground,victim.y)+victim.height*.52 : ground+.95;
    const p: CombatProjectile = {
      id: this.nextProjId++, kind: 'swordWave', x: origin.x, y: origin.y, z: origin.z,
      sx: origin.x, sy: origin.y, sz: origin.z, tx: aim.x, ty: aimY, tz: aim.z, target,
      t: 0, duration, radius: 0.26 * this.projectileScale, areaRadius: spec.areaRadius * this.projectileScale, damage: spec.damage,
      alive: true, arcHeight: 0, spin: 0, trail: [],
    };
    this.projectiles.push(p);
    this.events.push({ type: 'projectile', projectile: p });
    return p;
  }

  spawnBomb(origin: Position, landing: { x: number; z: number }, target?: ShotTarget): CombatProjectile {
    const spec = ATTACK_SPECS.bombThrow;
    const dist = Math.hypot(landing.x - origin.x, landing.z - origin.z);
    const duration = projectileTime('bombThrow', dist, this.projectileScale);
    const victim=target && this.targets.find(t=>t.id===target.id);
    const ground = target&&this.groundAt ? (x:number,z:number)=>this.groundAt!(x,z,victim?.y) : undefined;
    const ty = (ground?.(landing.x, landing.z) ?? 0) + 0.16 * this.projectileScale;
    const p: CombatProjectile = {
      id: this.nextProjId++, kind: 'bomb', x: origin.x, y: origin.y, z: origin.z,
      sx: origin.x, sy: origin.y, sz: origin.z, tx: landing.x, ty, tz: landing.z, target,
      t: 0, duration, radius: 0.15 * this.projectileScale, areaRadius: (spec.bombRadius ?? spec.areaRadius) * this.projectileScale, damage: spec.damage,
      alive: true, arcHeight: Math.min(MAX_BOMB_ARC, bombArc(origin, { ...landing, y: ty }, ground, .16 * this.projectileScale)), spin: 0, trail: [],
    };
    this.projectiles.push(p);
    this.events.push({ type: 'projectile', projectile: p });
    return p;
  }

  update(dt: number): void {
    const step = Math.max(0, dt);
    this.time += step;
    const b = this.bounds;
    for (const t of this.targets) {
      t.hitFlash = Math.max(0, t.hitFlash - step * 4.5);
      if (!t.alive) {
        // 外部角色的死亡、复活及当前是否可被选中，完全由宿主管理。
        if (t.external && !this.autoRespawn) continue;
        if (Number.isFinite(t.respawnT)) {
          t.respawnT -= step;
          if (t.respawnT <= 0) this.respawnBall(t);
        }
        continue;
      }
      if (t.external && this.autoRespawn && t.hp <= 0) {
        t.respawnT = Math.max(0, t.respawnT - step);
        if (!t.respawnT) t.hp = t.maxHp;
      }
      if (t.frozen) {
        if (!t.external) t.y = this.groundY;
        t.spawnT += step;
        continue;
      }
      t.wanderT -= step;
      if (t.wanderT <= 0) {
        const v = this.randomVelocity();
        t.vx = v.vx; t.vz = v.vz; t.wanderT = v.wanderT;
      }
      if (this.rng() < step * 0.35) {
        const a = this.rand(0, TAU), kick = this.rand(0.18, 0.45);
        t.vx = clamp(t.vx + Math.cos(a) * kick, -1.25, 1.25);
        t.vz = clamp(t.vz + Math.sin(a) * kick * 0.85, -1.15, 1.15);
      }
      t.x += t.vx * step;
      t.z += t.vz * step;
      const minX = b.minX + t.radius, maxX = b.maxX - t.radius;
      const minZ = b.minZ + t.radius, maxZ = b.maxZ - t.radius;
      if (t.x < minX) { t.x = minX + (minX - t.x); t.vx = Math.abs(t.vx); }
      else if (t.x > maxX) { t.x = maxX - (t.x - maxX); t.vx = -Math.abs(t.vx); }
      if (t.z < minZ) { t.z = minZ + (minZ - t.z); t.vz = Math.abs(t.vz); }
      else if (t.z > maxZ) { t.z = maxZ - (t.z - maxZ); t.vz = -Math.abs(t.vz); }
      t.y = this.groundY;
      t.spawnT += step;
    }

    for (const p of this.projectiles) {
      if (!p.alive) continue;
      p.t += step;
      const u = clamp(p.t / p.duration, 0, 1);
      if (p.kind === 'bomb') {
        p.x = p.sx + (p.tx - p.sx) * u;
        p.z = p.sz + (p.tz - p.sz) * u;
        const baseY = p.sy + (p.ty - p.sy) * u;
        p.y = baseY + p.arcHeight * 4 * u * (1 - u);
        p.spin += step * 9;
        p.trail.push({ x: p.x, y: p.y, z: p.z, t: p.t });
        if (p.trail.length > 14) p.trail.shift();
        if (u >= 1 || (p.target && this.groundAt && p.y <= this.groundAt(p.x, p.z,p.y))) {
          p.alive = false;
          this.resolveArea('bombThrow', p.x, p.z, p.areaRadius, p.damage, p.target, p.y);
          this.events.push({ type: 'explode', kind: 'bombThrow', x: p.x, z: p.z, y:p.y, radius: p.areaRadius });
        }
        continue;
      }
      const prevX = p.x, prevZ = p.z;
      p.x = p.sx + (p.tx - p.sx) * u;
      p.z = p.sz + (p.tz - p.sz) * u;
      p.y = p.sy + (p.ty - p.sy) * u;
      if (p.target && this.groundAt && p.y <= this.groundAt(p.x, p.z,p.y)) {
        p.alive = false;
        this.events.push({ type: 'explode', kind: 'swordWave', x: p.x, z: p.z, y:p.y, radius: p.radius });
        continue;
      }
      p.trail.push({ x: prevX, y: p.y, z: prevZ, t: p.t });
      if (p.trail.length > 12) p.trail.shift();
      let hitBall: BallTarget | null = null;
      for (const t of this.targets) {
        if (!t.alive || (p.target && (p.target.id !== t.id || t.y > p.y + p.radius || t.y + (t.height ?? 1.8) < p.y - p.radius))) continue;
        if (Math.hypot(t.x - p.x, t.z - p.z) <= t.radius + p.radius) { hitBall = t; break; }
      }
      if (hitBall || u >= 1) {
        p.alive = false;
        const cx = hitBall ? hitBall.x : p.tx, cz = hitBall ? hitBall.z : p.tz;
        this.resolveArea('swordWave', cx, cz, p.areaRadius, p.damage, p.target, p.y);
        this.events.push({ type: 'explode', kind: 'swordWave', x: cx, z: cz, y:p.y, radius: p.areaRadius });
      }
    }
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      if (!this.projectiles[i]!.alive) this.projectiles.splice(i, 1);
    }
  }
}
