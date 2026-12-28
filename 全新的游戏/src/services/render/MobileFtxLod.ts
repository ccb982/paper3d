import * as THREE from 'three';
import {compositeHslResidualToRgba} from '../../fx/tex/ftxComposite';
import {vramAdd,vramRemove} from '../debug/VramMeter';

/** Original FTX frames stay untouched. Far LOD stores one shared, alpha-aware
 * half-resolution composite per original frame, never per entity. */
const cache=new WeakMap<THREE.DataTexture,THREE.DataTexture>();
export function filterFtxRgba(src:Uint8ClampedArray,w:number,h:number,factor=2){
  const width=Math.ceil(w/factor),height=Math.ceil(h/factor),data=new Uint8Array(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let r=0,g=0,b=0,a=0,n=0;
    for(let py=y*factor;py<Math.min(h,(y+1)*factor);py++)for(let px=x*factor;px<Math.min(w,(x+1)*factor);px++){
      const i=(py*w+px)*4,aa=src[i+3]/255;r+=src[i]*aa;g+=src[i+1]*aa;b+=src[i+2]*aa;a+=aa;n++;
    }
    const o=(y*width+x)*4;if(a>0){data[o]=Math.round(r/a);data[o+1]=Math.round(g/a);data[o+2]=Math.round(b/a);}data[o+3]=Math.round(255*a/n);
  }
  return {data,width,height};
}
export function filteredFtxFrame(base:THREE.DataTexture,residual:THREE.DataTexture):THREE.DataTexture|null {
  const hit=cache.get(base);if(hit)return hit;
  const b=base.image as {data:Uint8Array|Float32Array;width:number;height:number};
  const r=residual.image as {data:Uint8Array;width:number;height:number};
  if(!b?.data||!r?.data||b.width!==r.width||b.height!==r.height||b.width<=1||b.height<=1)return null;
  const composite=compositeHslResidualToRgba(b.data,r.data,b.width,b.height,{alpha:'continuous'});
  const out=filterFtxRgba(composite,b.width,b.height);
  const tex=new THREE.DataTexture(out.data,out.width,out.height,THREE.RGBAFormat,THREE.UnsignedByteType);
  tex.name='FTX-distance-filtered';tex.flipY=false;tex.magFilter=THREE.LinearFilter;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.generateMipmaps=true;tex.needsUpdate=true;
  cache.set(base,tex);vramAdd('assets',tex,Math.ceil(out.data.byteLength*4/3));
  const release=()=>{cache.delete(base);vramRemove('assets',tex);tex.dispose();base.removeEventListener('dispose',release);};
  base.addEventListener('dispose',release);return tex;
}
