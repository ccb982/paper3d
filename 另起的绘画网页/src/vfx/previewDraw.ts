// ============================================================
// previewDraw —— 预设特效的 2D 预览绘制（小预览 + 右侧大预览共用）
// ============================================================
// 从 PresetPanel 抽出，保持纯 Canvas2D、无 React 依赖。
// 纹理支持：opts.texture 传入画布 / 图层纹理时，烟雾/灼烧把它当贴片，
//   环/条带用 pattern 描边；未传纹理时回退到原来的程序化绘制。

import { hslToRgb01 } from './model';
import type { PresetId } from './presets';

export interface PreviewDrawOptions {
  /** 可用的纹理贴图（图层 FTX 底图 / 画布快照） */
  texture?: CanvasImageSource | null;
  /** 是否清空画布，默认 true */
  clear?: boolean;
}

function colorOf(hue: number, alpha: number): string {
  const [r, g, b] = hslToRgb01(hue, 0.9, 0.62);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a.toFixed(3)})`;
}

/** 烟雾用低饱和 + 可调明度，避免看起来像发光球 */
function colorOfSmoke(hue: number, alpha: number, light: number): string {
  const [r, g, b] = hslToRgb01(hue, 0.35, light);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)},${a.toFixed(3)})`;
}

/** 确定性噪声（同一 i/salt 每帧一致，避免预览闪烁） */
function hash01(i: number, salt: number): number {
  let x = Math.imul(i + 1, 374761393) + Math.imul(salt + 1, 668265263);
  x = Math.imul(x ^ (x >>> 13), 1274126177);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function makePattern(ctx: CanvasRenderingContext2D, texture: CanvasImageSource | null | undefined) {
  if (!texture) return null;
  try {
    return ctx.createPattern(texture, 'repeat');
  } catch {
    return null;
  }
}

function drawRing(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const dur = Math.max(0.05, p.duration);
  const u = (t % dur) / dur;
  const e = 1 - Math.pow(1 - u, 3);
  const base = Math.min(W, H);
  const rad = (p.startSize + (p.endSize - p.startSize) * e) * base * 0.36;
  const cx = W / 2, cy = H / 2;
  const pattern = makePattern(ctx, texture);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.shadowBlur = pattern ? 0 : p.softness * 14;
  ctx.shadowColor = colorOf(p.hue, p.alpha * 0.8);

  // 主环：按 segments 切段，留小缺口
  const seg = Math.max(8, Math.round(p.segments));
  const step = (Math.PI * 2) / seg;
  const gap = 0.14;
  const a1 = p.alpha * (1 - u * 0.85);
  ctx.strokeStyle = pattern ?? colorOf(p.hue, a1);
  ctx.globalAlpha = pattern ? Math.max(0, Math.min(1, a1)) : 1;
  ctx.lineWidth = Math.max(1, p.width * base * (1 - u * 0.45));
  for (let i = 0; i < seg; i++) {
    ctx.beginPath();
    ctx.arc(cx, cy, rad, i * step + gap, (i + 1) * step - gap);
    ctx.stroke();
  }

  // 内缘：innerFade 越大越淡
  ctx.shadowBlur = 0;
  const a2 = p.alpha * (1 - p.innerFade) * (1 - u);
  ctx.strokeStyle = pattern ?? colorOf(p.hue, a2);
  ctx.globalAlpha = pattern ? Math.max(0, Math.min(1, a2)) : 1;
  ctx.lineWidth = Math.max(1, p.width * base * 0.35);
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1, rad * 0.82), 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function drawRibbon(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.1, p.life);
  const u = (t % life) / life;
  const L = p.length * 100;
  const bend = (p.bend - 0.5) * 150;
  const cx = W / 2, cy = H / 2;

  const x0 = cx - L / 2, y0 = cy + 24;
  const x1 = cx + L / 2, y1 = cy - 24;
  const cxp = cx, cyp = cy - bend;
  const point = (uu: number) => {
    const m = 1 - uu;
    return {
      x: m * m * x0 + 2 * m * uu * cxp + uu * uu * x1,
      y: m * m * y0 + 2 * m * uu * cyp + uu * uu * y1,
    };
  };

  const steps = 26;
  const phase = t * p.scroll;
  const pattern = makePattern(ctx, texture);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < steps; i++) {
    const u0 = i / steps;
    const u1 = (i + 1) / steps;
    const a = point(u0);
    const b = point(u1);
    const wave = 0.35 + 0.65 * Math.max(0, Math.sin((u0 - phase) * Math.PI * 2));
    const fadeIn = Math.min(1, u0 * 3);
    const fadeOut = Math.max(0, 1 - u * 0.8);
    const alpha = p.alpha * fadeIn * fadeOut * wave;
    ctx.strokeStyle = pattern ?? colorOf(p.hue, alpha);
    ctx.globalAlpha = pattern ? Math.max(0, Math.min(1, alpha)) : 1;
    ctx.lineWidth = Math.max(1, p.width * 70 * (1 - p.taper * u0));
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSmoke(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.2, p.life);
  const count = Math.max(4, Math.round(6 + p.density * 10));
  const cx = W / 2, cy = H * 0.62;

  ctx.save();
  for (let i = 0; i < count; i++) {
    const age = ((t / life) + hash01(i, 3)) % 1;
    const drift = (hash01(i, 1) - 0.5) * p.spread * 80 * age;
    const sway = Math.sin(age * Math.PI * 2 + i) * p.swirl * 14 * age;
    const x = cx + drift + sway;
    const y = cy - age * p.rise * 95;
    const r = (0.3 + age * 1.1) * p.spread * 34 * (0.55 + hash01(i, 2) * 0.7);
    const a = p.alpha * p.density
      * Math.pow(1 - age, 1 + p.dissipation * 2)
      * (0.6 + 0.4 * hash01(i, 4));
    if (a <= 0.01 || r <= 0.5) continue;

    if (texture) {
      // ★ 纹理贴片：圆内裁剪后用图层纹理当烟雾团
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, a));
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(texture, x - r, y - r, r * 2, r * 2);
      ctx.restore();
      continue;
    }
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, colorOfSmoke(p.hue, a, 0.56));
    grad.addColorStop(0.55, colorOfSmoke(p.hue, a * 0.5, 0.46));
    grad.addColorStop(1, colorOfSmoke(p.hue, 0, 0.4));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawSpark(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, _texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.1, p.life);
  const count = Math.max(1, Math.round(p.count));
  const cx = W / 2, cy = H / 2;
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const ang = (i / count) * Math.PI * 2 * (p.spread / 360) + hash01(i, 1) * 0.6;
    const speed = p.speed * (0.5 + hash01(i, 2) * 0.9) * 20 * (1 - p.drag * 0.7);
    const age = (t / life + hash01(i, 3)) % 1;
    const vx = Math.cos(ang) * speed;
    const vy = Math.sin(ang) * speed;
    const x = cx + vx * age * 0.22;
    const y = cy + vy * age * 0.22 + 0.5 * p.gravity * age * age * 22 - 8;
    const a = p.alpha * (1 - age);
    if (a <= 0.01) continue;
    ctx.strokeStyle = colorOf(p.hue, a);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - vx * 0.2 * p.streak * 10, y - vy * 0.2 * p.streak * 10);
    ctx.stroke();
  }
  ctx.restore();
}

function drawDecal(
  ctx: CanvasRenderingContext2D, W: number, H: number,
  p: Record<string, number>, t: number, texture?: CanvasImageSource | null,
) {
  const life = Math.max(0.2, p.life);
  const u = (t % life) / life;
  const grow = Math.min(1, u / Math.max(0.05, p.grow));
  const e = 1 - Math.pow(1 - grow, 3);
  const rx = p.radius * 62 * (0.3 + 0.7 * e);
  const ry = rx * 0.45;
  const cx = W / 2, cy = H * 0.62;
  const a = p.alpha * (1 - u * p.fade);
  if (a <= 0.01) return;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(1, ry / rx);
  ctx.translate(-cx, -cy);

  if (texture) {
    // ★ 纹理贴片：椭圆裁剪 + 图层纹理
    ctx.globalAlpha = Math.max(0, Math.min(1, a));
    ctx.beginPath();
    ctx.arc(cx, cy, rx, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(texture, cx - rx, cy - rx, rx * 2, rx * 2);
  } else {
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rx);
    grad.addColorStop(0, colorOf(p.hue, a));
    grad.addColorStop(0.55, colorOf(p.hue, a * 0.45));
    grad.addColorStop(1, colorOf(p.hue, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, rx, 0, Math.PI * 2);
    ctx.fill();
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
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, H * 0.62);
  ctx.lineTo(W, H * 0.62);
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
