// Fictional cast presentation only. One icon draw, existing shared fire and
// smoke players, normalized keyframed motion; no new physics or targeting path.
import * as THREE from 'three';
import type {FxRuntime,FxStudioHandle,FxPoint} from '../../fx';
import type {Visibility} from '../visibility';
import type {FxFrame} from '../../fx/runtime/FxFrame';
import {loadStaticFtxIconCanvas} from '../item/ItemIconRegistry';
import {makeDeployArc,sampleDeployArc,type DeployItemArc} from './DeployItemArc';
import {prepareWorldTransparentMaterial} from '../render/WorldWaterClip';

const ICON_HEIGHT=1.70,TAIL_SCALE=1.02;
type Point={x:number;y:number;z:number};
export type SpellCastVisual={
  isActive:boolean;phase:number;from:Point;to:Point;position:Point;velocity:Point;arc:DeployItemArc;
  seed:number;tail:FxStudioHandle|null;burst:FxStudioHandle|null;landed:boolean;shown:boolean;
  smokeScale:number;smokeOpacity:number;smokeDensity:number;
  planted?:boolean;
};
export function makeCastVisual(from:FxPoint,to:FxPoint,seed:number):SpellCastVisual{
  return {isActive:true,phase:0,from:{...from},to:{...to},position:{...from},velocity:{x:0,y:0,z:0},arc:makeDeployArc(from,to),
    seed,tail:null,burst:null,landed:false,shown:false,smokeScale:1.6,smokeOpacity:1.55,smokeDensity:1.25};
}
export function sampleCastVisual(c:SpellCastVisual,phase:number){
  const t=Math.max(0,Math.min(1,phase));c.phase=t;
  sampleDeployArc(c.arc,t,c.position,c.velocity);
  if(t>=1){c.isActive=false;c.landed=true;c.tail?.dispose();c.tail=null;}
}
export function cancelCastVisual(c:SpellCastVisual){c.isActive=false;c.tail?.dispose();c.tail=null;c.burst?.dispose();c.burst=null;}

export class SpellCastPresentation{
  private readonly sprites:THREE.Sprite[]=[];
  private readonly free:THREE.Sprite[]=[];
  private readonly active=new Map<SpellCastVisual,THREE.Sprite>();
  private texture:THREE.CanvasTexture|null=null;
  private aspect=174/254;
  private dead=false;
  private readonly detachDraw:()=>void;
  private readonly detachSmoke:()=>void;
  get ready(){return !!this.texture;}
  get visibleCount(){return this.active.size;}
  constructor(private scene:THREE.Scene,private fx:FxRuntime,private sources:()=>Iterable<SpellCastVisual>,private itemId='ifrit_residual_flame',private plain=false){
    this.detachDraw=fx.registerWorldPresentation((_dt,_camera,frame)=>this.account(frame));
    this.detachSmoke=plain?()=>{}:fx.registerSmokeTrail(sources);
    loadStaticFtxIconCanvas(itemId).then(canvas=>{
      if(this.dead||!canvas)return;
      const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;
      this.aspect=canvas.width/canvas.height;this.texture=texture;
      for(const sprite of this.sprites){sprite.material.map=texture;sprite.material.needsUpdate=true;}
      // Register the real pooled sprite as soon as the shared FTX decode is ready.
      const sprite=this.newIcon();this.free.push(sprite);
      this.fx.preparePresentation(pass=>{sprite.position.set(0,0,0);sprite.scale.set(ICON_HEIGHT*this.aspect,ICON_HEIGHT,1);pass.draw([sprite]);sprite.visible=false;});
    }).catch(err=>console.warn('[fx] flight icon unavailable',itemId,err));
  }
  private newIcon(){
    const material=new THREE.SpriteMaterial({map:this.texture,color:0xffffff,transparent:true,depthTest:true,depthWrite:false,alphaTest:.01,toneMapped:false});
    prepareWorldTransparentMaterial(material);
    const sprite=new THREE.Sprite(material);sprite.name=this.plain?'PotatoCastIcon':'IfritCastIcon';sprite.visible=false;this.sprites.push(sprite);this.scene.add(sprite);return sprite;
  }
  private icon(c:SpellCastVisual){
    if(!this.texture)return;
    let sprite=this.active.get(c);
    if(!sprite){
      sprite=this.free.pop();
      if(!sprite){
        if(this.sprites.length>=16)return;
        sprite=this.newIcon();
      }
      this.active.set(c,sprite);
    }
    // This is deliberately direct scene presentation, identical to the visible
    // ancestral/wall item sprites. No dependency on the ancillary FX callback.
    sprite.position.set(c.position.x,c.position.y,c.position.z);
    sprite.scale.set(ICON_HEIGHT*this.aspect,ICON_HEIGHT,1);
    if(this.plain&&c.planted){sprite.scale.set(.85*this.aspect,.85,1);sprite.material.rotation=0;}
    else sprite.material.rotation=-Math.PI*.66+c.phase*Math.PI*2;
    sprite.visible=true;
  }
  private releaseIcon(c:SpellCastVisual){
    const sprite=this.active.get(c);if(!sprite)return;
    this.active.delete(c);sprite.visible=false;this.free.push(sprite);
  }
  present(c:SpellCastVisual,view:Visibility|null){
    if(this.plain){if(c.isActive||c.planted)this.icon(c);else this.releaseIcon(c);return;}
    if(c.landed){
      this.releaseIcon(c);
      if(!c.shown){
        c.shown=true;
        c.burst=this.fx.spawn({kind:'studio',groupId:'bomber-explosion',x:c.to.x,y:c.to.y,z:c.to.z,scale:1.95,seed:c.seed,space:'billboard'});
      }
      return;
    }
    if(!c.isActive){this.releaseIcon(c);return;}
    this.icon(c);
    const p=c.position,v=c.velocity,len=Math.hypot(v.x,v.y,v.z)||1;
    const x=p.x-v.x/len*.98,y=p.y-v.y/len*.98,z=p.z-v.z/len*.98;
    if(!c.tail?.active)c.tail=this.fx.spawn({kind:'studio',groupId:'volume-fire-demo',x,y,z,scale:TAIL_SCALE,seed:c.seed,sustain:true,space:'billboard'});
    c.tail.setPosition(x,y,z);
    const mat=view?.viewMatrix.elements;
    const sx=mat?mat[0]*v.x+mat[4]*v.y+mat[8]*v.z:v.x;
    const sy=mat?mat[1]*v.x+mat[5]*v.y+mat[9]*v.z:v.y;
    if(Math.hypot(sx,sy)>.001)c.tail.setAngle?.(Math.atan2(sx,-sy)*180/Math.PI);
    c.tail.setStrength(.99);
  }
  private account(frame:FxFrame){
    let count=0,coverage=0;
    for(const [c,s] of this.active){
      if(!c.isActive&&!c.planted){this.releaseIcon(c);continue;}
      const p=s.position;if(!frame.visible(p.x,p.y,p.z,ICON_HEIGHT))continue;
      count++;coverage+=frame.area(frame.pixels(p.x,p.y,p.z,ICON_HEIGHT));
    }
    if(count)frame.claim({calls:count,instances:count,coverage,reads:coverage,volume:0},true);
  }
  hide(){for(const c of this.active.keys())this.releaseIcon(c);}
  dispose(){this.dead=true;this.detachDraw();this.detachSmoke();this.hide();for(const s of this.sprites){s.removeFromParent();s.material.dispose();}this.texture?.dispose();this.sprites.length=this.free.length=0;}
}
