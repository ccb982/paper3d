/** Shared Gerstner gust and phase field, used by geometry and normal RT. */
export const WATER_MOTION_GLSL = /* glsl */ `
  // ★★ 水体随时间**自然变化**（2026-11-09 用户要求）：
  //   ① 大尺度**相位偏移**（空间上平滑变化 ⇒ 不同区域的水波不同步 ⇒ 不再像整体同步的贴图在滑）
  //   ② **风阵**：振幅随时间缓慢起伏（一阵一阵的感觉）
  //   ★ 两处（水面几何 / 离屏细节法线图）必须用**同一份公式**。
  float waterPhaseJitter(vec2 p, float t) {
    return 0.95 * sin(p.x * 0.043 + t * 0.050)
         + 0.72 * sin(p.y * 0.037 - t * 0.041)
         + 0.55 * sin((p.x + p.y) * 0.021 + t * 0.030);
  }
  float waterGust(vec2 p, float t) {
    // ★ 幅度随时间**随机**起伏（2026-11-09 用户：「随着时间幅度随机」）
    //   多频正弦叠加 ⇒ 伪随机（单一正弦是规则起伏，一眼看得出来）
    float g = 0.55 * sin(t * 0.37 + p.x * 0.0110 + 1.3)
            + 0.34 * sin(t * 0.23 - p.y * 0.0170 + 2.7)
            + 0.26 * sin(t * 0.61 + (p.x + p.y) * 0.0070 + 0.4)
            + 0.19 * sin(t * 1.13 - p.x * 0.0050 + 4.1)
            + 0.13 * sin(t * 1.91 + p.y * 0.0095 + 2.2);
    return clamp(1.0 + g * 0.62, 0.18, 2.1);   // 幅度在 ~0.2x ~ 2.1x 之间随机起伏
  }
`;
