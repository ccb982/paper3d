import {decodeMultiFrame,buildResidualData} from '../../vendor/player/core/ftx';
import type {FrameTextureData} from '../../vendor/player/core/types';
export interface PreparedFtxMaterialAtlas{
  width:number;height:number;color:Uint8Array;normal:Uint8Array;
  relief:{variedPixels:number;occupiedPixels:number;meanTilt:number;maxTilt:number};
}
/** A neutral base and one real editor FTX luminance residual supply the
 * albedo modulation and tangent-space normal for all eight tiled materials.
 * GPU images are constructed once in the existing unified asset worker. */
export function buildResidualMaterial(frame:FrameTextureData):PreparedFtxMaterialAtlas{
  const res=buildResidualData(frame);
  if(!res||res.width!==1024||res.height!==512)throw Error('invalid shared relay material atlas');
  const w=res.width,h=res.height,tile=w/4,src=res.data,normal=new Uint8Array(w*h*2),color=new Uint8Array(w*h*4);
  let variedPixels=0,occupiedPixels=0,sum=0,maxTilt=0;
  for(let y=0;y<h;y++){
    const y0=Math.floor(y/tile)*tile,y1=y0+tile-1;
    const ym=Math.max(y0,y-1),yp=Math.min(y1,y+1),top=ym*w,mid=y*w,bot=yp*w,dyRow=(h-1-y)*w;
    for(let x=0;x<w;x++){
      const x0=Math.floor(x/tile)*tile,x1=x0+tile-1,xm=Math.max(x0,x-1),xp=Math.min(x1,x+1);
      const l=src[(top+xm)*4+2]+2*src[(mid+xm)*4+2]+src[(bot+xm)*4+2];
      const r=src[(top+xp)*4+2]+2*src[(mid+xp)*4+2]+src[(bot+xp)*4+2];
      const t=src[(top+xm)*4+2]+2*src[(top+x)*4+2]+src[(top+xp)*4+2];
      const b=src[(bot+xm)*4+2]+2*src[(bot+x)*4+2]+src[(bot+xp)*4+2];
      const role=Math.floor(x/tile)+Math.floor(y/tile)*4;
      const strength=[11,10,14,11,10,5,11,12][role]/(4*255);
      const dx=Math.max(-1.5,Math.min(1.5,-(r-l)*strength)),dy=Math.max(-1.5,Math.min(1.5,(b-t)*strength));
      const inv=1/Math.sqrt(1+dx*dx+dy*dy),nx=dx*inv,ny=dy*inv;
      const i=(dyRow+x)*2;
      normal[i]=Math.round((nx*.5+.5)*255);normal[i+1]=Math.round((ny*.5+.5)*255);
      // FTX residual +/- .25 is stored in the common +/- .5 representation.
      const height=Math.max(0,Math.min(1,2*src[(mid+x)*4+2]/255-.5));
      const levels=[.88,.86,.88,.84,.86,.94,.86,.78],contrast=[.86,.72,1.04,.95,.82,.40,.85,.98];
      const g=Math.round(255*Math.max(.25,Math.min(1,levels[role]+(height-.5)*contrast[role]))),c=(dyRow+x)*4;
      color[c]=color[c+1]=color[c+2]=g;color[c+3]=255;
      if(src[(mid+x)*4+3]){occupiedPixels++;const tilt=Math.hypot(nx,ny);if(tilt>.025)variedPixels++;sum+=tilt;if(tilt>maxTilt)maxTilt=tilt;}
    }
  }
  return {width:w,height:h,color,normal,relief:{variedPixels,occupiedPixels,meanTilt:sum/Math.max(1,occupiedPixels),maxTilt}};
}
export function prepareFtxMaterialAtlas(buffer:ArrayBuffer):PreparedFtxMaterialAtlas{
  const decoded=decodeMultiFrame(buffer),frame=decoded.frames.find(f=>f.name==='relay-shared-residual');
  if(!frame||decoded.frames.length!==1||decoded.palette.length!==1)throw Error('expected one shared residual/material base');
  return buildResidualMaterial(frame);
}

