// The atlas baker owns CPU-only preparation; works with DOM Canvas and Worker OffscreenCanvas.
import type {HitEffectShapeExport} from '../../vendor/player/core/types';
import {generateVariant,randomSeed,shapeSeed,tickVariant,variantDuration} from '../../vendor/player/hitEffect/variantGenerator';
import type {EffectShapeDef,EffectShapeVariant} from '../../vendor/player/hitEffect/types';
import {compositeHslResidualToRgba,ftxHsl2rgb} from '../tex/ftxComposite';
export const ATLAS_VARIANTS=4, ATLAS_FRAMES=12, DEFAULT_BAKE_SIZE=128;
type AtlasCanvas=HTMLCanvasElement|OffscreenCanvas;
type AtlasContext=CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D;
type CanvasFactory=()=>AtlasCanvas;
function context2D(c:AtlasCanvas):AtlasContext {const ctx=c.getContext('2d'); if(!ctx)throw new Error('[fx] 2D canvas unavailable');return ctx as AtlasContext;}
export type PreparedHitAtlas={width:number;height:number;pixels:ArrayBuffer;duration:number};
function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** FTX 嵌入（baseHsl + 量化残差）→ RGB 画布（通道级共享一次）
 *  ★ 像素合成转调唯一真源；alpha 口径 = binary/0.5（形状外必须全透明） */
function buildFtxImage(ftx: NonNullable<HitEffectShapeExport['ftx']>, createCanvas:CanvasFactory): AtlasCanvas {
  const hsl = new Float32Array(base64ToBytes(ftx.baseHslBase64).buffer);
  const res = base64ToBytes(ftx.residualBase64);
  const w = ftx.width, h = ftx.height;
  const data = compositeHslResidualToRgba(hsl, res, w, h, { alpha: 'binary', alphaThreshold: 0.5 });
  const c = createCanvas();
  c.width = w; c.height = h;
  context2D(c).putImageData(new ImageData(data, w, h), 0, 0);
  return c;
}

/** 外置残差层 base64 → 画布（通道级共享） */
function buildResidualImage(res: NonNullable<HitEffectShapeExport['residualLayer']>, createCanvas:CanvasFactory): AtlasCanvas {
  const c = createCanvas();
  c.width = res.width; c.height = res.height;
  context2D(c).putImageData(
    new ImageData(new Uint8ClampedArray(base64ToBytes(res.dataBase64)), res.width, res.height),
    0, 0,
  );
  return c;
}

export class HitAtlasBaker {
  private readonly defs:EffectShapeDef[];
  private readonly ftxImages=new Map<string,AtlasCanvas>();
  private readonly residualImages=new Map<string,AtlasCanvas>();
  private readonly fitScale:number;
  readonly totalDuration:number;
  constructor(shapes:HitEffectShapeExport[],private readonly bakeSize:number,private readonly createCanvas:CanvasFactory){
    // 导出形状 → 生成器可消费的 def（只做一次，所有实例共享）
    this.defs = shapes.map((sh, i) => ({
      id: i,
      name: sh.name,
      outline: sh.outline,
      fill: sh.solid ?? { h: 0.55, s: 0.8, l: 0.6, a: 1 },
      params: sh.params,
    }));
    for (const sh of shapes) {
      if (sh.fillMode === 'ftx' && sh.ftx) this.ftxImages.set(sh.name, buildFtxImage(sh.ftx,createCanvas));
      if (sh.residualLayer) this.residualImages.set(sh.name, buildResidualImage(sh.residualLayer,createCanvas));
    }

    // ★ 统一缩放基准：最大「轮廓跨度 × 最大外扩」，再加旋转余量（√2 + 10%）
    let maxSpan = 1e-6;
    for (const sh of shapes) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of sh.outline) {
        if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
      }
      const span = Math.max(maxX - minX, maxY - minY);
      const maxExpand = Math.max(sh.params.expand.xMax, sh.params.expand.yMax);
      maxSpan = Math.max(maxSpan, span * maxExpand);
    }
    const pad = 16;
    this.fitScale = ((this.bakeSize - pad * 2) / (maxSpan * 1.42 * 1.1));
    this.totalDuration = Math.max(...this.defs.map((d) => variantDuration(d)), 0.05);

  }
  /** 一次性烘焙：ATLAS_VARIANTS 个随机变体 × ATLAS_FRAMES 帧 */
  bakeAtlas(): AtlasCanvas {
    const S = this.bakeSize;
    const canvas = this.createCanvas();
    canvas.width = S * ATLAS_FRAMES;
    canvas.height = S * ATLAS_VARIANTS;
    const c2d = context2D(canvas);
    for (let v = 0; v < ATLAS_VARIANTS; v++) {
      const seed = randomSeed();
      const variants = this.defs.map((d, i) => generateVariant(d, shapeSeed(seed, i)));
      for (let f = 0; f < ATLAS_FRAMES; f++) {
        const t = (f / (ATLAS_FRAMES - 1)) * this.totalDuration;
        this.drawInto(c2d, t, variants, f * S, v * S);
      }
    }
    return canvas;
  }

  /** 在指定格子（左上角 ox,oy）烘焙一帧：所有形状叠加绘制 */
  private drawInto(
    c2d: AtlasContext,
    t: number,
    variants: EffectShapeVariant[],
    ox: number,
    oy: number,
  ): void {
    const S = this.bakeSize;
    const s = this.fitScale;
    for (let i = 0; i < this.defs.length; i++) {
      const sh = this.defs[i];
      const v = variants[i];
      const pose = tickVariant(v, t, sh);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of v.vertices) {
        if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y;
      }
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      c2d.save();
      c2d.translate(ox + S / 2, oy + S / 2);
      c2d.rotate(pose.angle);
      c2d.scale(pose.scaleX, pose.scaleY);
      c2d.translate(-cx * s, -cy * s);
      c2d.beginPath();
      v.vertices.forEach((p, j) => {
        const px = p.x * s, py = p.y * s;
        if (j === 0) c2d.moveTo(px, py); else c2d.lineTo(px, py);
      });
      c2d.closePath();
      const ftxImg = this.ftxImages.get(sh.name);
      const solid = this.defs[i].fill;
      if (ftxImg) {
        c2d.save();
        c2d.clip();
        c2d.imageSmoothingEnabled = false;
        c2d.drawImage(ftxImg, 0, 0, S, S);
        c2d.restore();
      } else {
        const [fr, fg, fb] = ftxHsl2rgb(solid.h, solid.s, solid.l);
        c2d.fillStyle = `rgba(${Math.round(fr * 255)},${Math.round(fg * 255)},${Math.round(fb * 255)},${solid.a ?? 1})`;
        c2d.fill();
      }
      const resImg = this.residualImages.get(sh.name);
      if (resImg) {
        c2d.save();
        c2d.clip();
        c2d.imageSmoothingEnabled = false;
        c2d.drawImage(resImg, 0, 0, S, S);
        c2d.restore();
      }
      c2d.strokeStyle = 'rgba(255,255,255,0.35)';
      c2d.lineWidth = 1;
      c2d.stroke();
      c2d.restore();
    }
  }
  prepare():PreparedHitAtlas{
    const canvas=this.bakeAtlas(),pixels=context2D(canvas).getImageData(0,0,canvas.width,canvas.height).data;
    return {width:canvas.width,height:canvas.height,pixels:pixels.buffer as ArrayBuffer,duration:this.totalDuration};
  }
}
export function canvasFromHitAtlas(data:PreparedHitAtlas):HTMLCanvasElement{
  const c=document.createElement('canvas');c.width=data.width;c.height=data.height;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(data.pixels),data.width,data.height),0,0);return c;
}
