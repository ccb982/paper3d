import type {ChunkData} from '../ChunkGenerator';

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

// Only the fixed parts cast baked shadows. Draw the stove, canopy and posts
// against their own level. The melting screen and moving weight never bake in.
export function fixtureShadows(cd:ChunkData):PropShadowVolume[]{
  const out:PropShadowVolume[]=[];
  for(const t of cd.regionalSites??[]){
    const lx=t.index%15*4+2,lz=Math.floor(t.index/15)*4+2;
    if(cd.levels[60*lz+lx]>=2)continue;
    function mount(u:number,v:number,w:number,d:number,h:number){
      u+=t.bankPost?1.42:0;
      out.push({x:cd.chunkX*60+lx+t.dz*u+t.dx*v,z:cd.chunkZ*60+lz-t.dx*u+t.dz*v,
        y:t.y,r:(t.dx?d:w)/2,h,halfDepth:(t.dx?w:d)/2});
    }
    switch(t.kind){
      case 'rim':case 'victoria':case 'iberia':case 'kjerag':
        if(!t.bankPost){
          mount(0,0,3.83,3.33,4.13);
          for(const side of [-1,1])for(const v of [-1.28,1.28])mount(1.62*side,v,.36,.36,1.1);
        }
        mount(0,0,1.32,1.32,1.53);
        break;
      case 'aegir':
        mount(0,0,2.19,2.2,.38);
        for(const side of [-1,1])mount(side*1.37,0,.49,.43,2.44);
        break;
      case 'columbia':mount(0,0,1.36,1.13,1.87);break;
      case 'leithanien':mount(0,-.88,3.27,1.12,3.05);break;
      case 'siesta':mount(0,0,2.18,1.49,.54);break;
      case 'pithead':
        mount(0,-.52,2.52,1.78,1.84);mount(0,.07,1.38,1.21,6.7);
        for(const s of [-1,1])for(const v of [-1.34,1.26])mount(s*1.44,v,.66,.68,1.25);
        break;
      case 'survey':mount(0,0,1.12,.93,1.44);break;
    }
  }
  return out;
}
