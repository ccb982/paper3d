import assert from 'node:assert/strict';
import {build} from 'esbuild';
const source=`
import {HallFlood} from './src/services/physics/HallFlood';
import {HallFloodView} from './src/services/render/HallFloodView';
import * as THREE from 'three';
const opts={halfWidth:70.3,halfDepth:9,dividers:[-42.6,-14.2,14.2,42.6],doorHalf:1.1};
const f=new HallFlood(opts);
const before=performance.now();let first=-1;let max=0;
for(let i=0;i<7200;i++){
 f.inject(51,-1.9,13.8/30,0,.35);
 f.update(1/30);
 if(i%300===0){
   const eng=f.sampleDepth(-56.8,0),left=f.sampleDepth(-48,0),mid=f.sampleDepth(0,0);
   if(i%900===0)console.log('t',i/30,'eng',eng,'near',left,'mid',mid,'source',f.sampleDepth(51,-1.9),'mass',f.totalVolume);
   if(first<0&&eng>.008)first=i/30;
 }
 if(first>=0&&i/30>=first+3)break;
}
const runtime=(performance.now()-before);
const injected=f.injectedVolume,mass=f.totalVolume;
console.log({first,runtime,mass,injected,error:Math.abs(mass-injected),eng:f.sampleDepth(-56.8,0)});
if(first<0)throw Error('did not reach engineering');
if(Math.abs(mass-injected)>injected*.00005)throw Error('not conservative');
const snap=f.snapshot(),g=new HallFlood({...opts,snapshot:snap}),beforeWind=g.snapshot();
console.log('snapshot bytes',JSON.stringify(snap).length,'restore error',Math.abs(g.totalVolume-mass));
if(Math.abs(g.totalVolume-mass)>.001)throw Error('snapshot mass mismatch');
const calm=new HallFlood(opts),wind=new HallFlood(opts);
for(let j=0;j<20;j++)for(let i=0;i<12;i++){
 const x=-59+i*.4,z=-3+j*.3;
 calm.inject(x,z,.14);wind.inject(x,z,.14);
}
const flow=(x:number,y:number,z:number,out:THREE.Vector3)=>{out.set(0,3,9);return x>-62&&x<-51?1:0;};
for(let i=0;i<100;i++){calm.update(1/30);wind.update(1/30,flow);}
function centroidZ(f:HallFlood){let h=0,m=0;for(let j=0;j<f.nz;j++)for(let i=0;i<f.nx;i++){const d=f.depth[j*f.nx+i];h+=d;m+=d*(f.minZ+(j+.5)*f.dz);}return m/h;}
const d=centroidZ(wind)-centroidZ(calm);console.log('wind centroid displacement',d,'airborne parcels',wind.spray.filter((v,i)=>i%7===6&&v>0).length);
if(!wind.spray.some((v,i)=>i%7===6&&v>0))throw Error('fan must create airborne water');
if(Math.abs(wind.totalVolume-calm.totalVolume)>.002)throw Error('spray lost water');
if(d<.1)throw Error('wind influence too weak');
const wall=new HallFlood(opts);
wall.inject(42.85,6,1);
wall.update(1/30);
const divider=wall.dividerFaces[3],j=Math.floor((6-wall.minZ)/wall.dz);
if(wall.depth[j*wall.nx+divider-1]>0)throw Error('flow crossed solid divider');
console.log('wall barrier passed');
const raised=new HallFlood({halfWidth:2,halfDepth:2,dividers:[],doorHalf:1,cellSize:.4,obstacles:[{minX:.4,maxX:1.6,minZ:-1.5,maxZ:1.5,minY:0,maxY:.65}]});
raised.inject(.1,0,.02);for(let i=0;i<100;i++)raised.update(1/30);
if(raised.sampleDepth(1,0)>1e-7)throw Error('shallow water crossed raised solid');
for(let i=0;i<800;i++){raised.inject(.1,0,.03);raised.update(1/30);}
if(raised.sampleDepth(1,0)<.02)throw Error('raised platform cannot be overtopped');
console.log('overtop passed',raised.sampleDepth(1,0));
const root=new THREE.Group(),view=new HallFloodView(f,root);
const meshes=view.root.children.filter(x=>x.visible);
console.log('render meshes visible',meshes.length);
if(meshes.length!==5)throw Error('all five rooms should be flooded');
for(const obj of meshes){const m=obj as THREE.Mesh;const mat=m.material as THREE.Material;
if(!mat.depthTest||mat.depthWrite||!mat.transparent)throw Error('depth ordering bad');}
view.dispose();
console.log('Hall flood regression passed');
`;
const result=await build({stdin:{contents:source,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error(e.message);process.exitCode=1;}
