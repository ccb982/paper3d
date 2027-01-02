import * as THREE from 'three';
import type { FtxAsset } from '../../vendor/player/FtxAsset';
import { CharacterHitDye } from '../../services/fx/CharacterHitDye';
import { createFtxMaterial,updateFtxMaterial } from '../../services/render/FTXQuad';
import type { Point } from '@haimao/contract';

/** 同一张图的鞋和小腿共享染料，掌心和手背则分别采样。 */
export class PlateDye {
  readonly state:{frameIndex:number};
  readonly dye=new CharacterHitDye();
  private materials:THREE.ShaderMaterial[]=[];
  private lastTexture:THREE.Texture|null=null;
  private lastMix=0;
  readonly pixels: {data:ArrayLike<number>;width:number;height:number};

  constructor(public readonly source:FtxAsset,readonly name:string) {
    const frameIndex=source.resolveFrame(name);
    if(frameIndex===null)throw Error('海猫缺少 FTX 帧 '+name);
    this.state={frameIndex};
    this.pixels=source.getFramePair(frameIndex)!.base.image;
    this.dye.radius=.105;
  }
  material(twoSided:boolean) {
    const m=createFtxMaterial();
    if(twoSided)m.side=THREE.DoubleSide;
    m.uniforms.uFluidClip.value=2;
    updateFtxMaterial(m,this.source,this.state.frameIndex,this.dye.getCompositeTexture(),this.dye.getFluidMix());
    this.materials.push(m);
    return m;
  }
  hit(u:number,v:number) {
    // 柔性纸片的碰撞体有厚度，边缘命中可能落在透明留白中，向最近的不透明像素收敛。
    const {width:w,height:h,data}=this.pixels;
    const x=Math.min(w-1,Math.max(0,Math.floor(w*u))),y=Math.min(h-1,Math.max(0,Math.floor(h*v)));
    let px=x, py=y;
    if(data[(y*w+x)*4+3]!<128) {
      let best=Infinity;
      for(let j=0;j<h;j++) {
        const d=(j-y)**2;
        if(d>best)continue;
        for(let i=0;i<w;i++){
          if(data[(j*w+i)*4+3]!<128)continue;
          const d2=d+(i-x)**2;
          if(d2<best){best=d2;px=i;py=j;}
        }
      }
    }
    this.dye.spawn(this,0,{x:(px+.5)/w,y:(py+.5)/h});
  }
  update(dt:number) {
    this.dye.update(dt);
    const mix=this.dye.getFluidMix();
    const fluid=this.dye.getCompositeTexture();
    if(fluid===this.lastTexture&&mix===this.lastMix)return;
    this.lastTexture=fluid;this.lastMix=mix;
    for(const m of this.materials)updateFtxMaterial(m,this.source,this.state.frameIndex,fluid,mix);
  }
  dispose(){this.dye.dispose();}
}

/** 在已经变形的网格上找最近点，再用该三角形的重心坐标还原原图 UV。 */
export function woundAt(mesh:THREE.Mesh,point:Point,layers:PlateDye[]) {
  mesh.updateWorldMatrix(true,false);
  const local=mesh.worldToLocal(new THREE.Vector3().copy(point));
  const g=mesh.geometry,idx=g.index,pos=g.getAttribute('position'),uv=g.getAttribute('uv');
  if(!idx)return;
  const tri=new THREE.Triangle(),p=new THREE.Vector3(),weights=new THREE.Vector3();
  let best=Infinity,u=.5,v=.5,layer=0;
  for(let i=0;i<idx.count;i+=3) {
    const a=idx.getX(i),b=idx.getX(i+1),c=idx.getX(i+2);
    tri.a.fromBufferAttribute(pos,a);tri.b.fromBufferAttribute(pos,b);tri.c.fromBufferAttribute(pos,c);
    tri.closestPointToPoint(local,p);
    const d=p.distanceToSquared(local);
    if(d>=best || !tri.getBarycoord(p,weights))continue;
    best=d;
    u=weights.x*uv.getX(a)+weights.y*uv.getX(b)+weights.z*uv.getX(c);
    v=weights.x*uv.getY(a)+weights.y*uv.getY(b)+weights.z*uv.getY(c);
    layer=layers.length>1&&i>=g.groups[1].start?1:0;
  }
  layers[layer].hit(u,1-v);
}
