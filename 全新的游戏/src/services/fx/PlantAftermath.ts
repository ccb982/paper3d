import * as THREE from 'three';
import type {FxRuntime,FxStudioHandle} from '../../fx';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';
import {plantCell,type PlantBlast,type PlantRoot} from '../map/decor/PlantDamage';
import {hash2} from '../map/TerrainNoise';
import type {Visibility} from '../visibility';

type Burst={x:number;y:number;z:number;age:number;direction:number;size:number;ice:boolean;tree:boolean;seed:number};
type Flame={handle:FxStudioHandle;seen:boolean};
const CAP=MOBILE_RUNTIME?80:240;
const LIMIT=MOBILE_RUNTIME?8:20;

/** Short lived splinters share a single draw. Burning crowns borrow studio flames,
 * never registering a second damage volume at the same location. */
export class PlantAftermath {
  private bits?:THREE.InstancedMesh<THREE.BufferGeometry,THREE.MeshBasicMaterial>;
  private readonly bursts:Burst[]=[];
  private readonly flames=new Map<number,Flame>();
  private readonly dummy=new THREE.Object3D();
  private readonly color=new THREE.Color();
  constructor(private scene:THREE.Scene){}
  private createBits(){
    const geo=new THREE.OctahedronGeometry(1,0);
    const mesh=new THREE.InstancedMesh(geo,new THREE.MeshBasicMaterial(),CAP);
    mesh.name='vegetation:splinters';
    mesh.frustumCulled=false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.count=0;
    this.scene.add(mesh);
    return mesh;
  }
  burst(p:PlantRoot,origin:PlantBlast,size:number,ice:boolean){
    if(this.bursts.length>=32)this.bursts.shift();
    this.bursts.push({x:p.x,y:p.y,z:p.z,age:0,size,ice,tree:p.key==='young_tree',
      seed:plantCell(p.x,p.z),direction:Math.atan2(p.z-origin.z,p.x-origin.x)});
  }
  step(dt:number,vis:Visibility|null){
    if(!this.bursts.length)return;
    const mesh=this.bits??=this.createBits(),d=this.dummy;
    mesh.count=0;
    for(let j=this.bursts.length-1;j>=0;j--){
      const b=this.bursts[j],t=b.age+=dt;
      if(t>2.1){this.bursts.splice(j,1);continue;}
      if(!vis||vis.distance(b.x,b.z)>77||!vis.intersectsSphere(b.x,b.y+3,b.z,16))continue;
      const n=b.tree?24:9;
      for(let i=0;i<n&&mesh.count<CAP;i++){
        const k=hash2(b.seed,i,39),r=hash2(b.seed,i,67);
        const wood=b.tree&&i<5;
        const a=b.direction+(k-.5)*2.5;
        const dist=(6+12*r)*(1-Math.exp(-t*1.35));
        const h=b.size*(.14+.6*k)+(4+11*r)*t-9.8*t*t;
        if(h<0)continue;
        d.position.set(b.x+Math.cos(a)*dist,b.y+h,b.z+Math.sin(a)*dist);
        d.rotation.set(t*(5+4*k),a+t*(6+r),k*9+t*7);
        const s=(.65+.5*r)*Math.min(1,h*3,3*(2.1-t));
        d.scale.set(wood?.12:.055,wood?b.size*.17:.12+.1*k,wood?.12:.025).multiplyScalar(s);
        d.updateMatrix();
        mesh.setMatrixAt(mesh.count,d.matrix);
        mesh.setColorAt(mesh.count++,this.color.setHex(b.ice?(r>.5?0xdfffff:0x6cbfeb):
          wood?0x492719:r>.74?0xff9838:k>.4?0x545126:0x281610));
      }
    }
    mesh.visible=mesh.count>0;
    if(mesh.visible){mesh.instanceMatrix.needsUpdate=true;mesh.instanceColor!.needsUpdate=true;}
  }
  /** Called on environment samples. The studio player owns per-frame orientation and LOD. */
  fire(p:PlantRoot,size:number,burn:number,fx:FxRuntime|null,vis:Visibility|null){
    if(!fx||!vis||vis.distance(p.x,p.z)>56||!vis.intersectsSphere(p.x,p.y+size*.5,p.z,size))return;
    const id=plantCell(p.x,p.z),scale=Math.min(2.75,.55*size+.22);
    let f=this.flames.get(id);
    const y=p.y+.6*scale+size*.32*(1-burn);
    if(!f?.handle.active){
      if(!f&&this.flames.size>=LIMIT)return;
      const handle=fx.spawn({kind:'studio',groupId:'volume-fire-demo',x:p.x,y,z:p.z,scale,space:'upright',seed:id>>>0,sustain:true});
      this.flames.set(id,f={handle,seen:true});
    }
    f.seen=true;
    f.handle.setPosition(p.x,y,p.z);
    f.handle.setStrength(Math.min(1,burn*10,(1-burn)*4));
  }
  finishSample(){
    for(const [id,f] of this.flames){
      if(!f.seen){f.handle.dispose();this.flames.delete(id);}
      else f.seen=false;
    }
  }
  dispose(){
    for(const f of this.flames.values())f.handle.dispose();
    this.flames.clear();this.bursts.length=0;
    const mesh=this.bits;
    if(mesh){mesh.removeFromParent();mesh.geometry.dispose();mesh.material.dispose();mesh.dispose();this.bits=undefined;}
  }
}
