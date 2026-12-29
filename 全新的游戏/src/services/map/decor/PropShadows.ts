// 主线程、预览和 Worker 共用。普通装饰是圆形，固定设施按正交安装后的世界半宽和半深烘焙。
export interface PropShadowVolume {
  x:number; z:number; y:number;
  r:number; h:number; halfDepth?:number;
}

export const SHADOW_STRIDE = 6;
export function packPropVolumes(volumes: readonly PropShadowVolume[]): Float32Array {
  const out = new Float32Array(volumes.length * SHADOW_STRIDE);
  volumes.forEach((p, i) => {
    const j=i*SHADOW_STRIDE;
    out[j]=p.x; out[j+1]=p.z; out[j+2]=p.y;
    out[j+3]=p.r; out[j+4]=p.h; out[j+5]=p.halfDepth ?? 0;
  });
  return out;
}
