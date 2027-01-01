// 原 FTX 的局部可视区域：使用多边形网格 + 原始 UV，不复制 GPU 纹理。
import * as THREE from 'three';
export interface FtxRegion {
  readonly sourceWidth:number; readonly sourceHeight:number;
  readonly x:number; readonly y:number; readonly width:number; readonly height:number;
  readonly outline:readonly (readonly [number,number])[];
}
export const RABBIT_MASK_ID='rabbit_mask';
export const RABBIT_HEAD_ASSET='/characters/protagonist/兔头.ftx3.gz';
export const RABBIT_HEAD_REGION:FtxRegion={
  sourceWidth:128,sourceHeight:128,x:14,y:0,width:114,height:94,
  // 保留耳朵、面颊和下巴；沿下颌裁掉手、脖子、身体及底部“辣鸡”文字。
  outline:[[14,0],[128,0],[128,94],[87,94],[72,91],[60,88],[48,85],[35,81],[28,78],[14,78]],
};
export function ftxRegion(key?:string):FtxRegion|null {
  return key==='rabbitHead'?RABBIT_HEAD_REGION:null;
}
/** 裁剪后的局部坐标仍是单位宽高平面；UV 指向原 FTX 的完整纹理。 */
export function createFtxRegionGeometry(region:FtxRegion):THREE.BufferGeometry{
  const verts=region.outline.map(([x,y])=>new THREE.Vector2((x-region.x)/region.width-.5,.5-(y-region.y)/region.height));
  const pos=verts.flatMap(v=>[v.x,v.y,0]);
  const uv=region.outline.flatMap(([x,y])=>[x/region.sourceWidth,1-y/region.sourceHeight]);
  const geom=new THREE.BufferGeometry();
  geom.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  geom.setIndex(THREE.ShapeUtils.triangulateShape(verts,[]).flat());
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}
/** 仅供现有 UI 图标画布使用，真实 3D 面具始终采样原始 FTX。 */
export function clipFtxIcon(source:HTMLCanvasElement,region:FtxRegion):HTMLCanvasElement{
  const c=document.createElement('canvas');c.width=region.width;c.height=region.height;
  const ctx=c.getContext('2d')!;
  ctx.beginPath();
  region.outline.forEach(([x,y],i)=>i?ctx.lineTo(x-region.x,y-region.y):ctx.moveTo(x-region.x,y-region.y));
  ctx.closePath();ctx.clip();ctx.drawImage(source,-region.x,-region.y);return c;
}
