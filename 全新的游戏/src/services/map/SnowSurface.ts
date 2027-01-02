import * as T from 'three';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {groundSnow} from '../render/BlizzardWeather';
import type {RasterMap} from './RasterMap';
import type {ChunkData} from './ChunkGenerator';
import type {TerrainMaterial} from './TerrainMaterial';
import {makeSnowMaterial} from './SnowMaterial';
import {SNOW} from './SnowField';

type Point={x:number;z:number};
type Light=(cx:number,cz:number)=>TerrainMaterial|undefined;
type Patch={n:number;stamp:number;cap:number;data:Float32Array;offset:number;dirty:boolean;rim:number;
  resolution:number;version:number;detail:number;minY:number;maxY:number};
type Job={bx:number;bz:number;n:number;batch:Batch;i:number;cap:number;score:number;stamp:number;detail:number};
const range=MOBILE_RUNTIME?24:36;
const spacing=9; // xyz, drift multiplier, initial depth, impression, refill clock, slope xz
const indexCache=new Map<number,Uint16Array>();
function indices(n:number,mask:number){
  const key=n*16+mask;
  const cached=indexCache.get(key);if(cached)return cached;
  const row=n+1;
  const a=new Uint16Array((n*n+n*4)*6);
  let k=0;
  const quad=(i:number,j:number,r:number,s:number)=>{
    a[k++]=i;a[k++]=r;a[k++]=j;a[k++]=r;a[k++]=s;a[k++]=j;
  };
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
    const i=z*row+x;
    quad(i,i+1,i+row,i+row+1);
  }
  // Tight returns into the parent surface, never span two different cliffs.
  for(let side=0;side<4;side++)if(mask&(1<<side))for(let j=0;j<n;j++){
    const i=rim(n,side,j),b=row*row+side*row+j;
    quad(i,rim(n,side,j+1),b,b+1);
  }
  const used=a.subarray(0,k);indexCache.set(key,used);return used;
}
function rim(n:number,side:number,j:number){
  const row=n+1;
  return side===0?j:side===1?j*row+n:side===2?n*row+n-j:(n-j)*row;
}
function capacity(n:number){return 2**Math.ceil(Math.log2(Math.max(1024,n)));}

/** One draw per visible terrain chunk. Static drift and light data are not
 * rebaked during a storm. Only changed patches upload new contact vertices. */
class Batch {
  readonly patches=new Map<number,Patch>();
  readonly mesh:T.Mesh<T.BufferGeometry,T.ShaderMaterial>;
  private buffer?:T.InterleavedBuffer;
  private index?:T.BufferAttribute;
  private changed=false;
  private readonly bounds=new T.Box3();
  private readonly point=new T.Vector3();
  layout=true;
  visible=false;
  constructor(readonly cd:ChunkData,readonly top:TerrainMaterial,private scene:T.Scene){
    const material=makeSnowMaterial(top,cd.chunkX*60,cd.chunkZ*60);
    this.mesh=new T.Mesh(new T.BufferGeometry(),material);
    this.mesh.name='snow/'+cd.chunkX+'/'+cd.chunkZ;
    // Write opaque snow depth before the much heavier terrain material.
    // Holes and thin edges still reveal the original bed with no second pass.
    this.mesh.renderOrder=-4;
    // A conservative bound covers all submitted positions including the
    // displaced surface. Never scan the unused tail of a grown buffer.
    this.mesh.frustumCulled=true;
    this.mesh.visible=false;
    top.userData.snowActive=true;
    scene.add(this.mesh);
  }
  touch(){this.changed=true;}
  commit(gain:number,fill:number){
    const mesh=this.mesh;
    mesh.material.uniforms.uSnowLayer.value.set(gain,fill);
    mesh.visible=this.patches.size>0;
    if(!mesh.visible||!this.layout&&!this.changed)return;
    this.changed=false;
    if(this.layout){
      let floats=0,count=0;
      for(const patch of this.patches.values()){
        floats+=patch.data.length;count+=indices(patch.n,patch.rim).length;
      }
      if(!this.buffer||this.buffer.array.length<floats||!this.index||this.index.count<count){
        mesh.geometry.dispose();
        mesh.geometry=new T.BufferGeometry();
        this.buffer=new T.InterleavedBuffer(new Float32Array(capacity(floats/spacing)*spacing),spacing);
        this.buffer.setUsage(T.DynamicDrawUsage);
        this.index=new T.BufferAttribute(new Uint32Array(capacity(count)),1).setUsage(T.DynamicDrawUsage);
        mesh.geometry.setAttribute('position',new T.InterleavedBufferAttribute(this.buffer,3,0));
        mesh.geometry.setAttribute('snow',new T.InterleavedBufferAttribute(this.buffer,4,3));
        mesh.geometry.setAttribute('cutSlope',new T.InterleavedBufferAttribute(this.buffer,2,7));
        mesh.geometry.setIndex(this.index);
      }
      let at=0,k=0;
      this.bounds.makeEmpty();
      for(const patch of this.patches.values()){
        patch.offset=at;
        this.bounds.expandByPoint(this.point.set(patch.data[0],patch.minY,patch.data[2]));
        const last=(patch.n+1)**2*spacing-spacing;
        this.bounds.expandByPoint(this.point.set(patch.data[last],patch.maxY,patch.data[last+2]));
        this.buffer.array.set(patch.data,at);
        const src=indices(patch.n,patch.rim);
        const base=at/spacing;
        for(let i=0;i<src.length;i++)this.index.array[k++]=base+src[i];
        at+=patch.data.length;
        patch.dirty=false;
      }
      this.buffer.clearUpdateRanges();this.buffer.addUpdateRange(0,at);this.buffer.needsUpdate=true;
      this.index.clearUpdateRanges();this.index.addUpdateRange(0,k);this.index.needsUpdate=true;
      mesh.geometry.boundingSphere=this.bounds.getBoundingSphere(mesh.geometry.boundingSphere??new T.Sphere());
      mesh.geometry.boundingSphere.radius+=1;
      mesh.geometry.setDrawRange(0,k);this.layout=false;
    }else{
      for(const patch of this.patches.values())if(patch.dirty){
        this.buffer!.array.set(patch.data,patch.offset);
        this.buffer!.addUpdateRange(patch.offset,patch.data.length);
        this.buffer!.needsUpdate=true;
        patch.dirty=false;
      }
    }
  }
  release(){
    this.top.userData.snowActive=false;
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();this.mesh.material.dispose();
    this.patches.clear();
  }
}

export class SnowSurface {
  private batches=new Map<number,Batch>();
  private jobs:Job[]=[];
  private dirty=new Set<number>();
  private lastX=Infinity;
  private lastZ=Infinity;
  private generation=-1;
  private revision=-1;
  private nextScan=0;
  private thaw=false;
  private frozen=false;
  constructor(private map:RasterMap,private scene:T.Scene,private light:Light){
    map.snow.onExcavate=this.excavate;
  }
  private excavate=(x:number,z:number)=>{
    if(!this.batches.size||Math.abs(x-this.lastX)>range+6||Math.abs(z-this.lastZ)>range+6)return;
    for(let i=Math.floor((x-2)/4);i<=Math.floor((x+3)/4);i++)
      for(let j=Math.floor((z-2)/4);j<=Math.floor((z+3)/4);j++){
        const cx=Math.floor(i/15),cz=Math.floor(j/15);
        const b=this.batches.get(cx*1048576+cz);
        if(b?.patches.has(((j-cz*15)*15+i-cx*15)*16))this.dirty.add(i*1048576+j);
      }
    this.nextScan=0;
  };
  private plan(p:Point){
    const snow=this.map.snow;
    this.jobs.length=0;
    for(const b of this.batches.values())b.visible=false;
    // Do not request new chunks, even if a camera is looking into the distance.
    for(let cx=Math.floor((p.x-range)/60);cx<=Math.floor((p.x+range)/60);cx++)
      for(let cz=Math.floor((p.z-range)/60);cz<=Math.floor((p.z+range)/60);cz++){
        const cd=this.map.getChunkData(cx,cz);
        if(!cd||!snow.hasCover(cd))continue;
        const top=this.light(cx,cz);if(!top)continue;
        const key=cx*1048576+cz;
        let batch=this.batches.get(key);
        if(batch&&(batch.top!==top||batch.cd!==cd)){batch.release();this.batches.delete(key);batch=undefined;}
        if(!batch){batch=new Batch(cd,top,this.scene);this.batches.set(key,batch);}
        batch.visible=true;
        for(let i=0;i<225;i++){
          const bx=cx*15+i%15,bz=cz*15+Math.floor(i/15);
          const d2=(bx*4+2-p.x)**2+(bz*4+2-p.z)**2;
          const patch=batch.patches.get(i*16);
          const id=cd.blockTypes[i];
          const cap=(id===4?this.map.iceLevel?.(bx,bz):cd.caveCap?.[i])??NaN;
          if(d2>(range+(patch?4.9:2.9))**2||(id===2||id===4)&&!Number.isFinite(cap)){
            this.removeTile(batch,i);
            continue;
          }
          const stamp=snow.pageVersion(bx,bz);
          // Hysteresis avoids allocating and uploading a new layout as a
          // player strafes across the same LOD boundary several times.
          const resolution=patch?.resolution??0;
          const radius=(MOBILE_RUNTIME?13:20)+(patch?.detail?1.8:0);
          const near=(MOBILE_RUNTIME?6:10)+(resolution===16?1.8:0);
          const mid=(MOBILE_RUNTIME?15:23)+(resolution>=8?1.8:0);
          const detail=stamp&&d2<radius**2?(MOBILE_RUNTIME||d2>(patch?.detail===16?12:10)**2?8:SNOW.grid):0;
          const n=d2<near**2?16:d2<mid**2?8:4;
          const terrainChanged=this.dirty.has(bx*1048576+bz)||patch&&!Object.is(patch.cap,cap);
          if(patch&&patch.resolution===n&&patch.detail===detail&&patch.version===stamp&&!terrainChanged)continue;
          this.jobs.push({bx,bz,n,batch,i,cap,detail,stamp,score:d2-(terrainChanged?320:stamp?170:0)});
        }
      }
    this.jobs.sort((a,b)=>b.score-a.score);
    this.lastX=p.x;this.lastZ=p.z;
    if(this.dirty.size)for(const key of this.dirty){
      const bx=Math.round(key/1048576),bz=key-bx*1048576;
      if((bx*4+2-p.x)**2+(bz*4+2-p.z)**2>(range+5)**2)this.dirty.delete(key);
    }
    for(const [key,b] of this.batches)if(!b.visible){b.release();this.batches.delete(key);}
  }
  private removeTile(batch:Batch,i:number){
    const key=i*16,patch=batch.patches.get(key);if(!patch)return;
    const count=patch.detail?16:1;
    for(let j=0;j<count;j++)batch.patches.delete(key+j);
    batch.layout=true;
  }
  private change(patch:Patch,high:boolean,stamp:number){
    const {n,data}=patch,snow=this.map.snow,fill=snow.refill(high);
    for(let j=0;j<(n+1)**2;j++){
      const i=j*spacing;
      data[i+5]=stamp?snow.loss(data[i],data[i+2]):0;
      data[i+6]=fill;
    }
    const delta=(patch.detail?1:4)/n,row=(n+1)*spacing;
    for(let z=0;z<=n;z++)for(let x=0;x<=n;x++){
      const i=(z*(n+1)+x)*spacing;
      const lo=x?data[i-spacing+5]:snow.loss(data[i]-delta,data[i+2]);
      const hi=x<n?data[i+spacing+5]:snow.loss(data[i]+delta,data[i+2]);
      const up=z?data[i-row+5]:snow.loss(data[i],data[i+2]-delta);
      const down=z<n?data[i+row+5]:snow.loss(data[i],data[i+2]+delta);
      data[i+7]=(hi-lo)/(2*delta);data[i+8]=(down-up)/(2*delta);
    }
    patch.dirty=true;patch.stamp=stamp;
  }

  // Unmarked areas use a single low-poly patch. Once touched, split just
  // that tile into 1 m squares. Only squares containing a real impression
  // receive a 6.25 cm grid. Shared cells are refreshed in one atomic job.
  private build(job:Job){
    const {bx,bz,batch,i,detail,stamp,cap}=job;
    const snow=this.map.snow,key=bx*1048576+bz,old=batch.patches.get(i*16);
    const rebuild=this.dirty.delete(key)||!old||!Object.is(old.cap,cap)||!!old.detail!==!!detail;
    if(rebuild)this.removeTile(batch,i);
    for(let j=0;j<(detail?16:1);j++){
      const version=detail?snow.cellVersion(bx,bz,j):stamp;
      const n=detail?(version?detail:job.n/4):job.n;
      const index=i*16+j;
      let patch=batch.patches.get(index);
      if(!patch||patch.n!==n){
        patch=this.surface(job,n,j);
        batch.patches.set(index,patch);batch.layout=true;
      }
      patch.version=stamp;patch.detail=detail;patch.resolution=job.n;
      if(patch.stamp!==version){
        this.change(patch,snow.isMountain(batch.cd),version);batch.touch();
      }
    }
  }
  private surface(job:Job,n:number,j:number):Patch{
    const {bx,bz,batch,cap,i,detail}=job,cd=batch.cd,map=this.map,snow=map.snow;
    const dx=detail?j%4:0,dz=detail?j>>2:0;
    const size=detail?1:4;
    const mask=detail?(!dz?1:0)|(dx===3?2:0)|(dz===3?4:0)|(!dx?8:0):15;
    const row=n+1,total=row*row+(mask?row*4:0);
    const data=new Float32Array(total*spacing);
    const initial=snow.initial(cd,i);
    const edges=(cd.finishHints?.[i]??0)&15;
    let at=0,minY=Infinity,maxY=-Infinity;
    for(let iz=0;iz<=n;iz++)for(let ix=0;ix<=n;ix++){
      const u=dx+ix*size/n,v=dz+iz*size/n;
      const x=bx*4+u,z=bz*4+v;
      // Evaluate our own side of every cliff. Returns are inset into the
      // underlying face to avoid coplanar noise with quantised cliff walls.
      const wx=u===4?x-.00001:x,wz=v===4?z-.00001:z;
      const ground=map.surfaceHeightAt(wx,wz);
      const h=Number.isFinite(cap)?Math.max(cap,ground):ground;
      const sheltered=map.underRoof(wx,h+.036,wz)||(cd.blockTypes[i]===4&&h>cap+.025);
      const edge=edges?Math.min(edges&1?v:4,edges&2?4-u:4,edges&4?4-v:4,edges&8?u:4):4;
      const drop=edge<.3?.3-Math.sqrt(Math.max(0,.6*edge-edge*edge)):0;
      data[at++]=x;data[at++]=h-drop;data[at++]=z;
      minY=Math.min(minY,h);maxY=Math.max(maxY,h);
      data[at++]=sheltered?0:snow.factor(wx,wz,cd,i);
      data[at++]=initial;at+=4;
    }
    for(let side=0;side<4;side++)if(mask&(1<<side))for(let k=0;k<=n;k++){
      const a=rim(n,side,k)*spacing;
      at=(row*row+side*row+k)*spacing;
      data[at]=data[a]+(side===1?-.033:side===3?.033:0);
      data[at+1]=data[a+1]-.10;
      data[at+2]=data[a+2]+(side===0?.033:side===2?-.033:0);
    }
    return {n,cap,data,minY,maxY,stamp:0,offset:0,dirty:true,rim:mask,resolution:job.n,version:job.stamp,detail};
  }
  update(dt:number,p:Point){
    const snow=this.map.snow;
    if(this.generation!==snow.run){
      this.clear();this.generation=snow.run;
    }
    const thaw=snow.lowland>.0001,frozen=!!this.map.iceLevel;
    groundSnow.value.set(p.x,p.z,range,Math.min(1,snow.lowland/.12));
    if((this.nextScan-=dt)<=0||thaw!==this.thaw||this.frozen!==frozen||
       this.revision!==snow.revision||(p.x-this.lastX)**2+(p.z-this.lastZ)**2>4){
      this.plan(p);
      this.revision=snow.revision;this.thaw=thaw;this.frozen=frozen;this.nextScan=.23;
    }
    // A cold start and an incoming front are spread over several frames.
    const end=this.jobs.length?performance.now()+(MOBILE_RUNTIME?.53:.79):0;
    while(this.jobs.length){
      this.build(this.jobs.pop()!);
      if(performance.now()>=end)break;
    }
    for(const b of this.batches.values()){
      const high=snow.isMountain(b.cd);
      b.commit(high?snow.mountain:snow.lowland,snow.refill(high));
    }
  }
  clear(){
    for(const b of this.batches.values())b.release();
    this.jobs.length=this.nextScan=0;this.batches.clear();this.dirty.clear();
    groundSnow.value.set(0,0,0,0);
  }
  dispose(){
    this.clear();
    if(this.map.snow.onExcavate===this.excavate)this.map.snow.onExcavate=undefined;
  }
}