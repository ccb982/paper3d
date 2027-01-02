import * as THREE from 'three';
import { swatches, interiorMaterials, type Swatch } from './InteriorAtlas';

export interface FurnitureBody { x: number; y: number; z: number; width: number; height: number; depth: number }
/** Exterior palette entries are roughness, metallic fraction and emission [0..2]. */
export type FinishPalette = ReadonlyMap<number,readonly [number,number,number]>;
type Point = [number, number, number];
const buffers = () => ({position: [] as number[], color: [] as number[], uv: [] as number[], index: [] as number[]});
const colors = new THREE.Color();
const cos = [1,0,-1,0], sin = [0,1,0,-1];

/** 所有尺寸为米，墙面坐标 +z 指向房间，+y 向上；每块各合并一次实体与柔光。 */
export class InteriorBatch {
  private finishData:number[]=[];
  constructor(private readonly outdoor?:FinishPalette) {}
  private solid = buffers();
  private soft = buffers();
  private x = 0; private y = 0; private z = 0;
  private c = 1; private s = 0;
  readonly bodies: FurnitureBody[] = [];

  frame(x:number,y:number,z:number,face=0,offset=0) {
    this.c=cos[face]; this.s=sin[face];
    this.x=x+offset*this.s; this.z=z-offset*this.c; this.y=y;
  }

  body(x:number,y:number,z:number,w:number,h:number,d:number) {
    this.bodies.push({
      x:this.x+x*this.c-z*this.s, y:this.y+y, z:this.z+z*this.c+x*this.s,
      width:this.s?d:w, depth:this.s?w:d, height:h,
    });
  }

  private quad(tex:Swatch, color:number, a:Point, b:Point, c:Point, d:Point, light=1, base=1) {
    const dst = tex==='shade'||tex==='halo' ? this.soft : this.solid;
    const slot = swatches.indexOf(tex);
    const u = (slot%4)/4, v = .75-Math.floor(slot/4)/4, pad = .0035;
    dst.uv.push(u+pad,v+pad,u+.25-pad,v+pad,u+.25-pad,v+.25-pad,u+pad,v+.25-pad);
    const start=dst.position.length/3;
    if(this.outdoor&&dst===this.solid){
      const coat=this.outdoor.get(color);
      const rough=coat?.[0]??(tex==='plain'?.57:.87);
      const metallic=coat?.[1]??(tex==='plain'?.09:0);
      const lit=coat?.[2]??0;
      for(let i=0;i<4;i++)this.finishData.push(Math.round(rough*255),Math.round(metallic*255),Math.round(lit*127.5));
      // Keep the hand-painted falloff at the foot. The sun supplies face shading.
      light=lit?1:1.34*(.78+.22*light);
    }
    colors.setHex(color).multiplyScalar(light);
    for(const [x,y,z] of [a,b,c,d]){
      dst.position.push(this.x+x*this.c-z*this.s,this.y+y,this.z+z*this.c+x*this.s);
      const f=(a[1]===y && a[1]!==d[1])?base:1;
      dst.color.push(colors.r*f,colors.g*f,colors.b*f);
    }
    dst.index.push(start,start+1,start+2,start,start+2,start+3);
  }

  panel(x:number,y:number,z:number,w:number,h:number,tex:Swatch,color=0xffffff,base=1) {
    this.quad(tex,color,[x-w/2,y-h/2,z],[x+w/2,y-h/2,z],[x+w/2,y+h/2,z],[x-w/2,y+h/2,z],1,base);
  }

  top(x:number,y:number,z:number,w:number,d:number,tex:Swatch,color=0xffffff) {
    this.quad(tex,color,[x-w/2,y,z+d/2],[x+w/2,y,z+d/2],[x+w/2,y,z-d/2],[x-w/2,y,z-d/2]);
  }

  box(x:number,y:number,z:number,w:number,h:number,d:number,color:number,tex:Swatch='wood') {
    const l=x-w/2,r=x+w/2,b=y-h/2,t=y+h/2,n=z-d/2,f=z+d/2;
    this.quad(tex,color,[l,b,f],[r,b,f],[r,t,f],[l,t,f],.91,.75);
    this.quad(tex,color,[r,b,n],[l,b,n],[l,t,n],[r,t,n],.6,.8);
    this.quad(tex,color,[r,b,f],[r,b,n],[r,t,n],[r,t,f],.65,.83);
    this.quad(tex,color,[l,b,n],[l,b,f],[l,t,f],[l,t,n],.76,.83);
    this.quad(tex,color,[l,t,f],[r,t,f],[r,t,n],[l,t,n],1.19);
    this.quad(tex,color,[l,b,n],[r,b,n],[r,b,f],[l,b,f],.39);
  }

  /** Tapered cut in the horizontal plane. Different end widths allow
   * chipped edges, rails and branching pressure faults in the same batch. */
  ribbon(x:number,z:number,u:number,v:number,y:number,w:number,d:number,color:number) {
    const r=.5/Math.max(.0001,Math.hypot(u-x,v-z)),a=(z-v)*r,b=(u-x)*r;
    this.quad('plain',color,[x+a*w,y,z+b*w],[u+a*d,y,v+b*d],[u-a*d,y,v-b*d],[x-a*w,y,z-b*w]);
  }
  /** Flush stone or metal inlay, optionally a single sector of a ring. */
  annulus(y:number,inner:number,outer:number,color:number,start=0,end=Math.PI*2,n=64){
    const p=(j:number,r:number):Point=>[r*Math.sin(start+(end-start)*j/n),y,r*Math.cos(start+(end-start)*j/n)];
    for(let i=0;i<n;i++)this.quad('plain',color,p(i,inner),p(i,outer),p(i+1,outer),p(i+1,inner));
  }
  /** Splayed slab, shingles and angular armour. Winding faces outwards. */
  wedge(x:number,y:number,z:number,w:number,h:number,d:number,topW:number,topD:number,
    shiftX:number,shiftZ:number,color:number,tex:Swatch='plain'){
    const ring=(a:number,b:number,e:number,f:number,g:number):Point[]=>[
      [a-e,b,g+f],[a+e,b,g+f],[a+e,b,g-f],[a-e,b,g-f]];
    const lo=ring(x,y,w*.5,d*.5,z),hi=ring(x+shiftX,y+h,topW*.5,topD*.5,z+shiftZ);
    for(let i=0;i<4;i++)this.quad(tex,color,lo[i],lo[(i+1)%4],hi[(i+1)%4],hi[i],.91,.66);
    this.quad(tex,color,hi[0],hi[1],hi[2],hi[3],1.08);
  }

  /** Four-sided braces, drip rails and tie rods with a real silhouette. */
  beam(a:Point,b:Point,w:number,d:number,color:number,tex:Swatch='plain'){
    const u=new THREE.Vector3(...a),v=new THREE.Vector3(...b);
    const axis=v.clone().sub(u).normalize();
    const side=new THREE.Vector3(0,0,1);
    if(Math.abs(axis.z)>.95)side.set(1,0,0);
    const lateral=axis.clone().cross(side).normalize().multiplyScalar(w*.5);
    const vertical=axis.clone().cross(lateral).normalize().multiplyScalar(d*.5);
    const ring=(p:THREE.Vector3)=>[[1,1],[-1,1],[-1,-1],[1,-1]].map(([x,y])=>
      p.clone().addScaledVector(lateral,x).addScaledVector(vertical,y).toArray() as Point);
    const lo=ring(u),hi=ring(v);
    for(let i=0;i<4;i++)this.quad(tex,color,lo[i],lo[(i+1)%4],hi[(i+1)%4],hi[i],.92,.79);
    this.quad(tex,color,lo[3],lo[2],lo[1],lo[0],.81);
    this.quad(tex,color,hi[0],hi[1],hi[2],hi[3]);
  }

  /** 平面饰条，沿墙面画拱肋、钟针和斜撑。 */
  strip(x:number,y:number,u:number,v:number,z:number,w:number,color:number) {
    const k=.5*w/Math.max(.0001,Math.hypot(u-x,v-y)), a=(y-v)*k,b=(u-x)*k;
    this.quad('plain',color,[x-a,y-b,z],[u-a,v-b,z],[u+a,v+b,z],[x+a,y+b,z]);
  }

  disc(x:number,y:number,z:number,r:number,color:number,n=12) {
    const p=(i:number):Point=>[x+Math.cos(i*Math.PI*2/n)*r,y+Math.sin(i*Math.PI*2/n)*r,z];
    for(let i=0;i<n;i+=2)this.quad('plain',color,[x,y,z],p(i),p(i+1),p(i+2));
  }

  awning(y:number,d:number,fall:number,color:number) {
    this.quad('plain',color,[-2,y-fall,d],[2,y-fall,d],[2,y,0],[-2,y,0]);
    this.panel(0,y-fall-.055,d,4,.11,'plain',color,.45);
  }

  arrow(x:number,y:number,z:number,color:number) {
    const p:Point=[x,y,z+.6];
    const q:Point=[x,y,z+.28];
    this.quad('plain',color,p,[x+.6,y,z-.04],[x+.6,y,z-.32],q);
    this.quad('plain',color,q,[x-.6,y,z-.32],[x-.6,y,z-.04],p);
    this.top(x,y,z-.1,.17,.98,'plain',color);
  }

  /** 八棱陶罐、木桶或金属灯座。截面给出高度和半径。 */
  vessel(x:number,y:number,z:number,rings:number[][],hues:number[],tex:Swatch='plain') {
    const at = (i:number,k:number):Point => [
      x+Math.sin(i*Math.PI/4)*rings[k][1],y+rings[k][0],z+Math.cos(i*Math.PI/4)*rings[k][1],
    ];
    const last=rings.length-1;
    for(let i=0;i<8;i++){
      for(let k=0;k<last;k++){
        this.quad(tex,hues[k]??hues[0],at(i,k),at(i+1,k),at(i+1,k+1),at(i,k+1),
          .77+.24*Math.cos((i+1)*Math.PI/4),.84);
      }
      const p:Point=[x,y+rings[last][0],z];
      this.quad('plain',hues[last]??hues[0],at(i,last),at(i+1,last),p,p);
    }
  }

  finish(name='building-interior') {
    const layer=new THREE.Group();
    layer.name=name;
    for(const key of ['solid','soft'] as const){
      const b=this[key];
      if(!b.index.length)continue;
      const geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(b.position,3));
      geo.setAttribute('color',new THREE.Float32BufferAttribute(b.color,3));
      geo.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));
      geo.setIndex(b.index);
      const lit=this.outdoor&&key==='solid';
      if(lit){
        geo.setAttribute('finishData',new THREE.Uint8BufferAttribute(this.finishData,3,true));
        geo.computeVertexNormals();
      }
      layer.add(new THREE.Mesh(geo,interiorMaterials()[lit?'outdoor':key]));
    }
    return layer.children.length ? layer : null;
  }
}
