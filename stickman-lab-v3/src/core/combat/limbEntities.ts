import type { Collider, RigidBody } from '@dimforge/rapier3d';
import type { World } from '../world';
import { META, type PartMeta } from '../partsMeta';

export interface Vec3Like { x: number; y: number; z: number }
export interface QuatLike { x: number; y: number; z: number; w: number }
export interface EntityPose { position: Vec3Like; quaternion: QuatLike }

export interface HitResult {
  key: string;
  applied: number;
  hp: number;
  killed: boolean;
}

/**
 * 一个海猫肢体部位（对应一张护甲组件 + 其下全部物理刚体/碰撞体）。
 * 平时读取活体物理姿态；可 detach() 脱离物理进入独立飞行姿态（裂解时用），
 * 也可以直接承受冲量/伤害（战斗命中入口）。
 */
export class LimbEntity {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly part: PartMeta;
  readonly bone: string;
  readonly bodyKeys: string[];
  readonly bodyIndices: number[];
  readonly bodies: RigidBody[];
  readonly colliders: Collider[];
  readonly primaryBodyIndex: number;
  readonly primaryBodyKey: string;

  hp: number;
  maxHp: number;
  alive = true;
  /** true = 已脱离骨架/物理，使用 flightPose 独立飞行 */
  detached = false;
  private flightPos: Vec3Like | null = null;
  private flightQuat: QuatLike | null = null;

  constructor(
    private readonly world: World,
    part: PartMeta,
    init: {
      bodyIndices: number[];
      bodyKeys: string[];
      bodies: RigidBody[];
      colliders: Collider[];
      primaryBodyIndex: number;
      primaryBodyKey: string;
      maxHp: number;
    },
  ) {
    this.id = `haicat:${part.key}`;
    this.key = part.key;
    this.label = part.label;
    this.part = part;
    this.bone = part.bone;
    this.bodyKeys = init.bodyKeys;
    this.bodyIndices = init.bodyIndices;
    this.bodies = init.bodies;
    this.colliders = init.colliders;
    this.primaryBodyIndex = init.primaryBodyIndex;
    this.primaryBodyKey = init.primaryBodyKey;
    this.maxHp = init.maxHp;
    this.hp = init.maxHp;
  }

  get primaryBody(): RigidBody {
    return this.bodies[0] ?? this.world.body.bodies[this.primaryBodyIndex]!;
  }

  /** 主刚体索引对应到 world.sk.bodies 的几何/贴图元数据（给渲染层算板块位姿用） */
  get primaryBodyDefIndex(): number {
    return this.primaryBodyIndex;
  }

  get mass(): number {
    let m = 0;
    for (const rb of this.bodies) m += rb.mass();
    return m;
  }

  /** 当前物理姿态（主刚体） */
  getPose(): EntityPose {
    const rb = this.primaryBody;
    const t = rb.translation();
    const q = rb.rotation();
    return { position: { x: t.x, y: t.y, z: t.z }, quaternion: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }

  /** 实体当前展示姿态：脱离物理时用飞行姿态，否则用活体物理姿态 */
  getWorldPose(): EntityPose {
    if (this.detached && this.flightPos && this.flightQuat) {
      return {
        position: { x: this.flightPos.x, y: this.flightPos.y, z: this.flightPos.z },
        quaternion: { x: this.flightQuat.x, y: this.flightQuat.y, z: this.flightQuat.z, w: this.flightQuat.w },
      };
    }
    return this.getPose();
  }

  /** 脱离物理：记录当前姿态作为独立飞行起点（后续可直接 setFlightPose 驱动） */
  detach(): EntityPose {
    const pose = this.getPose();
    this.detached = true;
    this.flightPos = { ...pose.position };
    this.flightQuat = { ...pose.quaternion };
    return pose;
  }

  setFlightPose(position: Vec3Like, quaternion: QuatLike): void {
    this.detached = true;
    this.flightPos = { x: position.x, y: position.y, z: position.z };
    this.flightQuat = { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w };
  }

  getFlightPose(): EntityPose | null {
    if (!this.detached || !this.flightPos || !this.flightQuat) return null;
    return {
      position: { x: this.flightPos.x, y: this.flightPos.y, z: this.flightPos.z },
      quaternion: { x: this.flightQuat.x, y: this.flightQuat.y, z: this.flightQuat.z, w: this.flightQuat.w },
    };
  }

  /** 重新接回物理：丢弃飞行姿态 */
  reattach(): void {
    this.detached = false;
    this.flightPos = null;
    this.flightQuat = null;
  }

  /** 对整个部位按质量权重施加冲量 */
  applyImpulse(impulse: Vec3Like, wakeUp = true): void {
    if (this.bodies.length === 0) return;
    let total = 0;
    const masses: number[] = [];
    for (const rb of this.bodies) { const m = rb.mass(); masses.push(m); total += m; }
    if (!(total > 0)) return;
    for (let i = 0; i < this.bodies.length; i++) {
      const k = masses[i]! / total;
      this.bodies[i]!.applyImpulse({ x: impulse.x * k, y: impulse.y * k, z: impulse.z * k }, wakeUp);
    }
  }

  /** 受击入口：扣血 + 可选冲量，返回命中结果。 */
  hit(damage: number, impulse?: Vec3Like, wakeUp = true): HitResult {
    const dmg = Math.max(0, Number.isFinite(damage) ? damage : 0);
    const applied = Math.min(this.hp, dmg);
    this.hp = Math.max(0, this.hp - dmg);
    const killed = this.hp <= 0 && this.alive;
    if (this.hp <= 0) this.alive = false;
    if (impulse) this.applyImpulse(impulse, wakeUp);
    return { key: this.key, applied, hp: this.hp, killed };
  }

  reset(): void {
    this.hp = this.maxHp;
    this.alive = true;
    this.reattach();
  }
}

/** 海猫全部护甲肢体实体集合：每个 META.parts 组件一个实体。 */
export class LimbEntitySystem {
  readonly entities: LimbEntity[] = [];
  readonly byKey = new Map<string, LimbEntity>();
  private readonly byCollider = new Map<number, LimbEntity>();

  constructor(private readonly world: World) {
    const body = world.body;
    const sk = world.sk;
    for (const part of META.parts) {
      const matches: number[] = [];
      for (let i = 0; i < sk.bodies.length; i++) {
        if (sk.bodies[i]!.part.key === part.key) matches.push(i);
      }
      if (matches.length === 0) {
        const fallback = body.indexByKey.get(part.key);
        if (fallback !== undefined) matches.push(fallback);
      }
      let primary = matches.find((i) => sk.bodies[i]!.key === part.key);
      if (primary === undefined) primary = matches[0];
      if (primary === undefined) continue;
      const bodyKeys: string[] = [];
      const bodies: RigidBody[] = [];
      const colliders: Collider[] = [];
      for (const bi of matches) {
        const def = sk.bodies[bi]!;
        const rb = body.bodies[bi];
        if (!rb) continue;
        bodyKeys.push(def.key);
        bodies.push(rb);
        for (const c of body.collidersByBody[bi] ?? []) colliders.push(c);
      }
      if (bodies.length === 0) continue;
      const primaryBodyIndex = primary;
      const primaryBodyKey = sk.bodies[primaryBodyIndex]?.key ?? part.key;
      // 主刚体放到 bodies[0]，便于 getPose/applyImpulse 直接使用
      const pIdxInList = matches.indexOf(primaryBodyIndex);
      if (pIdxInList > 0) {
        bodyKeys.unshift(...bodyKeys.splice(pIdxInList, 1));
        bodies.unshift(...bodies.splice(pIdxInList, 1));
      }
      const ent = new LimbEntity(world, part, {
        bodyIndices: matches,
        bodyKeys,
        bodies,
        colliders,
        primaryBodyIndex,
        primaryBodyKey,
        maxHp: 100,
      });
      this.entities.push(ent);
      this.byKey.set(part.key, ent);
    }
    for (const ent of this.entities) {
      for (const col of ent.colliders) this.byCollider.set(col.handle, ent);
    }
  }

  get(key: string): LimbEntity | null {
    return this.byKey.get(key) ?? null;
  }

  findByCollider(handle: number): LimbEntity | null {
    return this.byCollider.get(handle) ?? null;
  }

  reset(): void {
    for (const e of this.entities) e.reset();
  }

  /** 给全部肢体施加同向冲量（按质量分布）。 */
  applyImpulseToAll(impulse: Vec3Like, wakeUp = true): void {
    for (const e of this.entities) e.applyImpulse(impulse, wakeUp);
  }

  debugState(): Array<Record<string, unknown>> {
    return this.entities.map((e) => {
      const p = e.getWorldPose();
      return {
        id: e.id,
        key: e.key,
        label: e.label,
        hp: e.hp,
        maxHp: e.maxHp,
        alive: e.alive,
        detached: e.detached,
        primaryBodyKey: e.primaryBodyKey,
        bodyKeys: e.bodyKeys,
        colliders: e.colliders.length,
        pos: [+p.position.x.toFixed(3), +p.position.y.toFixed(3), +p.position.z.toFixed(3)],
      };
    });
  }
}
