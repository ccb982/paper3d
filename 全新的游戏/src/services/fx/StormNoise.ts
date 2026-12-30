import * as THREE from 'three';
import {hash2} from '../map/TerrainNoise';

/** One seamless noise tile shared by the sky, smoke and incandescent trail. */
export function stormNoise(){
  const n=128, data=new Uint8Array(n*n*4);
  const fade=(x:number)=>x*x*(3-2*x);
  for(let c=0;c<3;c++){
    const f=8<<c,mask=f-1;
    const noise=(x:number,z:number)=>hash2(x&mask,z&mask,733+c);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const u=x*f/n,v=y*f/n,ix=Math.floor(u),iy=Math.floor(v),a=fade(u-ix),b=fade(v-iy);
      const lo=(1-a)*noise(ix,iy)+a*noise(ix+1,iy);
      const hi=(1-a)*noise(ix,iy+1)+a*noise(ix+1,iy+1);
      const i=(y*n+x)*4;
      data[i+c]=Math.round(255*(lo+(hi-lo)*b));
      data[i+3]=255;
    }
  }
  const tex=new THREE.DataTexture(data,n,n);
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.magFilter=THREE.LinearFilter;
  tex.minFilter=THREE.LinearMipMapLinearFilter;
  tex.generateMipmaps=true;
  tex.needsUpdate=true;
  return tex;
}

