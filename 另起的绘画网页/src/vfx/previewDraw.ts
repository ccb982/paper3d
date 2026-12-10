// ============================================================
// previewDraw —— 预设特效的 2D 预览绘制（小预览 + 右侧大预览共用）
// ============================================================
// 纯 Canvas2D、无 React 依赖。为了在不增加依赖的前提下接近 AE 技能特效：
//   · 预生成程序化贴图（径向辉光 / 柔边环 / FBM 噪声烟团 / 焦痕），缓存复用；
//   · 能量类效果统一用 `lighter` 叠加，做出辉光与过曝核心；
//   · 环：柔边环贴图 + 分段裁剪 + 放射拉丝 + 中心闪光；
//   · 条带：锥形带 + 沿长度渐变 + 流动光脉冲 + 边缘火星；
//   · 烟雾：FBM 侵蚀的软团 + 旋转错落 + 暗底/亮面双层；
//   · 火花：带阻力的抛物线 + 头尾渐变拖尾 + 头辉光 + 出生闪光；
//   · 灼烧：噪声焦痕 + 脉动热环 + 裂纹 + 余烬。
// 纹理支持：opts.texture 传入画布 / 图层纹理时，烟雾/灼烧把它当贴片，
//   环/条带用 pattern 叠加；未传纹理时完全程序化。

import { hslToRgb01 } from './model';
import type { PresetId } from './presets';

export interface PreviewDrawOptions {
  /** 可用的纹理贴图（图层 FTX 底图 / 画布快照） */
  texture?: CanvasImageSource | null;
  /** 是否清空画布，默认 true */
  clear?: boolean;
}

const TAU = Math.PI * 2;

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function ss(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

function rgba(h: number, s: number, l: number, a: number): string {
  const [r, g, b] = hslToRgb01(h, s, l);
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${clamp01(a).toFixed(3)})`;
}

/** 确定性噪声（同一 i/salt 每帧一致，避免预览闪烁） */
function hash01(i: number, salt: number): number {
  let x = Math.imul(i + 1, 374761393) + Math.imul(salt + 1, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function hash2(x: number, y: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** 平滑值噪声 */
function vnoise(x: number, y: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** 3 层 FBM（0~0.875） */
function fbm(x: number, y: number): number {
  let f = 0, amp = 0.5, fr = 1;
  for (let i = 0; i < 3; i++) {
    f += amp * vnoise(x * fr, y * fr);
    amp *= 0.5;
    fr *= 2.13;
  }
  return f;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  return c;
}

function hueKey(h: number): number {
  return Math.round((((h % 1) + 1) % 1) * 25) / 25;
}

// ---------------- 程序化贴图缓存 ----------------

const glowCache = new Map<number, HTMLCanvasElement>();
const annulusCache = new Map<string, HTMLCanvasElement>();
const puffCache = new Map<string, HTMLCanvasElement>();
const scorchCache = new Map<number, HTMLCanvasElement>();

/** 柔光点（火花头 / 光脉冲 / 余烬） */
function glowSprite(hue: number): HTMLCanvasElement {
  const key = hueKey(hue);
  const hit = glowCache.get(key);
  if (hit) return hit;
  const S = 64;
  const c = makeCanvas(S);
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, rgba(key, 0.95, 0.86, 1));
  g.addColorStop(0.22, rgba(key, 0.95, 0.72, 0.85));
  g.addColorStop(0.55, rgba(key, 0.9, 0.58, 0.28));
  g.addColorStop(1, rgba(key, 0.9, 0.5, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  glowCache.set(key, c);
  return c;
}

/** 柔边圆环（冲击环主体）。128 足够：径向渐变放大也保持平滑 */
function annulusSprite(hue: number, softness: number): HTMLCanvasElement {
  const key = `${hueKey(hue)}_${Math.round(clamp01(softness) * 4) / 4}`;
  const hit = annulusCache.get(key);
  if (hit) return hit;
  const S = 128;
  const c = makeCanvas(S);
  const ctx = c.getContext('2d')!;
  const k = Math.round(clamp01(softness) * 4) / 4;
  const center = 0.74;
  const hw = 0.035 + k * 0.15;
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, rgba(hue, 0.95, 0.72, 0));
  g.addColorStop(Math.max(0, center - hw), rgba(hue, 0.95, 0.72, 0));
  g.addColorStop(Math.max(0, center - hw * 0.45), rgba(hue, 0.95, 0.78, 0.75));
  g.addColorStop(center, rgba(hue, 0.95, 0.86, 1));
  g.addColorStop(Math.min(1, center + hw * 0.45), rgba(hue, 0.95, 0.66, 0.55));
  g.addColorStop(Math.min(1, center + hw), rgba(hue, 0.95, 0.55, 0));
  g.addColorStop(1, rgba(hue, 0.95, 0.5, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  annulusCache.set(key, c);
  return c;
}

/** 烟团：径向衰减 × FBM 侵蚀，颜色直接烘进贴图 */
function puffSprite(hue: number, light: number): HTMLCanvasElement {
  const key = `${hueKey(hue)}_${Math.round(light * 20)}`;
  const hit = puffCache.get(key);
  if (hit) return hit;
  const S = 128;
  const c = makeCanvas(S);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const [r, g, b] = hslToRgb01(hue, 0.3, light);
  const data = img.data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5) / S * 2 - 1;
      const ny = (y + 0.5) / S * 2 - 1;
      const d = Math.hypot(nx, ny);
      const n = fbm(x / S * 4.2, y / S * 4.2);
      const edge = 1 - ss(0.1, 0.82 + (n - 0.5) * 0.3, d);
      const a = Math.pow(Math.max(0, edge), 1.35) * (0.3 + 0.7 * n);
      const i = (y * S + x) * 4;
      data[i] = r * 255;
      data[i + 1] = g * 255;
      data[i + 2] = b * 255;
      data[i + 3] = clamp01(a) * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  puffCache.set(key, c);
  return c;
}

/** 地面焦痕：噪声咬边 + 暗芯 + 热环 */
function scorchSprite(hue: number): HTMLCanvasElement {
  const key = hueKey(hue);
  const hit = scorchCache.get(key);
  if (hit) return hit;
  const S = 256;
  const c = makeCanvas(S);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  const [cr, cg, cb] = hslToRgb01(hue, 0.42, 0.09);
  const [hr, hg, hb] = hslToRgb01(hue, 0.95, 0.56);
  const data = img.data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5) / S * 2 - 1;
      const ny = (y + 0.5) / S * 2 - 1;
      const d = Math.hypot(nx, ny);
      const n = fbm(x / S * 5.4 + 11.3, y / S * 5.4 + 7.7);
      const burn = 1 - ss(0.08, 0.66 + (n - 0.5) * 0.22, d);
      const rim = Math.exp(-Math.pow((d - 0.62 - (n - 0.5) * 0.08) / 0.085, 2)) * (0.45 + 0.55 * n);
      const charA = burn * (0.45 + 0.55 * n);
      const mix = clamp01(rim * 0.9);
      const i = (y * S + x) * 4;
      data[i] = (cr * (1 - mix) + hr * mix) * 255;
      data[i + 1] = (cg * (1 - mix) + hg * mix) * 255;
      data[i + 2] = (cb * (1 - mix) + hb * mix) * 255;
      data[i + 3] = clamp01(charA + rim * 0.55) * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  scorchCache.set(key, c);
  return c;
}

function makePattern(ctx: CanvasRenderingContext2D, texture: CanvasImageSource | null | undefined) {
  if (!texture) return null;
  try {
    return ctx.createPattern(texture, 'repeat');
  } catch {
    return null;
  }
}

// ---------------- 环 ----------------

function drawRing(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const dur = Math.max(0.05, p.duration);
  const u = (t % dur) / dur;
  const e = 1 - Math.pow(1 - u, 2.7);
  const base = Math.min(W, H);
  const rad = (p.startSize + (p.endSize - p.startSize) * e) * base * 0.36;
  const cx = W / 2, cy = H / 2;
  const hue = p.hue;
  const alpha = p.alpha * (1 - Math.pow(u, 1.7) * 0.78);
  const seg = Math.max(8, Math.round(p.segments));
  const step = TAU / seg;
  const gap = 0.1;
  const ann = annulusSprite(hue, p.softness);
  const pattern = makePattern(ctx, texture);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // 1) 外层辉光（整环，不裁切）
  const halo = rad * 2.9;
  ctx.globalAlpha = 0.32 * alpha;
  ctx.drawImage(ann, cx - halo / 2, cy - halo / 2, halo, halo);

  // 2) 主体：分段裁剪的柔边环
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < seg; i++) {
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad * 1.9, i * step + gap, (i + 1) * step - gap);
    ctx.closePath();
  }
  ctx.clip();
  const body = rad * 2.7;
  ctx.globalAlpha = 0.95 * alpha;
  ctx.drawImage(ann, cx - body / 2, cy - body / 2, body, body);
  // 内缘亮环（innerFade 越大越淡）
  const inner = body * 0.82;
  ctx.globalAlpha = 0.45 * alpha * (1 - p.innerFade);
  ctx.drawImage(ann, cx - inner / 2, cy - inner / 2, inner, inner);
  ctx.restore();

  // 3) 锐边弧线，给环一个"实体"轮廓
  ctx.globalAlpha = 0.7 * alpha;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1, p.width * base * 0.32 * (1 - u * 0.4));
  ctx.strokeStyle = pattern ?? rgba(hue, 0.95, 0.86, 1);
  if (pattern) ctx.globalAlpha = 0.35 * alpha;
  for (let i = 0; i < seg; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad, i * step + gap, (i + 1) * step - gap);
    ctx.stroke();
  }

  // 4) 放射拉丝（冲击波的"速度线"）
  ctx.lineWidth = 1;
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * TAU + hash01(i, 7) * 0.22;
    const r0 = rad * (0.98 + hash01(i, 8) * 0.08);
    const r1 = rad * (1.12 + hash01(i, 9) * 0.32);
    ctx.globalAlpha = 0.16 * alpha * (0.35 + hash01(i, 10) * 0.65);
    ctx.strokeStyle = rgba(hue, 0.9, 0.78, 1);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
  }

  // 5) 出生闪光
  if (u < 0.24) {
    const k = 1 - u / 0.24;
    const g = glowSprite(hue);
    const s = base * (0.5 + 0.7 * (1 - k));
    ctx.globalAlpha = 0.85 * k * k * p.alpha;
    ctx.drawImage(g, cx - s / 2, cy - s / 2, s, s);
  }

  ctx.restore();
}

// ---------------- 条带尾气 ----------------

interface Pt { x: number; y: number }

function drawRibbon(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const base = Math.min(W, H);
  const cx = W / 2, cy = H / 2;
  const L = p.length * base * 0.62;
  const bend = (p.bend - 0.5) * base * 0.55;
  const x0 = cx - L * 0.5, x1 = cx + L * 0.5;
  const y0 = cy + base * 0.1, y1 = cy - base * 0.1;
  const cxp = cx, cyp = cy - bend;
  const N = 44;

  const point = (uu: number): Pt => {
    const m = 1 - uu;
    const bx = m * m * x0 + 2 * m * uu * cxp + uu * uu * x1;
    const by = m * m * y0 + 2 * m * uu * cyp + uu * uu * y1;
    const wob = Math.sin(uu * 7.5 - t * 3.1) * base * 0.018 * (0.25 + uu * 0.75)
      + Math.sin(uu * 3.2 + t * 1.6) * base * 0.011;
    return { x: bx, y: by + wob };
  };

  const widthAt = (uu: number): number => {
    const tail = ss(0, 0.14, uu);
    return Math.max(0.5, p.width * base * 0.17 * (1 - p.taper * uu) * tail);
  };

  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const uu = i / N;
    const pt = point(uu);
    const w = widthAt(uu);
    left.push({ x: pt.x, y: pt.y - w });
    right.push({ x: pt.x, y: pt.y + w });
  }

  const band = () => {
    ctx.beginPath();
    ctx.moveTo(left[0].x, left[0].y);
    for (let i = 1; i <= N; i++) ctx.lineTo(left[i].x, left[i].y);
    for (let i = N; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
    ctx.closePath();
  };

  const a0 = point(0), a1 = point(N);
  const grad = ctx.createLinearGradient(a0.x, a0.y, a1.x, a1.y);
  grad.addColorStop(0, rgba(p.hue, 0.9, 0.6, 0));
  grad.addColorStop(0.14, rgba(p.hue, 0.9, 0.62, 0.35 * p.alpha));
  grad.addColorStop(0.55, rgba(p.hue, 0.9, 0.68, 0.75 * p.alpha));
  grad.addColorStop(0.92, rgba(p.hue, 0.9, 0.72, 0.95 * p.alpha));
  grad.addColorStop(1, rgba(p.hue, 0.9, 0.8, 0.55 * p.alpha));

  // 主体
  ctx.save();
  band();
  ctx.fillStyle = grad;
  ctx.fill();

  // 纹理叠加（裁剪在带内）
  if (texture) {
    ctx.save();
    band();
    ctx.clip();
    const pat = makePattern(ctx, texture);
    if (pat) {
      ctx.globalAlpha = 0.32 * p.alpha;
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  }

  // 高亮内芯（能量感）
  ctx.globalCompositeOperation = 'lighter';
  ctx.beginPath();
  for (let i = 0; i <= N; i++) {
    const uu = i / N;
    const pt = point(uu);
    const w = widthAt(uu) * 0.34;
    if (i === 0) ctx.moveTo(pt.x, pt.y - w);
    else ctx.lineTo(pt.x, pt.y - w);
  }
  for (let i = N; i >= 0; i--) {
    const uu = i / N;
    const pt = point(uu);
    const w = widthAt(uu) * 0.34;
    ctx.lineTo(pt.x, pt.y + w);
  }
  ctx.closePath();
  ctx.fillStyle = rgba(p.hue + 0.02, 0.75, 0.86, 0.55 * p.alpha);
  ctx.fill();
  ctx.restore();

  // 流动光脉冲
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = glowSprite(p.hue);
  const pulseCount = 4;
  for (let k = 0; k < pulseCount; k++) {
    const uu = (t * Math.max(0.05, p.scroll) * 0.28 + k / pulseCount) % 1;
    const pt = point(uu);
    const w = widthAt(uu);
    const s = Math.max(6, w * (2.4 + 1.2 * Math.sin(Math.PI * uu)));
    ctx.globalAlpha = 0.5 * p.alpha * Math.pow(Math.sin(Math.PI * uu), 1.5);
    ctx.drawImage(glow, pt.x - s / 2, pt.y - s / 2, s, s);
  }
  // 头部光晕
  const hp = point(1);
  const hs = base * 0.16;
  ctx.globalAlpha = 0.55 * p.alpha;
  ctx.drawImage(glow, hp.x - hs / 2, hp.y - hs / 2, hs, hs);

  // 边缘火星
  for (let i = 0; i < 12; i++) {
    const uu = 0.08 + hash01(i, 21) * 0.88;
    const pt = point(uu);
    const side = hash01(i, 22) > 0.5 ? 1 : -1;
    const off = widthAt(uu) * (0.85 + hash01(i, 23) * 0.6) * side;
    const fl = 0.35 + 0.65 * Math.abs(Math.sin(t * 7 + i * 1.7));
    const s = base * (0.006 + hash01(i, 24) * 0.008);
    ctx.globalAlpha = 0.55 * p.alpha * fl * (1 - uu * 0.5);
    ctx.drawImage(glow, pt.x - s / 2, pt.y + off - s / 2, s, s);
  }
  ctx.restore();
}

// ---------------- 烟雾 ----------------

function drawSmoke(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.2, p.life);
  const base = Math.min(W, H);
  const count = Math.max(10, Math.round(12 + p.density * 26));
  const cx = W / 2, cy = H * 0.64;
  const dark = puffSprite(p.hue, 0.3);
  const light = puffSprite(p.hue, 0.58);

  ctx.save();
  for (let pass = 0; pass < 2; pass++) {
    const sprite = pass === 0 ? dark : light;
    const scale = pass === 0 ? 1.15 : 1;
    for (let i = 0; i < count; i++) {
      const seed = hash01(i, 3);
      const age = ((t / life) + seed) % 1;
      const drift = (hash01(i, 1) - 0.5) * p.spread * base * 0.24 * age;
      const sway = Math.sin(age * TAU + i * 1.7) * p.swirl * base * 0.055 * age;
      const x = cx + drift + sway;
      const y = cy - age * p.rise * base * 0.46 - Math.pow(age, 1.4) * base * 0.03;
      const r = base * (0.045 + age * 0.22) * p.spread * (0.55 + hash01(i, 2) * 0.85) * scale;
      const a = p.alpha * p.density
        * Math.pow(1 - age, 1.3 + p.dissipation * 1.9)
        * (0.45 + 0.55 * hash01(i, 4))
        * (pass === 0 ? 0.5 : 0.85);
      if (a <= 0.01 || r <= 0.5) continue;

      ctx.save();
      // 纹理贴片（少量烟团采样，避免整屏重绘）
      if (texture && pass === 1 && i % 3 === 0) {
        ctx.globalAlpha = a * 0.85;
        ctx.beginPath();
        ctx.arc(x, y, r * 0.9, 0, TAU);
        ctx.clip();
        ctx.drawImage(texture, x - r, y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = a;
      ctx.translate(x, y);
      ctx.rotate(seed * TAU + age * (hash01(i, 5) - 0.5) * 1.6);
      ctx.drawImage(sprite, -r, -r, r * 2, r * 2);
      ctx.restore();
    }
  }

  // 底部微弱热光
  ctx.globalCompositeOperation = 'lighter';
  const g = glowSprite(p.hue);
  const gs = base * 0.45;
  ctx.globalAlpha = 0.10 * p.alpha * p.density;
  ctx.drawImage(g, cx - gs / 2, cy - gs * 0.35, gs, gs);
  ctx.restore();
}

// ---------------- 火花 ----------------

function drawSpark(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, _texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.1, p.life);
  const count = Math.max(1, Math.round(p.count));
  const base = Math.min(W, H);
  const cx = W / 2, cy = H * 0.52;
  const glow = glowSprite(p.hue);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';

  // 出生闪光
  const flash = Math.max(0, 1 - (t % life) / (life * 0.35));
  if (flash > 0) {
    const s = base * (0.22 + 0.2 * (1 - flash));
    ctx.globalAlpha = 0.8 * flash * p.alpha;
    ctx.drawImage(glow, cx - s / 2, cy - s / 2, s, s);
  }

  for (let i = 0; i < count; i++) {
    const ang = (i / count) * TAU * (p.spread / 360) + hash01(i, 1) * 1.1;
    const v0 = p.speed * base * 0.1 * (0.35 + hash01(i, 2) * 0.95);
    const k = 0.9 + p.drag * 5.5;
    const age = ((t / life) + hash01(i, 3)) % 1;
    const travel = (1 - Math.exp(-k * age)) / k;
    const vx = Math.cos(ang) * v0;
    const vy = Math.sin(ang) * v0;
    const x = cx + vx * travel * life;
    const y = cy + vy * travel * life + 0.5 * p.gravity * age * age * base * 0.06 - base * 0.03;
    const a = p.alpha * Math.pow(1 - age, 1.25);
    if (a <= 0.015) continue;

    // 拖尾：尾点取更早的 age
    const prevAge = Math.max(0, age - 0.07 - p.streak * 0.25);
    const pTravel = (1 - Math.exp(-k * prevAge)) / k;
    const tx = cx + vx * pTravel * life;
    const ty = cy + vy * pTravel * life + 0.5 * p.gravity * prevAge * prevAge * base * 0.06 - base * 0.03;

    const hot = Math.pow(1 - age, 1.6);
    const grad = ctx.createLinearGradient(tx, ty, x, y);
    grad.addColorStop(0, rgba(p.hue + 0.03, 0.95, 0.6, 0));
    grad.addColorStop(0.55, rgba(p.hue + 0.03, 0.95, 0.68, a * 0.55));
    grad.addColorStop(1, rgba(p.hue + 0.07 * hot, 0.9, 0.55 + 0.4 * hot, a));
    ctx.strokeStyle = grad;
    ctx.lineWidth = (1 - age) * 2.4 + 0.5;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(x, y);
    ctx.stroke();

    // 头辉光
    const hs = base * (0.012 + 0.016 * hot);
    ctx.globalAlpha = a * (0.55 + 0.45 * hot);
    ctx.drawImage(glow, x - hs / 2, y - hs / 2, hs, hs);
  }

  // 少量二次细火星
  for (let i = 0; i < 16; i++) {
    const ang = hash01(i, 31) * TAU;
    const age = ((t * 1.7 / life) + hash01(i, 32)) % 1;
    const d = base * (0.05 + age * 0.22) * (0.4 + hash01(i, 33));
    const x = cx + Math.cos(ang) * d;
    const y = cy + Math.sin(ang) * d * 0.7 + base * 0.12 * age * age;
    const s = base * 0.005 * (1 - age);
    ctx.globalAlpha = p.alpha * (1 - age) * 0.6;
    ctx.drawImage(glow, x - s / 2, y - s / 2, s, s);
  }
  ctx.restore();
}

// ---------------- 地面灼烧 ----------------

function drawDecal(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.2, p.life);
  const u = (t % life) / life;
  const grow = Math.min(1, u / Math.max(0.05, p.grow));
  const e = 1 - Math.pow(1 - grow, 3);
  const base = Math.min(W, H);
  const rx = p.radius * base * 0.3 * (0.35 + 0.65 * e);
  const ry = rx * 0.42;
  const cx = W / 2, cy = H * 0.64;
  const a = p.alpha * (1 - u * p.fade);
  if (a <= 0.01 || rx <= 1) return;

  ctx.save();
  // 纹理底（可选）
  if (texture) {
    ctx.save();
    ctx.globalAlpha = a * 0.45;
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    ctx.clip();
    ctx.drawImage(texture, cx - rx, cy - ry, rx * 2, ry * 2);
    ctx.restore();
  }

  // 焦痕本体
  const sc = scorchSprite(p.hue);
  ctx.globalAlpha = a;
  ctx.drawImage(sc, cx - rx, cy - ry, rx * 2, ry * 2);

  // 热环（脉动）
  const ann = annulusSprite(p.hue, 0.55);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.globalCompositeOperation = 'lighter';
  const pulse = 0.22 + 0.12 * Math.sin(t * 9);
  ctx.globalAlpha = a * pulse;
  const s = rx * 2.5;
  ctx.drawImage(ann, -s / 2, -s / 2, s, s);
  ctx.restore();

  // 裂纹
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (let i = 0; i < 11; i++) {
    const ang = (i / 11) * TAU + hash01(i, 41) * 0.4;
    const len = rx * (0.45 + hash01(i, 42) * 0.55);
    const wig = 0.12 + hash01(i, 43) * 0.18;
    ctx.globalAlpha = a * (0.18 + hash01(i, 44) * 0.22);
    ctx.strokeStyle = rgba(p.hue, 0.95, 0.52, 1);
    ctx.lineWidth = 0.8 + hash01(i, 45) * 1.4;
    ctx.beginPath();
    let px = cx;
    let py = cy;
    ctx.moveTo(px, py);
    const steps = 5;
    for (let k = 1; k <= steps; k++) {
      const d = (k / steps) * len;
      const aa = ang + Math.sin(k * 2.3 + i) * wig;
      px = cx + Math.cos(aa) * d;
      py = cy + Math.sin(aa) * d;
      ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();

  // 余烬
  const glow = glowSprite(p.hue);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 14; i++) {
    const ang = hash01(i, 51) * TAU;
    const rad0 = 0.75 + hash01(i, 52) * 0.35;
    const x = cx + Math.cos(ang) * rx * rad0;
    const y = cy + Math.sin(ang) * ry * rad0;
    const rise = ((t * (0.25 + hash01(i, 53) * 0.5)) + hash01(i, 54)) % 1;
    const ey = y - rise * base * 0.22;
    const fl = 0.35 + 0.65 * Math.abs(Math.sin(t * 8 + i * 2.1));
    const s = base * (0.004 + hash01(i, 55) * 0.007) * (1 - rise * 0.6);
    ctx.globalAlpha = a * fl * (1 - rise) * 0.8;
    ctx.drawImage(glow, x - s / 2, ey - s / 2, s, s);
  }
  ctx.restore();
}

/** 预设特效预览：小面板与大预览共用入口 */
export function drawPreset(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  id: PresetId, params: Record<string, number>, time: number,
  opts: PreviewDrawOptions = {},
) {
  if (opts.clear !== false) ctx.clearRect(0, 0, W, H);
  const texture = opts.texture ?? null;

  // 地平线提示（decal 需要地面参照）
  ctx.save();
  const hy = H * 0.64;
  const floor = ctx.createLinearGradient(0, hy - H * 0.02, 0, H);
  floor.addColorStop(0, 'rgba(255,255,255,0.05)');
  floor.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, hy, W, H - hy);
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, hy);
  ctx.lineTo(W, hy);
  ctx.stroke();
  ctx.restore();

  switch (id) {
    case 'ring': drawRing(ctx, W, H, params, time, texture); break;
    case 'ribbon': drawRibbon(ctx, W, H, params, time, texture); break;
    case 'smoke': drawSmoke(ctx, W, H, params, time, texture); break;
    case 'spark': drawSpark(ctx, W, H, params, time, texture); break;
    case 'decal': drawDecal(ctx, W, H, params, time, texture); break;
  }
}
