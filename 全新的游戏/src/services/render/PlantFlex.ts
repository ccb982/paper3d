// Flexible vegetation: integrate elastic leaf/branch modes on the CPU, bend the actual
// mesh vertices on the GPU. Root is fixed, normals follow bending, no per-frame mesh rebuild.
// A state texture holds one displacement vector per segment; plants remain one merged draw.
import * as THREE from 'three';
import type { RoomLooseContact } from '../physics/RoomPhysics';

interface Leaf {
  x: number; y: number; z: number;
  length: number; phase: number; omega: number; damping: number;
}
interface Binding {
  material: THREE.MeshStandardMaterial;
  state: { value: THREE.DataTexture | null };
  invCount: { value: number };
}
const materials = new WeakMap<THREE.Material, Binding>();

function flexMaterial(base: THREE.Material): Binding {
  let binding = materials.get(base);
  if (binding) return binding;
  const material = (base as THREE.MeshStandardMaterial).clone();
  material.userData.shared = true;
  material.name = 'RoomVegetationFlex';
  const state = { value: null as THREE.DataTexture | null };
  const invCount = { value: 1 };
  material.onBeforeCompile = shader => {
    shader.uniforms.uPlantState = state;
    shader.uniforms.uPlantInvCount = invCount;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `
#include <common>
attribute vec4 aPlantFlex;   // axis.xyz, distance along leaf (0 at petiole)
attribute vec2 aPlantLeaf;   // segment index, inverse rest length
attribute vec3 aPlantRoot;
vec3 rotatePlant(vec3 p, vec3 axis, float angle) {
  float c = cos(angle), s = sin(angle);
  return p*c+cross(axis,p)*s+axis*dot(axis,p)*(1.0-c);
}
uniform sampler2D uPlantState;
uniform float uPlantInvCount;
`).replace('#include <beginnormal_vertex>', `
#include <beginnormal_vertex>
vec3 plantAxis = aPlantFlex.xyz;
float plantU = aPlantFlex.w;
float plantCoord=(aPlantLeaf.x+0.5)*uPlantInvCount;
vec4 plantState = texture2D(uPlantState, vec2(plantCoord, 0.25));
float plantRootShift=texture2D(uPlantState,vec2(plantCoord,0.75)).x;
float crush = clamp(plantState.w,0.0,1.0);
vec3 plantBend = plantState.xyz;
// Project onto the plane normal to the segment, rather than stretching it along its axis.
plantBend -= plantAxis * dot(plantAxis, plantBend);
plantBend *= 1.0-crush;
vec3 plantOffset = plantBend * (plantU * plantU);
// A loaded blade folds toward the floor around its anchored petiole, more at its tip.
// Rotating actual vertices (not scaling the mesh) preserves the leaf length.
if(crush > 0.0001){
  vec3 lay = vec3(plantState.x,0.0,plantState.z);
  if(length(lay)<0.0001) lay = vec3(plantAxis.x,0.0,plantAxis.z);
  if(length(lay)<0.0001) lay=vec3(1.0,0.0,0.0);
  lay=normalize(lay);
  vec3 hinge = cross(plantAxis,lay);
  if(length(hinge)>0.0001){
    hinge=normalize(hinge);
    float angle=acos(clamp(dot(plantAxis,lay),-1.0,1.0))*crush*(0.7+0.3*plantU);
    vec3 folded=rotatePlant(position-aPlantRoot,hinge,angle);
    folded.y=max(folded.y,-0.035);
    plantOffset += aPlantRoot+folded-position;
    objectNormal = rotatePlant(objectNormal,hinge,angle);
  }
}
// Inverse-transpose of the local beam deformation Jacobian. Important for glossy leaves.
objectNormal = normalize(objectNormal - plantAxis * (dot(objectNormal, plantBend) * 2.0 * plantU * aPlantLeaf.y));
`).replace('#include <begin_vertex>', `
#include <begin_vertex>
transformed += plantOffset;
transformed.y+=plantRootShift;
`);
  };
  material.customProgramCacheKey = () => 'room-vegetation-flex-v3';
  binding = { material, state, invCount };
  materials.set(base, binding);
  return binding;
}

/** Data and solver for all flexible segments in one room. Every generated leaf gets
 *  an independent damped displacement/velocity state; the per-vertex beam shape
 *  keeps the rooted endpoint still and gives progressively more freedom at the tip. */
export class PlantFlexBatch {
  private readonly leaves: Leaf[] = [];
  private readonly source = new THREE.SphereGeometry(1, 7, 5);
  private readonly root = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private data = new Float32Array(0);
  private velocity = new Float32Array(0);
  private texture: THREE.DataTexture | null = null;
  private acc = 0;
  private binding: Binding | null = null;
  private readonly fixedDt = 1 / 60;

  /** Ellipsoid with one anchored pole, oriented as an actual leaf blade. */
  addLeaf(x: number, y: number, z: number, width: number, halfLength: number, thickness: number, tilt: number, azimuth: number): void {
    const length = halfLength * 2;
    const i = this.leaves.length;
    const phase = i * 2.399963 + x * .73 + z * .49;
    const omega = 4.6 / Math.sqrt(length) * (.9 + .18 * Math.sin(phase));
    this.leaves.push({x, y, z, length, phase, omega, damping: 2 * omega * .44});
    const geo = this.source.clone();
    geo.scale(width, halfLength, thickness).translate(0, halfLength, 0).rotateZ(tilt).rotateY(azimuth);
    geo.translate(x,y,z);
    this.root.set(x,y,z);
    this.axis.set(-Math.sin(tilt)*Math.cos(azimuth), Math.cos(tilt), Math.sin(tilt)*Math.sin(azimuth));
    const pos = geo.getAttribute('position');
    const flex = new Float32Array(pos.count * 4);
    const leaf = new Float32Array(pos.count * 2);
    const anchor = new Float32Array(pos.count * 3);
    for(let n=0;n<pos.count;n++){
      this.point.fromBufferAttribute(pos,n).sub(this.root);
      const u = THREE.MathUtils.clamp(this.point.dot(this.axis)/length,0,1);
      flex.set([this.axis.x,this.axis.y,this.axis.z,u],n*4);
      leaf.set([i,1/length],n*2);
      anchor.set([x,y,z],n*3);
    }
    geo.setAttribute('aPlantFlex',new THREE.BufferAttribute(flex,4));
    geo.setAttribute('aPlantLeaf',new THREE.BufferAttribute(leaf,2));
    geo.setAttribute('aPlantRoot',new THREE.BufferAttribute(anchor,3));
    this.geometries.push(geo);
  }

  rootLocations(): readonly {x:number;z:number}[] { return this.leaves; }

  /** Reuse the existing room geometry batching helper and shared material cache. */
  build(base: THREE.Material, merge: (parts: THREE.BufferGeometry[]) => THREE.BufferGeometry): { geometry: THREE.BufferGeometry; material: THREE.Material } {
    this.source.dispose();
    const geometry = merge(this.geometries);
    this.geometries.length = 0;
    this.data = new Float32Array(this.leaves.length*8); // row 0: deformation; row 1: moving soil anchor
    this.velocity = new Float32Array(this.leaves.length*3);
    const texture = new THREE.DataTexture(this.data, this.leaves.length, 2, THREE.RGBAFormat, THREE.FloatType);
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    this.texture = texture;
    this.binding = flexMaterial(base);
    // Conservative deformed bounds: no tip can leave the rest sphere by more than its clamp.
    if (geometry.boundingSphere) geometry.boundingSphere.radius += Math.max(...this.leaves.map(l=>l.length*1.6));
    geometry.addEventListener('dispose', () => {
      if (this.binding?.state.value === texture) this.binding.state.value = null;
      texture.dispose();
      this.texture = null;
    });
    return {geometry,material:this.binding.material};
  }

  attach(mesh: THREE.Mesh): void {
    mesh.name = 'hydroponics-flex-plants';
    mesh.userData.flexPlantCount = this.leaves.length;
    // Material is cached across rooms; bind the scene-owned texture per draw.
    mesh.onBeforeRender = () => {
      if (!this.binding || !this.texture) return;
      this.binding.state.value = this.texture;
      this.binding.invCount.value = 1 / this.leaves.length;
    };
  }

  /** Actual elastic response dq/dt=v, dv/dt=omega²(target-q)-damping*v.
   *  Coherent indoor circulation + local passing-character contact, both feed force.
   *  Semi-implicit integration at 60Hz, with bounded catch-up and displacement. */
  update(t: number, dt: number, player: THREE.Vector3, contacts: readonly RoomLooseContact[] = [], footVy = 0, sampleGround?: (x:number,z:number)=>number|undefined): void {
    if(!this.texture || dt<=0) return;
    this.acc = Math.min(this.acc + dt, this.fixedDt*4);
    let changed = false;
    while(this.acc >= this.fixedDt){
      const now = t - this.acc + this.fixedDt;
      this.acc -= this.fixedDt;
      for(let i=0;i<this.leaves.length;i++){
        const l=this.leaves[i], k=l.omega*l.omega, p=i*4, v=i*3;
        const soil=sampleGround?.(l.x,l.z);
        const rootY=soil===undefined?l.y:THREE.MathUtils.clamp(soil,l.y-.24,l.y+.60);
        this.data[this.leaves.length*4+p]=rootY-l.y;
        // A coherent vent gust traverses the beds; smaller eddies vary across leaves.
        const wave=now*1.65-l.x*.37-l.z*.43;
        const gust=.035+.075*(.5+.5*Math.sin(wave));
        let fx=l.length*(gust+.045*Math.sin(now*3.7+l.phase));
        let fy=l.length*.025*Math.sin(now*2.9+l.phase);
        let fz=l.length*(.035*Math.sin(wave+.8)+.04*Math.sin(now*3.1+l.phase));
        const dx=l.x-player.x, dz=l.z-player.z, distance=Math.hypot(dx,dz);
        if(distance<1.45 && player.y<rootY+l.length && player.y+1.9>rootY){
          // Leaf contact pushes away from the character then springs back when released.
          const brush=.48*l.length*(1-distance/1.45)**2;
          const dir=1/Math.max(distance,.12);
          fx+=brush*dx*dir;
          fz+=brush*dz*dir;
          fy-=brush*.18;
        }
        // Foot pressure is distinct from brushing beside the planter. Only the
        // feet above the bed and inside the leaf canopy can actually flatten it.
        let pressure=0, pressX=0, pressZ=0;
        if(distance<.95 && player.y>=rootY-.45 && player.y<rootY+l.length){
          const penetration=THREE.MathUtils.clamp((rootY+l.length*.85-player.y)/(l.length*.65)+Math.max(0,-footVy)*.035,0,1);
          const footprint=1-THREE.MathUtils.clamp((distance-.45)/.5,0,1);
          pressure=penetration*footprint;
          pressX=dx;pressZ=dz;
        }
        // Broadphase uses the actual loose Rapier body's collider AABB, not its
        // sprite or a proximity heuristic. Falling speed adds an impact load.
        for(const b of contacts){
          if(b.maxY<rootY-.08 || b.minY>rootY+l.length)continue;
          const sx=l.x-Math.max(b.minX,Math.min(b.maxX,l.x));
          const sz=l.z-Math.max(b.minZ,Math.min(b.maxZ,l.z));
          const edge=Math.hypot(sx,sz), margin=.3+l.length*.18;
          if(edge>=margin)continue;
          const penetration=THREE.MathUtils.clamp((rootY+l.length-b.minY)/l.length+Math.max(0,-b.vy)*.045,0,1);
          const load=penetration*(1-edge/margin);
          if(load>pressure){
            pressure=load;
            pressX=l.x-(b.minX+b.maxX)*.5;
            pressZ=l.z-(b.minZ+b.maxZ)*.5;
          }
        }
        // Contact constraint loads quickly, releases gradually. The existing
        // second-order spring still controls the flexible horizontal direction.
        const prevCrush=this.data[p+3];
        const rate=pressure>prevCrush?24:2.8;
        this.data[p+3] += (pressure-prevCrush)*(1-Math.exp(-rate*this.fixedDt));
        if(pressure>.02){
          const d=Math.hypot(pressX,pressZ);
          const nx=d>.06?pressX/d:Math.cos(l.phase), nz=d>.06?pressZ/d:Math.sin(l.phase);
          fx=nx*l.length*.65*pressure;
          fz=nz*l.length*.65*pressure;
          fy=-l.length*.12*pressure;
        }else if(prevCrush>.12){
          // Retain the fold direction as the blade rises rather than switching
          // instantaneously to the ambient wind direction.
          fx=this.data[p]*.94;fz=this.data[p+2]*.94;
        }
        this.velocity[v] += (k*(fx-this.data[p])-l.damping*this.velocity[v])*this.fixedDt;
        this.velocity[v+1] += (k*(fy-this.data[p+1])-l.damping*this.velocity[v+1])*this.fixedDt;
        this.velocity[v+2] += (k*(fz-this.data[p+2])-l.damping*this.velocity[v+2])*this.fixedDt;
        this.data[p] += this.velocity[v]*this.fixedDt;
        this.data[p+1] += this.velocity[v+1]*this.fixedDt;
        this.data[p+2] += this.velocity[v+2]*this.fixedDt;
        const b=Math.hypot(this.data[p],this.data[p+1],this.data[p+2]);
        const limit=l.length*.32;
        if(b>limit){
          const s=limit/b;
          this.data[p]*=s; this.data[p+1]*=s; this.data[p+2]*=s;
          this.velocity[v]*=.6; this.velocity[v+1]*=.6; this.velocity[v+2]*=.6;
        }
      }
      changed=true;
    }
    if(changed)this.texture.needsUpdate=true;
  }
}
