// 仓库遗物：装饰副本。普通遗物共享 FTX 刚体；AMA-10 为柔性单发丝。与实际遗物所有权、数值、掉落、出击完全隔离。
// 只存在于 BaseScene 生命周期；按实际持有数量生成，双手操作和销毁逻辑共用。
import * as THREE from 'three';
import { RELIC_ITEM_CONFIG } from '../../config/relics';
import { loadStaticFtxIconCanvas } from '../../services/item/ItemIconRegistry';
import type { RoomPhysics } from '../../services/physics/RoomPhysics';
import { HairStrand, type HairEnvironment } from '../../services/physics/HairStrand';
import { HairStrandView } from '../../services/render/HairStrandView';
import {createMortonMaskLayer,MORTON_SPIN_RAD_PER_SECOND,applyMortonSpin} from '../../systems/itemPlayback/MortonAppearance';
import type {EquipmentLayer} from '../../systems/itemPlayback/EquipmentLayer';
import {RABBIT_MASK_ID} from '../../services/render/FtxRegion';
const MORTON_ID='morton';
type MortonAppearance={visual:THREE.Mesh;front:EquipmentLayer;back:EquipmentLayer;equipped:boolean;phase:number};
const HAIR_ID='ama10_hair';
const CELL = 256;
const PAD = 8;
export const RELIC_PROP_SIZE = 1.85;
export type RelicHand = "left" | "right";
export type RelicHandPrompt={action:"拿起"|"放下";name:string};
const WORLD_SIZE = RELIC_PROP_SIZE;
// 避开出生点、两侧门洞、中央货箱、行车及仓库两侧料桶。
const SLOTS = [[-8.0,7.25],[-4.8,7.25],[-1.6,7.25],[1.6,7.25],[4.8,7.25],[8.0,7.25]] as const;
type Icon = {id: string; canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number};

/** Downsample and crop transparent padding before creating collider dimensions. */
function trim(id: string, source: HTMLCanvasElement): Icon | null {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, (CELL - PAD * 2) / Math.max(source.width, source.height));
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
  let l=canvas.width, r=-1, t=canvas.height, b=-1;
  for(let y=0;y<canvas.height;y++) for(let x=0;x<canvas.width;x++) {
    if(data[(y*canvas.width+x)*4+3] < 24) continue;
    l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
  }
  return r<l || b<t ? null : {id,canvas,x:l,y:t,w:r-l+1,h:b-t+1};
}

export class BaseRelicProps {
  readonly ready: Promise<void>;
  private alive=true;
  private readonly held: Record<RelicHand,THREE.Mesh|null>={left:null,right:null};
  private readonly queryPos = new THREE.Vector3();
  private readonly queryOrigin = new THREE.Vector3();
  private material: THREE.MeshBasicMaterial | null=null;
  private invisible: THREE.MeshBasicMaterial | null=null;
  private atlas: THREE.CanvasTexture | null=null;
  private bodyGeo: THREE.BoxGeometry | null=null;
  private readonly spriteGeos=new Map<string,THREE.PlaneGeometry>();
  private readonly instances=new Map<string,THREE.Mesh[]>();
  private readonly wanted=new Map<string,number>();
  private readonly hair=new Map<THREE.Mesh,HairStrandView>();
  private readonly mortons=new Map<THREE.Mesh,MortonAppearance>();
  private mortonArt={width:WORLD_SIZE,height:WORLD_SIZE,centerY:0};
  /** Only rotates the sprite, leaving the Rapier body and hand simulation alone.
   * Both faces of the double-sided relic display the same UV-cropped mask. */
  updateMorton(dt:number,equipped:boolean):void{
    for(const m of this.mortons.values()){
      m.phase=(m.phase+dt*MORTON_SPIN_RAD_PER_SECOND)%(2*Math.PI);
      applyMortonSpin(m.visual,m.phase);
      if(m.equipped!==equipped){
        m.equipped=equipped;
        const ids=equipped?[RABBIT_MASK_ID]:[];
        void m.front.apply(ids);void m.back.apply(ids);
      }
      m.front.update(0);m.back.update(0);
    }
  }
  private disposeMorton(body:THREE.Mesh):void{
    const m=this.mortons.get(body);
    if(m){m.front.dispose();m.back.dispose();this.mortons.delete(body);}
  }
  get hasHair(){return this.hair.size>0;}
  stepHair(dt:number,env:HairEnvironment){for(const h of this.hair.values()){h.strand.step(dt,env);h.refresh();}}
  private readonly ids=Object.values(RELIC_ITEM_CONFIG).filter(d=>d.kind!=='boss' && !!d.texture).map(d=>d.id);
  constructor(private readonly root: THREE.Group, private readonly physics: RoomPhysics, private readonly storageX: number,private readonly scene:THREE.Scene) {
    this.instances.set(HAIR_ID,[]);
    this.ready=this.build().catch(err=>console.warn('[BaseRelicProps] 装饰载入失败',err));
  }
  /** Shared ownership reconciliation and hand interaction, with a flexible strand for the hair. */
  sync(owned: Readonly<Record<string,number>> | undefined): void {
    if(!this.alive)return;
    for(const id of this.ids){
      const raw=owned?.[id]??0;
      const n=Number.isFinite(raw)?Math.max(0,Math.floor(raw)):0;
      if(this.wanted.get(id)!==n)this.wanted.set(id,n);
    }
    this.reconcile();
  }

  get carrying(): boolean { return !!(this.held.left||this.held.right); }
  hasHand(hand:RelicHand):boolean { return this.held[hand]!==null; }

  private nearest(x:number, feetY:number, z:number, checkReach:boolean): THREE.Mesh | null {
    let best:THREE.Mesh|null=null, bestD=2.65*2.65;
    const origin=checkReach?this.queryOrigin.set(x,feetY+1.08,z):null;
    for(const list of this.instances.values())for(const body of list){
      if(body===this.held.left||body===this.held.right)continue;
      const hair=this.hair.get(body);
      if(hair)hair.strand.nearest(this.queryOrigin.set(x,feetY+1.08,z),this.queryPos);
      const p=hair?this.queryPos:body.getWorldPosition(this.queryPos);
      const dy=p.y-(feetY+1.08);
      const d=(p.x-x)**2+(p.z-z)**2+dy*dy*.45;
      if(Math.abs(dy)>2.0||d>=bestD)continue;
      if(origin && !this.physics.canReachStandalone(body,origin,p))continue;
      bestD=d;best=body;
    }
    return best;
  }
  /** Names are read from the same actual reachable candidate used by grab().
   * Empty hands share one nearby query; occupied hands refer to their own prop. */
  handPrompts(x:number,feetY:number,z:number):Record<RelicHand,RelicHandPrompt|null>{
    const candidate=(!this.held.left||!this.held.right)?this.nearest(x,feetY,z,true):null;
    const name=(body:THREE.Mesh|null)=>body?RELIC_ITEM_CONFIG[body.userData.relicId]?.name??'遗物':'';
    const label=(hand:RelicHand):RelicHandPrompt|null=>this.held[hand]?{action:'放下',name:name(this.held[hand])}:candidate?{action:'拿起',name:name(candidate)}:null;
    return {left:label('left'),right:label('right')};
  }
  canGrab(hand:RelicHand,x:number,feetY:number,z:number): boolean {
    return !this.held[hand] && !!this.nearest(x,feetY,z,false);
  }
  grab(hand:RelicHand,x:number,feetY:number,z:number): boolean {
    if(this.held[hand])return false;
    const body=this.nearest(x,feetY,z,true);
    if(!body)return false;
    const hair=this.hair.get(body);
    if(hair?!hair.strand.grasp(this.queryOrigin.set(x,feetY+1.08,z)):!this.physics.beginStandaloneCarry(body))return false;
    this.held[hand]=body;
    return true;
  }
  follow(hand:RelicHand,x:number,y:number,z:number): void {
    const body=this.held[hand];
    if(body){const hair=this.hair.get(body);if(hair)hair.strand.follow(x,y,z);else this.physics.moveStandaloneCarry(body,x,y,z);}
  }
  release(hand:RelicHand,x:number,y:number,z:number): boolean {
    const body=this.held[hand];
    if(!body)return false;
    const hair=this.hair.get(body);
    if(hair?!hair.strand.release():!this.physics.endStandaloneCarry(body,x,y,z))return false;
    this.held[hand]=null;
    return true;
  }

  private async build(): Promise<void> {
    await new Promise<void>(resolve=>setTimeout(resolve,450));
    if(!this.alive)return;
    const icons=await Promise.all(this.ids.filter(id=>id!==HAIR_ID).map(async id=>{
      try{
        const cv=await loadStaticFtxIconCanvas(id);
        return cv ? trim(id,cv) : null;
      }catch(err){console.warn('[BaseRelicProps] 纹理缺失',id,err);return null;}
    }));
    if(!this.alive)return;
    const valid=icons.filter((v): v is Icon=>v!==null);
    if(!valid.length)return;
    const cols=Math.ceil(Math.sqrt(valid.length)), rows=Math.ceil(valid.length/cols);
    const cv=document.createElement('canvas');cv.width=cols*CELL;cv.height=rows*CELL;
    const ctx=cv.getContext('2d')!;
    this.atlas=new THREE.CanvasTexture(cv);
    this.atlas.colorSpace=THREE.SRGBColorSpace;
    this.material=new THREE.MeshBasicMaterial({map:this.atlas,alphaTest:.12,side:THREE.DoubleSide,toneMapped:false});
    this.invisible=new THREE.MeshBasicMaterial({visible:false});
    this.material.userData.shared=true;
    this.invisible.userData.shared=true;
    this.bodyGeo=new THREE.BoxGeometry(WORLD_SIZE,WORLD_SIZE,.65);
    for(let i=0;i<valid.length;i++){
      const icon=valid[i];const x=(i%cols)*CELL,y=Math.floor(i/cols)*CELL;
      const scale=(CELL-PAD*2)/Math.max(icon.w,icon.h);
      const w=icon.w*scale,h=icon.h*scale;
      if(icon.id===MORTON_ID)this.mortonArt={width:WORLD_SIZE*w/CELL,height:WORLD_SIZE*h/CELL,centerY:WORLD_SIZE*(PAD+h/2-CELL/2)/CELL};
      // Identical square sprite + identical body; original aspect ratio, bottom aligned.
      ctx.drawImage(icon.canvas,icon.x,icon.y,icon.w,icon.h,x+(CELL-w)/2,y+CELL-PAD-h,w,h);
      const geo=new THREE.PlaneGeometry(WORLD_SIZE,WORLD_SIZE);
      const uv=geo.getAttribute('uv') as THREE.BufferAttribute;
      for(let j=0;j<uv.count;j++){
        uv.setXY(j,(x+uv.getX(j)*CELL)/cv.width,
          1-(y+(1-uv.getY(j))*CELL)/cv.height);
      }
      this.spriteGeos.set(icon.id,geo);
      this.instances.set(icon.id,[]);
    }
    this.atlas.needsUpdate=true;
    this.reconcile();
  }

  private spawn(id: string, list: THREE.Mesh[]): void {
    if(id===HAIR_ID){
      // Each owned hair starts independently at a random unobstructed warehouse area.
      const index=list.length, slot=SLOTS[index%SLOTS.length];
      const p=new THREE.Vector3(this.storageX+slot[0]+(Math.random()-.5)*.8,.38+Math.floor(index/SLOTS.length)*.12,slot[1]-.55+(Math.random()-.5)*.5);
      const view=new HairStrandView(new HairStrand(p),this.root);
      this.hair.set(view.mesh,view);list.push(view.mesh);return;
    }
    const geo=this.spriteGeos.get(id);
    if(!geo||!this.material||!this.invisible||!this.bodyGeo)return;
    const body=new THREE.Mesh(this.bodyGeo,this.invisible);
    const visual=new THREE.Mesh(geo,this.material);
    visual.userData.noSolid=true;
    body.add(visual);
    if(id===MORTON_ID){
      visual.name='morton:spinning-visual';
      const rear=new THREE.Group();rear.name='morton:rear-face';rear.rotation.y=Math.PI;visual.add(rear);
      const {width,height,centerY}=this.mortonArt;
      this.mortons.set(body,{visual,front:createMortonMaskLayer(this.scene,visual,width,height,centerY),
        back:createMortonMaskLayer(this.scene,rear,width,height,centerY,true),equipped:false,phase:0});
    }
    body.name='base-relic-prop:'+id;
    body.userData.baseRelicProp=true;
    body.userData.roomAirborne=true; // opt into environmental air forces, same real rigid body
    body.userData.relicId=id; // Same visual identifier; no separate gameplay attributes.
    // Prefer vacant original floor slots, then stack vertically if the display becomes crowded.
    // Find current world bounds rather than rely on an ever-increasing spawn serial.
    const occupied:Array<THREE.Vector3>=[];
    for(const other of this.instances.values())for(const item of other)occupied.push(item.getWorldPosition(new THREE.Vector3()));
    let chosen: (typeof SLOTS)[number]=SLOTS[0],height=Infinity;
    for(const slot of SLOTS){
      let y=WORLD_SIZE/2+.05;
      for(const pos of occupied){
        if(Math.abs(pos.x-this.storageX-slot[0])<WORLD_SIZE+.05 && Math.abs(pos.z-slot[1])<.75){
          y=Math.max(y,pos.y+WORLD_SIZE+.05);
        }
      }
      if(y<height){height=y;chosen=slot;}
    }
    body.position.set(this.storageX+chosen[0],height,chosen[1]);
    this.root.add(body);
    this.physics.addFurniture([body],this.root);
    list.push(body);
  }

  private reconcile(): void {
    if(!this.alive)return;
    let budget=8;
    for(const [id,list] of this.instances){
      if(id!==HAIR_ID&&!this.bodyGeo)continue;
      const n=this.wanted.get(id)??0;
      while(list.length>n){
        const body=list[list.length-1];
        const hair=this.hair.get(body);
        if(hair){hair.dispose();this.hair.delete(body);}
        else if(!this.physics.removeStandaloneFurniture(body))break;
        this.disposeMorton(body);
        if(body===this.held.left)this.held.left=null;
        if(body===this.held.right)this.held.right=null;
        list.pop();
      }
      while(list.length<n && budget>0){this.spawn(id,list);budget--;}
    }
  }
  dispose(): void {
    this.alive=false;
    for(const list of this.instances.values())for(const body of list){const hair=this.hair.get(body);if(hair)hair.dispose();else this.physics.removeStandaloneFurniture(body);}
    for(const body of this.mortons.keys())this.disposeMorton(body);
    this.hair.clear();
    this.instances.clear();
    this.held.left=this.held.right=null;
    for(const geo of this.spriteGeos.values())geo.dispose();
    this.spriteGeos.clear();
    this.bodyGeo?.dispose();
    this.material?.dispose();
    this.invisible?.dispose();
    this.atlas?.dispose();
    this.material=this.invisible=null;
    this.atlas=null;this.bodyGeo=null;
  }
}
