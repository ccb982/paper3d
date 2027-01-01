// ============================================================
// CoverRenderer —— 城墙/墙渲染器（程序化灰砖；城墙留射击孔、墙实心）
// ============================================================
// 与 CoverEntity 的复合碰撞体**同布局**（下段 / 上段 / 左右立柱；中间留竖向射击孔）：
//   城墙：物理上只有穿过孔带才能打到后方，视觉上也是同一面"带孔砖墙"；墙：整面实心。
// 建造插值：group.scale.y 由 buildProgress 驱动（地基 → 逐渐长高）。
// 贴图：程序化灰色砖块（模块级缓存，所有掩体共享一张）。
// ============================================================

import * as THREE from 'three';
import { frostSurface } from './BlizzardWeather';
import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { FxRendererBase } from './FxRendererBase';
import { loadFtxCached } from '../fx/AssetCache';
import { compositeFrameToCanvas } from '../item/BasicMaterialsIcons';

/** ★ 背面道具图标贴图缓存（按 URL；异步加载完成后回填材质） */
const _iconTexCache = new Map<string, THREE.CanvasTexture>();
function loadIconTexture(url: string, onReady: (tex: THREE.CanvasTexture) => void): void {
  const cached = _iconTexCache.get(url);
  if (cached) { onReady(cached); return; }
  loadFtxCached(url)
    .then((asset) => {
      const canvas = compositeFrameToCanvas(asset, 0);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      _iconTexCache.set(url, tex);
      onReady(tex);
    })
    .catch((err) => console.warn(`[CoverRenderer] 背面图标载入失败: ${url}`, err));
}

import { SLAB_H, COVER_W, COVER_H, COVER_T, COVER_SLIT_W, COVER_SLIT_Y0, COVER_SLIT_Y1 } from '../../config/coverGeometry';
export { COVER_W, COVER_H, COVER_T, COVER_SLIT_W, COVER_SLIT_Y0, COVER_SLIT_Y1 } from '../../config/coverGeometry';

/** 程序化灰砖贴图（模块级缓存；所有掩体/掩体弹共享） */
let _brickTex: THREE.CanvasTexture | null = null;
export function coverBrickTexture(): THREE.CanvasTexture {  if (_brickTex) return _brickTex;
  // PC 和手机统一真实 128²，避免手机在此基础上二次降采样。
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  if (ctx) {
    // 底：水泥灰
    ctx.fillStyle = '#8b9096';
    ctx.fillRect(0, 0, S, S);
    // 砖块（错缝）+ 深灰勾缝
    const rows = 8;
    const bh = S / rows;
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * (S / 8);
      for (let x = -S / 8; x < S; x += S / 4) {
        const bx = x + off + 1;
        const by = r * bh + 1;
        const bw = S / 4 - 2;
        const bhh = bh - 2;
        const shade = 128 + Math.floor(Math.random() * 26);
        ctx.fillStyle = `rgb(${shade},${shade + 3},${shade + 7})`;
        ctx.fillRect(bx, by, bw, bhh);
        // 砖面噪点（旧化）
        ctx.fillStyle = 'rgba(60,62,66,0.16)';
        for (let k = 0; k < (MOBILE_RUNTIME?0:10); k++) {
          ctx.fillRect(bx + Math.random() * bw, by + Math.random() * bhh, 1, 1);
        }
      }
    }
    // 勾缝线
    ctx.strokeStyle = 'rgba(52,55,60,0.55)';
    ctx.lineWidth = 1;
    for (let r = 0; r <= rows; r++) {
      ctx.beginPath();
      ctx.moveTo(0, r * bh);
      ctx.lineTo(S, r * bh);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  _brickTex = tex;
  return tex;
}

// ============================================================
// ★★ 掩体合批第一步（2026-12-13）：盒体合并 + 材质共享
// ============================================================
// 旧实现：每个掩体 = 1 个 Group + 4 个 Box Mesh（下段/上段/双立柱）+ 1 张海报
//   ⇒ 单个掩体最多 **5 次绘制**；实测 124 个掩体时，掩体是 329 个 draw 里最大的一项
//   （远超地形：49 chunk × 2）。
// 现在：4 个盒子在构建期合并成**一份模块级共享几何**（布局与碰撞体完全一致），
//   砖材质也改成模块级共享 ⇒ 每个掩体 1 次盒体绘制 +（可选）1 次海报。
//   ★ 只改"怎么画"，不改位置/朝向/建造插值/视锥判据/碰撞的任何语义。
// ============================================================
let _slitGeo: THREE.BufferGeometry | null = null;
let _solidGeo: THREE.BufferGeometry | null = null;
let slabGeometry: THREE.BufferGeometry | undefined;
function floorGeometry(): THREE.BufferGeometry {
  if(slabGeometry)return slabGeometry;
  const g=new THREE.BoxGeometry(COVER_W,SLAB_H,COVER_W).translate(0,SLAB_H/2,0);
  const {normal,uv}=g.attributes;
  for(let i=0;i<uv.count;i++){
    // 立面沿用墙砖实际尺度，顶面和底面均有完整石砖铺装。
    uv.setXY(i,uv.getX(i),uv.getY(i)*(normal.getY(i) ? COVER_W : SLAB_H)/COVER_H);
  }
  slabGeometry=g;
  return g;
}

/** 按盒体清单合并成一份几何（position/normal/uv + index；BoxGeometry 24 顶点/36 索引） */
function buildCoverGeometry(slit: boolean): THREE.BufferGeometry {
  const parts: { w: number; h: number; x: number; y: number }[] = [];
  if (!slit) {
    // 实心墙（土木老姐）：整面
    parts.push({ w: COVER_W, h: COVER_H, x: 0, y: COVER_H / 2 });
  } else {
    // 与碰撞体同布局：下段 / 上段 / 左右立柱（中间 = 射击孔）
    parts.push({ w: COVER_W, h: COVER_SLIT_Y0, x: 0, y: COVER_SLIT_Y0 / 2 });
    parts.push({ w: COVER_W, h: COVER_H - COVER_SLIT_Y1, x: 0, y: (COVER_SLIT_Y1 + COVER_H) / 2 });
    const pillarW = (COVER_W - COVER_SLIT_W) / 2;
    const midY = (COVER_SLIT_Y0 + COVER_SLIT_Y1) / 2;
    parts.push({ w: pillarW, h: COVER_SLIT_Y1 - COVER_SLIT_Y0, x: -(COVER_SLIT_W / 2 + pillarW / 2), y: midY });
    parts.push({ w: pillarW, h: COVER_SLIT_Y1 - COVER_SLIT_Y0, x: +(COVER_SLIT_W / 2 + pillarW / 2), y: midY });
  }
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  let base = 0;
  for (const p of parts) {
    const g = new THREE.BoxGeometry(p.w, p.h, COVER_T);
    const gp = g.attributes.position as THREE.BufferAttribute;
    const gn = g.attributes.normal as THREE.BufferAttribute;
    const gu = g.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      pos.push(gp.getX(i) + p.x, gp.getY(i) + p.y, gp.getZ(i));
      nor.push(gn.getX(i), gn.getY(i), gn.getZ(i));
      uv.push(gu.getX(i), gu.getY(i));
    }
    const gi = g.index as THREE.BufferAttribute;
    for (let i = 0; i < gi.count; i++) idx.push(gi.getX(i) + base);
    base += gp.count;
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

/** 盒体共享几何（每种类一份；所有掩体复用，dispose 时不释放） */
function coverGeometry(slit: boolean): THREE.BufferGeometry {
  if (slit) {
    if (!_slitGeo) _slitGeo = buildCoverGeometry(true);
    return _slitGeo;
  }
  if (!_solidGeo) _solidGeo = buildCoverGeometry(false);
  return _solidGeo;
}

/** 盒体共享材质（所有掩体同一张砖贴图；dispose 时不释放） */
let _brickMat: THREE.MeshStandardMaterial | null = null;
function coverBrickMaterial(): THREE.MeshStandardMaterial {
  if (_brickMat) return _brickMat;
  _brickMat = new THREE.MeshStandardMaterial({
    map: coverBrickTexture(),
    roughness: 0.92,
    metalness: 0.04,
  });
  frostSurface(_brickMat);
  return _brickMat;
}

// ============================================================
// ★ 海报实例批（2026-12-13 续）：海报是**单向贴在掩体正面**（FrontSide）、
//   不需要单独排序 ⇒ 每种墙型收进 1 个 InstancedMesh。
//   原来是「每掩体 1 个 Plane + 1 个自己 new 的材质」⇒ 124 个掩体 = 124 次绘制
//   + 124 个材质；现在是 **2 次绘制 + 2 个材质**（城墙 3.2 / 墙 3.8 各一份几何）。
//   · 偏移 (0, 2.2, COVER_T/2+0.02) 在构建期烤进几何 ⇒ 海报与盒体共用同一套
//     T·Ry·S；建造时 group.scale.y 的"长高"插值对海报同样生效（和原来做子节点等价）
//   · 可见性 = 置死矩阵（与盒体 group.visible 同步，避免"墙被裁掉海报还飘着"）
// ============================================================
interface PosterBatch {
  mesh: THREE.InstancedMesh;
  cap: number;
  used: number;
  free: number[];
}

type PosterKind = 'slit' | 'solid' | 'slab';
const POSTER_BATCH: Record<PosterKind, PosterBatch | null> = { slit: null, solid: null, slab: null };

function posterBatch(kind: PosterKind, iconUrl: string, scene: THREE.Scene): PosterBatch {
  const hit = POSTER_BATCH[kind];
  if (hit) {
    if (hit.mesh.parent !== scene) scene.add(hit.mesh); // 换场景（重开模式）：挂回去
    return hit;
  }
  const size = kind === 'slit' ? 3.2 : kind === 'slab' ? COVER_W * .9 : 3.8;
  // 脚板为朝上的单张贴花：保持原图比例、不平铺，且仍走共享实例批。
  const geo = new THREE.PlaneGeometry(size, size);
  if (kind === 'slab') {
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, SLAB_H + .012, 0);
  } else geo.translate(0, 2.2, COVER_T / 2 + 0.02);
  const mat = new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0, depthWrite: false, side: THREE.FrontSide,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, 64);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.count = 0;
  // ★ 实例散布在全地图 ⇒ 逐实例由置死矩阵控制（setVisible），不做整体视锥剔除
  mesh.frustumCulled = false;
  // World water/transparent depth is composed per pixel by RenderManager.
  mesh.name = `posterBatch:${kind}`;
  scene.add(mesh);
  loadIconTexture(iconUrl, (tex) => {
    if (kind === 'slab') {
      const aspect = tex.image.width / tex.image.height;
      // 贴花按原图长宽比缩进板面，替换资产时无需修改几何常量。
      geo.scale(Math.min(1, aspect), 1, Math.min(1, 1 / aspect));
    }
    mat.map = tex;
    mat.opacity = 0.96; // 载入完成才显形（未就绪时不出现白方块）
    mat.needsUpdate = true;
  });
  const b: PosterBatch = { mesh, cap: 64, used: 0, free: [] };
  POSTER_BATCH[kind] = b;
  return b;
}

/** 取一个海报槽（优先复用；满了翻倍重建并把旧实例整段拷贝） */
function allocPoster(b: PosterBatch): number {
  const reused = b.free.pop();
  if (reused !== undefined) return reused;
  if (b.used >= b.cap) {
    const cap = b.cap * 2;
    const mesh = new THREE.InstancedMesh(b.mesh.geometry, b.mesh.material, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.instanceMatrix.array.set(b.mesh.instanceMatrix.array as Float32Array);
    mesh.count = b.used;
    mesh.frustumCulled = false;
    mesh.renderOrder = b.mesh.renderOrder;
    mesh.name = b.mesh.name;
    b.mesh.parent?.add(mesh);
    b.mesh.removeFromParent();
    b.mesh.dispose();
    b.mesh = mesh;
    b.cap = cap;
  }
  const slot = b.used++;
  b.mesh.count = b.used;
  return slot;
}

export class CoverRenderer extends FxRendererBase {
  private group: THREE.Group;
  /** 海报实例批 + 槽位（盒体仍是本实例自己的 1 次绘制；-1 = 无海报） */
  private posterBatch: PosterBatch | null = null;
  private posterSlot = -1;
  /** 海报最近一次写入的 [x,y,z,yaw,scaleY,vis]（变化才上传，静止掩体逐帧零成本） */
  private posterSig = new Float32Array([NaN, NaN, NaN, NaN, NaN, NaN]);

  /** @param slit 是否带射击孔（false = 实心墙「墙」）
   *  @param iconUrl 背面道具图标（城墙 = 不许笑 / 墙 = 土木老姐；null = 不放） */
  constructor(scene: THREE.Scene, slit = true, iconUrl: string | null = null, private readonly slab=false) {
    super();
    const g = new THREE.Group();
    this.group = g;
    this.mesh = g as unknown as THREE.Mesh;
    scene.add(g);
    // ★ 盒体：4 个盒子已在构建期合并成共享几何 + 共享砖材质 ⇒ 1 次绘制（原 4 次）
    const body = new THREE.Mesh(slab ? floorGeometry() : coverGeometry(slit), coverBrickMaterial());
    body.name = slab ? 'cover:slab' : slit ? 'cover:slit' : 'cover:solid';
    g.add(body);
    // ★ 道具图标海报（2026-09-19 二次定调：放**正面 +Z，给敌人看**）
    //   ★ 2026-12-13：改为**实例批**（单向贴片、不需要排序）⇒ 全部掩体共用 2 次绘制
    if (iconUrl) {
      const pb = posterBatch(slab ? 'slab' : slit ? 'slit' : 'solid', iconUrl, scene);
      this.posterBatch = pb;
      this.posterSlot = allocPoster(pb);
      this.syncPoster(true);
    }
  }

  /** 把当前变换写进海报实例（可见性/位置/朝向/建造进度任一变化才写） */
  private syncPoster(force = false): void {
    const b = this.posterBatch;
    if (!b || this.posterSlot < 0) return;
    const p = this.group.position;
    const sc = this.group.scale.y;
    const yaw = this.group.rotation.y;
    const vis = this.group.visible ? 1 : 0;
    const l = this.posterSig;
    if (!force && l[0] === p.x && l[1] === p.y && l[2] === p.z
      && l[3] === yaw && l[4] === sc && l[5] === vis) return;
    l[0] = p.x; l[1] = p.y; l[2] = p.z; l[3] = yaw; l[4] = sc; l[5] = vis;
    const arr = b.mesh.instanceMatrix.array as Float32Array;
    const o = this.posterSlot * 16;
    if (!vis) {
      // 置死：缩放 0（退化）+ w=1（避免 w=0 的 NaN 裁剪坐标）
      for (let i = 0; i < 16; i++) arr[o + i] = 0;
      arr[o + 13] = -1e5;
      arr[o + 15] = 1;
    } else {
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      arr[o] = c; arr[o + 1] = 0; arr[o + 2] = -s; arr[o + 3] = 0;
      arr[o + 4] = 0; arr[o + 5] = sc; arr[o + 6] = 0; arr[o + 7] = 0;
      arr[o + 8] = s; arr[o + 9] = 0; arr[o + 10] = c; arr[o + 11] = 0;
      arr[o + 12] = p.x; arr[o + 13] = p.y; arr[o + 14] = p.z; arr[o + 15] = 1;
    }
    b.mesh.instanceMatrix.needsUpdate = true;
  }

  override setPosition(x: number, y: number, z = 0): void {
    super.setPosition(x, y, z);
    this.syncPoster();
  }

  override setVisible(visible: boolean): void {
    super.setVisible(visible);
    this.syncPoster();
  }

  /** 朝向（局部 +Z = 墙厚轴/正面法线） */
  setYaw(rad: number): void {
    this.group.rotation.y = rad;
    this.syncPoster();
  }

  /**
   * ★★ 视锥判据球（2026-11-08）：3D 网格（不是贴片）⇒ baseScale 无意义，
   *   按真实几何给：宽 COVER_W、厚 COVER_T、高 COVER_H（底部锚定地面）。
   *   ★ 水平半宽取「宽/2」与「厚/2」的较大者（墙可转向 ⇒ 任意朝向都要罩住）。
   *   ★ 建造进度（setBuildProgress 改 group.scale.y）不缩放判据球——
   *     按全尺寸给（宁可多画，勿提前消失）。
   */
  override visBounds(): { centerH: number; radius: number } {
    if(this.slab)return {centerH:SLAB_H/2,radius:Math.hypot(COVER_W/2,COVER_W/2,SLAB_H/2)};
    const h = COVER_H;
    const halfW = Math.max(COVER_W / 2, COVER_T / 2);
    return { centerH: h / 2, radius: Math.max(halfW, h / 2) * 1.1 };
  }

  /** 建造插值（0→1；从地基逐渐长高） */
  setBuildProgress(p: number): void {
    this.group.scale.y = Math.max(0.05, Math.min(1, p));
    this.syncPoster();
  }

  override dispose(): void {
    // ★ 盒体几何/砖材质/海报几何/海报材质全部是模块级共享 ⇒ 这里只归还海报槽位
    //   （归还前先写置死矩阵，避免残留到下一张复用该槽的海报）
    if (this.posterBatch && this.posterSlot >= 0) {
      this.group.visible = false;
      this.syncPoster(true);
      this.posterBatch.free.push(this.posterSlot);
      this.posterSlot = -1;
      this.posterBatch = null;
    }
    this.group.parent?.remove(this.group);
    this.mesh = null;
  }
}
