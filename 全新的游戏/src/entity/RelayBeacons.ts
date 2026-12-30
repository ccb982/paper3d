import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RelayNode } from '../systems/world/RelayRepair';
import type {EntityManager} from './EntityManager';
import {FixedSiteBody,type SiteBox} from './FixedSiteBody';

// The pedestal and antenna housing are solid. The animated floating signal is not.
const RELAY_BOXES:readonly SiteBox[]=[
  {x:0,y:.16,z:0,hx:.98,hy:.33,hz:.98}, // octagonal foot, top .49
  {x:0,y:1.825,z:0,hx:.62,hy:1.335,hz:.62}, // column and antenna, top 3.16
];

/** 所有信标复用一套外壳和灯带。交互锚点在地面，信号菱形在天线顶部。 */
function shell(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  function add(g: THREE.BufferGeometry, color: number, y: number, x = 0, z = 0, rot = 0) {
    const geo = g.toNonIndexed();
    g.dispose();
    geo.translate(x,y,z).rotateY(rot);
    const tint = new THREE.Color(color);
    const rgb = new Float32Array(geo.attributes.position.count * 3);
    for (let i=0;i<rgb.length;i+=3) tint.toArray(rgb,i);
    geo.setAttribute('color',new THREE.BufferAttribute(rgb,3));
    parts.push(geo);
  }
  const dark = 0x223447, light = 0xc3d6da;
  add(new THREE.CylinderGeometry(.86,1.12,.5,8),dark,.08);
  add(new THREE.CylinderGeometry(.7,.8,.2,8),light,.39);
  add(new THREE.CylinderGeometry(.31,.48,2.55,8),dark,1.65);
  for (let i=0;i<4;i++) {
    const a = i*Math.PI/2;
    add(new THREE.BoxGeometry(.34,1.7,.28),light,1.32,.51,0,a);
    add(new THREE.BoxGeometry(.4,.2,.33),0xe8a236,1.87,.51,0,a);
    add(new THREE.BoxGeometry(.19,1.2,.17),dark,2.47,.5,0,a);
    add(new THREE.BoxGeometry(.23,.28,.22),light,3.02,.5,0,a);
  }
  add(new THREE.CylinderGeometry(.44,.32,.14,8),light,2.94);
  const merged = mergeGeometries(parts)!;
  parts.forEach(g=>g.dispose());
  return merged;
}

export class RelayBeacons {
  private body = shell();
  private lamp = new THREE.CylinderGeometry(.46,.46,.23,8);
  private diamond = new THREE.OctahedronGeometry(.42);
  private edge = new THREE.TorusGeometry(.68,.052,4,4);
  private alloy = new THREE.MeshStandardMaterial({vertexColors:true,roughness:.72,metalness:.18});
  private amber = new THREE.MeshBasicMaterial({color:0xffb044});
  private mint = new THREE.MeshBasicMaterial({color:0x53ffd3});
  private live = new THREE.MeshBasicMaterial({color:0xeef9ff});
  private groups = new Map<string, ReturnType<RelayBeacons['create']>>();
  private t = 0;
  constructor(private scene: THREE.Scene,private em:EntityManager) {}
  private create() {
    const group = new THREE.Group();
    const band = new THREE.Mesh(this.lamp, this.amber);
    band.position.y = 2.48;
    const gem = new THREE.Mesh(this.diamond, this.amber);
    const edge = new THREE.Mesh(this.edge, this.amber);
    group.add(new THREE.Mesh(this.body,this.alloy),band,gem,edge);
    this.scene.add(group);
    return { group, band, gem, edge, solid:new FixedSiteBody(this.em) };
  }
  update(nodes: readonly RelayNode[], working: RelayNode | undefined, dt: number) {
    this.t += dt;
    for (const [id, v] of this.groups) {
      if (nodes.some(n=>n.id === id)) continue;
      v.solid.clear();v.group.removeFromParent();
      this.groups.delete(id);
    }
    for (const n of nodes) {
      let v = this.groups.get(n.id);
      if (!v) { v = this.create(); this.groups.set(n.id,v); }
      v.group.position.set(n.x,n.y,n.z);
      v.solid.sync(n.x,n.y,n.z,0,RELAY_BOXES);
      v.band.material = v.edge.material = v.gem.material = n.online ? this.mint : n === working ? this.live : this.amber;
      v.gem.position.y = v.edge.position.y = 4.33 + Math.sin(this.t*2)*.12;
      v.gem.rotation.y = this.t * (working===n ? 3 : .7);
      v.edge.rotation.y = this.t * .6;
    }
  }
  dispose() {
    this.update([],undefined,0);
    for (const obj of [this.body,this.lamp,this.diamond,this.edge,this.alloy,this.amber,this.mint,this.live]) obj.dispose();
  }
}
