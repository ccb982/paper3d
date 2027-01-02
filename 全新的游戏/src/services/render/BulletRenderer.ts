// ============================================================
// BulletRenderer —— 3D 子弹渲染器（InstancedMesh 一次 draw call）
// ============================================================
// 输入：离屏纹理（BulletVisual.getTexture）+ 实体快照（位置/速度/激活）。
// 输出：InstancedMesh（capacity 个实例），每帧从快照写入 instance matrix。
//
// 实例变换（全部折叠进矩阵，无逐帧覆盖残留）：
//   - 长轴（纹理上端 = 弹头）沿【水平飞行方向】（速度 XZ 投影；零速保持上次）
//   - 弹头锚点：quad 中心沿 -v 回移半高 → 弹头压在实体位置（碰撞点）
//   - 平面法线 = 世界 up（恒水平躺平，不随相机转）
// 绘制方式（材质/实例化）完全自决，不知道纹理是怎么烘焙出来的。

import { simNow } from '../SimClock';
import * as THREE from 'three';
import { BulletEntity } from '../combat/BulletEntity';

/** 渲染器消费的实体快照（纯数据，不持有实体） */
export interface BulletInstanceSource {
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  isActive: boolean;
}

/** 构造参数：实例世界尺寸 + 可选的「平面纹理三角拆分」 */
export interface BulletRendererOptions {
  width: number;
  height: number;
  /** ★ 平面三角拆分：把 1×1 四边形细分成三角网格，在顶点着色器里做
   *  尾焰摆动/拉伸（火焰、烟雾类弹体）。缺省 = 单四边形（原行为不变）。 */
  subdiv?: { segX: number; segY: number };
}

/** ★ 顶点着色器（普通单四边形：不做任何形变） */
const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    // ★ 必须手动应用实例矩阵（three 对 ShaderMaterial 不自动乘 instanceMatrix，
    //   否则所有实例都画在几何原点）
    vec3 pos = (instanceMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

/** ★ 顶点着色器（三角拆分形变版）：尾部权重 w 沿 +Y→-Y 增大，
 *  局部 X/Z 双轴正弦摆动 + 尾端纵向拉伸 + 尾端收窄 → 火焰舌状轮廓。 */
const VERTEX_SHADER_DEFORM = /* glsl */ `
  attribute float aSeed;
  uniform float uTime;
  uniform float uDeformAmp;
  uniform float uDeformFreq;
  uniform float uDeformSpeed;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 p = position;
    // 纹理 row0 = 弹头（映射到局部 +Y）⇒ uv.y=1 是头、0 是尾
    float w = 1.0 - clamp(uv.y, 0.0, 1.0);
    w *= w; // 越靠尾越夸张，弹头不动
    float t = uTime * uDeformSpeed + aSeed * 6.2831853;
    // 横向（局部 X）双频摆动：火舌左右扭曲
    float sway = sin(uv.y * uDeformFreq + t)
               + 0.45 * sin(uv.y * uDeformFreq * 2.17 - t * 1.63);
    p.x += sway * uDeformAmp * w;
    // 法线方向（局部 Z）起伏：平面离面抖动（billboard 看向相机时最明显）
    p.z += cos(uv.y * uDeformFreq * 1.37 + t * 1.21) * uDeformAmp * 0.75 * w;
    // 尾端纵向伸缩：拉出长短不一的尾焰
    p.y -= w * uDeformAmp * 1.6 * (0.5 + 0.5 * sin(t * 1.7 + uv.x * 2.0));
    // 尾端轮廓收窄（三角网格才能做的"收尖"）
    p.x *= 1.0 - w * 0.30;
    vec3 pos = (instanceMatrix * vec4(p, 1.0)).xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uTex;
  uniform float uTime;
  uniform float uDistortEnabled;
  uniform float uDistortAmplitude;
  uniform float uDistortFrequency;
  uniform float uDistortSpeed;
  uniform float uDistortRotation;
  uniform float uTexRotation;
  uniform float uFadeAlpha;
  varying vec2 vUv;

  void main() {
    // 纹理数据 row0=顶部（烘焙约定）→ vUv 左下原点，翻转 v
    vec2 texUV = vec2(vUv.x, 1.0 - vUv.y);
    // ★ 纹理旋转（只走 Z 轴 = 平面法线）：2D UV 旋转，与底图变换语义一致
    if (abs(uTexRotation) > 0.001) {
      float cosR = cos(uTexRotation);
      float sinR = sin(uTexRotation);
      vec2 d = texUV - 0.5;
      texUV = vec2(d.x * cosR - d.y * sinR, d.x * sinR + d.y * cosR) + 0.5;
    }
    // ★ 呼吸式扭曲（UV 空间，与 FTXQuad 一致；烘焙时已关闭，这里统一应用）
    if (uDistortEnabled > 0.5) {
      float time = uTime;
      float cosDR = cos(uDistortRotation);
      float sinDR = sin(uDistortRotation);
      vec2 dUv = texUV - 0.5;
      vec2 rotUv = vec2(
        dUv.x * cosDR - dUv.y * sinDR,
        dUv.x * sinDR + dUv.y * cosDR
      );
      rotUv += 0.5;
      float amplitude = uDistortAmplitude * (0.5 + 0.5 * sin(time * 0.4));
      float frequency = uDistortFrequency;
      float phase = time * uDistortSpeed + 0.5 * sin(time * 0.3);
      float offsetX = amplitude * sin(frequency * rotUv.y + phase);
      rotUv.x += offsetX;
      float secondaryAmp = amplitude * 0.3;
      float secondaryFreq = frequency * 1.8;
      float secondaryPhase = time * 2.5;
      rotUv.x += secondaryAmp * sin(secondaryFreq * rotUv.y + secondaryPhase);
      vec2 backUv = rotUv - 0.5;
      texUV = vec2(
        backUv.x * cosDR + backUv.y * sinDR,
        -backUv.x * sinDR + backUv.y * cosDR
      );
      texUV += 0.5;
    }
    if (texUV.x < 0.0 || texUV.x > 1.0 || texUV.y < 0.0 || texUV.y > 1.0) discard;
    vec4 c = texture2D(uTex, texUV);
    if (c.a < 0.5) discard;
    gl_FragColor = vec4(c.rgb, c.a * uFadeAlpha);
  }
`;

export class BulletRenderer {
  private mesh: THREE.InstancedMesh;
  private material: THREE.ShaderMaterial;
  private matrices: Float32Array;
  /** 每实例上次速度方向（零速保持，基类 resolveFlightDirection 消费） */
  private dirs: Float32Array;
  private readonly capacity: number;
  /** 实例世界尺寸（宽/高，由 BulletEntity.computeWorldSize 提供） */
  private readonly size: { width: number; height: number };

  constructor(
    scene: THREE.Scene,
    capacity: number,
    private readonly opts: BulletRendererOptions,
  ) {
    this.capacity = capacity;
    this.size = { width: opts.width, height: opts.height };
    this.matrices = new Float32Array(capacity * 16);
    this.dirs = new Float32Array(capacity * 3);

    this.material = new THREE.ShaderMaterial({
      vertexShader: opts.subdiv ? VERTEX_SHADER_DEFORM : VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms: {
        uTex: { value: null as unknown as THREE.Texture },
        uTime: { value: 0 },
        uDistortEnabled: { value: 0 },
        uDistortAmplitude: { value: 0.06 },
        uDistortFrequency: { value: 5.0 },
        uDistortSpeed: { value: 1.2 },
        uDistortRotation: { value: 0 },
        uTexRotation: { value: 0 },
        uFadeAlpha: { value: 1 },
        // ★ 三角拆分形变参数（单四边形路径不读，留默认值即可）
        uDeformAmp: { value: 0.16 },
        uDeformFreq: { value: 6.0 },
        uDeformSpeed: { value: 3.2 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    const geometry = opts.subdiv
      ? new THREE.PlaneGeometry(1, 1, opts.subdiv.segX, opts.subdiv.segY)
      : new THREE.PlaneGeometry(1, 1);
    if (opts.subdiv) {
      // ★ 每实例随机相位（确定性取模 → 不同子弹的火焰不同步）
      const seeds = new Float32Array(capacity);
      for (let i = 0; i < capacity; i++) seeds[i] = (i * 0.6180339887498949) % 1;
      geometry.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    }

    this.mesh = new THREE.InstancedMesh(
      geometry,
      this.material,
      capacity,
    );
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // World water/transparent depth is composed per pixel by RenderManager.
    scene.add(this.mesh);

    // 初始全部隐藏（scale 0）
    this.matrices.fill(0);
    this.mesh.instanceMatrix.array.set(this.matrices);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** A different scene owns its own instance matrices/material, but borrows the
   * same baked texture, dimensions and authored UV transforms. */
  forkScene(scene:THREE.Scene,capacity:number):BulletRenderer{
    const sibling=new BulletRenderer(scene,capacity,this.opts);
    for(const key of Object.keys(this.material.uniforms)){
      if(sibling.material.uniforms[key])sibling.material.uniforms[key].value=this.material.uniforms[key].value;
    }
    return sibling;
  }

  /** ★ 设置采样纹理（离屏烘焙结果；null = 不渲染） */
  setTexture(tex: THREE.Texture | null): void {
    this.material.uniforms.uTex.value = tex;
  }

  /** ★ 呼吸式扭曲参数（素材包 per_frame_data；无 = 关闭） */
  setDistort(opts: { enabled: boolean; amplitude: number; frequency: number; speed: number; rotation: number }): void {
    const u = this.material.uniforms;
    u.uDistortEnabled.value = opts.enabled ? 1 : 0;
    u.uDistortAmplitude.value = opts.amplitude;
    u.uDistortFrequency.value = opts.frequency;
    u.uDistortSpeed.value = opts.speed;
    u.uDistortRotation.value = opts.rotation;
  }

  /** ★ 纹理旋转（rad，绕平面法线 Z 轴；素材包底图变换参数） */
  setTextureRotation(rad: number): void {
    this.material.uniforms.uTexRotation.value = rad;
  }

  /**
   * ★ 每帧同步：实体快照 → instance matrix（单次 draw call 的输入）。
   * 全部朝向/锚点/矩阵逻辑 = BulletEntity 基类公共函数：
   *   resolveFlightDirection（零速保持上次）→ computeRenderTransform
   *   （头尾轴 = 速度 3D 共线 + 滚转到面积最大）→ writeRenderMatrix（零分配写入）。
   */
  sync(sources: ArrayLike<BulletInstanceSource>, camera: THREE.Camera): void {
    this.material.uniforms.uTime.value = simNow();
    const m = this.matrices;
    const camPos = camera.position;
    for (let i = 0; i < this.capacity; i++) {
      const o = i * 16;
      const src = sources[i];
      if (!src || !src.isActive) {
        m[o] = m[o + 1] = m[o + 2] = m[o + 3] = 0;
        m[o + 4] = m[o + 5] = m[o + 6] = m[o + 7] = 0;
        m[o + 8] = m[o + 9] = m[o + 10] = m[o + 11] = 0;
        m[o + 12] = m[o + 13] = m[o + 14] = m[o + 15] = 0;
        continue;
      }
      // ★ 基类函数：零速保持上次方向（3D，反弹/静止无跳变）
      const last = { x: this.dirs[i * 3], y: this.dirs[i * 3 + 1], z: this.dirs[i * 3 + 2] };
      const dir = BulletEntity.resolveFlightDirection(src.velocity, last);
      this.dirs[i * 3] = dir.x; this.dirs[i * 3 + 1] = dir.y; this.dirs[i * 3 + 2] = dir.z;
      // ★ 基类函数：头尾轴 + 滚转 + 弹头锚点 + 缩放 → 零分配写入矩阵
      BulletEntity.writeRenderMatrix(m, o, src.position, dir, camPos, this.size);
    }
    this.mesh.instanceMatrix.array.set(this.matrices);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.parent?.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}
