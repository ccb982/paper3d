// ============================================================
// SharedSmokeTrail —— 共享流体烟雾尾迹（单实例 · 多子弹共用）
// ============================================================
// 需求（用户定 2026-11-30）：术士子弹背后拖一条烟雾，且所有子弹
//   **共用同一份流体**（不是每颗子弹各建一份求解器）。
//
// 结构（三层，互不依赖）：
//   ① 一份 FluidSolver（160×160，vector 模式）持续演化烟团
//      —— 环境注入 + 全局淡出（把整场朝透明混合），产出 HSLA 纹理
//   ② puff 环池：子弹每飞一小段就在尾后落一个 billboard，
//      采样①的同一个烟场（各自 seed → 不同区域/旋转/相位）
//   ③ 单个 InstancedMesh（一次 draw call）
//
// 开销：只在本帧「有弹在飞 或 还有烟没散」时步进流体；两者皆无 → 零开销。
// 坐标系：流体 UV 0~1、Y 向下为正（与 FluidSolver 约定一致）。
// ============================================================

import * as THREE from 'three';
import {
  FluidSolver,
  defaultFluidConfig,
  type FluidSolverConfig,
} from '../../vendor/player/fluid/FluidSolver';

/** 烟场分辨率（够糊出烟形；再高只是白烧显存） */
const SMOKE_RES = 160;
/** 固定模拟步长（与 BulletVisual 同口径：模拟推进与帧率解耦） */
const SIM_DT = 1 / 60;
/** 单帧最大补步数（卡顿帧不追平，宁可时间轻微膨胀） */
const MAX_STEPS = 2;

/** puff 池容量（环形覆盖：最老的先丢） */
const PUFF_CAP = 256;
/** 同一帧内多颗子弹共用一个喷烟节拍（秒） */
const SPAWN_INTERVAL = 0.045;
/** 环境烟注入间隔（秒）：让共享烟场持续有料，不至于被淡出吃空 */
const AMBIENT_INTERVAL = 0.12;

/** puff 采样源（子弹快照；BulletEntity 结构性满足） */
export interface SmokeTrailSource {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  isActive: boolean;
}

const VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;
  attribute float aFade;
  varying vec2 vUv;
  varying float vSeed;
  varying float vFade;
  void main() {
    vUv = uv;
    vSeed = aSeed;
    vFade = aFade;
    // ★ 必须手动乘实例矩阵（ShaderMaterial 下 three 不会自动注入）
    vec3 pos = (instanceMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uSmoke;
  uniform float uTime;
  varying vec2 vUv;
  varying float vSeed;
  varying float vFade;

  void main() {
    // 每个 puff 自己的旋转/漂移相位（同一张烟场，各有各的形态）
    vec2 uv = vUv - 0.5;
    float ang = vSeed * 6.2831853 + uTime * (0.15 + vSeed * 0.45);
    float c = cos(ang);
    float s = sin(ang);
    uv = vec2(uv.x * c - uv.y * s, uv.x * s + uv.y * c) + 0.5;

    // 烟场采样：种子偏移 + 缓慢流动（避免所有 puff 采样同一处）
    vec2 suv = fract(uv + vec2(vSeed * 7.13, vSeed * 3.71) + vec2(0.0, -uTime * 0.035));
    // 流体合成纹理是 HSLA（direct 模式）→ 灰度烟取 L，浓淡取 A
    vec4 sm = texture2D(uSmoke, suv);

    // 圆形软边：四角不留硬矩形（烟场本身也软，双保险）
    float d = distance(vUv, vec2(0.5));
    float soft = 1.0 - smoothstep(0.26, 0.5, d);
    float alpha = sm.a * vFade * soft * 1.3;
    if (alpha < 0.012) discard;

    vec3 col = mix(vec3(0.04, 0.04, 0.05), vec3(0.44, 0.45, 0.50), sm.b);
    gl_FragColor = vec4(col, alpha);
  }
`;

export class SharedSmokeTrail {
  private readonly solver: FluidSolver;
  private readonly mesh: THREE.InstancedMesh;
  private readonly material: THREE.ShaderMaterial;
  private readonly fadeAttr: THREE.InstancedBufferAttribute;

  // ---- puff 池（SoA：避免每帧分配对象） ----
  private readonly px = new Float32Array(PUFF_CAP);
  private readonly py = new Float32Array(PUFF_CAP);
  private readonly pz = new Float32Array(PUFF_CAP);
  private readonly vx = new Float32Array(PUFF_CAP);
  private readonly vy = new Float32Array(PUFF_CAP);
  private readonly vz = new Float32Array(PUFF_CAP);
  private readonly age = new Float32Array(PUFF_CAP);
  private readonly life = new Float32Array(PUFF_CAP);
  private readonly size0 = new Float32Array(PUFF_CAP);
  private readonly size1 = new Float32Array(PUFF_CAP);
  private readonly baseAlpha = new Float32Array(PUFF_CAP);
  private readonly alive = new Uint8Array(PUFF_CAP);
  private readonly matrices = new Float32Array(PUFF_CAP * 16);
  private cursor = 0;

  // ---- 节拍/累加器 ----
  private spawnAccum = 0;
  private ambientAccum = 0;
  private simAccum = 0;
  private time = 0;
  /** 上一帧是否还有存活 puff（无弹无烟时整段更新直接跳过） */
  private hasAlive = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    const cfg: FluidSolverConfig = {
      ...defaultFluidConfig,
      resolution: { w: SMOKE_RES, h: SMOKE_RES },
      channels: { r: true, g: true, b: true, a: true },
      enableAdvection: true,
      // ★ 烟只做平流 + 速度场（不开压力投影）：省掉一半求解开销，
      //   烟团靠速度注入/重力自卷，不需要不可压约束
      enablePressure: false,
      pressureIterations: 0,
      gravity: { x: 0, y: -18 },     // Y 向下为正 → 负值 = 缓慢上浮
      velocityScale: 0.994,          // 速度阻尼：烟不会一直飞
      maxVelocity: 420,
      viscosity: 0,
      colorBoundaryMode: 'clamp',
      advectionMode: 'vector',
      combineMode: 'add',
      continuousSources: [],
    };
    this.solver = new FluidSolver(renderer, cfg, { w: SMOKE_RES, h: SMOKE_RES });

    const geo = new THREE.PlaneGeometry(1, 1);
    const seeds = new Float32Array(PUFF_CAP);
    for (let i = 0; i < PUFF_CAP; i++) seeds[i] = Math.random();
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    this.fadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(PUFF_CAP), 1);
    geo.setAttribute('aFade', this.fadeAttr);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uSmoke: { value: this.solver.getCompositeTexture() },
        uTime: { value: 0 },
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
    });

    this.mesh = new THREE.InstancedMesh(geo, this.material, PUFF_CAP);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // ★ 与子弹同一层：水面（10）之上、子弹（20）之下
    this.mesh.renderOrder = 19;
    // 初始全部隐藏（矩阵全零 = 缩放 0）
    this.mesh.instanceMatrix.array.set(this.matrices);
    this.mesh.instanceMatrix.needsUpdate = true;
    scene.add(this.mesh);

    // ★ 构造期预热：把流体内核的惰性 shader 编译挪到进世界阶段
    this.warmup();
  }

  /**
   * ★ 预热（2026-11-30）：FluidSolver 的注入/平流/限速/合成材质都是首次 step
   *   才编译的 —— 不预热的话第一发法球会卡一帧。这里空跑几步把 shader 全编译掉，
   *   再把场清回「透明 + 静止」，不影响第一发的实际观感。
   */
  private warmup(): void {
    // 1. 空跑：覆盖重力(速度注入)/颜色注入/平流/边界/限速/合成
    for (let i = 0; i < 3; i++) {
      this.queueFieldDecay();
      this.queueAmbientSmoke();
      this.solver.step(SIM_DT);
    }
    // 2. 清场：整场朝透明黑混合（半径 4 → 边角 mask≈0.92，重复 3 次基本归零）
    for (let i = 0; i < 3; i++) {
      this.solver.queueInjection({
        enabled: true,
        position: { x: 0.5, y: 0.5 },
        radius: 4.0,
        velocity: { x: 0, y: 0 },
        color: [0, 0, 0, 0],
        rate: 1.0,
      });
    }
    this.solver.step(SIM_DT);
    // 3. 速度/压力归零（reset 内部会重新 composite；色场已在上一步清零）
    this.solver.reset();
    this.ambientAccum = 0;
  }

  /**
   * 每帧驱动。
   * @param sources 子弹快照（含 active 标记；失活槽跳过）
   */
  update(dt: number, camera: THREE.Camera, sources: ArrayLike<SmokeTrailSource>): void {
    if (dt <= 0) return;
    this.time += dt;
    this.material.uniforms.uTime.value = this.time;

    // ---- ① 子弹尾后落烟 ----
    let anyActive = false;
    this.spawnAccum += dt;
    const doSpawn = this.spawnAccum >= SPAWN_INTERVAL;
    if (doSpawn) this.spawnAccum = 0;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i];
      if (!s || !s.isActive) continue;
      anyActive = true;
      if (!doSpawn) continue;
      const v = s.velocity;
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp < 3) continue;
      const p = s.position;
      this.spawnPuff(p.x, p.y, p.z, v.x, v.y, v.z);
    }

    // ---- ② puff 演化 → 实例矩阵/透明度 ----
    // ★ 无弹且烟已散尽：整段（含流体步进）完全跳过 → 待机零开销
    if (!anyActive && !this.hasAlive) return;
    const anyAlive = this.updatePuffs(dt, camera);
    this.hasAlive = anyAlive;

    // ---- ③ 共享流体步进（有弹或有烟才推进，否则完全停摆）----
    if (anyActive || anyAlive) {
      this.simAccum += Math.min(Math.max(dt, 0), 0.1);
      let n = 0;
      while (this.simAccum >= SIM_DT && n < MAX_STEPS) {
        this.queueFieldDecay();
        this.queueAmbientSmoke();
        this.solver.step(SIM_DT);
        this.simAccum -= SIM_DT;
        n++;
      }
      if (this.simAccum > SIM_DT) this.simAccum = 0;
      this.solver.composite();
    }
  }

  /** 在子弹尾后生成一个 puff（环形池，最老的自然被覆盖） */
  private spawnPuff(x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % PUFF_CAP;
    const sp = Math.hypot(vx, vy, vz) || 1;
    // 尾后 0.45m + 少量抖动（避免所有 puff 连成一条死直线）
    this.px[i] = x - (vx / sp) * 0.45 + (Math.random() - 0.5) * 0.22;
    this.py[i] = y - (vy / sp) * 0.45 + (Math.random() - 0.5) * 0.22;
    this.pz[i] = z - (vz / sp) * 0.45 + (Math.random() - 0.5) * 0.22;
    // 初速：继承一点弹速的反向（被甩在后面）+ 上浮 + 横向扰动
    this.vx[i] = -vx * 0.12 + (Math.random() - 0.5) * 0.9;
    this.vy[i] = 0.22 + Math.random() * 0.35;
    this.vz[i] = -vz * 0.12 + (Math.random() - 0.5) * 0.9;
    this.age[i] = 0;
    this.life[i] = 1.0 + Math.random() * 0.55;
    this.size0[i] = 0.32 + Math.random() * 0.16;
    this.size1[i] = 1.25 + Math.random() * 0.65;
    this.baseAlpha[i] = 0.50 + Math.random() * 0.20;
    this.alive[i] = 1;
  }

  /** puff 逐帧推进并写实例矩阵；返回是否仍有存活 puff */
  private updatePuffs(dt: number, camera: THREE.Camera): boolean {
    const e = camera.matrixWorld.elements;
    const rX = e[0], rY = e[1], rZ = e[2];   // 相机右
    const uX = e[4], uY = e[5], uZ = e[6];   // 相机上
    const fX = e[8], fY = e[9], fZ = e[10];  // 相机后向（billboard 法线）
    const m = this.matrices;
    const fade = this.fadeAttr.array as Float32Array;
    let anyAlive = false;

    for (let i = 0; i < PUFF_CAP; i++) {
      const o = i * 16;
      if (this.alive[i] === 0) {
        m[o] = m[o + 1] = m[o + 2] = m[o + 3] = 0;
        m[o + 4] = m[o + 5] = m[o + 6] = m[o + 7] = 0;
        m[o + 8] = m[o + 9] = m[o + 10] = m[o + 11] = 0;
        m[o + 12] = m[o + 13] = m[o + 14] = m[o + 15] = 0;
        fade[i] = 0;
        continue;
      }
      this.age[i] += dt;
      const life = this.life[i];
      if (this.age[i] >= life) {
        this.alive[i] = 0;
        m[o] = m[o + 1] = m[o + 2] = m[o + 3] = 0;
        m[o + 4] = m[o + 5] = m[o + 6] = m[o + 7] = 0;
        m[o + 8] = m[o + 9] = m[o + 10] = m[o + 11] = 0;
        m[o + 12] = m[o + 13] = m[o + 14] = m[o + 15] = 0;
        fade[i] = 0;
        continue;
      }
      anyAlive = true;

      // 漂移：阻尼 + 缓慢上浮
      const damp = Math.exp(-1.6 * dt);
      this.vx[i] *= damp;
      this.vz[i] *= damp;
      this.vy[i] = this.vy[i] * damp + 0.35 * dt;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;

      const t = this.age[i] / life;
      const size = this.size0[i] + (this.size1[i] - this.size0[i]) * t;
      const fadeIn = Math.min(1, this.age[i] / 0.10);
      const fadeOut = 1 - Math.max(0, (t - 0.45) / 0.55);
      fade[i] = fadeIn * fadeOut * this.baseAlpha[i];

      m[o] = rX * size; m[o + 1] = rY * size; m[o + 2] = rZ * size; m[o + 3] = 0;
      m[o + 4] = uX * size; m[o + 5] = uY * size; m[o + 6] = uZ * size; m[o + 7] = 0;
      m[o + 8] = fX; m[o + 9] = fY; m[o + 10] = fZ; m[o + 11] = 0;
      m[o + 12] = this.px[i]; m[o + 13] = this.py[i]; m[o + 14] = this.pz[i]; m[o + 15] = 1;
    }

    this.mesh.instanceMatrix.array.set(m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
    return anyAlive;
  }

  /** 整场朝「透明黑」缓慢混合 = 烟雾自然消散（vector 模式没有 density 衰减） */
  private queueFieldDecay(): void {
    this.solver.queueInjection({
      enabled: true,
      position: { x: 0.5, y: 0.5 },
      radius: 2.0,
      velocity: { x: 0, y: 0 },
      color: [0, 0, 0, 0],
      rate: 0.014,
    });
  }

  /** 环境烟：随机点补一团，保证共享烟场里始终有可采样烟形 */
  private queueAmbientSmoke(): void {
    this.ambientAccum += SIM_DT;
    if (this.ambientAccum < AMBIENT_INTERVAL) return;
    this.ambientAccum = 0;
    this.solver.queueInjection({
      enabled: true,
      position: {
        x: 0.15 + Math.random() * 0.7,
        y: 0.15 + Math.random() * 0.7,
      },
      radius: 0.11 + Math.random() * 0.05,
      velocity: {
        x: (Math.random() - 0.5) * 30,
        y: -20 - Math.random() * 20,
      },
      color: [0.60, 0.10, 0.30, 0.50],
      rate: 0.45,
    });
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.solver.dispose();
  }
}
