import type { WebGLRenderer, WebGLRenderTarget } from 'three';

/** 同一帧可能同时绘制动态图标和同步首帧，二者共用游戏的 WebGL 上下文。 */
export function readIconPixelsAsync(
  renderer: WebGLRenderer, target: WebGLRenderTarget, width: number, height: number,
  buffer: Uint8Array | Uint8ClampedArray,
) {
  const pending = renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, buffer);
  // Three 在等待 GPU 前已提交 readPixels，取数据时会重新绑定自己的 PBO。
  // 等待期间及时解绑，否则同步 readPixels 无法写入 CPU 数组。
  const gl = renderer.getContext();
  if ('PIXEL_PACK_BUFFER' in gl) gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  return pending;
}
