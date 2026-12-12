// ============================================================
// cloudNoise.ts —— 云密度纹理的全局只读句柄
// ============================================================
// RenderManager 把云图（alpha = 密度）挂到这里；死亡/受击染料等
// 流体特效创建时可选绑定，作为低频噪声源。没有云（编辑器/基地）时
// 返回 null，特效自动退化为纯程序化。

import type * as THREE from 'three';

let noiseTexture: THREE.Texture | null = null;

export function setCloudNoiseTexture(tex: THREE.Texture | null): void {
  noiseTexture = tex;
}

export function getCloudNoiseTexture(): THREE.Texture | null {
  return noiseTexture;
}
