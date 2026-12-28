import * as THREE from 'three';
import { HairStrand } from '../physics/HairStrand';

// One actual tapered volumetric fiber per owned relic. UV tangent is along the
// shaft (anisotropic highlights); radial normals are stable by parallel transport.
const SIDES=7;
export class HairStrandView {
  readonly mesh:THREE.Mesh<THREE.BufferGeometry,THREE.MeshPhysicalMaterial>;
  private readonly position:THREE.BufferAttribute;
  private readonly normal:THREE.BufferAttribute;
  private readonly color:THREE.BufferAttribute;
  private readonly tangent=new THREE.Vector3();
  private readonly radial=new THREE.Vector3();
  private readonly binormal=new THREE.Vector3();
  private readonly oldTangent=new THREE.Vector3();
  private readonly q=new THREE.Quaternion();
  private readonly p=new THREE.Vector3();
  private readonly center=new THREE.Vector3();
  constructor(readonly strand:HairStrand,root:THREE.Group){
    const n=strand.points.length,g=new THREE.BufferGeometry(),rings=SIDES+1;
    this.position=new THREE.BufferAttribute(new Float32Array(n*rings*3),3).setUsage(THREE.DynamicDrawUsage);
    this.normal=new THREE.BufferAttribute(new Float32Array(n*rings*3),3).setUsage(THREE.DynamicDrawUsage);
    this.color=new THREE.BufferAttribute(new Float32Array(n*rings*3),3).setUsage(THREE.DynamicDrawUsage);
    const uv=new Float32Array(n*rings*2),indices:number[]=[];
    for(let i=0;i<n;i++)for(let j=0;j<rings;j++){
      const k=i*rings+j;uv[k*2]=i/(n-1);uv[k*2+1]=j/SIDES;
      if(i<n-1&&j<SIDES)indices.push(k,k+1,k+rings,k+1,k+rings+1,k+rings);
    }
    g.setAttribute('position',this.position);g.setAttribute('normal',this.normal);g.setAttribute('color',this.color);
    g.setAttribute('uv',new THREE.BufferAttribute(uv,2));g.setIndex(indices);
    const mat=new THREE.MeshPhysicalMaterial({color:0xffffff,vertexColors:true,roughness:.38,
      metalness:0,anisotropy:.8,anisotropyRotation:0,clearcoat:.15,clearcoatRoughness:.50,side:THREE.DoubleSide});
    this.mesh=new THREE.Mesh(g,mat);this.mesh.name='base-relic-prop:ama10_hair';
    this.mesh.userData.noSolid=true;this.mesh.userData.baseRelicProp=true;this.mesh.userData.relicId='ama10_hair';
    root.add(this.mesh);this.refresh();
  }
  refresh(){
    const s=this.strand,pts=s.points,n=pts.length,rings=SIDES+1;
    s.centroid(this.center);this.mesh.position.copy(this.center);
    for(let i=0;i<n;i++){
      this.tangent.subVectors(pts[Math.min(i+1,n-1)],pts[Math.max(i-1,0)]).normalize();
      if(this.tangent.lengthSq()<.5)this.tangent.set(1,0,0);
      if(i===0){
        this.radial.set(0,1,0);if(Math.abs(this.radial.dot(this.tangent))>.92)this.radial.set(1,0,0);
        this.radial.addScaledVector(this.tangent,-this.radial.dot(this.tangent)).normalize();
      }else{
        this.q.setFromUnitVectors(this.oldTangent,this.tangent);
        this.radial.applyQuaternion(this.q).addScaledVector(this.tangent,-this.radial.dot(this.tangent)).normalize();
      }
      this.oldTangent.copy(this.tangent);this.binormal.crossVectors(this.tangent,this.radial).normalize();
      const wet=s.wet[i],dirt=s.dirt[i],r=s.radii[i]*(1+wet*.08);
      for(let j=0;j<rings;j++){
        const a=j/SIDES*Math.PI*2,k=i*rings+j;
        this.p.copy(this.radial).multiplyScalar(Math.cos(a)).addScaledVector(this.binormal,Math.sin(a));
        this.normal.setXYZ(k,this.p.x,this.p.y,this.p.z);
        this.p.multiplyScalar(r).add(pts[i]).sub(this.center);
        this.position.setXYZ(k,this.p.x,this.p.y,this.p.z);
        const shade=1-.18*wet;
        this.color.setXYZ(k,shade*(1-.48*dirt),shade*(1-.66*dirt),shade*(1-.76*dirt));
      }
    }
    this.position.needsUpdate=this.normal.needsUpdate=this.color.needsUpdate=true;
    this.mesh.geometry.computeBoundingSphere();
    const wet=s.wetness;
    this.mesh.material.roughness=.38-.16*wet;
    this.mesh.material.clearcoat=.15+.45*wet;
  }
  dispose(){this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.material.dispose();}
}
