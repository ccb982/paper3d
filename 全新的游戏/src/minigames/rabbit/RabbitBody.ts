import * as THREE from 'three';
import type { FrameAssetSource } from '../../services/fx/AssetSource';
import { FxRendererBase } from '../../services/render/FxRendererBase';
import type { VisitorBodyLike } from '../../services/render/VisitorBodyLike';
import type { FtxAsset } from '../../vendor/player/FtxAsset';
import { compositeFrameToCanvas } from '../../fx/tex/ftxComposite';
import { rabbitStance, centerHeight, supportHeight, smooth, TAU, type RabbitPose } from './RabbitMotion';

function group(parent:THREE.Object3D,x=0,y=0,z=0){
  const g=new THREE.Group();g.position.set(x,y,z);parent.add(g);return g;
}
function fur(color:number){
  return new THREE.MeshStandardMaterial({color,roughness:.88,metalness:0});
}

/** 兔头的头贴来自原始的 128px FTX。四肢、尾巴和耳朵共用同一份球面几何。 */
export class RabbitBody extends FxRendererBase implements VisitorBodyLike {
  readonly root=new THREE.Group();
  readonly trunk=group(this.root);
  private readonly chest=group(this.trunk);
  private readonly head=group(this.chest,0,.80,.045);
  private readonly sphere=new THREE.SphereGeometry(1,20,14);
  private readonly ivory=fur(0xeeeae6);
  private readonly white=fur(0xfffaf5);
  private readonly rose=fur(0xffaea9);
  private readonly red=fur(0xe74435);
  private readonly dark=fur(0x333544);
  private readonly badge=new THREE.MeshBasicMaterial({color:0xff4832});
  private readonly paws=[-1,1].map(side=>this.makeSide(side));
  private readonly scarf=group(this.chest,.33,.25,-.1);
  private readonly shadow:THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>;
  private readonly face:THREE.Mesh<THREE.PlaneGeometry,THREE.MeshBasicMaterial>|null;
  private readonly alpha?:ImageData;
  private readonly aim=group(this.chest,0,-.135,.51);
  private readonly walk:RabbitPose={depth:0,clearance:0,lean:0,roll:0,tuck:0};
  private clock=0;
  private stride=0;
  private speed=0;
  private hit=0;
  private dialogueLight=0;
  private readonly facing=new THREE.Vector3();

  constructor(scene:THREE.Scene,asset:FrameAssetSource|null,private height=2.9){
    super();
    this.root.name='兔头';this.root.scale.setScalar(height/3.13);
    // 椭圆后腿夹住躯干，腹部、爪心和耳廓分色。
    this.oval(this.chest,this.ivory,0,-.15,0,.486,.649,.415);
    this.oval(this.chest,this.white,0,-.17,.175,.402,.55,.284);
    this.oval(this.chest,this.white,0,-.43,-.435,.226,.219,.235);
    this.oval(this.head,this.ivory,0,.023,-.057,.589,.544,.478);
    this.oval(this.chest,this.dark,0,.228,0,.472,.128,.418);
    this.oval(this.chest,this.red,0,.289,.018,.502,.119,.429).rotation.z=-.065;
    this.oval(this.scarf,this.red,.195,-.15,-.186,.122,.33,.086).rotation.z=.94;
    this.oval(this.scarf,this.red,.208,-.015,-.18,.08,.278,.071).rotation.z=1.68;
    for(const [i,m] of [this.dark,this.white,this.badge,this.white,this.badge].entries()){
      const r=[.221,.196,.149,.100,.052][i];
      this.oval(this.chest,m,0,-.135,.437+i*.012,r,r,.022);
    }
    if(asset){
      const source=compositeFrameToCanvas(asset as unknown as FtxAsset,0,{alpha:'continuous'});
      this.alpha=source.getContext('2d')!.getImageData(0,0,source.width,source.height);
      const map=new THREE.CanvasTexture(source);map.colorSpace=THREE.SRGBColorSpace;
      // 贴片保留原字样和透明边缘，随头部、翻身一起转动。
      const face=new THREE.Mesh(new THREE.PlaneGeometry(1.43,1.43),new THREE.MeshBasicMaterial({
        map,alphaTest:.15,transparent:true,toneMapped:false,
      }));
      face.position.set(-.008,-.059,.488);
      this.head.add(face);this.face=face;
    }else this.face=null;
    const c=document.createElement('canvas');c.width=c.height=96;
    const ctx=c.getContext('2d')!;
    const fade=ctx.createRadialGradient(48,48,1,48,48,48);
    fade.addColorStop(0,'#24253899');fade.addColorStop(.44,'#34344550');fade.addColorStop(1,'#34344500');
    ctx.fillStyle=fade;ctx.fillRect(0,0,96,96);
    this.shadow=new THREE.Mesh(new THREE.PlaneGeometry(2.43,1.78),new THREE.MeshBasicMaterial({
      map:new THREE.CanvasTexture(c),transparent:true,depthWrite:false,toneMapped:false,
    }));
    this.shadow.rotation.x=-Math.PI/2;this.shadow.position.y=.012;
    this.root.add(this.shadow);
    scene.add(this.root);this.update(0);
  }

  private oval(parent:THREE.Object3D,mat:THREE.Material,x:number,y:number,z:number,w:number,h:number,d:number){
    const obj=new THREE.Mesh(this.sphere,mat);
    obj.position.set(x,y,z);obj.scale.set(w,h,d);parent.add(obj);return obj;
  }

  private makeSide(s:number){
    // 顺着原头贴的两处耳根延伸，一只立起，另一只向右耷拉。
    const ear=s>0?group(this.head,.268,.285,.20):group(this.head,.098,.348,-.105);
    this.oval(ear,this.ivory,0,.433,0,.153,.488,.119);
    this.oval(ear,this.rose,0,.453,.055,.104,.39,.083);
    const arm=group(this.chest,s*.39,.102,.02);
    this.oval(arm,this.ivory,0,-.176,0,.147,.25,.152);
    this.oval(arm,this.white,0,-.369,.058,.166,.192,.176);
    this.oval(arm,this.rose,0,-.481,.166,.085,.064,.054);
    const thigh=this.oval(this.trunk,this.ivory,s*.28,-.57,-.035,.272,.344,.32);
    const shin=this.oval(this.trunk,this.ivory,s*.301,-.74,0,.171,.259,.203);
    const foot=group(this.trunk,s*.30,-.98,.123);
    this.oval(foot,this.white,0,0,0,.24,.16,.391);
    this.oval(foot,this.rose,0,-.116,.077,.132,.044,.173);
    for(let i=-1;i<=1;i++)this.oval(foot,this.rose,i*.096,-.063,.312-Math.abs(i)*.029,.048,.038,.061);
    return {s,ear,arm,thigh,shin,foot};
  }

  override setPosition(x:number,y:number,z=0){this.root.position.set(x,y,z)}
  override setVisible(v:boolean){this.root.visible=v}
  override healthBarTopOffset(){return this.height}
  setYaw(rad:number){this.root.rotation.y=rad}
  setLocomotion(moving:boolean,speed:number){this.speed=moving?speed:0}
  setDialogueLight(level?:number){this.dialogueLight=level==null?0:level*.18}
  flash(){this.hit=1}
  target(out:THREE.Vector3){return this.aim.getWorldPosition(out)}

  pick(ray:THREE.Raycaster){
    return ray.intersectObject(this.trunk,true).find(hit=>{
      if(hit.object!==this.face||!this.alpha||!hit.uv)return true;
      const {width,height,data}=this.alpha;
      const x=Math.min(width-1,Math.floor(hit.uv.x*width));
      const y=Math.min(height-1,Math.floor((1-hit.uv.y)*height));
      return data[(y*width+x)*4+3]>=38;
    });
  }

  /** 舰外/室内的寻路掌管平移，身体只负责步内的蓄力、小跳和收脚。 */
  update(dt:number){
    const stride=this.stride=(this.stride+dt*(1.07+this.speed*.14))%1;
    const airborne=clamp01((stride-.27)/.51);
    const w=this.walk;
    const blend=1-Math.exp(-dt*17);
    w.depth+=((this.speed? .105+.46*(1-smooth(Math.abs(stride-.15)/.15))+.27*(1-smooth(Math.abs(stride-.83)/.13)) : .043+.032*Math.sin(this.clock*3))-w.depth)*blend;
    w.clearance=this.speed?Math.min(.42,this.speed*.098)*4*airborne*(1-airborne):Math.max(0,w.clearance-3*dt);
    w.tuck=w.clearance*.93;
    this.pose(w,dt);
  }

  pose(p:RabbitPose,dt:number,camera?:THREE.Camera){
    this.clock+=dt;
    const q=rabbitStance(p.depth),h=centerHeight(p.depth);
    this.trunk.position.y=supportHeight(p.depth,p.roll)+p.clearance;
    this.trunk.rotation.z=p.roll;
    const turning=Math.abs(Math.sin(p.roll/2));
    const fold=smooth(turning/.60),compression=smooth((p.depth-.50)/.381);
    this.chest.scale.y=1-.08*compression;
    this.chest.rotation.set(-q.sp2*.38+this.hit*.11,0,p.lean*(1-turning));
    this.head.rotation.z=-p.lean*.6+Math.sin(this.clock*2.6)*.021;
    this.head.rotation.x=-.052-q.neck;
    if(camera){
      this.head.getWorldPosition(this.facing);
      this.head.rotation.y=THREE.MathUtils.clamp((camera.position.x-this.facing.x)*.047,-.25,.25)*(1-turning);
    }else this.head.rotation.y=0;
    for(const {s,ear,arm,thigh,shin,foot} of this.paws){
      const bend=Math.abs(q.knee);
      // 收腿时把脚尖也提起；伸直时脚掌最低点正好是支撑面。
      foot.position.y=.16-h+.133*p.tuck;
      foot.position.z=.133-.18*p.tuck;
      foot.rotation.x=.58*p.tuck;
      thigh.position.y=(-h+.16-.387)*.5+.06*compression;
      thigh.position.z=-.05+.092*Math.sin(q.hip);
      thigh.rotation.x=-.20-bend*.61;
      shin.position.y=(foot.position.y+thigh.position.y)*.5+.031*compression;
      shin.rotation.x=.16+bend*.46-.52*p.tuck;
      arm.rotation.set(-.55-q.shoulder-.66*p.tuck-.88*turning,0,
        s*((.18+.32*p.tuck+.11*Math.sin(this.clock*7+s))*(1-fold)-.21*fold));
      // 侧翻时双耳向背后贴，避免耳尖先于肩部触地。
      const rest=s>0?1.39+.06*Math.sin(this.clock*5+s)+.18*p.tuck:
        .38+.10*Math.sin(this.clock*5+s)+.24*p.tuck;
      ear.rotation.z=-s*(rest+.24*(p.impact??0))*(1-.965*fold);
      ear.rotation.x=(-.24-.33*p.tuck-.12*Math.sin(this.clock*8+.7*s))*(1-fold)-2.05*fold;
    }
    this.scarf.rotation.x=-.4-.16*Math.sin(this.clock*7)-p.tuck*.66;
    this.scarf.rotation.y=.88*fold;
    this.shadow.material.opacity=.94/(1+1.8*p.clearance);
    this.shadow.scale.setScalar(1+.32*p.clearance);
    this.hit*=Math.exp(-13*dt);
    for(const m of [this.white,this.ivory,this.rose,this.red]){
      m.emissive.setRGB(this.hit+.98*this.dialogueLight,.14*this.hit+this.dialogueLight,.055*this.hit+this.dialogueLight);
    }
    if(this.face)this.face.material.color.setRGB(1,1-this.hit*.45,1-this.hit*.60);
  }

  override dispose(){
    this.root.removeFromParent();
    this.sphere.dispose();
    for(const m of [this.white,this.ivory,this.rose,this.red,this.badge,this.dark])m.dispose();
    for(const m of [this.shadow,this.face]){
      m?.geometry.dispose();m?.material.map?.dispose();m?.material.dispose();
    }
    this.root.clear();
  }
}

const clamp01=(v:number)=>Math.max(0,Math.min(1,v));
