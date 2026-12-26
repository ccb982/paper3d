import * as THREE from 'three';
import { at, COLS, SIDES } from './PackCloth';

export function surface(vertices:number,indices:number[],uv:number[]){
  const geo=new THREE.BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute('position',new THREE.BufferAttribute(new Float32Array(vertices*3),3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
  return geo;
}

export function dirty(g:THREE.BufferGeometry,normal=true){
  g.attributes.position.needsUpdate=true;
  if(normal)g.computeVertexNormals();
  g.computeBoundingSphere();
}

// 只在显示网格上进行 Catmull-Rom 细分，物理解算仍使用原裁片的 1089 个质点。
const D=3, W=COLS*D, H=SIDES*D;
const weights=Array.from({length:D},(_,i)=>{
  const t=i/D,b=t*t,c=b*t;
  return [b-.5*(t+c),1-2.5*b+1.5*c,.5*t+2*b-1.5*c,.5*(c-b)];
});
function subdivide(src:Float32Array,dst:Float32Array,n:number,stride:number,start:number,base:number) {
  for(let i=0;i<=n*D;i++){
    const a=Math.floor(i/D), w=weights[i%D];
    const k=start+a*stride, l=a===0?k:k-stride;
    const r=a===n?k:k+stride, rr=a+1>=n?r:r+stride;
    for(let s=0;s<3;s++)dst[base+i*stride+s]=src[l+s]*w[0]+src[k+s]*w[1]+src[r+s]*w[2]+src[rr+s]*w[3];
  }
}
export class Shell {
  readonly geometry:THREE.BufferGeometry;
  private readonly tmp=new Float32Array((COLS+1)*(H+1)*3);
  constructor(){
    const indices:number[]=[],uv:number[]=[];
    for(let i=0;i<=W;i++)for(let j=0;j<=H;j++){
      uv.push(i/W,j/H);
      if(i===W||j===H)continue;
      const a=i*(H+1)+j,b=a+H+1;
      indices.push(a,b,a+1,b,b+1,a+1);
    }
    this.geometry=surface((W+1)*(H+1),indices,uv);
  }
  update(p:Float32Array) {
    const verts=this.geometry.attributes.position.array as Float32Array;
    for(let i=0;i<=COLS;i++)subdivide(p,this.tmp,SIDES,3,at(i,0),i*(H+1)*3);
    for(let j=0;j<=H;j++)subdivide(this.tmp,verts,COLS,(H+1)*3,j*3,j*3);
    dirty(this.geometry);
  }
}

// 每条织带两端缝在解算后的布面上。中间的松弛量、弯折和扭转随包体惯性变化。
const loops=[
  [[0,0,0],[-.16,-.065,.158],[-.18,-.226,.328],[-.19,-.384,.542],[-.117,-.45,.61],
   [-.035,-.411,.562],[.046,-.274,.39],[.136,-.166,.223],[0,0,0]],
  [[0,0,0],[-.182,.07,-.17],[-.156,.175,-.36],[-.085,.233,-.411],[0,.207,-.45],
   [.108,.202,-.422],[.17,.146,-.38],[.158,.057,-.245],[0,0,0]],
  [[0,0,0],[-.19,-.086,.276],[-.20,-.198,.394],[-.13,-.32,.48],[-.05,-.317,.514],
   [-.014,-.286,.451],[.134,-.168,.381],[.228,-.092,.243],[0,0,0]],
  [[0,0,0],[-.013,.03,-.066],[-.02,.013,-.112],[-.014,.006,-.137],[.08,-.003,-.145],
   [.09,.039,-.133],[.09,.057,-.124],[.02,.037,-.05],[0,0,0]],
];
const segments=48,cross=6;
export class Webbing {
  readonly geometry:THREE.BufferGeometry;
  private readonly points=Array.from({length:segments+1},()=>new THREE.Vector3());
  private readonly a=new THREE.Vector3();
  private readonly b=new THREE.Vector3();
  private readonly dir=new THREE.Vector3();
  private readonly width=new THREE.Vector3();
  private readonly face=new THREE.Vector3();
  private readonly curve=new THREE.CatmullRomCurve3(Array.from({length:9},()=>new THREE.Vector3()),false,'catmullrom');
  constructor(private index:number){
    const indices:number[]=[],uv:number[]=[];
    for(let i=0;i<=segments;i++)for(let j=0;j<=cross;j++){
      uv.push(j/cross,i/segments);
      if(i===segments||j===cross)continue;
      const a=i*(cross+1)+j,b=a+cross+1;
      indices.push(a,b,a+1,b,b+1,a+1);
    }
    this.geometry=surface((segments+1)*(cross+1),indices,uv);
  }
  update(p:Float32Array,sway:number) {
    const index=this.index, rear=index===1||index===3, sling=index===2;
    const j=rear?6:26,left=sling?0:10;
    const a=this.a.fromArray(p,at(left,j)),b=this.b.fromArray(p,at(COLS-left,j));
    const knots=this.curve.points;
    for(let i=0;i<knots.length;i++){
      const t=i/8,[x,y,z]=loops[index][i],w=Math.sin(Math.PI*t);
      const v=knots[i].lerpVectors(a,b,t);
      v.x+=x-.067*w*sway;
      v.y+=y+(sling?-.015:.012)+w*sway*(sling?.22:.18);
      v.z+=z+(rear?-.032:.043)+w*sway*.076;
      // 肩带在两端穿过金属环，松弛的中段要绕过鼓起的前袋。
      if(sling&&i>0&&i<8){
        const col=Math.round((v.x-a.x)/(b.x-a.x)*COLS);
        v.z=Math.max(v.z,p[at(col,24)+2]+.088);
      }
    }
    const pos=this.geometry.attributes.position,pts=this.points;
    for(let i=0;i<=segments;i++)this.curve.getPoint(i/segments,pts[i]);
    for(let i=0;i<=segments;i++){
      const t=i/segments,q=pts[i];
      const dir=this.dir.subVectors(pts[Math.min(segments,i+1)],pts[Math.max(0,i-1)]).normalize();
      const face=this.face.set(.06,1,rear?-.16:.33);
      const axis=this.width.crossVectors(dir,face).normalize();
      const twist=sling?1.1*Math.sin(t*6.28):.38*Math.sin(t*6.28+index*1.5)-.26;
      axis.applyAxisAngle(dir,twist);
      face.crossVectors(axis,dir).normalize();
      const width=sling?.068:index===3?.074:(.119+.017*Math.cos(t*6.28));
      for(let j=0;j<=cross;j++){
        const k=j/cross*2-1,r=width*k,h=(1-k*k)*(sling?.013:.025);
        pos.setXYZ(i*(cross+1)+j,q.x+axis.x*r+face.x*h,q.y+axis.y*r+face.y*h,q.z+axis.z*r+face.z*h);
      }
    }
    dirty(this.geometry);
  }
}
