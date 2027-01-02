import {decodeMultiFrame,buildBaseHslDataU8,buildResidualData} from '../../vendor/player/core/ftx';
import type {FrameTextureData,PaletteColor} from '../../vendor/player/core/types';
import {compositeHslResidualToRgba} from './ftxComposite';

export interface PreparedFtxMaterialAtlas{
  size:number;color:Uint8Array;surface:Uint8Array;normal:Uint8Array;
  relief:{variedPixels:number;occupiedPixels:number;meanTilt:number;maxTilt:number};
}
function composite(frame:FrameTextureData,palette:PaletteColor[]){
  const base=buildBaseHslDataU8(frame,palette),res=buildResidualData(frame);
  if(!base||!res)throw Error('missing FTX material pixels');
  const rgba=compositeHslResidualToRgba(base.data,res.data,base.width,base.height);
  // DataTexture flipY is disabled. Reorder the authored top-down rows once.
  const out=new Uint8Array(rgba.length),stride=base.width*4;
  for(let y=0;y<base.height;y++)out.set(rgba.subarray(y*stride,(y+1)*stride),(base.height-1-y)*stride);
  return out;
}
/** Decode tangent-space normals straight from the editor's luminance
 * residual. H/S are never interpreted as geometric normals. A single
 * neutral height base prevents color-region edges creating false relief. */
export function buildResidualNormals(frame:FrameTextureData){
  const res=buildResidualData(frame);
  if(!res||res.width!==res.height||res.width%4!==0)throw Error('invalid material relief atlas');
  const n=res.width,tile=n/4,src=res.data,normal=new Uint8Array(n*n*2);
  let variedPixels=0,occupiedPixels=0,sum=0,maxTilt=0;
  for(let y=0;y<n;y++){
    const y0=Math.floor(y/tile)*tile,y1=y0+tile-1;
    const ym=Math.max(y0,y-1),yp=Math.min(y1,y+1);
    const top=ym*n,mid=y*n,bot=yp*n,dyRow=(n-1-y)*n;
    for(let x=0;x<n;x++){
      const x0=Math.floor(x/tile)*tile,x1=x0+tile-1,xm=Math.max(x0,x-1),xp=Math.min(x1,x+1);
      // B is already normalized to the common +/- .5 FTX range by
      // buildResidualData. The deliberately encoded relief uses +/- .25.
      // Sobel differentiates real residual values, without per-frame noise.
      const l=src[(top+xm)*4+2]+2*src[(mid+xm)*4+2]+src[(bot+xm)*4+2];
      const r=src[(top+xp)*4+2]+2*src[(mid+xp)*4+2]+src[(bot+xp)*4+2];
      const t=src[(top+xm)*4+2]+2*src[(top+x)*4+2]+src[(top+xp)*4+2];
      const b=src[(bot+xm)*4+2]+2*src[(bot+x)*4+2]+src[(bot+xp)*4+2];
      // 512px tile and 256px mobile tile retain the same world-scale slopes.
      const gain=11*(tile/512)/(4*255);
      const dx=Math.max(-2,Math.min(2,-(r-l)*gain)),dy=Math.max(-2,Math.min(2,(b-t)*gain));
      const inv=1/Math.sqrt(1+dx*dx+dy*dy),nx=dx*inv,ny=dy*inv,i=(dyRow+x)*2;
      normal[i]=Math.round((nx*.5+.5)*255);normal[i+1]=Math.round((ny*.5+.5)*255);
      if(src[(mid+x)*4+3]){
        occupiedPixels++;const tilt=Math.hypot(nx,ny);
        if(tilt>.035)variedPixels++;sum+=tilt;if(tilt>maxTilt)maxTilt=tilt;
      }
    }
  }
  return {normal,relief:{variedPixels,occupiedPixels,meanTilt:sum/Math.max(1,occupiedPixels),maxTilt}};
}
/** Shared FTX prepare worker task; only final GPU-ready arrays are transferred.
 * No retained duplicate HSL or frame-residual textures in the asset cache. */
export function prepareFtxMaterialAtlas(buffer:ArrayBuffer):PreparedFtxMaterialAtlas{
  const decoded=decodeMultiFrame(buffer),find=(name:string)=>decoded.frames.find(f=>f.name===name);
  const color=find('relay-albedo'),surface=find('relay-surface'),height=find('relay-relief-residual');
  if(!color||!surface||!height)throw Error('missing FTX material frame');
  const size=color.bbox.w;
  if(size>2048||size<256||[color,surface,height].some(f=>f.bbox.w!==size||f.bbox.h!==size))throw Error('FTX material frame size mismatch');
  const colorData=composite(color,decoded.palette),surfaceData=composite(surface,decoded.palette);
  const {normal,relief}=buildResidualNormals(height);
  return {size,color:colorData,surface:surfaceData,normal,relief};
}

