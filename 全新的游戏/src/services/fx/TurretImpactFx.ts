// ============================================================
// TurretImpactFx —— 炮台命中粉色特效（纯程序化，池化）
// ============================================================
// 用户定调（2026-12-14）：炮台子弹是紫色的，命中特效是粉色的。
// 实现：一张径向渐变的粉色光斑（Canvas 程序生成，无资产文件），
//   命中点瞬间放大 + 淡出（0.3s），additive 混合 → 发光感。
//   ★ 固定池常驻复用（不在命中瞬间 new 材质/几何），播完只隐藏。
// ============================================================

import * as THREE from 'three';
import {FxFrame} from '../../fx/runtime/FxFrame';
import type {FxWarmupPass} from '../../fx/runtime/FxWarmupPass';

/** 同时最多几发（超出抢最老的复用） */
const MAX_IMPACTS = 28;
/** 单发寿命（秒） */
const LIFE = 0.3;
/** 共享几何（1×1 平面） */
let _sharedGeo: THREE.PlaneGeometry | null = null;

/** 程序生成粉色光斑纹理（中心白热 → 粉色 → 透明） */
function makePinkTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255, 236, 250, 1)');
  g.addColorStop(0.28, 'rgba(255, 140, 222, 0.95)');
  g.addColorStop(0.6, 'rgba(238, 74, 196, 0.55)');
  g.addColorStop(1, 'rgba(190, 30, 160, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  // ★ 十字星芒：让命中"炸开"更有冲击力（additive 下暗部即透明）
  ctx.globalCompositeOperation = 'lighter';
  ctx.strokeStyle = 'rgba(255, 200, 245, 0.85)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(size * 0.12, size / 2); ctx.lineTo(size * 0.88, size / 2);
  ctx.moveTo(size / 2, size * 0.12); ctx.lineTo(size / 2, size * 0.88);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface ImpactSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  size: number;
  active: boolean;
}

export class TurretImpactFx {
  private group = new THREE.Group();
  private slots: ImpactSlot[] = [];
  private tex: THREE.CanvasTexture;

  constructor(scene: THREE.Scene) {
    this.group.renderOrder = 998;
    scene.add(this.group);
    this.tex = makePinkTexture();
    if (!_sharedGeo) _sharedGeo = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < MAX_IMPACTS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: this.tex,
        transparent: true,
        opacity: 1,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,forceSinglePass:true,
      });
      const mesh = new THREE.Mesh(_sharedGeo, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.slots.push({ mesh, mat, age: 0, size: 1, active: false });
    }
  }

  /** 播一次命中特效（worldSize = 光斑最终直径，米） */
  spawn(x: number, y: number, z: number, worldSize = 1.6): void {
    let s = this.slots.find((it) => !it.active) ?? null;
    if (!s) {
      // 全满 → 抢最老的
      s = this.slots[0]!;
      for (const it of this.slots) if (it.age > s.age) s = it;
    }
    s.active = true;
    s.age = 0;
    s.size = worldSize;
    s.mat.opacity = 1;
    s.mesh.position.set(x, y, z);
    s.mesh.scale.setScalar(worldSize * 0.35);
    s.mesh.visible = false;
  }

  /** 每帧：面向相机 + 放大 + 淡出 */
  update(dt: number, camera: THREE.Camera,frame=new FxFrame(camera)): void {
    for (const s of this.slots) {
      if (!s.active) continue;
      s.age += dt;
      const t = s.age / LIFE;
      if (t >= 1) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      const p=s.mesh.position,r=s.size;
      const px=frame.pixels(p.x,p.y,p.z,r);
      s.mesh.visible=frame.visible(p.x,p.y,p.z,r)&&frame.simple(1,1,Math.min(px,180),1,frame.near(p.x,p.y,p.z,r));
      if(!s.mesh.visible)continue;
      s.mesh.quaternion.copy(frame.view?.cameraQuaternion??camera.quaternion);
      const k = 0.35 + t * 0.9;               // 快速撑开
      s.mesh.scale.setScalar(s.size * k);
      s.mat.opacity = Math.pow(1 - t, 1.5);
    }
  }

  /** Prepare retained visual resources without activating a slot. */
  prewarm(pass:FxWarmupPass):void{
    if(this.slots.some(s=>s.active))return;
    pass.draw(this.slots.map(s=>s.mesh));
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const s of this.slots) s.mat.dispose();
    this.slots = [];
    this.tex.dispose();
    // ★ 共享几何常驻（其它实例可能还在用），不在单实例销毁时释放
  }
}
