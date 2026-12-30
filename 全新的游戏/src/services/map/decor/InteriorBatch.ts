import * as THREE from 'three';
import { swatches, interiorMaterials, type Swatch } from './InteriorAtlas';

export interface FurnitureBody { x: number; y: number; z: number; width: number; height: number; depth: number }
type Point = [number, number, number];
const buffers = () => ({position: [] as number[], color: [] as number[], uv: [] as number[], index: [] as number[]});
const colors = new THREE.Color();
const cos = [1,0,-1,0], sin = [0,1,0,-1];

/** 所有尺寸为米，墙面坐标 +z 指向房间，+y 向上；每块各合并一次实体与柔光。 */
export class InteriorBatch {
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
      layer.add(new THREE.Mesh(geo,interiorMaterials()[key]));
    }
    return layer.children.length ? layer : null;
  }
}
