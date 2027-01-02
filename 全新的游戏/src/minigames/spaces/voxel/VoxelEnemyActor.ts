// ============================================================
// VoxelEnemyActor.ts —— 方块子空间敌人（复用旧敌军逻辑：索敌→追击→近战/远程攻击→死亡重生）
// ============================================================
import { advanceCooldown } from '../../../services/SimClock';
import * as THREE from 'three';
import type { FrameAssetSource } from '../../../services/fx/AssetSource';
import type { FtxAsset } from '../../../vendor/player/FtxAsset';
import { compositeFrameToCanvas } from '../../../fx/tex/ftxComposite';
import type { SpaceEnemyDef } from '../SpaceTypes';
import type { ArenaActorContext, ArenaHit, ArenaTarget } from '../ArenaSpaceBase';

export interface VoxelEnemyWorld {
  groundHeightAt(x: number, z: number): number;
  isBlocked(x: number, z: number, feetY: number, radius: number): boolean;
  randomSpawn(): { x: number; z: number };
}

const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v));

function makeTexture(asset: FrameAssetSource | null, fallbackColor: number): { tex: THREE.Texture; aspect: number; dispose: () => void } {
  if (asset) {
    try {
      const canvas = compositeFrameToCanvas(asset as unknown as FtxAsset, 0, { alpha: 'continuous' });
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      return { tex, aspect: canvas.width / Math.max(1, canvas.height), dispose: () => tex.dispose() };
    } catch (err) {
      console.warn('[方块空间] 敌人素材贴图失败，使用方块替身', err);
    }
  }
  const c = document.createElement('canvas');
  c.width = c.height = 16;
  const g = c.getContext('2d')!;
  g.fillStyle = `#${fallbackColor.toString(16).padStart(6, '0')}`;
  g.fillRect(0, 0, 16, 16);
  g.fillStyle = '#10141b';
  g.fillRect(3, 5, 3, 3); g.fillRect(10, 5, 3, 3);
  g.fillStyle = '#ff5f45'; g.fillRect(4, 6, 2, 2); g.fillRect(10, 6, 2, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  return { tex, aspect: 1, dispose: () => tex.dispose() };
}

export class VoxelEnemyActor implements ArenaTarget {
  readonly name: string;
  active = true;
  defeated = false;
  private x: number;
  private z: number;
  private y = 0;
  private yaw = 0;
  private hp: number;
  private readonly maxHp: number;
  private readonly speed: number;
  private readonly attackType: 'melee' | 'ranged';
  private readonly attackPower: number;
  private attackCooldown = 0.8;
  private respawnT = 0;
  private age = Math.random() * 5;
  private flash = 0;
  private patrolT = 0;
  private patrolX: number;
  private patrolZ: number;
  private readonly height: number;
  private readonly sprite: THREE.Mesh;
  private readonly spriteMat: THREE.MeshBasicMaterial;
  private readonly shadow: THREE.Mesh;
  private readonly disposeTex: () => void;
  private readonly scene: THREE.Scene;

  constructor(
    scene: THREE.Scene,
    private readonly world: VoxelEnemyWorld,
    private readonly def: SpaceEnemyDef,
    x: number,
    z: number,
    index: number,
  ) {
    this.scene = scene;
    this.name = def.name || '敌人';
    this.x = x; this.z = z;
    this.hp = Math.max(10, def.hp);
    this.maxHp = this.hp;
    this.speed = def.attackType === 'ranged' ? 2.25 : 2.85;
    this.attackType = def.attackType;
    this.attackPower = Math.max(1, def.attackPower);
    this.height = clamp(1.9 * (def.scale || 1), 1.4, 3.6);
    this.patrolX = x; this.patrolZ = z;
    const fallbackColors = [0x6d8f4f, 0x8c5a4f, 0x4f6a8c, 0x8c7a4f, 0x6f4f8c];
    const { tex, aspect, dispose } = makeTexture(def.asset, fallbackColors[index % fallbackColors.length]!);
    this.disposeTex = dispose;
    this.spriteMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.08, toneMapped: false, side: THREE.DoubleSide, depthWrite: true });
    this.sprite = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.spriteMat);
    this.sprite.scale.set(this.height * aspect, this.height, 1);
    this.sprite.renderOrder = 4;
    scene.add(this.sprite);
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.55, 18),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.42, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    scene.add(this.shadow);
    this.syncTransform();
  }

  private syncTransform(): void {
    this.shadow.position.set(this.x, this.y + 0.03, this.z);
    this.shadow.visible = !this.defeated;
    this.sprite.position.set(this.x, this.y + this.height * 0.5 + 0.02, this.z);
    this.sprite.visible = !this.defeated;
  }

  canKnock(): boolean {
    return false;
  }

  hitTest(raycaster: THREE.Raycaster, maxDist: number): ArenaHit | null {
    if (!this.active || this.defeated) return null;
    const center = new THREE.Vector3(this.x, this.y + this.height * 0.52, this.z);
    const sphere = new THREE.Sphere(center, Math.max(0.55, this.height * 0.34));
    const p = raycaster.ray.intersectSphere(sphere, new THREE.Vector3());
    if (!p) return null;
    const d = raycaster.ray.origin.distanceTo(p);
    if (d > maxDist) return null;
    return { distance: d, point: p };
  }

  onHit(amount: number, _knock: boolean, _point: THREE.Vector3, dir: THREE.Vector3): void {
    if (this.defeated) return;
    this.hp -= amount;
    this.flash = 1;
    const len = Math.hypot(dir.x, dir.z) || 1;
    const nx = this.x + (dir.x / len) * 0.25, nz = this.z + (dir.z / len) * 0.25;
    if (!this.world.isBlocked(nx, nz, this.y, 0.45)) { this.x = nx; this.z = nz; }
    if (this.hp <= 0) {
      this.defeated = true;
      this.active = false;
      this.respawnT = 5.5 + Math.random() * 2.5;
      this.syncTransform();
    }
  }

  update(dt: number, ctx: ArenaActorContext): void {
    this.age += dt;
    this.flash = Math.max(0, this.flash - dt * 6);
    if (this.defeated) {
      this.respawnT -= dt;
      if (this.respawnT <= 0) {
        const sp = this.world.randomSpawn();
        this.x = sp.x; this.z = sp.z;
        this.hp = this.maxHp;
        this.defeated = false; this.active = true;
        this.attackCooldown = 1.0;
        this.patrolT = 0;
        this.y = this.world.groundHeightAt(this.x, this.z);
        this.syncTransform();
      }
      return;
    }

    this.attackCooldown = advanceCooldown(this.attackCooldown, dt);
    const px = ctx.playerPos.x, pz = ctx.playerPos.z, py = ctx.playerPos.y;
    const dx = px - this.x, dz = pz - this.z;
    const dist = Math.hypot(dx, dz) || 1;
    const aggro = 22;
    let tx = this.patrolX, tz = this.patrolZ;
    if (dist < aggro && Math.abs(py - this.y) < 4.5) {
      // 旧敌军逻辑：索敌 → 朝目标移动 → 进入攻击距离后按冷却攻击。
      const wantedRange = this.attackType === 'ranged' ? 7.5 : 1.35;
      if (dist > wantedRange) {
        const step = this.speed * dt;
        const nx = this.x + (dx / dist) * step, nz = this.z + (dz / dist) * step;
        if (!this.world.isBlocked(nx, nz, this.y, 0.5)) { this.x = nx; this.z = nz; }
        else if (!this.world.isBlocked(nx, this.z, this.y, 0.5)) this.x = nx;
        else if (!this.world.isBlocked(this.x, nz, this.y, 0.5)) this.z = nz;
      }
      this.yaw = Math.atan2(dx, dz);
      if (this.attackCooldown <= 0 && dist <= wantedRange + 0.7 && Math.abs(py - this.y) < 3.5) {
        this.attackCooldown = this.attackType === 'ranged' ? 1.75 : 1.15;
        const baseDamage = this.attackType === 'ranged' ? Math.max(3, Math.round(this.attackPower * 0.6 + 3)) : Math.max(4, this.attackPower + 4);
        ctx.damagePlayer(baseDamage, this.x, this.z);
        this.flash = 0.6;
      }
    } else {
      // 脱战巡逻：慢速在出生点附近游荡。
      this.patrolT -= dt;
      if (this.patrolT <= 0) {
        const sp = this.world.randomSpawn();
        this.patrolX = sp.x; this.patrolZ = sp.z;
        this.patrolT = 3 + Math.random() * 3;
      }
      const ddx = tx - this.x, ddz = tz - this.z;
      const dd = Math.hypot(ddx, ddz);
      if (dd > 0.5) {
        const step = this.speed * 0.45 * dt;
        const nx = this.x + (ddx / dd) * step, nz = this.z + (ddz / dd) * step;
        if (!this.world.isBlocked(nx, nz, this.y, 0.5)) { this.x = nx; this.z = nz; this.yaw = Math.atan2(ddx, ddz); }
        else this.patrolT = 0.2;
      }
    }

    this.y = this.world.groundHeightAt(this.x, this.z);
    this.syncTransform();
    this.sprite.quaternion.copy(ctx.camera.quaternion);
    this.shadow.quaternion.identity();
    this.shadow.rotation.x = -Math.PI / 2;
    const hurt = this.flash;
    this.spriteMat.color.setRGB(1, 1 - hurt * 0.55, 1 - hurt * 0.55);
    this.sprite.position.y += Math.sin(this.age * 5.2) * 0.025;
    void this.scene;
  }

  dispose(): void {
    this.active = false;
    this.scene.remove(this.sprite);
    this.scene.remove(this.shadow);
    this.sprite.geometry.dispose();
    this.spriteMat.dispose();
    this.disposeTex();
    this.shadow.geometry.dispose();
    (this.shadow.material as THREE.Material).dispose();
  }
}
