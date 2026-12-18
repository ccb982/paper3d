/** 画布与特效使用同一份双波呼吸式 UV 位移。所有角度均为弧度。 */
export const UV_WARP_GLSL = /* glsl */ `
vec2 warpDrawingUv(vec2 uv, float uTime, float uDistortAmplitude, float uDistortFrequency,
                   float uDistortSpeed, float uDistortRotation) {
  float time = uTime;

  // 扭曲旋转：将UV旋转到扭曲坐标系
  float cosDR = cos(uDistortRotation);
  float sinDR = sin(uDistortRotation);
  vec2 dUv = uv - 0.5;
  vec2 rotUv = vec2(
    dUv.x * cosDR - dUv.y * sinDR,
    dUv.x * sinDR + dUv.y * cosDR
  );
  rotUv += 0.5;

  // 动态参数
  float amplitude = uDistortAmplitude * (0.5 + 0.5 * sin(time * 0.4));
  float frequency = uDistortFrequency;
  float phase = time * uDistortSpeed + 0.5 * sin(time * 0.3);

  // 水平偏移
  float offsetX = amplitude * sin(frequency * rotUv.y + phase);
  rotUv.x += offsetX;

  // 次级小波
  float secondaryAmp = amplitude * 0.3;
  float secondaryFreq = frequency * 1.8;
  float secondaryPhase = time * 2.5;
  rotUv.x += secondaryAmp * sin(secondaryFreq * rotUv.y + secondaryPhase);

  // 旋转回原始空间
  vec2 backUv = rotUv - 0.5;
  uv = vec2(
    backUv.x * cosDR + backUv.y * sinDR,
    -backUv.x * sinDR + backUv.y * cosDR
  );
  uv += 0.5;
  return uv;
}
`
