// Crystal cleavage is precomputed per authored variant. Rendering never rescales
// intact crystal surfaces; each stage is a clipped solid with a real fracture cap.
import * as THREE from 'three';
import { MOBILE_RUNTIME } from '../../../platform/RuntimeBudget';
export interface CrystalSolid { pos:number[]; cut:boolean[] }
export function crystalSolid(pos:number[]):CrystalSolid{return {pos,cut:Array(pos.length/9).fill(false)};}
const epsilon=1e-7;
function emit(out:CrystalSolid,a:THREE.Vector3,b:THREE.Vector3,c:THREE.Vector3,cut:boolean):void{
  const n=new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a));
  if(n.lengthSq()<1e-14)return;
  out.pos.push(...a.toArray(),...b.toArray(),...c.toArray());out.cut.push(cut);
}
function span(s:CrystalSolid,n:THREE.Vector3):[number,number]{
  let lo=Infinity,hi=-Infinity;
  for(let i=0;i<s.pos.length;i+=3){const d=s.pos[i]*n.x+s.pos[i+1]*n.y+s.pos[i+2]*n.z;lo=Math.min(lo,d);hi=Math.max(hi,d);}
  return [lo,hi];
}
export function splitCrystal(s:CrystalSolid,n:THREE.Vector3,fraction:number):{rest:CrystalSolid;piece:CrystalSolid}|null{
  n=n.clone().normalize();const [lo,hi]=span(s,n);
  if(hi-lo<.015)return null;
  const plane=lo+(hi-lo)*fraction;
  const rest:CrystalSolid={pos:[],cut:[]},piece:CrystalSolid={pos:[],cut:[]},rim:THREE.Vector3[]=[];
  const unique=(p:THREE.Vector3)=>{if(!rim.some(v=>v.distanceToSquared(p)<1e-10))rim.push(p.clone());};
  for(let i=0;i<s.pos.length;i+=9){
    const v=[0,3,6].map(j=>new THREE.Vector3(s.pos[i+j],s.pos[i+j+1],s.pos[i+j+2]));
    const d=v.map(p=>n.dot(p)-plane);
    for(let k=0;k<3;k++){const j=(k+1)%3;if(d[k]*d[j]<-epsilon*epsilon)unique(v[k].clone().lerp(v[j],d[k]/(d[k]-d[j])));else if(Math.abs(d[k])<epsilon)unique(v[k]);}
    for(const [side,out] of [[-1,rest],[1,piece]] as const){
      const poly:THREE.Vector3[]=[];
      for(let k=0;k<3;k++){
        const j=(k+1)%3,a=d[k]*side>=-epsilon,b=d[j]*side>=-epsilon;
        if(a)poly.push(v[k]);
        if(a!==b&&Math.abs(d[k]-d[j])>epsilon)poly.push(v[k].clone().lerp(v[j],d[k]/(d[k]-d[j])));
      }
      for(let j=1;j+1<poly.length;j++)emit(out,poly[0],poly[j],poly[j+1],s.cut[i/9]);
    }
  }
  if(!rest.pos.length||!piece.pos.length||rim.length<3)return null;
  const center=new THREE.Vector3();for(const p of rim)center.add(p);center.multiplyScalar(1/rim.length);
  const ref=Math.abs(n.y)<.9?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0);
  const u=new THREE.Vector3().crossVectors(ref,n).normalize(),v=new THREE.Vector3().crossVectors(n,u);
  rim.sort((a,b)=>{
    const da=a.clone().sub(center),db=b.clone().sub(center);
    return Math.atan2(da.dot(v),da.dot(u))-Math.atan2(db.dot(v),db.dot(u));
  });
  for(let i=0;i<rim.length;i++){
    const a=rim[i],b=rim[(i+1)%rim.length];
    emit(rest,center,a,b,true);emit(piece,center,b,a,true);
  }
  return {rest,piece};
}
export interface CrystalColumn {remainder:CrystalSolid[];pieces:CrystalSolid[];apex:THREE.Vector3;maxY:number;minY:number}
export function fractureColumn(raw:number[],variant:number,index:number):CrystalColumn{
  let s=crystalSolid(raw);const remainder=[s],pieces:CrystalSolid[]=[];
  const apex=new THREE.Vector3(...raw.slice(-3) as [number,number,number]);
  const [minY,maxY]=span(s,new THREE.Vector3(0,1,0));
  const angle=(index*2.399963+variant*.85)%(2*Math.PI);
  // First cleave is along an oblique outer facet; later fractures remove small
  // angled sections. The original peak is retained whenever it is outside the cut.
  const cuts=maxY-minY>.55?[
    {n:new THREE.Vector3(Math.cos(angle),.18,Math.sin(angle)),f:.81},
    {n:new THREE.Vector3(.28*Math.cos(angle+1),1,.28*Math.sin(angle+1)),f:.77},
    {n:new THREE.Vector3(.24*Math.cos(angle+2),1,.24*Math.sin(angle+2)),f:.62},
  ]:[];
  for(const c of cuts){
    let split=splitCrystal(s,c.n,c.f);
    if(!split)split=splitCrystal(s,new THREE.Vector3(0,1,0),.72);
    if(split){pieces.push(split.piece);s=split.rest;remainder.push(s);}
  }
  pieces.push(s);remainder.push({pos:[],cut:[]});
  return {remainder,pieces,apex,maxY,minY};
}

/** All surviving surfaces and detached pieces use the same object-space UVs.
 * The newly exposed planes are distinct warmer mineral faces, not scale animation. */
export function crystalSurfaceGeometry(solids:readonly CrystalSolid[],center:readonly number[]=[0,0,0]):THREE.BufferGeometry|null{
  const positions:number[]=[],uv:number[]=[],color:number[]=[];
  for(const s of solids)for(let i=0;i<s.pos.length;i+=9){
    const a=new THREE.Vector3(s.pos[i],s.pos[i+1],s.pos[i+2]);
    const b=new THREE.Vector3(s.pos[i+3],s.pos[i+4],s.pos[i+5]),c=new THREE.Vector3(s.pos[i+6],s.pos[i+7],s.pos[i+8]);
    const n=new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();
    const ax=Math.abs(n.x),ay=Math.abs(n.y),az=Math.abs(n.z);
    const cut=s.cut[i/9];
    const shade=.88+.13*Math.sin(n.x*5.7+n.y*3.2+n.z*4.4);
    for(const p of [a,b,c]){
      positions.push(p.x-center[0],p.y-center[1],p.z-center[2]);
      if(ay>ax&&ay>az)uv.push(p.x*1.2,p.z*1.2);
      else if(ax>az)uv.push(p.z*1.15+p.x*.17,p.y*.72);
      else uv.push(p.x*1.15+p.z*.17,p.y*.72);
      color.push(cut ? 1.45 : shade,cut ? 1.19 : shade,cut ? .92 : shade);
    }
  }
  if(!positions.length)return null;
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setAttribute('color',new THREE.Float32BufferAttribute(color,3));g.computeVertexNormals();g.computeBoundingSphere();
  return g;
}

let texture:THREE.DataTexture|null=null;
/** One tileable mineral texture shared by every stage and flying shard. Coarse
 * marbling, sparse ochre veins, fine cloudy variation and a restrained specular look. */
export function crystalTexture():THREE.DataTexture {
  if(texture)return texture;
  const N=MOBILE_RUNTIME?128:256,data=new Uint8Array(N*N*4);
  const hash=(x:number,y:number)=>{let h=Math.imul(x+37,374761393)^Math.imul(y+91,668265263);h=Math.imul(h^(h>>>13),1274126177);return ((h^(h>>>16))>>>0)/4294967295;};
  const mod=(x:number,n:number)=>((x%n)+n)%n;
  const noise=(u:number,v:number,k:number)=>{
    const x=u*k,y=v*k,X=Math.floor(x),Y=Math.floor(y),fx=x-X,fy=y-Y,s=fx*fx*(3-2*fx),t=fy*fy*(3-2*fy);
    const a=hash(mod(X,k),mod(Y,k)),b=hash(mod(X+1,k),mod(Y,k)),c=hash(mod(X,k),mod(Y+1,k)),d=hash(mod(X+1,k),mod(Y+1,k));
    return (a+(b-a)*s)*(1-t)+(c+(d-c)*s)*t;
  };
  for(let y=0;y<N;y++)for(let x=0;x<N;x++){
    const u=x/N,v=y/N,cloud=MOBILE_RUNTIME?(.70*noise(u,v,4)+.30*noise(u,v,12)):(.57*noise(u,v,4)+.27*noise(u,v,12)+.12*noise(u,v,32)+.04*noise(u,v,96));
    const k=7,px=u*k,py=v*k,ix=Math.floor(px),iy=Math.floor(py);
    let a=99,b=99;
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
      const gx=ix+dx,gy=iy+dy,hx=mod(gx,k),hy=mod(gy,k);
      const ox=.15+.7*hash(hx+17,hy),oy=.15+.7*hash(hx,hy+27);
      const d=(px-gx-ox)**2+(py-gy-oy)**2;
      if(d<a){b=a;a=d;}else if(d<b)b=d;
    }
    const edge=Math.sqrt(b)-Math.sqrt(a);
    const seam=Math.max(0,1-edge*38);
    const vein=Math.max(0,1-edge*15)*Math.max(0,(noise(u,v,8)-.32)*1.7);
    const band=Math.pow(.5+.5*Math.sin(2*Math.PI*(u*3+v*5+noise(u,v,4)*.7)),9);
    const ridge=Math.pow(.5+.5*Math.sin(2*Math.PI*(u*5+v*8+noise(u,v,6)*.56)),15)*Math.max(0,(noise(u,v,7)-.35)*1.5);
    const grain=MOBILE_RUNTIME?0:(noise(u,v,96)-.5)*15,base=43+55*cloud+grain+12*band-11*seam;
    const accent=vein*.8+ridge*.55;
    const o=(y*N+x)*4;data[o]=Math.min(255,Math.max(0,base+110*accent+3));data[o+1]=Math.min(255,Math.max(0,base+65*accent));data[o+2]=Math.min(255,Math.max(0,base+11*accent+2));data[o+3]=255;
  }
  texture=new THREE.DataTexture(data,N,N);texture.colorSpace=THREE.SRGBColorSpace;texture.wrapS=texture.wrapT=THREE.RepeatWrapping;texture.magFilter=THREE.LinearFilter;texture.minFilter=THREE.LinearMipmapLinearFilter;texture.generateMipmaps=true;texture.needsUpdate=true;return texture;
}
export function disposeCrystalTexture():void{texture?.dispose();texture=null;}
