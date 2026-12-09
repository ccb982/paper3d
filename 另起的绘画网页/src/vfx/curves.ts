// ============================================================
// vfx/curves —— 关键帧曲线：求值 + 32 点采样
// ============================================================
// 编辑期存关键帧（Lottie 思路），导出时按 §8.1 采成
// { valuerange: [0, 31], valuecurve: [32 个值] }。
// 纯函数，无 DOM / GL 依赖。

import type { Curve, Easing, SampledCurve } from './model';
import { VFX_SAMPLE_COUNT } from './model';

function applyEasing(t: number, easing: Easing | undefined): number {
  const x = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'easeIn': return x * x;
    case 'easeOut': return 1 - Math.pow(1 - x, 3);
    case 'easeInOut': return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    case 'linear':
    default: return x;
  }
}

/** 曲线求值（t ∈ [0,1]，段内应用 easing） */
export function evalCurve(curve: Curve, t: number): number {
  const keys = curve.keys;
  if (keys.length === 0) return 0;
  if (keys.length === 1) return keys[0].v;

  const tt = Math.max(0, Math.min(1, t));
  if (tt <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1];
  if (tt >= last.t) return last.v;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (tt >= a.t && tt <= b.t) {
      const span = b.t - a.t;
      const u = span <= 1e-9 ? 1 : (tt - a.t) / span;
      const e = applyEasing(u, curve.easing);
      return a.v + (b.v - a.v) * e;
    }
  }
  return last.v;
}

/** 等距采样 n 点（默认 32） */
export function sampleCurve(curve: Curve, n: number = VFX_SAMPLE_COUNT): number[] {
  const count = Math.max(2, Math.floor(n));
  const out: number[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = evalCurve(curve, i / (count - 1));
  return out;
}

/** 采样并包装成导出形态 */
export function sampleCurveJson(curve: Curve, n: number = VFX_SAMPLE_COUNT): SampledCurve {
  return { valuerange: [0, n - 1], valuecurve: sampleCurve(curve, n) };
}

/** 常量曲线 */
export function constCurve(v: number): Curve {
  return { keys: [{ t: 0, v }, { t: 1, v }] };
}

/** 两段曲线（起点 → 终点，可指定缓动） */
export function rampCurve(from: number, to: number, easing: Easing = 'linear'): Curve {
  return { keys: [{ t: 0, v: from }, { t: 1, v: to }], easing };
}

/** 多段曲线（按顺序给 {t,v}，默认线性） */
export function keyCurve(keys: { t: number; v: number }[], easing: Easing = 'linear'): Curve {
  const sorted = [...keys].sort((a, b) => a.t - b.t);
  return { keys: sorted, easing };
}
