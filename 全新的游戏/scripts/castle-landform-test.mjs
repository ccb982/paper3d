import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {castleCell,landformForChunk} from './src/services/map/WorldLandforms';
import {RasterMap,chunkKeyOf} from './src/services/map/RasterMap';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {locateChest} from './src/systems/world/WorldChests';
import {TILE_CASTLE_BRICK,TILE_CAVE_PLATFORM} from './src/services/map/Tiles';
import {coarseTerrainSnapshot} from './src/services/map/CoarsePatch';
import {buildCaveCaps,caveUndersideY} from './src/services/map/decor/CaveCap';
import {TerrainMaterial} from './src/services/map/TerrainMaterial';
import {buildTileRenderConfig} from './src/services/map/TileRenderConfig';
import {caveRoofHitBudget} from './src/services/map/CaveDurability';
const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
for(const compact of [false,true])for(let salt=0;salt<64;salt++){
 const gates=[],houses=[],keep=[],stairs=[];
 const w=compact?12:15+salt%4,l=compact?12:14+((salt>>>4)%4);
 for(let z=-l-1;z<=l+1;z++)for(let x=-w-1;x<=w+1;x++){
  const c=castleCell(x,z,salt,0,compact);
  if(c.cap===10)gates.push([x,z]);
  if(c.stair)stairs.push([c.stair,c.height]);
  if(c.cap===15&&!c.stair){keep.push([x,z]);assert.equal(c.roofMaterial,'brick');assert.equal(c.ceiling,11.5);}
  if(c.chest){houses.push([x,z]);assert.equal(c.roofMaterial,'brick');assert.equal(c.height,0);assert.equal(c.ceiling,3.5);}
  if(Math.abs(x)===w&&Math.abs(z)<l&&!(x<0&&Math.abs(z)<=1))assert.ok(c.height>=10);
  if(Math.abs(z)===l&&Math.abs(x)<w&&!(z>0&&Math.abs(x)<=1))assert.ok(c.height>=10);
 }
 assert.equal(gates.length,12);assert.equal(houses.length,36);assert.equal(keep.length,9);assert.deepEqual(stairs.sort((a,b)=>a[0]-b[0]).map(a=>a[1]),[0,2,4,6,8,10,12,14,15]);
 const hk=Math.min(l-5,8);assert.equal(castleCell(3,-hk-2,salt,0,compact).height,20);
 assert.equal(castleCell(0,-hk+2,salt,0,compact).cap,15);
 assert.equal(castleCell(0,-hk,salt,0,compact).height,0);
 assert.equal(castleCell(0,0,salt,0,compact).height,0);
 assert.equal(castleCell(0,0,salt,0,compact).cap,undefined);
}
let count=0,boxes=0,checkedCap=false;
for(let rz=-5;rz<=20&&count<8;rz++)for(let rx=-10;rx<15&&count<8;rx++){
 const seed=745+rz*37,region=landformForChunk(seed,rx*4,rz*4,15);
 if(region?.kind!=='ruins')continue;
 const map=new RasterMap(seed);
 for(let z=0;z<4;z++)for(let x=0;x<4;x++)map.ensureData(rx*4+x,rz*4+z);
 const center=(region.centerZ-rz*60)*60+region.centerX-rx*60;
 const X=i=>(rx*60+i%60+.5)*4,Z=i=>(rz*60+Math.floor(i/60)+.5)*4;
 const table=new PassTable();table.build(map,rx*240+120,rz*240+120,120);
 assert.ok(table.reachable(X(0),Z(0),X(center),Z(center)));
 const gates=new Set(),rooms=[],hall=[],stair=[];
 for(let i=0;i<3600;i++){const c=region.sample(Math.floor(X(i)/4),Math.floor(Z(i)/4));if(c.cap===10)gates.add(i);if(c.chest)rooms.push(i);if(c.cap===15&&!c.stair)hall.push(i);if(c.stair)stair[c.stair-1]=i;}
 assert.equal(gates.size,12);assert.equal(rooms.length,36);assert.equal(hall.length,9);assert.equal(stair.length,9);
 for(let j=1;j<stair.length;j++){const a=stair[j-1],b=stair[j];assert.ok(table.canStep(X(a),Z(a),Math.sign(X(b)-X(a)),Math.sign(Z(b)-Z(a))),'internal stair disconnected');}
 for(const i of hall){assert.ok(table.reachable(X(center),Z(center),X(i),Z(i)),'keep hall disconnected');assert.equal(map.surfaceHeightAtFor(X(i),Z(i),Infinity),15);assert.ok(map.underRoof(X(i),0,Z(i)));}
 for(const i of rooms)assert.ok(table.reachable(X(center),Z(center),X(i),Z(i)),'room disconnected');
 const seen=new Set(Array.from({length:3600},(_,i)=>i).filter(i=>i<60||i>=3540||i%60===0||i%60===59));
 for(const i of seen)for(const [dx,dz] of dirs){
  const x=i%60+dx,z=Math.floor(i/60)+dz,j=z*60+x;
  if(x<0||x>=60||z<0||z>=60||seen.has(j)||gates.has(j))continue;
  if(table.canStep(X(i),Z(i),dx,dz))seen.add(j);
 }
 assert.ok(!seen.has(center),'non-gate access '+[seed,rx,rz]);
 let local=0;
 for(let x=0;x<2;x++)for(let z=0;z<2;z++){
  const box=locateChest(map,seed,rx*2+x,rz*2+z);
  if(box){const c=region.sample(Math.floor(box.x/4),Math.floor(box.z/4));assert.ok(c.chest&&c.roofMaterial==='brick'&&map.underRoof(box.x,box.y,box.z));local++;}
 }
 assert.ok(local>=2,'missing village chests '+[seed,rx,rz,local]);boxes+=local;
 if(!checkedCap){
 const k=rooms[0],x=X(k),z=Z(k),cx=Math.floor(x/60),cz=Math.floor(z/60);
 const cd=map.getChunkData(cx,cz),i=(Math.floor(z/4)-cz*15)*15+Math.floor(x/4)-cx*15;
 assert.equal(cd.roofMaterial[i],TILE_CASTLE_BRICK.id);
 const floor=map.surfaceHeightAt(x,z),roof=map.surfaceHeightAtFor(x,z,Infinity);
 assert.equal(floor,0);assert.equal(roof,6);
 assert.equal(caveUndersideY(roof,x,z,seed,cd.caveCeil[i],cd.roofMaterial[i]),3.5);
 const coarse=coarseTerrainSnapshot(cd);assert.equal(coarse.blockTypes[i],TILE_CASTLE_BRICK.id);
 const tex=new THREE.Texture(),cfg=buildTileRenderConfig(cd),mat=new TerrainMaterial(tex,tex,tex,cfg,true);
 const mesh=buildCaveCaps(cx,cz,seed,cd.caveCap,mat,cd.caveCeil,cd.roofMaterial);
 assert.ok(mesh.mesh.geometry.attributes.aRoofMaterial.array.every(v=>v===TILE_CASTLE_BRICK.id));
 assert.ok(mesh.physics.indices.length>0);assert.ok(mesh.mesh.geometry.boundingSphere.radius>2);
 assert.equal(mesh.mesh.material.uniforms,mat.uniforms);
 const hitBudget=caveRoofHitBudget(roof,cd.caveCeil[i]);
 for(let h=1;h<hitBudget;h++)assert.equal(map.damageRoof(cx,cz,i),false);
 assert.equal(map.damageRoof(cx,cz,i),true);assert.ok(!map.underRoof(x,floor,z));
 const restored=new RasterMap(seed);restored.importPersistState(map.exportPersistState());restored.ensureData(cx,cz);
 assert.ok(Number.isNaN(restored.getChunkData(cx,cz).caveCap[i]));
 checkedCap=true;
 }
 count++;
}
assert.equal(count,8);console.log('PASS castles, two thick gates, rooms, global chests, masonry roof, physics geometry & save',{count,boxes});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'castle-test').slice(0,1600));process.exitCode=1;}
