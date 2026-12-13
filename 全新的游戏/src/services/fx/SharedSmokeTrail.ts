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
import { getCloudNoiseTexture } from './cloudNoise';

/** 烟场分辨率（够糊出烟形；再高只是白烧显存） */
const SMOKE_RES = 160;
/** 固定模拟步长（与 BulletVisual 同口径：模拟推进与帧率解耦） */
const SIM_DT = 1 / 60;
/** 单帧最大补步数（卡顿帧不追平，宁可时间轻微膨胀） */
const MAX_STEPS = 2;

/** puff 池容量（环形覆盖：最老的先丢） */
const PUFF_CAP = 256;
/** 同一帧内多颗子弹共用一个喷烟节拍（秒）：稀一点 + 每团更大，避免叠加成一整根实心管子 */
const SPAWN_INTERVAL = 0.035;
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
  uniform sampler2D uCloud;
  uniform float uUseCloud;
  uniform float uTime;
  varying vec2 vUv;
  varying float vSeed;
  varying float vFade;

  void main() {
    // 每个 puff 自己的旋转/漂移相位（同一张云图，各有各的形态）
    vec2 q = vUv - 0.5;
    float ang = vSeed * 6.2831853 + uTime * (0.15 + vSeed * 0.45);
    float c = cos(ang);
    float s = sin(ang);
    vec2 rq = vec2(q.x * c - q.y * s, q.x * s + q.y * c);

    // ★ 形状必须由「云」决定，而不是一个固定圆：
    //   同一张云图取两层（高频絮状 + 低频渍染），相乘后空洞自然出现；
    //   仍然只有一张纹理，zero 模拟。
    float dens;
    if (uUseCloud > 0.5) {
      // ★ 云图 alpha 实测 ∈ [0, 0.57]，先归一化，否则一乘增益就全饱和成灰盘。
      const float CLOUD_MAX = 0.57;
      // 云图是「整片天空」，不能平铺：每团随机取一块。
      //  形状层：14%~26% 窗口 → 一团烟跨过 3~5 朵云，外轮廓天然多瓣，不会是一整朵圆云
      float winBig = 0.14 + fract(vSeed * 13.73) * 0.12;
      vec2 org = vec2(fract(vSeed * 7.13), fract(vSeed * 3.71) * 0.7 + 0.15);
      vec2 drift = vec2(0.0, -uTime * 0.006);
      float shape = texture2D(uCloud, clamp(org + rq * winBig + drift, 0.0, 1.0)).a / CLOUD_MAX;
      // 细节层：同一张云图，用「微偏移差分」做高通 → 从低频云里造出丝缕纹理
      vec2 o2 = org + vec2(0.31, 0.17) + drift * 1.3;
      vec2 duv = rq * (winBig * 0.55);
      float d1 = texture2D(uCloud, clamp(o2 + duv, 0.0, 1.0)).a / CLOUD_MAX;
      float d2 = texture2D(uCloud, clamp(o2 + duv + vec2(0.006, 0.005), 0.0, 1.0)).a / CLOUD_MAX;
      float detail = clamp(0.5 + (d1 - d2) * 7.0, 0.0, 1.0);
      // 形状 × 明暗 × 细节 → 内部有层次
      dens = clamp(shape * (0.55 + 0.80 * d1) * (0.70 + 0.65 * detail) * 1.25, 0.0, 1.0);
    } else {
      vec2 suv = fract(rq + 0.5 + vec2(vSeed * 7.13, vSeed * 3.71) + vec2(0.0, -uTime * 0.035));
      dens = texture2D(uSmoke, suv).a;
    }

    // ★ 不再用几何圆做软边（那会留下明显的圆边）：只裁贴片四角，
    //   软边完全来自密度梯度 —— 云薄的地方自然透明，云厚的地方自然实。
    float radial = 1.0 - smoothstep(0.48, 0.50, length(q));
    // ★ 轮廓 = 密度等值线，且只保留内部浓芯（外圈直接透明）：
    //   小团 + 内浓外透 → 边界是碎的不规则形状，不是一个圆盘
    float alpha = smoothstep(0.44, 0.70, dens) * 1.9 * radial * vFade;
    if (alpha < 0.012) discard;

    // 亮度跟随密度（有明暗层次），而不是清一色中灰
    vec3 col = mix(vec3(0.05, 0.05, 0.06), vec3(0.55, 0.56, 0.60), clamp(0.30 + dens * 0.8, 0.0, 1.0));
    gl_FragColor = vec4(col, alpha);
  }
`;

export class SharedSmokeTrail {
  private readonly renderer: THREE.WebGLRenderer;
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
  /** 云密度可用时直接采样天空的云，整套烟雾流体停摆（世界模式常态） */
  private useCloud = false;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.renderer = renderer;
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
        uCloud: { value: getCloudNoiseTexture() },
        uUseCloud: { value: getCloudNoiseTexture() ? 1 : 0 },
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

    // ★ 开发探针（DEV）：控制台 __fxProbe() 回读尾烟实际采样的那张纹理
    const dev = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV;
    if (dev) {
      (globalThis as unknown as Record<string, unknown>).__fxProbe = () => this.probeCloud();
    }
  }

  /** 探针取景种子（每次调用换一个，便于对比不同 puff） */
  private probeSeed = 0.37;
  /** 最后一条 puff 拖尾的采样探针 */
  probeCloud(): string {
    const tex = this.material.uniforms.uCloud.value as THREE.Texture | null;
    const head = `uUseCloud=${this.material.uniforms.uUseCloud.value} hasAlive=${this.hasAlive ? 1 : 0}`;
    if (!tex) return `${head}\nuCloud = null（没有绑定云纹理）`;

    const N = 32;
    const rt = new THREE.WebGLRenderTarget(N, N, { depthBuffer: false, stencilBuffer: false });
    // ★ 按「一个 puff 实际看到的视野」采样：与主 shader 同一套公式（取景窗口 + 双层相乘）
    const seed = this.probeSeed;
    // 每次调用换一个取景，连续调用几次就能看出「不同 puff 是否长得不一样」
    this.probeSeed = (this.probeSeed + 0.271) % 1;
    const winBig = 0.14 + ((seed * 13.73) % 1) * 0.12;
    const orgX = (seed * 7.13) % 1;
    const orgY = ((seed * 3.71) % 1) * 0.7 + 0.15;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        t: { value: tex },
        uOrg: { value: new THREE.Vector2(orgX, orgY) },
        uWinBig: { value: winBig },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        uniform sampler2D t;
        uniform vec2 uOrg;
        uniform float uWinBig;
        varying vec2 vUv;
        void main() {
          vec2 rq = vUv - 0.5;
          float shape = texture2D(t, clamp(uOrg + rq * uWinBig, 0.0, 1.0)).a / 0.57;
          vec2 o2 = uOrg + vec2(0.31, 0.17);
          vec2 duv = rq * (uWinBig * 0.55);
          float d1 = texture2D(t, clamp(o2 + duv, 0.0, 1.0)).a / 0.57;
          float d2 = texture2D(t, clamp(o2 + duv + vec2(0.006, 0.005), 0.0, 1.0)).a / 0.57;
          float detail = clamp(0.5 + (d1 - d2) * 7.0, 0.0, 1.0);
          float dens = clamp(shape * (0.55 + 0.80 * d1) * (0.70 + 0.65 * detail) * 1.25, 0.0, 1.0);
          gl_FragColor = vec4(vec3(dens), dens);
        }`,
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    const probeScene = new THREE.Scene();
    probeScene.add(quad);
    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const prevClear = new THREE.Color();
    r.getClearColor(prevClear);
    const prevAlpha = r.getClearAlpha();
    r.setRenderTarget(rt);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    r.render(probeScene, new THREE.Camera());
    const buf = new Uint8Array(N * N * 4);
    r.readRenderTargetPixels(rt, 0, 0, N, N, buf);
    r.setRenderTarget(prevRT);
    r.setClearColor(prevClear, prevAlpha);
    quad.geometry.dispose();
    mat.dispose();
    rt.dispose();
    probeScene.clear();

    // ---- 第二步：用**真实材质**渲染「一串 puff」（模拟实际尾迹）并回读 ----
    //   单团看不出问题：实际观感是十几团叠加的结果，必须按串渲染才诚实。
    const TRAIL_N = 8;
    const rt2 = new THREE.WebGLRenderTarget(N, N, { depthBuffer: false, stencilBuffer: false });
    const parent = this.mesh.parent;
    const prevCount = this.mesh.count;
    const prevMats = new Float32Array(this.mesh.instanceMatrix.array as Float32Array);
    const prevFades = new Float32Array(this.fadeAttr.array as Float32Array);
    this.mesh.count = TRAIL_N;
    for (let i = 0; i < TRAIL_N; i++) {
      const s = 1.5;
      const m4 = new THREE.Matrix4().makeScale(s, s, s);
      m4.setPosition((i - (TRAIL_N - 1) / 2) * 1.1, 0, 0);
      this.mesh.setMatrixAt(i, m4);
      this.fadeAttr.setX(i, 0.38);   // 按游戏内单团实际不透明度（baseAlpha 中值）
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fadeAttr.needsUpdate = true;
    const puffScene = new THREE.Scene();
    puffScene.add(this.mesh);
    const puffCam = new THREE.OrthographicCamera(-4, 4, 4, -4, -1, 1);
    r.setRenderTarget(rt2);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, true);
    r.render(puffScene, puffCam);
    const buf2 = new Uint8Array(N * N * 4);
    r.readRenderTargetPixels(rt2, 0, 0, N, N, buf2);
    r.setRenderTarget(prevRT);
    r.setClearColor(prevClear, prevAlpha);
    // 还原 mesh 状态（必须）
    if (parent) parent.add(this.mesh);
    this.mesh.count = prevCount;
    (this.mesh.instanceMatrix.array as Float32Array).set(prevMats);
    this.mesh.instanceMatrix.needsUpdate = true;
    (this.fadeAttr.array as Float32Array).set(prevFades);
    this.fadeAttr.needsUpdate = true;
    rt2.dispose();

    let aMin = 255;
    let aMax = 0;
    let aSum = 0;
    let aZero = 0;
    const aRows: string[] = [];
    for (let y = N - 1; y >= 0; y--) {
      let line = '';
      for (let x = 0; x < N; x++) {
        const a = buf2[(y * N + x) * 4 + 3];
        aMin = Math.min(aMin, a);
        aMax = Math.max(aMax, a);
        aSum += a;
        if (a < 4) aZero += 1;
        line += a > 192 ? '#' : a > 128 ? '+' : a > 64 ? '-' : a > 24 ? '.' : ' ';
      }
      aRows.push(line);
    }

    let min = 255;
    let max = 0;
    let sum = 0;
    const bins = [0, 0, 0, 0, 0, 0, 0, 0];
    const rows: string[] = [];
    for (let y = N - 1; y >= 0; y--) {
      let line = '';
      for (let x = 0; x < N; x++) {
        const a = buf[(y * N + x) * 4 + 3];
        min = Math.min(min, a);
        max = Math.max(max, a);
        sum += a;
        bins[Math.min(7, a >> 5)] += 1;
        line += a > 192 ? '#' : a > 128 ? '+' : a > 64 ? '-' : a > 24 ? '.' : ' ';
      }
      rows.push(line);
    }
    const img = tex.image as { width?: number; height?: number } | undefined;
    const stat = `云纹理 ${img?.width ?? '?'}x${img?.height ?? '?'}  puff视野 winBig=${winBig.toFixed(3)} org=(${orgX.toFixed(2)},${orgY.toFixed(2)})`;
    const stat2 = `dens min=${(min / 255).toFixed(2)} max=${(max / 255).toFixed(2)} mean=${(sum / (N * N) / 255).toFixed(2)}`;
    const hist = bins.map((v, i) => `${(i * 32 / 255).toFixed(2)}+:${Math.round((v / (N * N)) * 100)}%`).join(' ');
    const real = `实际材质 alpha min=${(aMin / 255).toFixed(2)} max=${(aMax / 255).toFixed(2)} mean=${(aSum / (N * N) / 255).toFixed(2)} 透明像素=${Math.round((aZero / (N * N)) * 100)}%`;
    return `${head}\n${stat}\n${stat2}\n${hist}\n${rows.join('\n')}\n--- 实际材质渲染 ---\n${real}\n${aRows.join('\n')}`;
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

    // ★ 有云就采样云：省掉整套烟雾流体步进；没有云（编辑器/基地）退回原流体路径
    const cloud = getCloudNoiseTexture();
    this.useCloud = !!cloud;
    this.material.uniforms.uCloud.value = cloud;
    this.material.uniforms.uUseCloud.value = cloud ? 1 : 0;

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

    // ---- ③ 共享流体步进（有弹或有烟才推进；采样云时整套跳过）----
    if (!this.useCloud && (anyActive || anyAlive)) {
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
    this.size0[i] = 0.26 + Math.random() * 0.12;
    this.size1[i] = 0.95 + Math.random() * 0.45;
    // ★ 单团不透明度必须低：浓度靠多团叠加堆出来。
    //   原来 0.50~0.70 使每团都接近不透明 → 内部云纹理细节被盖住，只剩灰圆
    this.baseAlpha[i] = 0.34 + Math.random() * 0.16;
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
