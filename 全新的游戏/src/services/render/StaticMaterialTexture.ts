import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
/** Actual material raster reduction, with low-pass interpolation before upload. */
export function filterStaticMaterialCanvas(src:HTMLCanvasElement):HTMLCanvasElement {
  if(!MOBILE_RUNTIME)return src;
  const dst=document.createElement('canvas');
  dst.width=Math.max(1,Math.floor(src.width/2));dst.height=Math.max(1,Math.floor(src.height/2));
  const ctx=dst.getContext('2d')!;ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(src,0,0,dst.width,dst.height);
  return dst;
}
