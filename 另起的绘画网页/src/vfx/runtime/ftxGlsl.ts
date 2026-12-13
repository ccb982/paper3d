// ============================================================
// vfx/runtime/ftxGlsl —— FTX 合成的唯一 GLSL 实现（base HSL + 残差 → RGB）
// ============================================================
// ★★★ 与 全新的游戏/src/vendor/player/core/ftxGlsl.ts 逐字一致（文档 §25.10-5：
//   编辑器与游戏共享 shader 先手动复制，稳定后再抽共享包；0.170 / 0.185 只吃字符串）。
//   改动必须两边同步，否则「编辑器所见」≠「运行时所得」，预览就失去意义。
//
// 公式来源：base 存 HSL（Float32 [H,S,L,A]，0~1），residual 存量化残差
//   （RGBA8，128 = 中性），合成时把残差偏置回落到 HSL 再加到 base 上。
// ============================================================

/** HSL → RGB（0~1）。与 CPU 版 `ftxHsl2rgb` 同一公式 */
export const FTX_HSL2RGB_GLSL = /* glsl */ `
  vec3 ftxHsl2rgb(float h, float s, float l) {
    vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
  }
`;

/** HSL→RGB + 残差合成（baseHSLA + residualRgb → rgb） */
export const FTX_COMPOSITE_GLSL = /* glsl */ `
  ${FTX_HSL2RGB_GLSL}
  /** baseHSLA + 量化残差 → RGB；rangeH/rangeSL 通常均为 0.5 */
  vec3 ftxCompositeRgb(vec4 baseHSLA, vec3 residual, float rangeH, float rangeSL) {
    float dH = (residual.r * 2.0 - 1.0) * rangeH;
    float dS = (residual.g * 2.0 - 1.0) * rangeSL;
    float dL = (residual.b * 2.0 - 1.0) * rangeSL;
    float finalH = fract(baseHSLA.r + dH);
    float finalS = clamp(baseHSLA.g + dS, 0.0, 1.0);
    float finalL = clamp(baseHSLA.b + dL, 0.0, 1.0);
    return ftxHsl2rgb(finalH, finalS, finalL);
  }
`;
