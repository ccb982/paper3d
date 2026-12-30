import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WorldChest } from '../systems/world/WorldChests';
import type {EntityManager} from './EntityManager';
import {FixedSiteBody,type SiteBox} from './FixedSiteBody';

// All offsets are chest-local (incl. deterministic yaw). Open lid stands behind
// the case; the old closed lid must not leave an invisible standing surface.
const CASE:SiteBox={x:0,y:.35,z:0,hx:.875,hy:.33,hz:.51};
const CLOSED:readonly SiteBox[]=[CASE,{x:0,y:.78375,z:0,hx:.89,hy:.10375,hz:.515}];
const OPEN:readonly SiteBox[]=[CASE,{x:0,y:1.19,z:-.65,hx:.89,hy:.51,hz:.15}];

/** Shared small industrial supply case, hinged lid and illuminated access panel.
 * Both opened and closed cases own fixed colliders; animated marker stays nonphysical. */
export class WorldChestView {
  private parts:THREE.BufferGeometry[]=[];
  private mat=new THREE.MeshStandardMaterial({vertexColors:true, roughness:.62, metalness:.27});
  private lamp=new THREE.MeshBasicMaterial({color:0xffcf73});
  private secure=new THREE.MeshBasicMaterial({color:0x6fe9ce});
  private off=new THREE.MeshBasicMaterial({color:0x253237});
  private panel=new THREE.BoxGeometry(.24,.12,.025);
  private beacon=new THREE.OctahedronGeometry(.18);
  private groups=new Map<string,ReturnType<WorldChestView['create']>>();
  private t=0;
  private body:THREE.BufferGeometry;
  private lid:THREE.BufferGeometry;
  constructor(private scene:THREE.Scene,private em:EntityManager) {
    this.body=this.make(false); this.lid=this.make(true);
  }
  private make(lid:boolean) {
    const parts:THREE.BufferGeometry[]=[];
    const add=(w:number,h:number,d:number,x:number,y:number,z:number,color:number)=>{
      const g=new THREE.BoxGeometry(w,h,d).toNonIndexed();
      g.translate(x,y,z);const c=new THREE.Color(color), colors=new Float32Array(g.attributes.position.count*3);
      for(let i=0;i<colors.length;i+=3)c.toArray(colors,i);
      g.setAttribute('color',new THREE.BufferAttribute(colors,3));parts.push(g);
    };
    if(lid){
      add(1.78,.13,1.03,0,.07,.50,0xadb6b8);
      add(1.53,.04,.79,0,.155,.50,0x46565b);
      for(const x of [-.72,.72])add(.12,.055,1.03,x,.18,.50,0xcbd0cf);
      add(.48,.045,.18,0,.183,.53,0xd0d8d7);
    }else{
      add(1.67,.63,.95,0,.335,0,0x374449);
      add(1.75,.12,1.02,0,.08,0,0x202a2b);
      add(1.72,.07,1.01,0,.645,0,0xb1b9b8);
      add(1.44,.32,.025,0,.36,.49,0x65777a);
      for(const x of [-.73,.73]){
        add(.16,.62,1.01,x,.35,0,0xabb6b7);
        add(.23,.23,.08,x,.47,.535,0x202729);
      }
      add(.42,.22,.06,0,.52,.52,0x1c2a2f);
    }
    const merged=mergeGeometries(parts)!;
    parts.forEach(g=>g.dispose());this.parts.push(merged);return merged;
  }
  private create(n:WorldChest) {
    const group=new THREE.Group(); group.name='world-chest:'+n.id;
    const hinge=new THREE.Group();hinge.position.set(0,.68,-.51);
    hinge.add(new THREE.Mesh(this.lid,this.mat));
    const indicator=new THREE.Mesh(this.panel,n.kind==='kaltsit'?this.secure:this.lamp);
    indicator.position.set(0,.52,.565);
    const gem=new THREE.Mesh(this.beacon,n.kind==='kaltsit'?this.secure:this.lamp);
    group.add(new THREE.Mesh(this.body,this.mat),hinge,indicator,gem);
    group.rotation.y=((n.rx*11+n.rz*17)%8)*Math.PI/4;
    this.scene.add(group);
    return {group,hinge,indicator,gem,solid:new FixedSiteBody(this.em)};
  }
  update(nodes:readonly WorldChest[],dt:number) {
    this.t+=dt;
    for(const [id,v] of this.groups)if(!nodes.some(n=>n.id===id)){v.solid.clear();v.group.removeFromParent();this.groups.delete(id);}
    for(const n of nodes){
      let v=this.groups.get(n.id);
      if(!v){v=this.create(n);v.hinge.rotation.x=n.opened?-1.65:0;this.groups.set(n.id,v);}
      v.group.position.set(n.x,n.y,n.z);
      v.hinge.rotation.x=THREE.MathUtils.damp(v.hinge.rotation.x,n.opened?-1.65:0,8,dt);
      // Open-state collision changes once, rather than rebuilding in the animation loop.
      v.solid.sync(n.x,n.y,n.z,v.group.rotation.y,n.opened?OPEN:CLOSED);
      v.indicator.material=n.opened?this.off:n.kind==='kaltsit'?this.secure:this.lamp;
      v.gem.visible=!n.opened;v.gem.position.y=1.55+Math.sin(this.t*2)*.09;v.gem.rotation.y=this.t;
    }
  }
  dispose(){this.update([],0);for(const g of [...this.parts,this.panel,this.beacon])g.dispose();for(const m of [this.mat,this.lamp,this.secure,this.off])m.dispose();}
}
