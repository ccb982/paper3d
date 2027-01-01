// ============================================================
// VoxelEnemyActor.ts —— 方块世界里的旧敌人（旧 AI 配置 + 方块化外形）
// ============================================================
// 敌人逻辑不新写：直接读取 config/enemyRoster.ts 的旧名册与 aiconfig 的
// patrol→seePlayer→chase→inRange→attack(meleeSwing/rangedShot) 参数/节奏，
// 只是渲染换成 Minecraft 风格的方块人形，并在 VoxelWorld 表面移动。

import * as THREE from 'three';
import { ENEMY_ROSTER, type EnemySpec } from '../../../config/enemyRoster';
import type { ArenaActorContext, ArenaHit, ArenaTarget } from '../ArenaSpaceBase';
import type { VoxelWorld } from './VoxelWorld';
import { BLOCK } from './VoxelWorld';

export interface VoxelEnemyHost {
  spawnEnemyShot(x: number, y: number, z: number, tx: number, ty: number, tz: number, speed: number, damage: number): void;
  onEnemyKilled(e: VoxelEnemyActor): void;
}

interface OldAIParams {
  wanderSpeed: number;
  chaseSpeed: number;
  aggroRadius: number;
  attackRadius: number;
  attackRange: number;
  loseRadius: number;
  attackDuration: number;
  damage: number;
  ranged: { speed: number; lifetime: number; spread: number; damage: number } | null;
}

/** 从旧 AIConfig 数据里读出巡逻/索敌/追击/攻击节奏（不复制硬编码规则）。 */
function readLegacyAI(spec: EnemySpec): OldAIParams {
  const ai = spec.ai;
  const state = (n: string) => ai.states[n];
  const behavior = (n: string) => state('attack')?.behaviors.find((b) => b.name === n);
  const p = (n: string, k: string, d: number): number => {
    const v = state(n)?.behaviors.find((b) => b.name === (n === 'patrol' ? 'wander' : 'moveToTarget'))?.params?.[k];
    return typeof v === 'number' ? v : d;
  };
  const seeRadius = state('patrol')?.transitions.find((t) => t.cond === 'seePlayer')?.params?.radius;
  const loseRadius = state('chase')?.transitions.find((t) => t.cond === 'loseTarget')?.params?.radius;
  const attackRadius = state('chase')?.transitions.find((t) => t.cond === 'inRange')?.params?.radius;
  const melee = behavior('meleeSwing');
  const ranged = behavior('rangedShot');
  const sui = behavior('selfDestruct');
  const params = (ranged?.params ?? melee?.params ?? sui?.params ?? {}) as Record<string, number | string>;
  return {
    wanderSpeed: p('patrol', 'speed', 1.8),
    chaseSpeed: p('chase', 'speed', 2.5),
    aggroRadius: typeof seeRadius === 'number' ? seeRadius : 8,
    attackRadius: typeof attackRadius === 'number' ? attackRadius : 1.5,
    attackRange: typeof params.range === 'number' ? params.range : 1.8,
    loseRadius: typeof loseRadius === 'number' ? loseRadius : 12,
    attackDuration: typeof params.duration === 'number' ? params.duration : 0.6,
    damage: typeof params.damage === 'number' ? params.damage : 8,
    ranged: ranged ? {
      speed: typeof params.speed === 'number' ? params.speed : 26,
      lifetime: typeof params.lifetime === 'number' ? params.lifetime : 2.4,
      spread: typeof params.spread === 'number' ? params.spread : 0.05,
      damage: typeof params.damage === 'number' ? params.damage : 8,
    } : null,
  };
}

const TYPE_COLORS: Record<string, number> = {
  rock_bug: 0x5c8a3a,
  reunion: 0x6f7f95,
  laojie: 0xa53a34,
  sea_monster: 0x3c7c86,
  sarkaz_swordsman: 0x5b4a6b,
  shield_guard: 0x87919c,
  crossbow: 0xa78b55,
  amp_caster: 0x7b57a8,
  war_caster: 0x9b4468,
  bomber: 0xb5503c,
  rock_giant: 0x4f6f45,
};

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export class VoxelEnemyActor implements ArenaTarget {
  readonly name: string;
  readonly spec: EnemySpec;
  active = true;
  hp: number;
  readonly maxHp: number;
  x: number;
  z: number;
  y: number;
  private vx = 0;
  private vz = 0;
  private yaw = 0;
  private state: 'patrol' | 'chase' | 'attack' = 'patrol';
  private attackT = 0;
  private cooldown = 0.4;
  private stateT = 0;
  private patrolX: number;
  private patrolZ: number;
  private readonly ai: OldAIParams;
  private readonly root = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly legL: THREE.Mesh;
  private readonly legR: THREE.Mesh;
  private readonly armL: THREE.Mesh;
  private readonly armR: THREE.Mesh;
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly skin: THREE.MeshLambertMaterial;
  private readonly height: number;
  private readonly radius: number;
  private walkT = 0;
  private hitFlash = 0;
  private deadT = 0;
  private readonly hitTmp = new THREE.Vector3();
  private readonly center = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    private readonly world: VoxelWorld,
    private readonly host: VoxelEnemyHost,
    specId: string,
    x: number,
    z: number,
  ) {
    this.spec = ENEMY_ROSTER.find((s) => s.id === specId) ?? ENEMY_ROSTER[0]!;
    this.name = this.spec.name;
    this.hp = Math.max(18, Math.round(this.spec.hp * 0.55));
    this.maxHp = this.hp;
    this.ai = readLegacyAI(this.spec);
    this.x = x;
    this.z = z;
    this.y = world.surfaceY(x, z);
    this.patrolX = x;
    this.patrolZ = z;
    const s = clamp(this.spec.scale * 0.62, 1.05, 2.15);
    this.height = 2.0 * s;
    this.radius = 0.48 * s;
    this.mat = new THREE.MeshLambertMaterial({ color: TYPE_COLORS[this.spec.id] ?? 0x607080 });
    this.skin = new THREE.MeshLambertMaterial({ color: 0xd7b99c });

    const box = (w: number, h: number, d: number, mat: THREE.Material, px: number, py: number, pz: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w * s, h * s, d * s), mat);
      m.position.set(px * s, py * s, pz * s);
      this.root.add(m);
      return m;
    };
    this.body = box(0.72, 0.82, 0.4, this.mat, 0, 1.12, 0);
    this.head = box(0.52, 0.52, 0.52, this.skin, 0, 1.82, 0);
    const eye = box(0.44, 0.1, 0.04, new THREE.MeshBasicMaterial({ color: 0x1a1414 }), 0, 1.86, 0.27);
    void eye;
    this.armL = box(0.2, 0.74, 0.22, this.mat, -0.49, 1.1, 0);
    this.armR = box(0.2, 0.74, 0.22, this.mat, 0.49, 1.1, 0);
    this.legL = box(0.26, 0.7, 0.28, new THREE.MeshLambertMaterial({ color: 0x3e4858 }), -0.19, 0.36, 0);
    this.legR = box(0.26, 0.7, 0.28, new THREE.MeshLambertMaterial({ color: 0x3e4858 }), 0.19, 0.36, 0);
    const shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.25 * s, 1.0 * s),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.51; this.root.add(shadow);
    this.root.position.set(x, this.y, z);
    scene.add(this.root);
  }

  canKnock(): boolean { return true; }

  hitTest(raycaster: THREE.Raycaster, maxDist: number): ArenaHit | null {
    if (!this.active) return null;
    this.center.set(this.x, this.y + this.height * 0.55, this.z);
    const sphere = new THREE.Sphere(this.center, Math.max(0.62, this.radius + 0.34));
    const p = raycaster.ray.intersectSphere(sphere, this.hitTmp);
    if (!p) return null;
    const d = raycaster.ray.origin.distanceTo(p);
    if (d > maxDist) return null;
    return { distance: d, point: p.clone() };
  }

  onHit(amount: number, knock: boolean, _point: THREE.Vector3, dir: THREE.Vector3): void {
    if (!this.active) return;
    this.hp -= amount;
    this.hitFlash = 1;
    const len = Math.hypot(dir.x, dir.z) || 1;
    const k = knock ? 4.2 : 1.2;
    this.vx += (dir.x / len) * k;
    this.vz += (dir.z / len) * k;
    if (this.hp <= 0) this.die();
  }

  private die(): void {
    if (!this.active) return;
    this.active = false;
    this.state = 'patrol';
    this.host.onEnemyKilled(this);
  }

  private moveAxis(dx: number, dz: number, dt: number): void {
    const nx = this.x + dx * dt, nz = this.z + dz * dt;
    if (!this.world.collidesAABB(nx, this.y + 0.05, this.z, this.radius, this.height)) {
      this.x = nx;
    } else if (!this.world.collidesAABB(nx, this.y + 1.05, this.z, this.radius, this.height)) {
      this.x = nx;
    }
    if (!this.world.collidesAABB(this.x, this.y + 0.05, nz, this.radius, this.height)) {
      this.z = nz;
    } else if (!this.world.collidesAABB(this.x, this.y + 1.05, nz, this.radius, this.height)) {
      this.z = nz;
    }
    this.x = clamp(this.x, -17.2, 16.2);
    this.z = clamp(this.z, -17.2, 16.2);
    const sy = this.world.surfaceY(this.x, this.z);
    // 允许平滑上台阶；掉坑/被挖空则落回地表
    this.y += (sy - this.y) * (1 - Math.exp(-dt * 14));
  }

  update(dt: number, ctx: ArenaActorContext): void {
    if (!this.active) {
      this.deadT += dt;
      this.root.scale.setScalar(Math.max(0.01, 1 - this.deadT * 4));
      this.root.visible = this.deadT < 0.28;
      return;
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.hitFlash = Math.max(0, this.hitFlash - dt * 6);
    const px = ctx.playerPos.x, pz = ctx.playerPos.z;
    const dx = px - this.x, dz = pz - this.z;
    const dist = Math.hypot(dx, dz) || 1;
    const toPlayerYaw = Math.atan2(dx, dz);

    // 旧状态机节拍：patrol →(seePlayer)→ chase →(inRange)→ attack →(attackFinished)→ …
    if (this.state === 'patrol') {
      if (dist <= this.ai.aggroRadius) {
        this.state = 'chase'; this.stateT = 0;
      } else if (this.stateT > 2.5) {
        this.stateT = 0;
        this.patrolX = clamp(this.x + (Math.random() - 0.5) * 8, -15, 14);
        this.patrolZ = clamp(this.z + (Math.random() - 0.5) * 8, -15, 14);
      }
      const ddx = this.patrolX - this.x, ddz = this.patrolZ - this.z;
      const dd = Math.hypot(ddx, ddz);
      if (dd > 0.4) {
        this.moveAxis((ddx / dd) * this.ai.wanderSpeed, (ddz / dd) * this.ai.wanderSpeed, dt);
        this.yaw = Math.atan2(ddx, ddz);
      }
      this.stateT += dt;
    } else if (this.state === 'chase') {
      if (dist > this.ai.loseRadius) {
        this.state = 'patrol'; this.stateT = 0;
      } else {
        const stopAt = this.ai.ranged ? Math.max(this.ai.attackRadius, 4.2) : this.ai.attackRadius;
        if (dist <= stopAt && this.cooldown <= 0) {
          this.state = 'attack'; this.attackT = 0;
        } else {
          const dir = dist > stopAt ? 1 : (this.ai.ranged && dist < stopAt - 1.6 ? -1 : 0);
          if (dir !== 0) {
            // 旧逻辑：追击（远程过近后撤）
            this.moveAxis((dx / dist) * this.ai.chaseSpeed * dir, (dz / dist) * this.ai.chaseSpeed * dir, dt);
          } else if (this.ai.ranged) {
            // 远程在射程内横向走位
            this.moveAxis((-dz / dist) * 0.8, (dx / dist) * 0.8, dt);
          }
          this.yaw = toPlayerYaw;
        }
      }
    } else {
      // attack：按旧 AI 的挥击/射击时长站定蓄力，结束结算一次
      this.attackT += dt;
      this.yaw = toPlayerYaw;
      if (this.attackT >= this.ai.attackDuration) {
        if (this.ai.ranged) {
          const tx = px, ty = ctx.playerPos.y + 1.15, tz = pz;
          const spread = this.ai.ranged.spread;
          this.host.spawnEnemyShot(
            this.x, this.y + this.height * 0.68, this.z,
            tx + (Math.random() - 0.5) * spread * 4, ty + (Math.random() - 0.5) * spread * 2, tz + (Math.random() - 0.5) * spread * 4,
            this.ai.ranged.speed, this.ai.ranged.damage,
          );
        } else if (dist <= this.ai.attackRange + 0.35) {
          ctx.damagePlayer(Math.max(2, Math.round(this.ai.damage + this.spec.attackPower * 0.25)), this.x, this.z);
        }
        this.cooldown = this.ai.attackDuration + (this.ai.ranged ? 0.7 : 0.35);
        this.state = 'chase';
        this.attackT = 0;
      }
    }

    // 命中/击退速度衰减
    if (Math.hypot(this.vx, this.vz) > 0.02) {
      this.moveAxis(this.vx, this.vz, dt);
      const decay = Math.exp(-dt * 7);
      this.vx *= decay; this.vz *= decay;
    }
    const moving = this.state === 'chase' && dist > 0.8;
    this.walkT += dt * (moving ? 8 : 2);
    const sw = moving ? Math.sin(this.walkT) * 0.55 : 0;
    this.legL.rotation.x = sw; this.legR.rotation.x = -sw;
    this.armL.rotation.x = this.state === 'attack' && !this.ai.ranged ? -1.4 * Math.sin(Math.min(1, this.attackT / 0.18) * Math.PI) : -sw * 0.7;
    this.armR.rotation.x = this.state === 'attack' && this.ai.ranged ? -1.3 : sw * 0.7;
    this.root.position.set(this.x, this.y, this.z);
    this.root.rotation.y = this.yaw;
    this.root.scale.setScalar(1);
    this.root.visible = true;
    const flash = this.hitFlash > 0 ? 0.55 * this.hitFlash : 0;
    this.mat.color.setHex(TYPE_COLORS[this.spec.id] ?? 0x607080);
    if (flash > 0) this.mat.color.lerp(new THREE.Color(0xffffff), flash);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose();
    });
    void BLOCK;
  }
}
