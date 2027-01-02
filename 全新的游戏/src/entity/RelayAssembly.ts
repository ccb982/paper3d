import * as THREE from 'three';
import {createRelayModelParts,type RelayStyle,type RelayModelPart} from './RelayBeaconModel';

type Piece={mesh:THREE.Mesh;center:THREE.Vector3};
type Track={id:string;old?:Piece;next?:Piece;start:number;end:number;phase:number;angle:number;from:THREE.Vector3;to:THREE.Vector3};
const clamp=(x:number)=>Math.max(0,Math.min(1,x));
const smooth=(x:number)=>{x=clamp(x);return x*x*(3-2*x);};
function stage(id:string):number {
  if(/roof-finial|finial-tip|head-cap|status/.test(id))return 4;
  if(/roof|tile|eave|bell|shard-orbit/.test(id))return 3;
  if(/foundation|collar|foot|base-/.test(id))return 0;
  if(/mast|frame|pillar|brace|power-|broken-spindle|loose-wire/.test(id))return 1;
  if(/shell|bracket|beam|lattice|fillet|vent|heat-fin|bolt|debris|shard/.test(id))return 2;
  if(/antenna|halo|crown|roof|tile|eave|lantern|head|tip|core/.test(id))return 3;
  return 4;
}
function seed(id:string){let n=0;for(let i=0;i<id.length;i++)n=Math.imul(n,31)+id.charCodeAt(i)|0;return (n>>>0)/4294967296;}
/** Only the actively repaired site has individual meshes. Progress is driven
 * exclusively by RelayRepair.elapsed/duration; cancellation simply disposes
 * these transient meshes, and completion returns to the cached intact mesh. */
export class RelayAssembly {
  readonly group=new THREE.Group();
  private tracks:Track[]=[];
  private lastProgress=-1;
  private readonly pos=new THREE.Vector3();
  constructor(readonly style:RelayStyle,material:THREE.Material){
    this.group.name='relay-assembly-'+style;
    const piece=(part:RelayModelPart):Piece=>{
      const geo=part.geometry;geo.computeBoundingBox();
      const center=geo.boundingBox!.getCenter(new THREE.Vector3());
      geo.translate(-center.x,-center.y,-center.z);
      geo.computeBoundingSphere();
      const mesh=new THREE.Mesh(geo,material);mesh.name=part.id;mesh.position.copy(center);this.group.add(mesh);
      return {mesh,center};
    };
    const old=new Map(createRelayModelParts('damaged',style).map(part=>[part.id,piece(part)]));
    const next=new Map(createRelayModelParts('intact',style).map(part=>[part.id,piece(part)]));
    for(const id of new Set([...old.keys(),...next.keys()])){
      const before=old.get(id),after=next.get(id),phase=stage(id),r=seed(id);
      const start=[.035,.19,.38,.59,.85][phase]+r*.048;
      const end=Math.min(.985,start+[.19,.24,.26,.28,.09][phase]);
      const angle=(r*2-1)*Math.PI;
      const to=after?.center.clone()??before!.center.clone().add(new THREE.Vector3(Math.cos(angle)*.35,.45,Math.sin(angle)*.35));
      const from=before?.center.clone()??new THREE.Vector3(to.x*.55+Math.cos(angle)*.65,.50,to.z*.55+Math.sin(angle)*.65);
      this.tracks.push({id,old:before,next:after,start,end,phase,angle,from,to});
    }
    this.setProgress(0);
  }
  setProgress(progress:number){
    progress=clamp(progress);
    if(progress===this.lastProgress)return;
    this.lastProgress=progress;
    for(const tr of this.tracks){
      const q=clamp((progress-tr.start)/(tr.end-tr.start)),e=smooth(q),arc=Math.sin(Math.PI*e);
      const {old,next,from,to}=tr;
      this.pos.lerpVectors(from,to,e);
      // Each theme uses a different path, not different game mechanics.
      if(this.style==='arcane'){
        const theta=tr.angle*.65*arc;
        const x=this.pos.x,z=this.pos.z;
        this.pos.set(x*Math.cos(theta)-z*Math.sin(theta),this.pos.y+arc*(.47+tr.phase*.24),x*Math.sin(theta)+z*Math.cos(theta));
      }else if(this.style==='chinese'){
        // Beam tenons slide horizontally into their sockets, roof pieces descend.
        const join=smooth(clamp((q-.32)/.68));
        this.pos.x=THREE.MathUtils.lerp(from.x,to.x,join);
        this.pos.z=THREE.MathUtils.lerp(from.z,to.z,join);
        this.pos.y=THREE.MathUtils.lerp(from.y,to.y,smooth(clamp(q/.62)))+arc*(tr.phase===3?1.05:.22);
      }else{
        this.pos.x+=Math.cos(tr.angle)*arc*.52;this.pos.z+=Math.sin(tr.angle)*arc*.52;
        this.pos.y+=arc*(tr.phase===3?.50:.13);
      }
      const spin=this.style==='arcane'?tr.angle*arc*1.15:this.style==='chinese'?tr.angle*arc*.13:tr.angle*arc*.30;
      // Shared IDs travel to the same socket; transition the damaged geometry
      // into the new part there. Unmatched shards retract / disappear and
      // missing replacement parts emerge from the base.
      const oldScale=next?1-smooth((q-.24)/.36):1-smooth((q-.20)/.80);
      const newScale=old?smooth((q-.37)/.44):smooth(q/.80);
      if(old){old.mesh.visible=oldScale>.002;old.mesh.position.copy(this.pos);old.mesh.scale.setScalar(Math.max(.001,oldScale));old.mesh.rotation.set(spin*.15,spin,-spin*.12);}
      if(next){
        next.mesh.visible=newScale>.002;next.mesh.position.copy(this.pos);
        next.mesh.scale.setScalar(Math.max(.001,newScale));next.mesh.rotation.set(-spin*.12,spin,spin*.16);
        // Final calibration uses the actual named assemblies: antenna latch,
        // crystal/ring alignment and bell settling. Ends exactly at rest.
        const calibrationStart=Math.max(.86,tr.end),lock=clamp((progress-calibrationStart)/Math.max(.005,.985-calibrationStart)),settle=Math.sin(Math.PI*lock)**2;
        if(q===1&&settle>0){
          if(this.style==='tech'&&/antenna|tip|head/.test(tr.id)){
            next.mesh.position.y+=.07*settle;
            next.mesh.rotation.y+=.20*settle;
          }else if(this.style==='arcane'&&/halo|core|shard-orbit/.test(tr.id)){
            const theta=2.1*settle;
            const x=next.mesh.position.x,z=next.mesh.position.z;
            next.mesh.position.set(x*Math.cos(theta)-z*Math.sin(theta),next.mesh.position.y+.12*settle,x*Math.sin(theta)+z*Math.cos(theta));
            next.mesh.rotation.y+=theta;
          }else if(this.style==='chinese'&&/bell/.test(tr.id)){
            next.mesh.rotation.z+=Math.sin(lock*6*Math.PI)*settle*.42;
          }
        }
      }
    }
  }
  dispose(){this.group.removeFromParent();for(const t of this.tracks){t.old?.mesh.geometry.dispose();t.next?.mesh.geometry.dispose();}this.group.clear();this.tracks=[];}
}
