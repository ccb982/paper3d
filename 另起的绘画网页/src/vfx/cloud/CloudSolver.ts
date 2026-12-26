// ============================================================
// vfx/cloud/CloudSolver —— 天空云朵 GPU 流体（512×512）
// ============================================================
// ★ 本文件是游戏 `src/services/render/CloudSolver.ts` 的派生版本
//   （只去掉游戏的显存计量 vramAdd/vramRemove 与 config.vramCategory，
//     求解器换成同目录本仓库的 `src/fluid/FluidSolver`——游戏那份本来就是从这里搬出去的）。
//   编辑器沿用游戏的天气求解器与 update 节奏；以下单独加入云场速度阻尼：
//   · 速度平流（半拉格朗日）ON + 压力投影（SOR）ON
//   · maxVelocity = 600 px/s；无外力时速度每 0.4 秒衰减至一半
//   · 每秒 step 2 次（飞行期 8 次）
//   · vector 模式：colorGrid HSLA，alpha = 云的遮盖度
//   · 每 3s 随机撒一小团云（radius 0.04~0.08）
//   · 风场脉冲 8 次/秒（只推速度、不写颜色）
//   · 双缓冲 crossfade：结算后 prev↔cur 平滑过渡
//
// 坐标系约定（与 FluidSolver 一致）：UV 0~1、Y 向下为正、flipY=false。
// ============================================================

import * as THREE from 'three';
import { FluidSolver, type FluidSolverConfig, type InjectionConfig } from '../../fluid/FluidSolver';

/** 云场分辨率（512×512，规格定死） */
const CLOUD_W = 512;
const CLOUD_H = 512;

/** 地面期 step 频率（2 次/秒） */
const STEPS_PER_SECOND = 2;
/** ★ 飞行期 step 频率：每层 8 次/秒 */
const FLIGHT_STEPS_PER_SECOND = 8;

/** 速度半衰期（秒）；按实际 stepDt 换算，2Hz / 8Hz 的每秒速率一致。 */
const VELOCITY_HALF_LIFE = 0.4;
const velocityRetention = (dt: number) => Math.pow(0.5, dt / VELOCITY_HALF_LIFE);

/** 随机注入周期（秒）：每隔多久撒一团小云 */
const INJECT_INTERVAL = 3.0;

// ---- ★ 飞行风场：舰船速度 → 云流体速度注入 ----
/** 风场速度上限（云图 px/s）：太大云会糊成一片/速度场撞限幅 */
const WIND_MAX_PX = 260;
/** 起效阈值（px/s）：低于此视为无风（停船/慢速不搅动） */
const WIND_MIN_PX = 8;
/** 风场脉冲节奏（次/秒）：与 step 频率解耦（提高精度时不会成倍加料） */
const WIND_INJECT_RATE = 8;
/** ★ 机身尾流落盘节奏（次/秒） */
const WAKE_RATE = 12;
/** 预置云团网格边长（PRESEED_GRID² 团，抖动铺开 → 进场即有适中云量，不致糊成白墙） */
const PRESEED_GRID = 7;

// ---- 云色随【时间】变化（纯 hour 推导，不依赖太阳采样）----
/** 白天云：近白暖调 HSLA */
const DAY_TINT: [number, number, number] = [0.09, 0.05, 0.92];
/** 晨昏云：暖橙/粉 HSLA */
const DUSK_TINT: [number, number, number] = [0.06, 0.40, 0.78];
/** 晨昏窗口（小时）：距日出/日落 ±1.5h 内渐变到暖色 */
const TWILIGHT_WINDOW = 1.5;
const SUNRISE_H = 6;
const SUNSET_H = 18;
/** 云遮盖度基准（alpha） */
const CLOUD_ALPHA = 0.7;

export class CloudSolver {
  readonly solver: FluidSolver;
  private renderer: THREE.WebGLRenderer;

  /** 随机注入累计计时器 */
  private injectTimer = 0;
  /** step 累计计时器（驱动 2 帧/秒） */
  private stepAccum = 0;
  /** 当前时刻（小时 0..24；编辑器里固定正午，见 liveCloud） */
  private hour = 21;

  /** ★ 风场目标速度（云图 px/s，Y 向下为正）；update 内平滑逼近 */
  private windTargetX = 0;
  private windTargetY = 0;
  /** ★ 当前（平滑后）风场速度 */
  private windX = 0;
  private windY = 0;
  /** ★ 风场脉冲计时（秒，与 step 频率解耦） */
  private windInjectAccum = 0;

  /** ★ 飞行期高精度（8 次/秒） */
  private flightBoost = false;
  /** ★ 机身尾流（云层局部扰动）：UV + 云图速度 px/s */
  private wakeActive = false;
  private wakeAccum = 0;
  private wakeU = 0;
  private wakeV = 0;
  private wakeVX = 0;
  private wakeVY = 0;
  private wakeR = 0.06;

  private resolution: { w: number; h: number } = { w: CLOUD_W, h: CLOUD_H };

  // ---- 双缓冲过渡：低 2 帧/秒结算 → 每帧在 prev↔cur 间 crossfade，消除跳变 ----
  /** 冻结的旧帧（上一结算帧的副本） */
  private prevRT: THREE.WebGLRenderTarget;
  /** 当前帧（= solver 的 composite 纹理，结算时更新） */
  private curTex: THREE.Texture;
  /** 过渡进度 0..1（一结算间隔内从 prev 插值到 cur） */
  private blendProgress = 1;

  // 全屏复制 pass（把 solver composite 拷入 prevRT）
  private copyScene = new THREE.Scene();
  private copyCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private copyMat: THREE.ShaderMaterial;
  private copyQuad: THREE.Mesh;

  constructor(renderer: THREE.WebGLRenderer) {
    const cfg: FluidSolverConfig = {
      resolution: { w: CLOUD_W, h: CLOUD_H },
      channels: { r: true, g: true, b: true, a: true },
      enableAdvection: true,
      enablePressure: true,
      pressureIterations: 10,
      pressureOmega: 1.7,
      pressureBoundaryMode: 'dirichlet',
      enableWarmStart: true,
      gravity: { x: 0, y: 0 },
      velocityScale: velocityRetention(1 / STEPS_PER_SECOND),
      maxVelocity: 600,
      viscosity: 0,
      colorBoundaryMode: 'repeat', // 云绕四周循环（无边界突变）
      advectionMode: 'vector',
      combineMode: 'add',
      scalarConfig: {
        hMultiplier: 1, sMultiplier: 1, lMultiplier: 1, aMultiplier: 1,
        baselineDensity: 1.0, decayRate: 0,
      },
      levelSetConfig: {
        enabled: false, reinitIterations: 2, surfaceTension: 0,
        smoothingRadius: 2, reinitInterval: 10, narrowBandWidth: 5,
        constrainLiquid: false, clampAirPhi: true, maxAirPhi: 0,
        compensateWaterPhi: false, waterCompensationRate: 0,
      },
      continuousSources: [],
    };
    this.renderer = renderer;
    this.solver = new FluidSolver(renderer, cfg, this.resolution);

    // ---- 双缓冲过渡初始化 ----
    this.prevRT = new THREE.WebGLRenderTarget(CLOUD_W, CLOUD_H, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    });
    // curTex = solver 的实时合成纹理（结算时更新）
    this.curTex = this.solver.getCompositeTexture()!;
    // 全屏复制：把 cur 拷入 prev（冻结旧帧）
    this.copyMat = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: this.curTex } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uTex;
        varying vec2 vUv;
        void main(){ gl_FragColor = texture2D(uTex, vUv); }
      `,
      depthWrite: false,
      depthTest: false,
    });
    this.copyQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
    this.copyScene.add(this.copyQuad);
  }

  /** 按当前时间（hour）推导云 HSLA 注入色：晨昏染暖，其余接近白 */
  private cloudTint(): [number, number, number, number] {
    const h = this.hour;
    const dSunrise = Math.min(Math.abs(h - SUNRISE_H), 24 - Math.abs(h - SUNRISE_H));
    const dSunset = Math.min(Math.abs(h - SUNSET_H), 24 - Math.abs(h - SUNSET_H));
    const dTwilight = Math.min(dSunrise, dSunset);
    // 0..1：1=正好晨昏，0=距晨昏 ≥ TWILIGHT_WINDOW
    const wave = (TWILIGHT_WINDOW - dTwilight) / TWILIGHT_WINDOW;
    const twilight = Math.min(1, Math.max(0, wave));
    const hh = DAY_TINT[0] + (DUSK_TINT[0] - DAY_TINT[0]) * twilight;
    const ss = DAY_TINT[1] + (DUSK_TINT[1] - DAY_TINT[1]) * twilight;
    const ll = DAY_TINT[2] + (DUSK_TINT[2] - DAY_TINT[2]) * twilight;
    // 夜晚压低遮盖度
    const night = Math.min(1, Math.max(0, (dTwilight - TWILIGHT_WINDOW) / 3.0));
    const alpha = CLOUD_ALPHA * (1.0 - 0.6 * night);
    return [hh, ss, ll, alpha];
  }

  /** 撒一小团云（随机位置、小半径、云色 + 柔和速度） */
  private injectPuff(): void {
    const px = Math.random();
    const py = Math.random();
    // 柔和漂移速度（水平为主，轻微竖直起伏）
    const vx = (Math.random() - 0.5) * 40;
    const vy = (Math.random() - 0.5) * 18;
    const inj: InjectionConfig = {
      enabled: true,
      position: { x: px, y: py },
      radius: 0.04 + Math.random() * 0.04,
      velocity: { x: vx, y: vy },
      color: this.cloudTint(),
      rate: 0.5 + Math.random() * 0.3,
    };
    this.solver.queueInjection(inj);
  }

  /** 设定当前时刻（小时 0..24；驱动云色随时间变） */
  setHour(hour: number): void {
    this.hour = hour;
  }

  /** ★ 飞行风场：云图 px/s，Y 向下为正。超上限自动缩比。 */
  setWind(px: number, py: number): void {
    if (!isFinite(px) || !isFinite(py)) {
      this.windTargetX = 0;
      this.windTargetY = 0;
      return;
    }
    const m = Math.hypot(px, py);
    const s = m > WIND_MAX_PX ? WIND_MAX_PX / m : 1;
    this.windTargetX = px * s;
    this.windTargetY = py * s;
  }

  /** ★ 飞行期高精度：step 频率 2 → 8 次/秒。起飞瞬间补一小批云。 */
  setFlightBoost(on: boolean): void {
    if (on && !this.flightBoost) this.seedFlightPuffs();
    this.flightBoost = on;
  }

  /** ★ 起飞补云：飞行期密度略增（一次性小批量） */
  private seedFlightPuffs(): void {
    for (let i = 0; i < 10; i++) {
      this.solver.queueInjection({
        enabled: true,
        position: { x: Math.random(), y: Math.random() },
        radius: 0.055 + Math.random() * 0.05,
        velocity: { x: (Math.random() - 0.5) * 20, y: (Math.random() - 0.5) * 10 },
        color: [DAY_TINT[0], DAY_TINT[1], DAY_TINT[2], CLOUD_ALPHA],
        rate: 0.5 + Math.random() * 0.25,
      });
    }
  }

  /** ★ 机身尾流（云层局部扰动）。调用方每帧喂；内部按 WAKE_RATE 落盘。 */
  setWake(u: number, v: number, vx: number, vy: number, radius: number): void {
    this.wakeActive = true;
    this.wakeU = u;
    this.wakeV = v;
    this.wakeVX = vx;
    this.wakeVY = vy;
    this.wakeR = radius;
  }

  /** ★ 关闭尾流 */
  clearWake(): void {
    this.wakeActive = false;
  }

  /** ★ 云密度纹理（alpha = 遮盖度）：供特效做噪声源，只读不改 */
  getDensityTexture(): THREE.Texture {
    return this.curTex;
  }

  /** 把当前合成帧（cur）拷入 prevRT 冻结（供 crossfade 起点） */
  private freezePrev(): void {
    this.copyMat.uniforms.uTex.value = this.curTex;
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(this.prevRT);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.copyScene, this.copyCamera);
    this.renderer.setRenderTarget(prev);
  }

  /**
   * 每帧推进（按实时 dt）。
   *  · step 频率：地面 2 次/秒、飞行 8 次/秒
   *  · 风场脉冲：固定 8 次/秒（与 step 频率解耦）
   *  · 机身尾流：固定 12 次/秒（仅贴近云层时由外部开启）
   *  · 每次结算后冻结旧帧并开启 prev→cur crossfade
   */
  update(dt: number): void {
    if (dt <= 0 || !isFinite(dt)) return;
    const stepsPerSec = this.flightBoost ? FLIGHT_STEPS_PER_SECOND : STEPS_PER_SECOND;
    const stepDt = 1 / stepsPerSec;

    // ★ 风场平滑逼近目标（停船/落地后自然衰减，不会硬切）
    const wk = Math.min(1, dt * 3);
    this.windX += (this.windTargetX - this.windX) * wk;
    this.windY += (this.windTargetY - this.windY) * wk;
    const windMag = Math.hypot(this.windX, this.windY);

    // 随机注入（创造新云团）
    this.injectTimer += dt;
    if (this.injectTimer >= INJECT_INTERVAL) {
      this.injectTimer = 0;
      this.injectPuff();
      if (Math.random() < 0.35) this.injectPuff();
    }

    // ★ 风场脉冲：固定 8Hz 落盘（只改速度、不改颜色）
    this.windInjectAccum += dt;
    const windStep = 1 / WIND_INJECT_RATE;
    while (this.windInjectAccum >= windStep) {
      this.windInjectAccum -= windStep;
      if (windMag > WIND_MIN_PX) {
        const ang = Math.random() * Math.PI * 2;
        const rr = Math.sqrt(Math.random()) * 0.5;
        const jitter = 0.5 + Math.random() * 0.5;
        this.solver.applyVelocityImpulse(
          { x: 0.5 + Math.cos(ang) * rr, y: 0.5 + Math.sin(ang) * rr },
          0.08 + Math.random() * 0.07,
          { x: this.windX * jitter, y: this.windY * jitter },
        );
      }
    }

    // ★ 机身尾流：固定 12Hz 落盘
    if (this.wakeActive) {
      this.wakeAccum += dt;
      const wakeStep = 1 / WAKE_RATE;
      while (this.wakeAccum >= wakeStep) {
        this.wakeAccum -= wakeStep;
        this.applyWake();
      }
    } else {
      this.wakeAccum = 0;
    }

    // 结算：累积够一个 step → 冻结旧帧 → 结算新帧 → 重启 crossfade
    this.stepAccum += dt;
    let didStep = false;
    while (this.stepAccum >= stepDt) {
      this.stepAccum -= stepDt;
      this.freezePrev();          // ① 旧帧冻结进 prev
      // 复用 FluidSolver 现有速度缩放 pass：阻尼不作用于 HSLA 云密度。
      this.solver.config.velocityScale = velocityRetention(stepDt);
      this.solver.step(stepDt);   // ② 结算新帧
      didStep = true;
      this.blendProgress = 0;     // ③ 过渡重启：prev → cur
    }
    if (didStep) this.solver.composite();

    // 每帧推进过渡进度（结算后才需走；最高封到 1）
    this.blendProgress = Math.min(1, this.blendProgress + dt / stepDt);
  }

  /** ★ 尾流落盘：中心一口 + 沿反速度方向拖两段（连成一条尾迹） */
  private applyWake(): void {
    const s = this.solver;
    s.applyVelocityImpulse(
      { x: this.wakeU, y: this.wakeV }, this.wakeR,
      { x: this.wakeVX, y: this.wakeVY },
    );
    // 偏移换算：px/s ÷ 512 = UV/s → 乘 0.22s ≈ 0.22 秒前的尾迹位置
    const pu = (this.wakeVX / 512) * 0.22;
    const pv = (this.wakeVY / 512) * 0.22;
    s.applyVelocityImpulse(
      { x: this.wakeU - pu, y: this.wakeV - pv }, this.wakeR * 0.8,
      { x: this.wakeVX * 0.7, y: this.wakeVY * 0.7 },
    );
    s.applyVelocityImpulse(
      { x: this.wakeU - pu * 2, y: this.wakeV - pv * 2 }, this.wakeR * 0.6,
      { x: this.wakeVX * 0.45, y: this.wakeVY * 0.45 },
    );
  }

  /** 旧帧纹理（crossfade 起点） */
  getPrevTexture(): THREE.Texture {
    return this.prevRT.texture;
  }

  /** 当前帧纹理（crossfade 终点 = solver 实时合成） */
  getCurrentTexture(): THREE.Texture {
    return this.curTex;
  }

  /** 过渡进度 0..1（每帧插值权重） */
  getBlend(): number {
    return this.blendProgress;
  }

  /** 清场并重置 + 预置云团（抖动网格铺一层中等云量） */
  reset(): void {
    this.injectTimer = 0;
    this.stepAccum = 0;
    this.blendProgress = 1;
    this.windTargetX = 0;
    this.windTargetY = 0;
    this.windX = 0;
    this.windY = 0;
    this.windInjectAccum = 0;
    this.wakeActive = false;
    this.wakeAccum = 0;
    this.solver.reset();
    // 重置后立即把空/初帧冻结为 prev，并更新 cur 引用
    this.curTex = this.solver.getCompositeTexture()!;
    this.freezePrev();
    for (let gx = 0; gx < PRESEED_GRID; gx++) {
      for (let gy = 0; gy < PRESEED_GRID; gy++) {
        const px = (gx + 0.5 + (Math.random() - 0.5) * 0.8) / PRESEED_GRID;
        const py = (gy + 0.5 + (Math.random() - 0.5) * 0.8) / PRESEED_GRID;
        this.solver.queueInjection({
          enabled: true,
          position: { x: px, y: py },
          radius: 0.07 + Math.random() * 0.06, // 0.07~0.13
          velocity: { x: (Math.random() - 0.5) * 26, y: (Math.random() - 0.5) * 12 },
          // 中性白（不依赖入场瞬间的 hour）
          color: [DAY_TINT[0], DAY_TINT[1], DAY_TINT[2], CLOUD_ALPHA],
          rate: 0.65 + Math.random() * 0.25,
        });
      }
    }
  }

  dispose(): void {
    this.solver.dispose();
    this.prevRT.dispose();
    this.copyMat.dispose();
    (this.copyQuad.geometry as THREE.BufferGeometry).dispose();
    this.copyScene.clear();
  }
}
