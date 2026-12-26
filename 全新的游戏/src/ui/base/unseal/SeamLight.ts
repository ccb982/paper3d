import * as THREE from 'three';
import { lightColors, type OpeningLight } from '../GachaLight';
import { COLS, SIDES, at } from './PackCloth';
import { surface, dirty } from './PackSurface';

const spectrum=lightColors.rainbow.map(hex=>new THREE.Color(hex));

/** 在同一条连续色带上取样，内衬、光束和冲击波共用。 */
export function sampleLight(out:THREE.Color,light:OpeningLight,phase:number){
  if(light!=='rainbow')return out.set(lightColors[light][0]);
  // Tiny negative phases may round to exactly one after subtracting floor.
  // Wrap the index as well, so the rainbow seam never accesses past its palette.
  const s=Number.isFinite(phase)?((phase%1+1)%1)*spectrum.length:0;
  const base=Math.floor(s),i=base%spectrum.length;
  return out.copy(spectrum[i]).lerp(spectrum[(i+1)%spectrum.length],s-base);
}

// 以两排拉链齿之间的实际空隙为光源。每列顶点只按当地的开口量发光，合上后熄灭。
export class SeamLight {
  readonly colors=Array.from({length:COLS+1},()=>new THREE.Color());
  private readonly material=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,side:THREE.DoubleSide,blending:THREE.AdditiveBlending,
    vertexColors:true,
    uniforms:{time:{value:0},pulse:{value:0},rainbow:{value:false}},
    vertexShader:`
      attribute float gap;
      varying vec2 v;
      varying vec3 tint;
      varying float power;
      void main(){
        v=uv; power=gap; tint=color;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec3 tint;
      uniform bool rainbow;
      uniform float time, pulse;
      varying vec2 v;
      varying float power;
      float stripe(float x,float f,float speed){
        float p=.5+.5*cos(x*f+sin(17.*x+time*speed)*.89+speed*time);
        return p*p*p*p;
      }
      void main(){
        float h=v.y;
        float beam=stripe(v.x,27.,1.7)+.56*stripe(v.x,42.,-2.1);
        float streak=.09*stripe(v.x,140.,1.1)+.05*stripe(v.x,290.,-1.3);
        float fall=pow(max(0.,1.-h),2.3);
        float light=(.26+beam*1.45+streak)*fall + .93*exp(-h*9.);
        float white=clamp(.06+beam*.34+exp(-h*13.)*.74+pulse*.18,0.,1.);
        // 彩光保留包口白芯，向外散开的各束光仍能分辨颜色。
        if(rainbow){
          white=.07+.21*beam+.6*exp(-h*18.)+.12*pulse;
          light+=.28*fall;
        }
        vec3 col=mix(tint,vec3(1.),min(1.,white*white));
        // 光束升起后向拉链两端淡出，避免直边截断经过的冲击环。
        float sides=smoothstep(0.,.12,min(v.x,1.-v.x));
        float feather=mix(sides,1.,exp(-h*18.));
        gl_FragColor=vec4(col,feather*min(1.,power*light*(.82+pulse*.65)));
        #include <colorspace_fragment>
      }`,
  });
  readonly mesh:THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;
  constructor(){
    const uv:number[]=[],index:number[]=[];
    for(let i=0;i<=COLS;i++){
      uv.push(i/COLS,0,i/COLS,1);
      const a=i*2;
      if(i<COLS)index.push(a,a+1,a+2,a+1,a+3,a+2);
    }
    const n=2*(COLS+1);
    const geometry=surface(n,index,uv);
    geometry.setAttribute('gap',new THREE.BufferAttribute(new Float32Array(n),1).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color',new THREE.BufferAttribute(new Float32Array(n*3),3).setUsage(THREE.DynamicDrawUsage));
    this.mesh=new THREE.Mesh(geometry,this.material);
    this.material.forceSinglePass=true;
    this.mesh.renderOrder=4;
  }
  update(p:Float32Array,light:OpeningLight,open:number,time:number,pulse:number){
    const {position,gap,color}=this.mesh.geometry.attributes;
    // 把色带铺到已拉开的区间，半开时也能同时看到多种颜色。
    const span=Math.max(.28,open);
    let bright=0;
    for(let i=0;i<=COLS;i++){
      const a=at(i,0),b=at(i,SIDES),width=p[b+2]-p[a+2]-.024;
      const strength=THREE.MathUtils.smoothstep(width,.009,.21);
      bright+=strength;
      const x=(p[a]+p[b])*.5,y=p[b+1]+.004,z=p[b+2]-.017;
      const k=i*2;
      const c=sampleLight(this.colors[i],light,(1-i/COLS)/span+time*.14);
      color.setXYZ(k,c.r,c.g,c.b);color.setXYZ(k+1,c.r,c.g,c.b);
      position.setXYZ(k,x,y,z);
      position.setXYZ(k+1,x*1.64+.25,y+2.6+pulse*.7,z-.96);
      gap.setX(k,strength);gap.setX(k+1,strength);
    }
    this.mesh.visible=bright>.01;
    if(!this.mesh.visible)return;
    color.needsUpdate=gap.needsUpdate=true;dirty(this.mesh.geometry,false);
    const u=this.material.uniforms;
    u.rainbow.value=light==='rainbow';u.time.value=time;u.pulse.value=pulse;
  }
}
