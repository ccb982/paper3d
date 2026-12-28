/** Split only render buffers. Original top/wall buffers remain authoritative for
 *  physics and the existing incremental cache. No instance can be shared if a
 *  patch changed its vertices or tint. Identical regular membership keeps
 *  incremental update ranges in compact-buffer coordinates. */
import { fineTopProfile, sampleFineTop, SHARED_BEVEL_R } from './FineTopProfile';
import { POS_Y_OFF, POS_Y_SPAN, toU16, type FaceGeometry, type SharedFineGeometry } from './FaceBuild';
import type { FaceTable } from './FaceTable';
import type { BlockSource } from './Refinements';

type Span={id:number,v:number,n:number,i:number,m:number,p?:number[]};
function neutral(g:FaceGeometry,v:number,n:number):boolean{
  const c=g.colors;
  if(!c)return false;
  for(let i=v*4;i<(v+n)*4;i+=4)if(c[i]!==255||c[i+1]!==255||c[i+2]!==255||c[i+3]!==0)return false;
  return true;
}
function packedY(y:number){return toU16((y-POS_Y_OFF)/POS_Y_SPAN);}
function yMatch(g:FaceGeometry,i:number,y:number){
  // Incremental pristine bytes have already made one quantize/dequantize roundtrip.
  return g.vertices16?Math.abs(g.vertices16[i*3+1]-packedY(y))<=1:Math.abs(g.vertices[i*3+1]-y)<.002;
}

function finish(g:FaceGeometry,spans:Span[],fineS:number,kind:'top'|'wall'):SharedFineGeometry|undefined{
  let n=0,m=0,instances=0;
  for(const s of spans){if(s.p)instances++;else{n+=s.n;m+=s.m;}}
  if(!instances)return;
  const params=new Float32Array(instances*16),ids=new Uint32Array(instances);
  const vertices=new Float32Array(n*3),vertices16=g.vertices16?new Uint16Array(n*3):undefined;
  const uvs=g.uvs?new Uint16Array(n*2):undefined,colors=g.colors?new Uint8Array(n*4):undefined;
  const indices=n<=65536?new Uint16Array(m):new Uint32Array(m);
  const rv:{start:number;count:number}[]=[],ri:{start:number;count:number}[]=[];
  let v=0,i=0,k=0,r=0;
  const ranges=g.updateRanges?.vertex;
  for(const s of spans){
    if(s.p){params.set(s.p,k*16);ids[k++]=s.id;continue;}
    vertices.set(g.vertices.subarray(s.v*3,(s.v+s.n)*3),v*3);
    vertices16?.set(g.vertices16!.subarray(s.v*3,(s.v+s.n)*3),v*3);
    uvs?.set(g.uvs!.subarray(s.v*2,(s.v+s.n)*2),v*2);
    colors?.set(g.colors!.subarray(s.v*4,(s.v+s.n)*4),v*4);
    for(let a=0;a<s.m;a++)indices[i+a]=g.indices[s.i+a]+v-s.v;
    if(ranges){
      while(r<ranges.length&&ranges[r].start+ranges[r].count<=s.v)r++;
      if(r<ranges.length&&ranges[r].start<s.v+s.n){rv.push({start:v,count:s.n});ri.push({start:i,count:s.m});}
    }
    v+=s.n;i+=s.m;
  }
  return {kind,fineS,ids,params,regular:{vertices,vertices16,uvs,colors,indices,topTriCount:kind==='top'?m/3:0,
    updateRanges:ranges?{vertex:rv,index:ri}:undefined}};
}

/** All untouched fine cells (bevel, its seam halo, and weld fine cells) reuse the
 *  same two LOD grids. Per-cell profile supports curved corners and mixed ramps.
 *  Verify packed geometry against the authoritative source before sharing. */
export function splitSharedFineTop(g:FaceGeometry,table:FaceTable,src:BlockSource,fine:Uint8Array,fs:number):SharedFineGeometry|undefined{
  const spans:Span[]=[];let v=0,i=0;
  for(let cell=0;cell<3600;cell++){
    const enabled=!!fine[cell],n=enabled?(fs+1)**2:4,m=enabled?fs*fs*6:6;
    let p:number[]|undefined;
    if(enabled&&neutral(g,v,n)){
      const a=fineTopProfile(table,src,cell%60,Math.floor(cell/60));
      let pass=true;
      for(let iz=0;iz<=fs&&pass;iz++)for(let ix=0;ix<=fs;ix++){
        if(!yMatch(g,v+iz*(fs+1)+ix,sampleFineTop(a,ix/fs,iz/fs))){pass=false;break;}
      }
      if(pass)p=a;
    }
    spans.push({id:cell,v,n,i,m,p});v+=n;i+=m;
  }
  if(v*3!==g.vertices.length||i!==g.indices.length)return;
  return finish(g,spans,fs,'top');
}

/** Unaffected subdivided wall strips reuse the LOD strip grid when the two
 *  endpoint profiles fit exactly (linear or circular top, linear lower edge).
 *  Damaged, interrupted and genuinely irregular walls stay in the old mesh. */
export function splitSharedFineWall(g:FaceGeometry,table:FaceTable,fs:number):SharedFineGeometry|undefined {
  if(!g.uvs||g.vertices.length%12)return;
  const spans:Span[]=[];const quads=g.vertices.length/12;
  const pos=g.vertices;
  const grid=(x:number)=>Math.round(x*fs)/fs;
  const R=SHARED_BEVEL_R;
  const drop=(u:number,flag:number)=>{
    const d=Math.min(flag&1?u:Infinity,flag&2?1-u:Infinity);
    return d<R?R-Math.sqrt(Math.max(0,2*R*d-d*d)):0;
  };
  for(let q=0;q<quads;){
    const v=q*4,i=q*6,b=v*3;
    const x=grid(pos[b]),z=grid(pos[b+2]),dx=grid(pos[b+3])-x,dz=grid(pos[b+5])-z;
    const u=g.uvs[v*2]/65535,w=g.uvs[v*2+1]/65535;
    const bx=Math.floor(u*15),bz=Math.floor(w*15);
    const dir=dx===0?(Math.abs(x-(bx*4-26))<.01?0:1):(Math.abs(z-(bz*4-26))<.01?2:3);
    const side=table.cells[bz*15+bx]?.sides[dir];
    let p:number[]|undefined;
    if(side&&(side.kind==='bevel'||side.arcNeighbor||side.oppKind==='bevel')&&
       Math.abs(Math.abs(dx+dz)-1/fs)<1e-5&&Math.abs((dx!==0?x:z)-Math.round(dx!==0?x:z))<1e-5&&q+fs<=quads&&neutral(g,v,fs*4)){
      let good=true;
      for(let j=0;j<fs;j++){
        const bb=(q+j)*12, vv=(q+j)*4;
        if(Math.abs(grid(pos[bb])-(x+dx*j))>1e-5||Math.abs(grid(pos[bb+2])-(z+dz*j))>1e-5||
          Math.abs(grid(pos[bb+3])-(x+dx*(j+1)))>1e-5||Math.abs(grid(pos[bb+5])-(z+dz*(j+1)))>1e-5||
          g.uvs[vv*2]!==g.uvs[v*2]||g.uvs[vv*2+1]!==g.uvs[v*2+1]){good=false;break;}
      }
      if(good){
        const last=(q+fs-1)*4;
        const ta=pos[v*3+1],tb=pos[(last+1)*3+1],ba=pos[(v+3)*3+1],bb=pos[(last+2)*3+1];
        for(let flags=0;flags<4&&!p;flags++){
          let ok=true;
          const t0=ta+drop(0,flags),t1=tb+drop(1,flags);
          for(let j=0;j<fs&&ok;j++){
            const a=v+j*4, f=j/fs,h=(j+1)/fs;
            const top=(t:number)=>t0+(t1-t0)*t-drop(t,flags);
            const bot=(t:number)=>ba+(bb-ba)*t;
            ok=yMatch(g,a,top(f))&&yMatch(g,a+1,top(h))&&yMatch(g,a+2,bot(h))&&yMatch(g,a+3,bot(f));
          }
          if(ok){
            // Reverse strip direction for the original flipped index winding.
            const rev=dir===1||dir===2;
            p=[rev?x+dx*fs:x,rev?z+dz*fs:z,(rev?-dx:dx)*fs,(rev?-dz:dz)*fs,
              rev?t1:t0,rev?t0:t1,rev?bb:ba,rev?ba:bb,rev?(flags>>1)&1:flags&1,rev?flags&1:(flags>>1)&1,u,w,0,0,0,1];
          }
        }
      }
    }
    const count=p?fs:1;
    // Side quad ordinal may change after a hole; membership change then forces a full compact upload.
    spans.push({id:q,v,n:count*4,i,m:count*6,p});q+=count;
  }
  if(quads*6!==g.indices.length)return;
  return finish(g,spans,fs,'wall');
}
