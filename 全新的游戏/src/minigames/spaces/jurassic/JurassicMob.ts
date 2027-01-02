// ============================================================
// JurassicMob.ts —— 侏罗纪子空间的方块恐龙 / 方块老头 / 其他穿越者
// ============================================================
import * as THREE from 'three';
import type { ArenaActorContext, ArenaHit, ArenaTarget } from '../ArenaSpaceBase';

export type JurassicKind = 'raptor' | 'rex' | 'trike' | 'oldman' | 'traveler';

export interface JurassicMobOptions {
  kind: JurassicKind;
  name: string;
  x: number;
  z: number;
  hp: number;
  damage: number;
  speed: number;
  attackRange: number;
  scale?: number;
  ranged?: boolean;
  boss?: boolean;
  startAwake?: boolean;
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

function mat(color: number, emissive = 0, rough = 0.8): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0.08, emissive, emissiveIntensity: emissive ? 0.7 : 0 });
}

function box(parent: THREE.Object3D, m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** 方块生物：朝向 +Z，模型底部在 y=0。 */
export class JurassicMob implements ArenaTarget {
  readonly name: string;
  readonly kind: JurassicKind;
  readonly boss: boolean;
  active = true;
  awake: boolean;
  friendly = false;
  x: number;
  z: number;
  hp: number;
  readonly maxHp: number;
  readonly root = new THREE.Group();
  private readonly parts: THREE.Object3D[] = [];
  private legL: THREE.Object3D | null = null;
  private legR: THREE.Object3D | null = null;
  private readonly materials: THREE.Material[] = [];
  private readonly attackCd = { t: 0.6 };
  private age = Math.random() * 4;
  private flash = 0;
  private deadT = 0;
  private readonly height: number;
  private readonly radius: number;
  private readonly damage: number;
  private readonly speed: number;
  private readonly attackRange: number;
  private readonly ranged: boolean;
  onDefeated?: (mob: JurassicMob) => void;

  constructor(scene: THREE.Scene, private readonly o: JurassicMobOptions) {
    this.kind = o.kind;
    this.name = o.name;
    this.boss = !!o.boss;
    this.x = o.x; this.z = o.z;
    this.hp = o.hp; this.maxHp = o.hp;
    this.damage = o.damage;
    this.speed = o.speed;
    this.attackRange = o.attackRange;
    this.ranged = !!o.ranged;
    this.awake = !!o.startAwake;
    this.root.name = o.name;
    this.root.position.set(o.x, 0, o.z);
    const s = o.scale ?? 1;
    this.root.scale.setScalar(s);
    this.height = (o.kind === 'rex' ? 3.0 : o.kind === 'oldman' || o.kind === 'traveler' ? 2.1 : 1.9) * s;
    this.radius = (o.kind === 'rex' ? 1.35 : 0.85) * s;
    this.build();
    scene.add(this.root);
  }

  private build(): void {
    const g = this.root;
    const k = this.o.kind;
    if (k === 'oldman' || k === 'traveler') {
      const skin = this.track(mat(k === 'oldman' ? 0xd9a77c : 0xc9976f));
      const shirt = this.track(mat(k === 'oldman' ? 0x6b8f5e : 0x374b63));
      const pants = this.track(mat(k === 'oldman' ? 0x4f5d70 : 0x252f3d));
      const hair = this.track(mat(k === 'oldman' ? 0xe8e8e8 : 0x1f1a17));
      box(g, pants, 0.72, 0.7, 0.42, 0, 0.35, 0);
      box(g, shirt, 0.78, 0.72, 0.45, 0, 1.04, 0);
      box(g, skin, 0.58, 0.56, 0.56, 0, 1.72, 0);
      box(g, hair, 0.62, 0.16, 0.6, 0, 2.02, 0);
      if (k === 'oldman') {
        box(g, hair, 0.5, 0.36, 0.16, 0, 1.58, 0.35); // 白胡子
        box(g, this.track(mat(0x8a5a2b)), 0.16, 1.85, 0.16, -0.52, 0.95, 0.15); // 木杖
      }
      for (const sx of [-1, 1]) {
        const leg = new THREE.Group(); leg.position.set(sx * 0.2, 0.7, 0); g.add(leg);
        box(leg, pants, 0.28, 0.72, 0.34, 0, -0.36, 0);
        box(leg, this.track(mat(0x2a211a)), 0.3, 0.16, 0.42, 0, -0.68, 0.05);
        if (sx < 0) this.legL = leg; else this.legR = leg;
        const arm = new THREE.Group(); arm.position.set(sx * 0.52, 1.32, 0); g.add(arm);
        box(arm, shirt, 0.24, 0.62, 0.28, 0, -0.28, 0);
        box(arm, skin, 0.22, 0.22, 0.26, 0, -0.66, 0.04);
      }
      // 眼睛
      const eye = this.track(mat(k === 'traveler' ? 0x64e0ff : 0x222222, k === 'traveler' ? 0x2a9cc0 : 0));
      box(g, eye, 0.1, 0.08, 0.05, -0.15, 1.76, 0.29);
      box(g, eye, 0.1, 0.08, 0.05, 0.15, 1.76, 0.29);
      return;
    }
    const bodyColor = k === 'rex' ? 0x305a37 : k === 'raptor' ? 0x5b7d3b : 0x7a6746;
    const belly = k === 'trike' ? 0x8a7c5b : 0xb9c28c;
    const bodyM = this.track(mat(bodyColor));
    const bellyM = this.track(mat(belly));
    const darkM = this.track(mat(0x1d2418));
    const toothM = this.track(mat(0xf2ecd8));
    const eyeM = this.track(mat(0xffb03a, 0xc26a00));
    if (k === 'rex') {
      box(g, bodyM, 1.65, 1.3, 2.5, 0, 1.75, -0.1);
      box(g, bellyM, 1.15, 0.8, 1.8, 0, 1.35, 0.02);
      box(g, bodyM, 1.25, 1.15, 1.45, 0, 2.28, 1.55);
      box(g, bodyM, 1.0, 0.45, 1.1, 0, 1.82, 2.35);
      box(g, toothM, 0.8, 0.12, 0.5, 0, 1.95, 2.72);
      box(g, darkM, 0.55, 0.14, 0.7, 0, 2.38, 2.68);
      box(g, eyeM, 0.13, 0.13, 0.08, -0.48, 2.48, 2.13);
      box(g, eyeM, 0.13, 0.13, 0.08, 0.48, 2.48, 2.13);
      box(g, bodyM, 0.72, 0.72, 2.0, 0, 1.72, -2.0);
      box(g, bodyM, 0.5, 0.5, 1.2, 0, 1.55, -3.2);
      for (const sx of [-1, 1]) {
        const leg = new THREE.Group(); leg.position.set(sx * 0.62, 1.3, 0); g.add(leg);
        box(leg, bodyM, 0.56, 1.25, 0.66, 0, -0.62, -0.1);
        box(leg, bodyM, 0.5, 0.55, 0.72, 0, -0.58, 0.28);
        box(leg, darkM, 0.6, 0.24, 0.86, 0, -1.18, 0.06);
        if (sx < 0) this.legL = leg; else this.legR = leg;
        const arm = new THREE.Group(); arm.position.set(sx * 0.82, 1.95, 1.15); g.add(arm);
        box(arm, bodyM, 0.28, 0.7, 0.28, 0, -0.32, 0.05);
        box(arm, darkM, 0.1, 0.18, 0.12, 0, -0.7, 0.1);
      }
    } else if (k === 'raptor') {
      box(g, bodyM, 0.8, 0.72, 1.5, 0, 1.0, 0);
      box(g, bellyM, 0.55, 0.4, 1.0, 0, 0.75, 0);
      box(g, bodyM, 0.58, 0.55, 0.78, 0, 1.35, 1.0);
      box(g, bodyM, 0.42, 0.25, 0.55, 0, 1.16, 1.48);
      box(g, toothM, 0.34, 0.08, 0.3, 0, 1.22, 1.73);
      box(g, eyeM, 0.08, 0.08, 0.06, -0.27, 1.48, 1.32);
      box(g, eyeM, 0.08, 0.08, 0.06, 0.27, 1.48, 1.32);
      box(g, bodyM, 0.34, 0.34, 1.7, 0, 1.05, -1.35);
      box(g, bodyM, 0.22, 0.22, 1.1, 0, 1.0, -2.35);
      for (const sx of [-1, 1]) {
        const leg = new THREE.Group(); leg.position.set(sx * 0.3, 0.85, 0); g.add(leg);
        box(leg, bodyM, 0.25, 0.78, 0.3, 0, -0.4, 0);
        box(leg, darkM, 0.28, 0.16, 0.48, 0, -0.78, 0.08);
        if (sx < 0) this.legL = leg; else this.legR = leg;
      }
    } else {
      // trike
      box(g, bodyM, 1.45, 1.15, 2.2, 0, 1.35, -0.2);
      box(g, bellyM, 1.05, 0.65, 1.6, 0, 1.0, -0.15);
      box(g, bodyM, 0.95, 0.9, 1.05, 0, 1.25, 1.55);
      box(g, this.track(mat(0x403528)), 1.7, 0.28, 0.32, 0, 1.86, 1.35);
      box(g, toothM, 0.14, 0.14, 0.5, -0.55, 1.92, 1.95);
      box(g, toothM, 0.14, 0.14, 0.5, 0.55, 1.92, 1.95);
      box(g, toothM, 0.16, 0.16, 0.38, 0, 1.66, 2.12);
      box(g, eyeM, 0.1, 0.1, 0.08, -0.36, 1.46, 1.98);
      box(g, eyeM, 0.1, 0.1, 0.08, 0.36, 1.46, 1.98);
      box(g, bodyM, 0.4, 0.4, 1.0, 0, 1.15, -1.75);
      for (const sx of [-1, 1]) {
        const leg = new THREE.Group(); leg.position.set(sx * 0.55, 0.9, sx > 0 ? 0.5 : -0.5); g.add(leg);
        box(leg, bodyM, 0.42, 0.85, 0.48, 0, -0.42, 0);
        box(leg, darkM, 0.46, 0.22, 0.56, 0, -0.8, 0);
      }
    }
  }

  private track<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  canKnock(): boolean { return false; }

  standDown(): void {
    this.friendly = true;
    this.awake = false;
  }

  hitTest(raycaster: THREE.Raycaster, maxDist: number): ArenaHit | null {
    if (!this.active || this.friendly) return null;
    const center = new THREE.Vector3(this.x, this.height * 0.5, this.z);
    const sphere = new THREE.Sphere(center, Math.max(0.6, this.radius));
    const p = raycaster.ray.intersectSphere(sphere, new THREE.Vector3());
    if (!p) return null;
    const d = raycaster.ray.origin.distanceTo(p);
    return d <= maxDist ? { distance: d, point: p } : null;
  }

  onHit(amount: number, _knock: boolean, _point: THREE.Vector3, dir: THREE.Vector3): void {
    if (!this.active || this.friendly) return;
    this.wake();
    this.hp -= amount;
    this.flash = 1;
    const len = Math.hypot(dir.x, dir.z) || 1;
    const nx = this.x + (dir.x / len) * 0.2, nz = this.z + (dir.z / len) * 0.2;
    this.x = clamp(nx, -16, 16); this.z = clamp(nz, -12, 12);
    if (this.hp <= 0) {
      this.active = false;
      this.deadT = 0;
      this.onDefeated?.(this);
    }
  }

  wake(): void { this.awake = true; }

  update(dt: number, ctx: ArenaActorContext): void {
    this.age += dt;
    this.flash = Math.max(0, this.flash - dt * 6);
    if (!this.active) {
      this.deadT += dt;
      // 倒地/消失动画：逐渐压扁并下沉
      this.root.rotation.z = -Math.PI * 0.42;
      this.root.position.y = -Math.min(0.55, this.deadT * 0.8);
      this.root.visible = this.deadT < 2.8;
      return;
    }
    const px = ctx.playerPos.x, pz = ctx.playerPos.z;
    const dx = px - this.x, dz = pz - this.z;
    const dist = Math.hypot(dx, dz) || 1;
    if (this.friendly) {
      this.root.rotation.y = Math.atan2(dx, dz);
      this.root.position.set(this.x, 0, this.z);
      return;
    }
    if (this.awake) {
      this.attackCd.t = Math.max(0, this.attackCd.t - dt);
      const range = this.ranged ? Math.max(this.attackRange, 7) : this.attackRange;
      if (dist > range) {
        const step = this.speed * dt;
        const nx = this.x + (dx / dist) * step, nz = this.z + (dz / dist) * step;
        if (!ctx.isObstacle(nx, this.z, this.radius * 0.6)) this.x = nx;
        if (!ctx.isObstacle(this.x, nz, this.radius * 0.6)) this.z = nz;
      }
      this.root.rotation.y = Math.atan2(dx, dz);
      if (this.attackCd.t <= 0 && dist <= range + 0.6) {
        this.attackCd.t = this.boss ? 1.45 : this.ranged ? 1.8 : 1.15;
        ctx.damagePlayer(this.damage, this.x, this.z);
        this.flash = 0.5;
      }
    } else {
      // 严阵以待：原地轻微起伏，面向玩家
      this.root.rotation.y = Math.atan2(dx, dz);
    }
    const bob = Math.sin(this.age * 4.2) * 0.03;
    this.root.position.set(this.x, bob + 0.01, this.z);
    const walk = this.awake && dist > (this.ranged ? 7 : this.attackRange) ? Math.sin(this.age * 8.5) * 0.5 : 0;
    const l = this.legL;
    const r = this.legR;
    if (l) l.rotation.x = walk;
    if (r) r.rotation.x = -walk;
    const mesh = this.root.children[0] as THREE.Mesh | undefined;
    for (const m of this.materials) {
      const sm = m as THREE.MeshStandardMaterial;
      sm.emissive.setRGB(this.flash * 0.9, this.flash * 0.15, this.flash * 0.08);
    }
    void mesh;
  }

  dispose(): void {
    this.active = false;
    this.root.removeFromParent();
    this.root.traverse(o => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
    });
    const seen = new Set<THREE.Material>();
    for (const m of this.materials) if (!seen.has(m)) { seen.add(m); m.dispose(); }
  }
}
