// ============================================================
// RabbitArenaActor.ts —— 战场里的 NPC 兔头（自由活动）
// ============================================================
// 兔头不是固定靶：连续跳跃/绕玩家游走/蓄势冲撞，被打到会翻跟头（滚一圈）再起来。
// 复用现有 RabbitBody 与姿态标定，但位移/AI 由本战场空间自己驱动。

import * as THREE from 'three';
import { RabbitBody } from '../../rabbit/RabbitBody';
import { smooth, type RabbitPose } from '../../rabbit/RabbitMotion';
import type { FrameAssetSource } from '../../../services/fx/AssetSource';
import type { ArenaActorContext, ArenaHit, ArenaTarget } from '../ArenaSpaceBase';

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

export class RabbitArenaActor implements ArenaTarget {
  readonly name = '兔头';
  active = true;
  readonly body: RabbitBody;

  private x: number;
  private z: number;
  private yaw = 0;
  private phase: 'ground' | 'air' | 'tumble' = 'ground';
  private age = 0;
  private groundT = 0.45;
  private airT = 0;
  private airDur = 0.65;
  private fromX = 0;
  private fromZ = 0;
  private toX = 0;
  private toZ = 0;
  private hopH = 1.1;
  private hopCount = 0;
  private lunge = false;
  private lungeHit = false;
  private lungeCooldown = 1.8;
  private tumbleT = 0;
  private tumbleDur = 0.92;
  private rollDir = 1;
  private tumbleVx = 0;
  private tumbleVz = 0;
  private tumbleVy = 0;
  private depth = 0;
  private clearance = 0;
  private roll = 0;
  private tuck = 0;
  private lean = 0;
  private impact = 0;
  private readonly hitPoint = new THREE.Vector3();
  private readonly sphereCenter = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene,
    asset: FrameAssetSource | null,
    x: number,
    z: number,
    private readonly halfX: number,
    private readonly halfZ: number,
  ) {
    this.x = x;
    this.z = z;
    this.body = new RabbitBody(scene, asset, 2.9);
    this.body.setPosition(x, 0, z);
  }

  canKnock(): boolean {
    return this.phase !== 'tumble';
  }

  hitTest(raycaster: THREE.Raycaster, maxDist: number): ArenaHit | null {
    const hit = this.body.pick(raycaster);
    let best: ArenaHit | null = null;
    if (hit) {
      const d = raycaster.ray.origin.distanceTo(hit.point);
      if (d <= maxDist) best = { distance: d, point: hit.point.clone() };
    }
    // 命中保底：高速移动/翻滚时网格射线偶尔漏检，用躯干球体保证命中判定稳定。
    this.sphereCenter.set(this.x, 1.35 + this.clearance, this.z);
    const sphere = new THREE.Sphere(this.sphereCenter, 1.28 + Math.max(0, this.tuck * 0.1));
    const p = raycaster.ray.intersectSphere(sphere, this.hitPoint);
    if (p) {
      const d = raycaster.ray.origin.distanceTo(p);
      if (d <= maxDist && (!best || d < best.distance)) best = { distance: d, point: p.clone() };
    }
    return best;
  }

  onHit(_amount: number, knock: boolean, _point: THREE.Vector3, dir: THREE.Vector3): void {
    this.body.flash();
    this.impact = 1;
    if (this.phase === 'tumble') return;
    // 兔头很轻：即使没达到击倒阈值，每一发也会被推得位移一点。
    const len0 = Math.hypot(dir.x, dir.z) || 1;
    if (knock) {
      this.startTumble(dir);
    } else {
      const nx = this.x + (dir.x / len0) * 0.26;
      const nz = this.z + (dir.z / len0) * 0.26;
      if (!this._isBlocked) {
        this.x = clamp(nx, -this.halfX + 1.6, this.halfX - 1.6);
        this.z = clamp(nz, -this.halfZ + 1.6, this.halfZ - 1.6);
      }
    }
  }

  private _isBlocked = false;

  private startTumble(dir: THREE.Vector3): void {
    this.phase = 'tumble';
    this.tumbleT = 0;
    this.tumbleDur = 1.08;
    this.rollDir = dir.x >= 0 ? 1 : -1;
    const len = Math.hypot(dir.x, dir.z) || 1;
    // 很轻 → 被击倒时直接打飞：较高水平初速 + 弹起 + 空中翻滚一圈。
    this.tumbleVx = (dir.x / len) * 6.4;
    this.tumbleVz = (dir.z / len) * 6.4;
    this.tumbleVy = 4.6;
    this.clearance = Math.max(this.clearance, 0.18);
    this.lunge = false;
  }

  private chooseHop(ctx: ArenaActorContext): void {
    const px = ctx.playerPos.x, pz = ctx.playerPos.z;
    const dx = px - this.x, dz = pz - this.z;
    const dist = Math.hypot(dx, dz) || 1;
    const baseAng = Math.atan2(dx, dz);
    const aggressive = (this.hopCount % 4 === 3 || dist > 11) && this.lungeCooldown <= 0;
    this.lunge = aggressive;
    this.lungeHit = false;
    let tx: number, tz: number;
    if (aggressive) {
      // 冲撞：落点压在玩家附近，给玩家留一次侧移/后撤的窗口。
      const side = Math.random() < 0.5 ? -1 : 1;
      const ang = baseAng + side * (0.12 + Math.random() * 0.2);
      const r = 1.15 + Math.random() * 0.7;
      tx = px + Math.sin(ang) * r; tz = pz + Math.cos(ang) * r;
      this.lungeCooldown = 2.6 + Math.random() * 1.2;
    } else {
      // 游走：绕玩家保持距离，随机左右/远近，受击后更偏向拉开。
      const side = Math.random() < 0.5 ? -1 : 1;
      const ang = baseAng + side * (0.55 + Math.random() * 0.85);
      let r = 4.0 + Math.random() * 3.0;
      if (dist < 3.2) r = 5.6 + Math.random() * 2.2;
      if (dist > 10.5) r = 3.8 + Math.random() * 2.4;
      tx = px + Math.sin(ang) * r; tz = pz + Math.cos(ang) * r;
    }
    const margin = 2.2;
    tx = clamp(tx, -this.halfX + margin, this.halfX - margin);
    tz = clamp(tz, -this.halfZ + margin, this.halfZ - margin);
    if (ctx.isObstacle(tx, tz, 1.25)) {
      tx = clamp(this.x * 0.45, -this.halfX + margin, this.halfX - margin);
      tz = clamp(this.z * 0.45, -this.halfZ + margin, this.halfZ - margin);
    }
    let hx = tx - this.x, hz = tz - this.z;
    const hd = Math.hypot(hx, hz);
    if (hd < 1.1) {
      hx = -Math.sin(baseAng) * 2.4; hz = -Math.cos(baseAng) * 2.4;
    }
    const maxHop = aggressive ? 5.0 : 4.2;
    const len = Math.hypot(hx, hz);
    if (len > maxHop) { hx *= maxHop / len; hz *= maxHop / len; }
    this.fromX = this.x; this.fromZ = this.z;
    this.toX = clamp(this.x + hx, -this.halfX + margin, this.halfX - margin);
    this.toZ = clamp(this.z + hz, -this.halfZ + margin, this.halfZ - margin);
    const d = Math.hypot(this.toX - this.x, this.toZ - this.z);
    this.airDur = clamp(d / 6.2, 0.42, 0.85);
    this.hopH = 0.8 + Math.random() * 0.75 + (aggressive ? 0.2 : 0);
    this.airT = 0;
    this.phase = 'air';
    this.impact = 0;
  }

  update(dt: number, ctx: ArenaActorContext): void {
    if (!this.active) return;
    this.age += dt;
    this.lungeCooldown = Math.max(0, this.lungeCooldown - dt);
    this.impact *= Math.exp(-8 * dt);

    if (this.phase === 'tumble') {
      this.tumbleT += dt;
      const u = clamp(this.tumbleT / this.tumbleDur, 0, 1);
      this.roll = -this.rollDir * Math.PI * 2 * smooth(u);
      this.tuck = Math.sin(Math.PI * u);
      this.depth = 0.28 + 0.34 * Math.sin(Math.PI * u);
      // 轻量抛飞：离地弹起 + 水平滑飞 + 撞墙/掩体后减速。
      this.clearance += this.tumbleVy * dt;
      this.tumbleVy -= 15.5 * dt;
      if (this.clearance < 0) { this.clearance = 0; this.tumbleVy = 0; this.tumbleVx *= Math.exp(-5 * dt); this.tumbleVz *= Math.exp(-5 * dt); }
      const nx = this.x + this.tumbleVx * dt;
      const nz = this.z + this.tumbleVz * dt;
      const hitWallX = ctx.isObstacle(nx, this.z, 1.0);
      const hitWallZ = ctx.isObstacle(this.x, nz, 1.0);
      if (!hitWallX) this.x = nx; else this.tumbleVx *= -0.35;
      if (!hitWallZ) this.z = nz; else this.tumbleVz *= -0.35;
      const out = { x: 0, z: 0 };
      ctx.clampToArena(this.x, this.z, 1.6, out);
      this._isBlocked = out.x !== this.x || out.z !== this.z;
      this.x = out.x; this.z = out.z;
      if (u >= 1 && this.clearance <= 0.02) {
        this.roll = 0; this.tuck = 0; this.depth = 0.34; this.clearance = 0;
        this.phase = 'ground';
        this.groundT = 0.18;
        this.lungeCooldown = Math.max(this.lungeCooldown, 0.8);
      }
    } else if (this.phase === 'air') {
      this.airT += dt;
      const u = clamp(this.airT / this.airDur, 0, 1);
      this.x = this.fromX + (this.toX - this.fromX) * u;
      this.z = this.fromZ + (this.toZ - this.fromZ) * u;
      this.clearance = Math.sin(Math.PI * u) * this.hopH;
      this.depth = 0.12;
      this.tuck = 0.5 * Math.sin(Math.PI * u);
      this.lean = -(this.toX - this.fromX) * 0.018;
      const dx = this.toX - this.fromX, dz = this.toZ - this.fromZ;
      if (Math.hypot(dx, dz) > 0.05) {
        const want = Math.atan2(dx, dz);
        const diff = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
        this.yaw += diff * (1 - Math.exp(-dt * 10));
      }
      if (u >= 1) {
        this.x = this.toX; this.z = this.toZ;
        this.clearance = 0; this.tuck = 0; this.depth = 0.38;
        this.phase = 'ground'; this.groundT = 0;
        this.hopCount++;
        // 冲撞落点判定：玩家没侧移开就被撞退/掉血。
        if (this.lunge && !this.lungeHit) {
          const pd = Math.hypot(ctx.playerPos.x - this.x, ctx.playerPos.z - this.z);
          if (pd < 2.0) {
            ctx.damagePlayer(10, this.x, this.z);
            this.lungeHit = true;
          }
        }
        this.lunge = false;
      }
    } else {
      this.groundT += dt;
      this.depth = Math.max(0, this.depth - dt * 2.6);
      this.clearance = 0;
      this.tuck = 0;
      this.roll = 0;
      this.lean *= Math.exp(-8 * dt);
      // 面向玩家（头/身体朝向跟随），短暂蓄力后起跳。
      const dx = ctx.playerPos.x - this.x, dz = ctx.playerPos.z - this.z;
      if (Math.hypot(dx, dz) > 0.1) {
        const want = Math.atan2(dx, dz);
        const diff = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
        this.yaw += diff * (1 - Math.exp(-dt * 5));
      }
      if (this.groundT >= (this.depth > 0.1 ? 0.36 : 0.22)) this.chooseHop(ctx);
    }

    const pose: RabbitPose = {
      depth: this.depth, clearance: this.clearance, roll: this.roll,
      lean: this.lean, tuck: this.tuck, impact: this.impact,
    };
    this.body.setPosition(this.x, 0, this.z);
    this.body.setYaw(this.yaw);
    this.body.pose(pose, dt, ctx.camera);
    this.body.root.updateMatrixWorld();
  }

  dispose(): void {
    this.active = false;
    this.body.dispose();
    void this.scene;
  }
}
