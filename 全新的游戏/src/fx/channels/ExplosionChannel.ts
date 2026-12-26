// ============================================================
// src/fx/channels/ExplosionChannel —— 程序化爆炸（geo 通道）
// ============================================================
// 由 FxRuntime 统一调度：spawn 产生一次爆炸，update 由运行时驱动，
// dispose/clear 由运行时统一回收。
//
// ★★ 2026-12-07 池化（用户："爆炸池化，消 GC"）：
//   此前每次 spawn 都 new 13 个 Mesh + 13 个 MeshBasicMaterial（3 环核 + 10 火花），
//   0.55s 后再逐个 dispose ⇒ 20 发并发 = 260 次材质分配/释放，是性能报告里
//   GC 尖峰的来源之一。现在固定 MAX_BURSTS 组常驻复用，**播完只隐藏、不销毁**。
//   ★ 附带优化：10 个火花的颜色与透明度完全相同（都是 1-t）⇒ 共享 1 个材质，
//     每发从 13 个材质降到 **4 个**（主环 / 副环 / 白热核 / 火花各 1）。
//   ★ draw call 数不变（3 环核 + 10 火花仍要 13 次绘制），
//     变的是"不再每次分配/释放材质" ⇒ GC 压力归零。
// ============================================================

import * as THREE from 'three';
import {FxFrame} from '../runtime/FxFrame';
import type { FxExplosionSpec } from '../core/types';

/** 同时最多几发爆炸（超出 → 抢播得最久的复用，不新建） */
const MAX_BURSTS = 12;
/** 每发火花的数量（视觉口径，勿改） */
const SPARK_COUNT = 10;
/** 寿命（秒，视觉口径，勿改） */
const LIFE = 0.55;

/** 一个常驻爆炸槽位（材质/网格在构造期创建一次，之后只改属性 + 显隐） */
interface Burst {
  id: number;
  active: boolean;
  age: number;
  radius: number;
  ring1: THREE.Mesh;
  ring2: THREE.Mesh;
  core: THREE.Mesh;
  sparks: THREE.Mesh[];
  sparkVel: Float32Array;
  /** 4 个材质：主环 / 副环 / 白热核 / 火花（10 个火花共享一个） */
  ring1Mat: THREE.MeshBasicMaterial;
  ring2Mat: THREE.MeshBasicMaterial;
  coreMat: THREE.MeshBasicMaterial;
  sparkMat: THREE.MeshBasicMaterial;
}

/** 运行时只依赖这个接口：新实现与迁移期旧实现都要满足它 */
export interface ExplosionPlayback {
  spawn(spec: FxExplosionSpec): number;
  kill(id: number): void;
  clear(): void;
  update(dt: number,camera?:THREE.Camera,frame?:FxFrame): void;
  dispose(): void;
}

export class ExplosionChannel implements ExplosionPlayback {
  private group = new THREE.Group();
  private bursts: Burst[] = [];
  private nextId = 1;
  private readonly ringGeo = new THREE.RingGeometry(0.72, 1, 48);
  private readonly coreGeo = new THREE.CircleGeometry(1, 24);
  private readonly sparkGeo = new THREE.PlaneGeometry(0.22, 0.22);

  constructor(scene: THREE.Scene) {
    this.group.renderOrder = 999;
    scene.add(this.group);

    // ★ 构造期一次性建满池：4 材质 + 13 网格/发，之后不再分配
    for (let i = 0; i < MAX_BURSTS; i++) {
      const mkMat = (color: number, opacity: number): THREE.MeshBasicMaterial =>
        new THREE.MeshBasicMaterial({
          color, transparent: true, opacity, side: THREE.DoubleSide,
          depthWrite: false, blending: THREE.AdditiveBlending, forceSinglePass:true,
        });
      const ring1Mat = mkMat(0xffe9b0, 1);
      const ring2Mat = mkMat(0xff8a3c, 0.9);
      const coreMat = mkMat(0xfffdf2, 1);
      const sparkMat = mkMat(0xffd27a, 1);

      const ring1 = new THREE.Mesh(this.ringGeo, ring1Mat);
      ring1.rotation.x = -Math.PI / 2;
      const ring2 = new THREE.Mesh(this.ringGeo, ring2Mat);
      ring2.rotation.x = -Math.PI / 2;
      const core = new THREE.Mesh(this.coreGeo, coreMat);
      core.rotation.x = -Math.PI / 2;

      const sparks: THREE.Mesh[] = [];
      for (let k = 0; k < SPARK_COUNT; k++) {
        const s = new THREE.Mesh(this.sparkGeo, sparkMat);
        s.visible = false;
        this.group.add(s);   // 火花逐个加（共享材质，网格各自变换）
        sparks.push(s);
      }
      this.group.add(ring1, ring2, core);

      ring1.visible = false;
      ring2.visible = false;
      core.visible = false;

      this.bursts.push({
        id: 0, active: false, age: 0, radius: 1,
        ring1, ring2, core, sparks,
        sparkVel: new Float32Array(SPARK_COUNT * 3),
        ring1Mat, ring2Mat, coreMat, sparkMat,
      });
    }
  }

  spawn(spec: FxExplosionSpec): number {
    // 找空闲槽；全满 → 抢播得最久的（不新建）
    let b = this.bursts.find((x) => !x.active);
    if (!b) {
      b = this.bursts[0]!;
      for (const x of this.bursts) if (x.age > b.age) b = x;
    }

    b.id = this.nextId++;
    b.active = true;
    b.age = 0;
    b.radius = spec.radius;

    // 复位三个环核（位置 + 初始 scale + 初始透明度）
    b.ring1.position.set(spec.x, spec.y + 0.25, spec.z);
    b.ring1.scale.set(0.35, 0.35, 0.35);
    b.ring1Mat.opacity = 1;
    b.ring1.visible = false;

    b.ring2.position.set(spec.x, spec.y + 0.35, spec.z);
    b.ring2.scale.set(0.2, 0.2, 0.2);
    b.ring2Mat.opacity = 0.9;
    b.ring2.visible = false;

    b.core.position.set(spec.x, spec.y + 0.5, spec.z);
    b.core.scale.set(0.9, 0.9, 0.9);
    b.coreMat.opacity = 1;
    b.core.visible = false;

    // 复位火花（位置/速度/旋转/尺寸/透明度）
    b.sparkMat.opacity = 1;
    for (let i = 0; i < SPARK_COUNT; i++) {
      const s = b.sparks[i]!;
      s.position.set(spec.x, spec.y + 0.6, spec.z);
      s.scale.set(1, 1, 1);
      s.rotation.z = 0;
      s.visible = false;
      const a = (i / SPARK_COUNT) * Math.PI * 2 + Math.random() * 0.6;
      const sp = (2.2 + Math.random() * 2.6) * Math.max(0.6, spec.radius / 3);
      b.sparkVel[i * 3] = Math.cos(a) * sp;
      b.sparkVel[i * 3 + 1] = 2.2 + Math.random() * 2.4;
      b.sparkVel[i * 3 + 2] = Math.sin(a) * sp;
    }
    return b.id;
  }

  kill(id: number): void {
    const b = this.bursts.find((x) => x.active && x.id === id);
    if (b) this.retire(b);
  }

  clear(): void {
    for (const b of this.bursts) if (b.active) this.retire(b);
  }

  update(dt: number,camera?:THREE.Camera,frame=new FxFrame(camera)): void {
    for (const b of this.bursts) {
      if (!b.active) continue;
      b.age += dt;
      const t = b.age / LIFE;
      if (t >= 1) {
        this.retire(b);
        continue;
      }
      // 主环：快速扩散、快速淡出
      const p=b.ring1.position,r=Math.max(2.8,b.radius*1.5+1);
      const pixels=frame.pixels(p.x,p.y,p.z,r);
      const visible=frame.visible(p.x,p.y,p.z,r),near=frame.near(p.x,p.y,p.z,r);
      const primary=visible&&frame.simple(1,1,Math.min(pixels,180),1,near);
      const core=primary&&t<1/2.4&&(near||pixels>=32)&&frame.simple(1,1,Math.min(pixels,150),1,near);
      const second=primary&&(near||pixels>=100)&&frame.simple(1,1,Math.min(pixels,150),1,near);
      b.ring1.visible=primary;b.core.visible=core;b.ring2.visible=second;
      const sparks=second&&frame.simple(SPARK_COUNT,SPARK_COUNT,Math.min(pixels,120),1,near)?SPARK_COUNT:0;
      for(let k=0;k<SPARK_COUNT;k++)b.sparks[k].visible=k<sparks;
      if(!primary)continue;
      const s1 = 0.35 + t * b.radius * 0.95;
      b.ring1.scale.set(s1, s1, s1);
      b.ring1Mat.opacity = Math.pow(1 - t, 1.4);
      // 副环：错峰 0.08s、更大更橙
      const t2 = Math.max(0, (b.age - 0.08) / (LIFE - 0.08));
      const s2 = 0.2 + t2 * b.radius * 1.45;
      b.ring2.scale.set(s2, s2, s2);
      b.ring2Mat.opacity = (1 - t2) * 0.9;
      // 白热核：瞬间放大 + 极快淡出
      const sc = 0.9 + t * b.radius * 0.8;
      b.core.scale.set(sc, sc, sc);
      b.coreMat.opacity = Math.max(0, 1 - t * 2.4);
      // 火花：抛物弧线 + 收缩（10 个火花透明度相同 ⇒ 只写一次材质）
      b.sparkMat.opacity = 1 - t;
      const ss = Math.max(0.15, 1 - t * 0.9);
      for (let k = 0; k < b.sparks.length; k++) {
        const s = b.sparks[k]!;
        if(!s.visible)continue;
        // Analytic age-based visual trajectory; re-entry never resumes stale transforms.
        s.position.set(p.x+b.sparkVel[k*3]*b.age,p.y+.35+b.sparkVel[k*3+1]*b.age-4.5*b.age*b.age,p.z+b.sparkVel[k*3+2]*b.age);
        s.scale.set(ss,ss,ss);s.rotation.z=b.age*6;
      }
    }
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
    this.ringGeo.dispose();
    this.coreGeo.dispose();
    this.sparkGeo.dispose();
    for (const b of this.bursts) {
      b.ring1Mat.dispose();
      b.ring2Mat.dispose();
      b.coreMat.dispose();
      b.sparkMat.dispose();
    }
    this.bursts.length = 0;
  }

  /** 播完 → 隐藏（不销毁材质/网格，供下次复用） */
  private retire(b: Burst): void {
    b.active = false;
    b.age = 0;
    b.ring1.visible = false;
    b.ring2.visible = false;
    b.core.visible = false;
    for (const s of b.sparks) s.visible = false;
  }
}
