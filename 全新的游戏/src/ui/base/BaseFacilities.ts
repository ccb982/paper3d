// 舰船扩展舱：手工几何 + 原有共享材质。仅展示舰内设施运行，不改经济/任务系统。
// 固定装置用真实碰撞体；附属零件不重复建物理体。动画由 BaseScene 按舱室视锥调度。
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { chamferRectProfile, extrudeProfile } from '../../services/render/RoomDecoGeo';
import type { AddFn, DecorMats, RegisterAnim } from './RoomDecor';
import { PlantFlexBatch } from '../../services/render/PlantFlex';
import type { RoomLooseContact } from '../../services/physics/RoomPhysics';
import { GardenRoom, GARDEN_BEDS } from '../../services/render/GardenRoom';

function fixed(mesh: THREE.Mesh): THREE.Mesh {
  mesh.userData.fixedFacility = true;
  return mesh;
}
function detail(mesh: THREE.Mesh): THREE.Mesh {
  mesh.userData.noSolid = true;
  return mesh;
}
function panel(w: number, h: number, d: number): THREE.BufferGeometry {
  return extrudeProfile(chamferRectProfile(w, h, Math.min(w,h) * 0.09), d);
}
/** Construction-time batch; no allocation or mesh rebuild in animation. */
function batch(geometries: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(geometries, false);
  for (const g of geometries) g.dispose();
  if (!merged) throw new Error('[BaseFacilities] incompatible geometry batch');
  merged.computeBoundingSphere();
  return merged;
}

// Visual rotors and physical air emitters share their coordinates and spin direction.
export const ENGINEERING_FANS = [
  { x: -3.1, y: 3, z: -5.58, radius: 1.85, range: 14.5, speed: 19, swirl: 1 },
  { x: 3.1, y: 3, z: -5.58, radius: 1.85, range: 14.5, speed: 19, swirl: -1 },
] as const;

export function decorateEngineering(add: AddFn, mats: DecorMats, anim: RegisterAnim): void {
  // Central enclosed energy exchanger: a fixed foundation and two visible circulating rotors.
  fixed(add(panel(10.5, 1.25, 3.0), mats.furn, 0, 0.625, -6.5));
  fixed(add(panel(10.0, 3.9, 1.3), mats.struct, 0, 3.0, -7.15));
  const rotors: THREE.Mesh[] = [];
  for (const { x, y, z } of ENGINEERING_FANS) {
    detail(add(new THREE.CylinderGeometry(1.75, 1.75, .44, 24), mats.furn, x, y, z - .79, Math.PI / 2));
    detail(add(new THREE.TorusGeometry(1.51, .12, 8, 36), mats.stripWarm, x, y, z - .52));
    detail(add(new THREE.CylinderGeometry(1.38, 1.38, .10, 24), mats.struct, x, y, z - .51, Math.PI / 2));
    const blades: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 7; k++) {
      const a = k * Math.PI * 2 / 7;
      blades.push(new THREE.BoxGeometry(.30, 1.22, .23).rotateZ(-.34).translate(0,.72,0).rotateZ(a));
    }
    rotors.push(detail(add(batch(blades), mats.crate, x, y, z - .36)));
    detail(add(new THREE.CylinderGeometry(.4, .4, .35, 12), mats.furn, x, y, z - .18, Math.PI / 2));
  }
  // Left/right utility cabinets: real volume with moving visual readouts and flow conduits.
  for (const x of [-10, 10]) {
    fixed(add(panel(3.5, 3.2, 2.3), mats.furn, x, 1.6, -6.8));
    detail(add(new THREE.PlaneGeometry(2.65, 1.05), mats.screenAlt, x, 2.35, -5.62));
    detail(add(new THREE.BoxGeometry(2.8,.09,.12), mats.flow, x, .65, -5.56));
    detail(add(new THREE.CylinderGeometry(.32,.32,4.4,12), mats.struct, x, 5.4, -7.3));
  }
  // A continuous overhead return manifold and working pistons, supported by the machine base.
  detail(add(new THREE.CylinderGeometry(.25,.25,20,12), mats.struct, 0, 7.6,-7.3,0,0,Math.PI/2));
  detail(add(new THREE.BoxGeometry(19.8,.075,.08), mats.flow, 0,7.6,-7.02));
  const pistons: THREE.Mesh[] = [];
  for (const x of [-6.8,6.8]) {
    fixed(add(panel(1.8,1.3,1.8), mats.furn, x,.65,-3.9));
    detail(add(new THREE.CylinderGeometry(.56,.56,1.7,12), mats.struct, x,2.05,-3.9));
    pistons.push(detail(add(new THREE.CylinderGeometry(.25,.25,1.8,12), mats.crate, x,3.0,-3.9)));
    detail(add(new THREE.TorusGeometry(.58,.07,6,20), mats.stripWarm, x,2.8,-3.9,Math.PI/2));
  }
  // Forward service stations: visible load/return indicators, outside the through-lane.
  for (const x of [-7.0,7.0]) {
    fixed(add(panel(3.3,.85,2.3),mats.furn,x,.425,5.2));
    fixed(add(new THREE.CylinderGeometry(.64,.79,1.75,12),mats.struct,x-.82,1.70,5.2));
    fixed(add(new THREE.CylinderGeometry(.64,.79,1.75,12),mats.furn,x+.82,1.70,5.2));
    detail(add(new THREE.BoxGeometry(2.85,.09,.12),mats.flow,x,.63,6.39));
    detail(add(new THREE.TorusGeometry(.68,.055,6,22),mats.stripWarm,x-.82,2.55,5.2,Math.PI/2));
    detail(add(new THREE.TorusGeometry(.68,.055,6,22),mats.strip,x+.82,2.55,5.2,Math.PI/2));
    detail(add(new THREE.PlaneGeometry(1.9,.94),mats.screen,x,1.35,6.01));
    detail(add(new THREE.PlaneGeometry(4,3),mats.shadow,x,.012,5.2,-Math.PI/2));
  }
  // Low contact shadows are shared and never cast expensive runtime shadow maps.
  detail(add(new THREE.PlaneGeometry(12,5), mats.shadow, 0,.012,-6.5,-Math.PI/2));
  anim(t => {
    for (let i=0; i<rotors.length; i++) rotors[i].rotation.z = t * 10 * ENGINEERING_FANS[i].swirl;
    for (let i=0;i<pistons.length;i++) pistons[i].position.y = 3.08 + .41*Math.sin(t*1.3+i*Math.PI);
  });
}

export function decorateHydroponics(add: AddFn, mats: DecorMats, anim: RegisterAnim, readInteractor?: (out: THREE.Vector3, contacts: RoomLooseContact[]) => number, day=1, registerConsole?: (button:THREE.Mesh)=>void): GardenRoom {
  // Two planting beds behind the corridor, leaving the z=0 door passage free.
  const beds = [-6.6,-3.35];
  const plants = new PlantFlexBatch();
  const interactor = new THREE.Vector3(1e6, 0, 1e6);
  const looseContacts: RoomLooseContact[]=[];
  for (const z of beds) {
    detail(add(new THREE.BoxGeometry(19.4,.06,.08), mats.flow, 0,.62,z+1.54));
    for (let i=0;i<11;i++) for (const dz of [-.55,.55]) {
      const x = (i-5)*1.29;
      const phase = i*2.399 + dz;
      for (let j=0;j<4;j++) {
        const a = phase+j*Math.PI*.5;
        const len=.43+.18*(.5+.5*Math.sin(phase+j));
        plants.addLeaf(x+.06*Math.cos(a),.97,z+dz+.06*Math.sin(a),.23,len,.095,.43,a);
      }
    }
    detail(add(new THREE.PlaneGeometry(20.7,3.5), mats.shadow, 0,.012,z,-Math.PI/2));
  }
  // Sampling bed in the front-left; a furnished space rather than one wall of props.
  detail(add(new THREE.BoxGeometry(10.5,.06,.08),mats.flow,-5.8,.62,7.62));
  for(let i=0;i<6;i++) for(const dz of [-.5,.5]) for(let j=0;j<4;j++) {
    const a=i*2.399+j*Math.PI*.5+dz;
    plants.addLeaf(-5.8+(i-2.5)*1.08+.06*Math.cos(a),.97,5.15+dz+.06*Math.sin(a),.21,.44,.10,.53,a);
  }
  detail(add(new THREE.PlaneGeometry(11.7,4.5),mats.shadow,-5.8,.012,5.7,-Math.PI/2));
  fixed(add(panel(4.8,1.25,2.0),mats.furn,6.1,.625,5.1));
  detail(add(panel(5.0,.14,2.13),mats.struct,6.1,1.30,5.1));
  // Actual irrigation console: a readable physical display and one lit push button.
  detail(add(panel(2.4,1.28,.18),mats.struct,6.1,1.93,5.07,-.32));
  const consoleCanvas=document.createElement('canvas');
  consoleCanvas.width=512;consoleCanvas.height=256;
  const ctx=consoleCanvas.getContext('2d')!;
  const consoleTex=new THREE.CanvasTexture(consoleCanvas);consoleTex.colorSpace=THREE.SRGBColorSpace;
  const consoleMat=new THREE.MeshBasicMaterial({map:consoleTex,toneMapped:false});
  detail(add(new THREE.PlaneGeometry(2.15,1.10),consoleMat,6.1,1.94,5.18,-.32));
  detail(add(new THREE.CylinderGeometry(.43,.43,.11,24),mats.struct,7.66,1.42,5.85));
  const buttonMat=new THREE.MeshStandardMaterial({color:0x6dceb8,emissive:0x1b6658,emissiveIntensity:.65,roughness:.28,metalness:.18});
  const button=detail(add(new THREE.CylinderGeometry(.32,.34,.16,24),buttonMat,7.66,1.54,5.85));
  button.name='irrigation-control-button';
  registerConsole?.(button);
  let lastState:boolean|undefined;
  const drawConsole=(on:boolean)=>{
    if(lastState===on)return;
    lastState=on;
    const accent=on?'#ffc56c':'#79e3cf';
    ctx.fillStyle='#101e29';ctx.fillRect(0,0,512,256);
    ctx.fillStyle='#203543';ctx.fillRect(8,8,496,41);
    ctx.fillStyle='#ddecf0';ctx.font='bold 29px Microsoft YaHei,sans-serif';ctx.fillText('生态舱 / 灌溉控制',22,38);
    ctx.strokeStyle=accent;ctx.lineWidth=3;ctx.strokeRect(18,63,476,128);
    ctx.fillStyle=accent;ctx.font='bold 66px Microsoft YaHei,sans-serif';ctx.textAlign='center';
    ctx.fillText(on?'正在浇水':'待机',256,146);
    ctx.font='26px Microsoft YaHei,sans-serif';ctx.fillStyle='#cddde2';ctx.fillText(on?'F / 点击按钮 · 停止':'F / 点击按钮 · 开始',256,230);
    ctx.textAlign='start';consoleTex.needsUpdate=true;
    buttonMat.color.set(on?0xffb85c:0x6dceb8);
    buttonMat.emissive.set(on?0x9c4308:0x1b6658);
    button.position.y=on?1.49:1.54;
  };
  detail(add(new THREE.BoxGeometry(4.4,.075,.11),mats.strip,6.1,1.26,6.17));
  detail(add(new THREE.PlaneGeometry(5.6,3.0),mats.shadow,6.1,.012,5.1,-Math.PI/2));
  // The expanded planters have a real solid substrate and stepped lip; the
  // particle-reconstructed surface above them is the walkable/soft-contact soil.
  for(const b of GARDEN_BEDS){
    fixed(add(panel(b.width+.16,b.baseY,b.depth+.16),mats.furn,b.x,b.baseY*.5,b.z));
    for(const e of [-1,1]){
      fixed(add(new THREE.BoxGeometry(b.width+.16,.24,.08),mats.struct,b.x,b.baseY+.10,b.z+e*(b.depth*.5+.04)));
      fixed(add(new THREE.BoxGeometry(.08,.24,b.depth),mats.struct,b.x+e*(b.width*.5+.04),b.baseY+.10,b.z));
    }
  }
  const garden = new GardenRoom(day,(geo,mat)=>detail(add(geo,mat,0,0,0)),plants.rootLocations());
  drawConsole(garden.irrigating);
  const sampleSoil=(x:number,z:number)=>garden.height(x,z);
  const vegetation = plants.build(mats.plant,batch);
  plants.attach(detail(add(vegetation.geometry,vegetation.material,0,0,0)));
  // Overhead lighting and rails, separate from the movable inspection/irrigation trolley.
  for (const z of [-7.75,-2.12]) {
    detail(add(new THREE.BoxGeometry(20.6,.19,.22), mats.struct,0,3.45,z));
    detail(add(new THREE.BoxGeometry(20.2,.06,.10), mats.strip,0,3.29,z));
    for (const x of [-10.25,10.25]) fixed(add(panel(.26,3.4,.30), mats.struct,x,1.70,z));
  }
  const carriage = detail(add(panel(1.0,.40,5.85), mats.furn, -7.2,3.16,-4.94));
  const light = detail(add(new THREE.BoxGeometry(.13,.08,5.25), mats.strip, -7.2,2.91,-4.94));
  const nozzleGeos: THREE.BufferGeometry[] = [];
  for (const z of beds) for (const dz of [-.55,.55]) {
    nozzleGeos.push(new THREE.CylinderGeometry(.105,.075,.35,8).translate(0,-.19,z+dz+4.94));

  }
  const nozzles = detail(add(batch(nozzleGeos), mats.struct, -7.2,2.94,-4.94));
  for (const x of [-11.35,11.35]) {
    fixed(add(new THREE.CylinderGeometry(.85,.85,2.8,16), mats.furn,x,1.4,-6.1));
    detail(add(new THREE.CylinderGeometry(.88,.88,.16,16), mats.strip,x,2.65,-6.1));
    detail(add(new THREE.PlaneGeometry(1.25,.70), mats.screenAlt,x,1.75,-5.23));
  }
  // Motion follows absolute room time, so returning into view never needs catch-up.
  anim((t, dt, visible=true) => {
    const footVy=readInteractor?.(interactor,looseContacts)??0;
    const x = 9.25*Math.sin(t*.26);
    if(visible){carriage.position.x = light.position.x = nozzles.position.x = x;drawConsole(garden.irrigating);}
    garden.update(dt,interactor,footVy,looseContacts,x,visible);
    if(visible)plants.update(t,dt,interactor,looseContacts,footVy,sampleSoil);
  });
  return garden;
}
