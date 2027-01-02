import * as THREE from 'three';
import { buildRelayModel } from './RelayBeaconModel';
import type { RelayNode } from '../systems/world/RelayRepair';
import type {EntityManager} from './EntityManager';
import {FixedSiteBody,type SiteBox} from './FixedSiteBody';

// The pedestal and antenna housing are solid. The animated floating signal is not.
const RELAY_BOXES:readonly SiteBox[]=[
  {x:0,y:.16,z:0,hx:.98,hy:.33,hz:.98}, // octagonal foot, top .49
  {x:0,y:1.825,z:0,hx:.62,hy:1.335,hz:.62}, // column and antenna, top 3.16
];

// The damaged mast is genuinely shorter; keep collision aligned with the model.
export const RELAY_DAMAGED_TOP=2.25;
const DAMAGED_BOXES:readonly SiteBox[]=[
  {x:0,y:.16,z:0,hx:.98,hy:.33,hz:.98},
  {x:0,y:1.37,z:0,hx:.49,hy:RELAY_DAMAGED_TOP-1.37,hz:.49},
  {x:.68,y:1.71,z:.07,hx:.31,hy:.54,hz:.29}, // detached, leaning antenna housing
];

export class RelayBeacons {
  private intactBody = buildRelayModel('intact');
  private damagedBody = buildRelayModel('damaged');
  private warningLamp = new THREE.BoxGeometry(.15,.10,.065);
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
    const body = new THREE.Mesh(this.damagedBody,this.alloy);
    body.name='relay-damaged-body';
    const warning=new THREE.Mesh(this.warningLamp,this.amber);
    warning.position.set(.03,1.36,-.60);
    const band = new THREE.Mesh(this.lamp, this.amber);
    band.position.y = 2.48;
    const gem = new THREE.Mesh(this.diamond, this.amber);
    const edge = new THREE.Mesh(this.edge, this.amber);
    group.add(body,warning,band,gem,edge);
    this.scene.add(group);
    return { group, body, warning, band, gem, edge, solid:new FixedSiteBody(this.em) };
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
      const online=n.online;
      v.body.geometry=online?this.intactBody:this.damagedBody;
      v.body.name=online?'relay-intact-body':'relay-damaged-body';
      v.solid.sync(n.x,n.y,n.z,0,online?RELAY_BOXES:DAMAGED_BOXES);
      v.band.visible=online;
      v.edge.visible=online;
      // Offline uses a small intermittent warning LED and a reduced beacon marker,
      // not the intact antenna's illuminated ring.
      v.warning.visible=!online&&(working===n || Math.sin(this.t*6.5)>.10);
      v.gem.scale.setScalar(online?1:.54);
      v.band.material = v.edge.material = v.gem.material = n.online ? this.mint : n === working ? this.live : this.amber;
      v.gem.position.y = v.edge.position.y = (online?4.33:3.3) + Math.sin(this.t*2)*.12;
      v.gem.rotation.y = this.t * (working===n ? 3 : .7);
      v.edge.rotation.y = this.t * .6;
    }
  }
  dispose() {
    this.update([],undefined,0);
    for (const obj of [this.intactBody,this.damagedBody,this.warningLamp,this.lamp,this.diamond,this.edge,this.alloy,this.amber,this.mint,this.live]) obj.dispose();
  }
}
