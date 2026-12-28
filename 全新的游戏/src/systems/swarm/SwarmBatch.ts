// ============================================================
// SwarmBatch —— 远层代理批量渲染（《RTS架构.md》§6）
// ============================================================
// 每兵种一张图集（前/后两帧；base+residual 在 CPU 按 FTXQuad 同款公式烘焙），
// 一个 InstancedMesh 画完该兵种全部代理（draw call = 兵种数；当前 11 兵种 ≈ 11 次）。
// ★ 兵种数增长的成本 = 每兵种 1 张图集纹理 + 1 个 InstancedMesh(AGENT_CAPACITY=256)
//   + 2 个 Float32Array(256) 属性（≈ 每兵种几十 KB 显存）；11 兵种仍远低于瓶颈，
//   但**别再往"几十兵种"走**——真到那一步应改多兵种共享图集 + 单 InstancedMesh。
// 放弃 residual 动态/流体/受击染色（L2/L1 视觉底线：半频动画 / 冻结帧）。
// ============================================================

import * as THREE from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import type { AgentPool } from './AgentPool';
import { AGENT_CAPACITY, AIR_BOB_AMP, AIR_BOB_RATE, AIR_ALTITUDE_DEFAULT, AIR_TERRAIN_CLEAR } from './AgentPool';
import { LOD_MAX_DIST, fadeForDistance, type Visibility } from '../../services/visibility';
import { autoGroundSinkFrac } from '../../services/fx/groundSink';
import { compositeHslResidualToRgba } from '../../fx/tex/ftxComposite';

interface MobBatch {
  mesh: THREE.InstancedMesh;
  tiles: THREE.InstancedBufferAttribute;
  /** ★ 受击白闪（0~1；命中置 1，指数衰减） */
  flash: THREE.InstancedBufferAttribute;
  /** ★ 距离渐隐（0~1；与实体同一口径 fadeForDistance；逐实例） */
  fade: THREE.InstancedBufferAttribute;
  textureBias:THREE.InstancedBufferAttribute;
  /** 贴图高宽比（h/w；实例缩放用） */
  aspect: number;
  /** ★ 接地补偿（世界单位；配置值；0 = 用自动余量） */
  sink: number;
  /** ★ 自动接地余量（帧高比例；按实例高度折算世界下沉） */
  sinkFrac: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _axisY = new THREE.Vector3(0, 1, 0);

/** 整帧透明检测（背面帧缺失的常见形态；构建期一次，成本可忽略） */
function isEmptyImage(img: ImageData): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 0) return false;
  }
  return true;
}

/** 单帧烘焙为 RGBA8（base 为 HSL Float32；residual 为 Uint8 偏移）
 *  ★ 合成转调唯一真源；alpha 口径 = continuous（图集要保留抗锯齿边缘） */
function bakeFrame(asset: FrameAssetSource, frameIndex: number): ImageData | null {
  const pair = asset.getFramePair(frameIndex);
  const base = pair?.base?.image as unknown as
    | { data?: Float32Array | Uint8Array; width: number; height: number }
    | undefined;
  if (!base?.data) return null;
  const res = pair?.residual?.image as unknown as
    | { data?: Uint8Array; width: number; height: number }
    | undefined;
  const w = base.width, h = base.height;
  const data = compositeHslResidualToRgba(base.data, res?.data ?? null, w, h, {
    alpha: 'continuous',
  });
  return new ImageData(data, w, h);
}

const VERT = /* glsl */ `
  attribute float aTile;
  attribute float aFlash;
  attribute float aFade;
  attribute float aTextureBias;
  varying float vTextureBias;
  uniform vec4 uTiles[2];
  varying vec2 vUv;
  varying float vFlash;
  varying float vFade;
  void main() {
    vec4 t = uTiles[0];
    if (aTile > 0.5) t = uTiles[1];
    vUv = t.xy + uv * t.zw;
    vFlash = aFlash;
    vFade = aFade;
    vTextureBias=aTextureBias;
    vec3 transformed = position;
    #ifdef USE_INSTANCING
      gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(transformed, 1.0);
    #else
      gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
    #endif
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D uAtlas;
  varying float vTextureBias;
  varying vec2 vUv;
  varying float vFlash;
  varying float vFade;
  void main() {
    vec4 c = texture2D(uAtlas, vUv, vTextureBias);
    if (c.a < 0.5) discard;
    // ★ 受击白闪（P3）：朝白混色，0 无效果
    c.rgb = mix(c.rgb, vec3(1.0, 0.92, 0.85), clamp(vFlash, 0.0, 1.0) * 0.85);
    // ★ 距离渐隐（2026-11-07 架构重构）：与实体 FTXQuad.setFade 同一口径
    //   （services/visibility.ts 的 fadeForDistance，连续插值）。
    //   ★ 为什么需要：代理层原先**完全不渐隐** ⇒ 实体在 110m 降格成代理时，
    //   代理以「全不透明」突然出现 = 用户反馈的「再远一点敌人会突然明显」。
    gl_FragColor = vec4(c.rgb, c.a * vFade);
  }
`;

// ---- 远层代理血条（实例化单 draw call；与世界实体血条同尺寸/同位置/同配色） ----
// 前景条在片元里按 aRatio 左端收缩（等价 HealthBar 的 fg.scale.x），暗底常驻。
const BAR_VERT = /* glsl */ `
  attribute float aRatio;
  attribute float aFade;
  varying vec2 vUv;
  varying float vRatio;
  varying float vFade;
  void main() {
    vUv = uv;
    vRatio = aRatio;
    vFade = aFade;
    #ifdef USE_INSTANCING
      gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    #else
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    #endif
  }
`;

const BAR_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying float vRatio;
  varying float vFade;
  void main() {
    float filled = step(vUv.x, vRatio);              // 左端锚定：比例越小越靠左收缩
    vec3 col = mix(vec3(0.10, 0.10, 0.12), vec3(1.0, 0.20, 0.20), filled);
    // ★ 距离渐隐（与贴片同口径；避免远处血条比贴片更显眼）
    gl_FragColor = vec4(col, mix(0.62, 0.92, filled) * vFade);
  }
`;

export class SwarmBatch {
  /** 与 assets 一一对应（烘焙失败 = null，保持 mobIndex 映射） */
  private mobs: (MobBatch | null)[] = [];
  /** ★ 远层代理血条（单 InstancedMesh = 1 draw call；所有兵种共用） */
  private bars: THREE.InstancedMesh | null = null;
  private barRatio: THREE.InstancedBufferAttribute | null = null;
  /** ★ 血条距离渐隐（逐实例；与贴片同口径） */
  private barFade: THREE.InstancedBufferAttribute | null = null;
  private barCount = 0;
  // Mobile distant stationary proxies reuse ground samples briefly. Slot uid detects swap-remove.
  private readonly groundUid=new Uint32Array(AGENT_CAPACITY);
  private readonly groundX=new Float32Array(AGENT_CAPACITY);
  private readonly groundZ=new Float32Array(AGENT_CAPACITY);
  private readonly groundY=new Float32Array(AGENT_CAPACITY);
  private readonly groundAtTime=new Float64Array(AGENT_CAPACITY).fill(-Infinity);

  constructor(scene: THREE.Scene, assets: FrameAssetSource[], sinks: number[] = []) {
    for (let ai = 0; ai < assets.length; ai++) {
      const asset = assets[ai];
      // 帧位：0=前 / 1=后（缺省回退第 0 帧）
      const iFront = asset.resolveFrame('前') ?? 0;
      const iBack = asset.resolveFrame('后') ?? iFront;
      const fFront = bakeFrame(asset, iFront);
      if (!fFront) {
        this.mobs.push(null);
        continue;
      }
      // ★ 2026-09-19：背面帧缺失/为空（烘焙失败或整帧透明）→ 回退前帧。
      //   否则代理转身切背面 tile 时整片透明（"绕到背面就看不见 + 闪现"）。
      let fBack = iBack === iFront ? fFront : bakeFrame(asset, iBack);
      if (!fBack || isEmptyImage(fBack)) fBack = fFront;

      const w1 = fFront.width, h1 = fFront.height;
      const w2 = fBack?.width ?? w1, h2 = fBack?.height ?? h1;
      // ★ 远景 mipmap 需要留边（用户 2026-12-01）：正面/背面拼在同一张图上，
      //   不留边的话低 mip 级别会把两格颜色互相渗进去（远景糊成一团）。
      //   四周 + 两格之间各留 PAD 像素，用边缘像素复制填充（不要透明，否则远景色边发黑）。
      const PAD = 8;
      const canvas = document.createElement('canvas');
      canvas.width = PAD * 3 + w1 + w2;
      canvas.height = Math.max(h1, h2) + PAD * 2;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        this.mobs.push(null);
        continue;
      }
      const putTile = (img: ImageData, ox: number, oy: number, w: number, h: number) => {
        ctx.putImageData(img, ox, oy);
        // 左右/上下各复制 1px 边缘到 padding（含四角）
        ctx.drawImage(canvas, ox, oy, 1, h, ox - PAD, oy, PAD, h);
        ctx.drawImage(canvas, ox + w - 1, oy, 1, h, ox + w, oy, PAD, h);
        ctx.drawImage(canvas, ox - PAD, oy, w + PAD * 2, 1, ox - PAD, oy - PAD, w + PAD * 2, PAD);
        ctx.drawImage(canvas, ox - PAD, oy + h - 1, w + PAD * 2, 1, ox - PAD, oy + h, w + PAD * 2, PAD);
      };
      putTile(fFront, PAD, PAD, w1, h1);
      if (fBack) putTile(fBack, PAD + w1 + PAD, PAD, w2, h2);

      const tex = new THREE.CanvasTexture(canvas);
      // ★ 开 mip：远景/缩小采样走 mip 链（近处是放大采样，magFilter 不变、依旧锐利）
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = 2;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = true;

      const material = new THREE.ShaderMaterial({
        uniforms: {
          uAtlas: { value: tex },
          uTiles: {
            value: [
              new THREE.Vector4(PAD / canvas.width, PAD / canvas.height, w1 / canvas.width, h1 / canvas.height),
              new THREE.Vector4((PAD + w1 + PAD) / canvas.width, PAD / canvas.height, w2 / canvas.width, h2 / canvas.height),
            ],
          },
        },
        vertexShader: VERT,
        fragmentShader: FRAG,
        transparent: true,
        depthWrite: true,
        depthTest: true,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -2,
      });

      // ★ 每兵种独立几何（实例属性挂在几何上，不能跨兵种共用）
      const geo = new THREE.PlaneGeometry(1, 1);
      const tiles = new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY), 1);
      tiles.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aTile', tiles);
      const flash = new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY), 1);
      flash.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aFlash', flash);
      // ★ 距离渐隐（2026-11-07）：逐实例 alpha（与实体同一口径 fadeForDistance）
      const fade = new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY), 1);
      fade.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aFade', fade);
      const textureBias=new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY),1);
      textureBias.setUsage(THREE.DynamicDrawUsage);geo.setAttribute('aTextureBias',textureBias);

      const mesh = new THREE.InstancedMesh(geo, material, AGENT_CAPACITY);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      scene.add(mesh);
      // ★ 自动接地：配置缺省时按前帧底部透明余量下沉（治“穿着浮空”）
      const sinkFrac = autoGroundSinkFrac(fFront);   // 每个兵种只算一次（资产级缓存）
      this.mobs.push({ mesh, tiles, flash, fade, textureBias, aspect: h1 / Math.max(1, w1), sink: sinks[ai] ?? 0, sinkFrac });
    }

    // ---- ★ 远层代理血条：单个 InstancedMesh（所有兵种共用 → 1 draw call） ----
    //   远层代理（> L3 升格半径）本身没有 EnemyBase，也就没有 HealthBar；
    //   之前在 35~90m 这段敌人是"打得中但看不见血条"，这里补齐。
    const barGeo = new THREE.PlaneGeometry(1, 1);
    const ratioAttr = new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY), 1);
    ratioAttr.setUsage(THREE.DynamicDrawUsage);
    barGeo.setAttribute('aRatio', ratioAttr);
    // ★ 血条距离渐隐（与贴片同口径；避免远处血条比贴片更显眼）
    const barFadeAttr = new THREE.InstancedBufferAttribute(new Float32Array(AGENT_CAPACITY), 1);
    barFadeAttr.setUsage(THREE.DynamicDrawUsage);
    barGeo.setAttribute('aFade', barFadeAttr);
    const barMat = new THREE.ShaderMaterial({
      vertexShader: BAR_VERT,
      fragmentShader: BAR_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });
    const barMesh = new THREE.InstancedMesh(barGeo, barMat, AGENT_CAPACITY);
    barMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    barMesh.frustumCulled = false;
    barMesh.count = 0;
    barMesh.renderOrder = 20; // 与 HealthBar 同层级（水面 10 之后）
    scene.add(barMesh);
    this.bars = barMesh;
    this.barRatio = ratioAttr;
    this.barFade = barFadeAttr;
  }

  /**
   * ★ 代理贴片世界高度（米）：宽 × 贴图高宽比。
   *  锁定/索敌的躯干高度与渲染同一来源 ⇒ 不会再出现"瞄脚/瞄大腿"。
   */
  worldHeightOf(mobIndex: number, scale: number): number {
    const b = this.mobs[mobIndex];
    return Math.max(0.05, scale) * (b ? b.aspect : 1.6);
  }

  /** 每帧同步：代理 → 各兵种实例矩阵（贴地 + 底部锚点 + yaw + 前后帧）
   *  ★ 同时喂血条实例（camera + 焦点给定时）：只做"视野半径 maxDist 内"的代理，
   *    与实体 LOD（lod3 = 90m 不渲染）同口径 → 远层敌人有血条，但不会全图刷。
   *
   *  ★★ 2026-11-07 架构重构：**代理也做视锥裁剪**（此前完全没有）：
   *    旧实现把池里**所有**代理无条件写进 InstancedMesh（mesh.frustumCulled=false
   *    ⇒ three.js 也不裁）⇒ 屏幕外的代理照画、照占实例槽。
   *    ⇒ 屏幕内分不清「真身」与「远处的代理」，加上升格/降格抖动 ⇒ 视觉闪烁。
   *    现在与实体共用 **同一份 Visibility 判据**（services/visibility.ts）。
   */
  sync(
    pool: AgentPool,
    groundAt: (x: number, z: number, y: number) => number,
    camera?: THREE.Camera,
    focusX = 0,
    focusZ = 0,
    maxDist = LOD_MAX_DIST,
    time = 0,
    vis?: Visibility,
  ): void {
    const counters: number[] = [];
    for (let m = 0; m < this.mobs.length; m++) counters.push(0);
    this.barCount = 0;
    const barMesh = this.bars;
    const barRatio = this.barRatio;
    const maxDist2 = maxDist * maxDist;
    const wantBars = !!camera && !!barMesh && !!barRatio;
    for (let i = 0; i < pool.count; i++) {
      const mob = pool.mobIndex[i];
      const batch = this.mobs[mob];
      if (!batch) continue;
      // ★★ 视锥裁剪（2026-11-07）：**先判可见、再占实例槽**。
      //   关键：counters[mob]++ 必须在判定之后 —— 否则被裁掉的代理会占掉实例槽，
      //   末尾 mesh.count = counters[m] 就会把「空槽」也画出来（错位 + 闪烁）。
      const w = Math.max(0.05, pool.scale[i]);
      const h = w * batch.aspect;
      // ★★ 2026-12-08 收敛：**先距离/视锥，后采样地面/飞行高度**。
      //   高度提示用上一帧的 pool.y（地面/悬停高度都已写回）；被裁掉的代理不再白跑 groundAt。
      const dist=vis?vis.distance(pool.x[i],pool.z[i]):Math.hypot(pool.x[i]-focusX,pool.z[i]-focusZ);
      if (vis) {
        if (dist > maxDist) continue;
        if (!vis.isVisible(pool.x[i], pool.y[i] + h * 0.5, pool.z[i])) continue;
      } else {
        const dxp = pool.x[i] - focusX;
        const dzp = pool.z[i] - focusZ;
        if (dxp * dxp + dzp * dzp > maxDist2) continue;
      }
      const px=pool.x[i],pz=pool.z[i],py=pool.y[i],uid=pool.swarmUid[i];
      const reuse=MOBILE_RUNTIME&&dist>50&&pool.isAir[i]!==1&&this.groundUid[i]===uid&&
        this.groundX[i]===px&&this.groundZ[i]===pz&&this.groundY[i]===py&&time-this.groundAtTime[i]<.12;
      const gy=reuse?this.groundY[i]:groundAt(px,pz,py);
      if(MOBILE_RUNTIME&&!reuse&&pool.isAir[i]!==1){this.groundUid[i]=uid;this.groundX[i]=px;this.groundZ[i]=pz;this.groundY[i]=Math.fround(gy);this.groundAtTime[i]=time;}
      // ★ 空中层（2026-09-18）：飞行兵**不贴地** —— 以地表高 + 悬停高度（+ 个体相位错开的
      //   上下浮动）定位；地面兵照旧贴地回写（渲染与逻辑同源）。
      //   ★ 浮动相位用 pool.phase（0~1 个体随机），同一批飞兵不会整齐上下摆。
      let baseY = gy;
      if (pool.isAir[i] === 1) {
        // ★ 飞行自由高度 + **地形净空**（用户定 2026-09-26）：巡航高度世界系保持，
        //   但至少高出顶层地表 AIR_TERRAIN_CLEAR（平缓地形不抖；越崖不穿墙）。
        const alt = pool.altitude[i] > 0 ? pool.altitude[i] : AIR_ALTITUDE_DEFAULT;
        if (pool.airCruiseY[i] === 0) pool.airCruiseY[i] = gy + alt;
        const gyAhead = groundAt(pool.x[i] + pool.dirX[i] * 3, pool.z[i] + pool.dirZ[i] * 3, pool.y[i]);
        baseY = Math.max(pool.airCruiseY[i], Math.max(gy, gyAhead) + AIR_TERRAIN_CLEAR)
          + Math.sin(time * AIR_BOB_RATE + pool.phase[i] * 6.2831853) * AIR_BOB_AMP;
      }
      pool.y[i] = baseY;
      const idx = counters[mob]++;
      // ★ 接地补偿：底透明余量 → 实例整体下沉（与 L3 实体 FTXQuad.setGroundSink 同口径）
      const sinkWorld = batch.sink > 0 ? batch.sink : batch.sinkFrac * h;
      _p.set(pool.x[i], baseY + h / 2 - sinkWorld, pool.z[i]);
      _q.setFromAxisAngle(_axisY, pool.yaw[i]);
      _s.set(w, h, 1);
      _m.compose(_p, _q, _s);
      batch.mesh.setMatrixAt(idx, _m);
      batch.tiles.setX(idx, pool.facingBack[i]);
      batch.flash.setX(idx, pool.flash[i]);
      // ★ 距离渐隐（与实体同一口径：fadeForDistance）
      const fade = vis ? fadeForDistance(dist) : 1;
      batch.fade.setX(idx, fade);
      batch.textureBias.setX(idx,MOBILE_RUNTIME?Math.min(2,Math.max(0,(dist-35)/35)):0);

      // ---- 血条实例（世界实体 HealthBar 同款：宽 0.8×体型、高 0.1、
      //      中心 = 贴片顶端 + 0.4；billboard = 相机朝向） ----
      if (wantBars) {
        const bdx = pool.x[i] - focusX;
        const bdz = pool.z[i] - focusZ;
        if (bdx * bdx + bdz * bdz <= maxDist2) {
          const bi = this.barCount++;
          _p.set(pool.x[i], baseY + h + 0.4 - batch.sink, pool.z[i]);
          _q.copy((camera as THREE.Camera).quaternion);
          _s.set(w * 0.8, 0.1, 1);
          _m.compose(_p, _q, _s);
          barMesh!.setMatrixAt(bi, _m);
          const mx = pool.maxHp[i];
          const hpv = pool.hp[i];
          // ★ 兜底：maxHp 未写（0/NaN）→ 显示满条而不是空条（否则"创建时血条全空"）
          const ratio = mx > 0 && Number.isFinite(hpv) ? Math.max(0, Math.min(1, hpv / mx)) : 1;
          barRatio!.setX(bi, ratio);
          this.barFade?.setX(bi, fade);
        }
      }
    }
    for (let m = 0; m < this.mobs.length; m++) {
      const b = this.mobs[m];
      if (!b) continue;
      b.mesh.count = counters[m];
      b.mesh.instanceMatrix.needsUpdate = true;
      b.tiles.needsUpdate = true;
      b.flash.needsUpdate = true;
      b.fade.needsUpdate = true;
      b.textureBias.needsUpdate=true;
    }
    if (barMesh) {
      barMesh.count = this.barCount;
      if (this.barCount > 0) {
        barMesh.instanceMatrix.needsUpdate = true;
        barRatio!.needsUpdate = true;
        if (this.barFade) this.barFade.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const b of this.mobs) {
      if (!b) continue;
      b.mesh.geometry.dispose();
      const mat = b.mesh.material as THREE.ShaderMaterial;
      (mat.uniforms.uAtlas.value as THREE.Texture)?.dispose();
      mat.dispose();
      b.mesh.parent?.remove(b.mesh);
    }
    this.mobs.length = 0;
    if (this.bars) {
      this.bars.geometry.dispose();
      (this.bars.material as THREE.Material).dispose();
      this.bars.parent?.remove(this.bars);
      this.bars = null;
      this.barRatio = null;
      this.barCount = 0;
    }
  }
}
