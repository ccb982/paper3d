import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {RasterMap,chunkKeyOf} from './src/services/map/RasterMap';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {caveRoofHitBudget,MIN_CAVE_ROOF_HITS} from './src/services/map/CaveDurability';
import {buildCaveCaps} from './src/services/map/decor/CaveCap';
import {TerrainMaterial} from './src/services/map/TerrainMaterial';
import {TILE_CAVE_FLOOR,TILE_CAVE_PLATFORM} from './src/services/map/Tiles';
import {loadWorldState,saveWorldState} from './src/core/WorldStateCache';
const seed=745;
let region;
for(let i=-50;i<=50;i++){const a=landformForChunk(seed,i*4,-4,15);if(a?.kind==='cave'){region=a;break;}}
assert.ok(region);
const cx=Math.floor(region.centerX/15),cz=Math.floor(region.centerZ/15),key=chunkKeyOf(cx,cz);
const map=new RasterMap(seed);map.ensureData(cx,cz);
const cd=map.getChunkData(cx,cz),indexes=[...cd.caveCap.keys()].filter(i=>Number.isFinite(cd.caveCap[i]));
assert.ok(indexes.length>1,'real thick cave');
const [i,j]=indexes;
const cap=cd.caveCap[i],budget=caveRoofHitBudget(cap,cd.caveCeil[i]);
const wx=cx*60+(i%15)*4+2,wz=cz*60+Math.floor(i/15)*4+2;
const floor=map.surfaceHeightAt(wx,wz);
assert.equal(map.placementHeightAt(wx,wz,cap),cap,'natural cave roof is a placement layer');
assert.equal(map.placementHeightAt(wx,wz,floor),floor,'natural cave floor stays distinct');

assert.ok(budget>=40,'thick rock does not break like a tile');assert.equal(caveRoofHitBudget(10),MIN_CAVE_ROOF_HITS);
for(let hit=1;hit<budget;hit++){assert.equal(map.damageRoof(cx,cz,i),false);assert.equal(cd.caveCap[i],cap);}
assert.ok(Number.isFinite(cd.caveCap[j]));
const state=map.exportPersistState(),records=new Map();
globalThis.localStorage={getItem:k=>records.get(k)??null,setItem:(k,v)=>records.set(k,v),removeItem:k=>records.delete(k)};
saveWorldState({seed,levels:state.levels,mapRecords:state.mapRecords,meteorBreaches:state.meteorBreaches,roofDamage:state.roofDamage,placedObjects:[],enemyWalls:[],markers:[]});
const loaded=loadWorldState(seed);
assert.deepEqual(loaded.roofDamage,[[key,[[i,budget-1]]]]);assert.deepEqual(loaded.meteorBreaches,[]);
const fresh=new RasterMap(seed);fresh.importPersistState(loaded);fresh.ensureData(cx,cz);
const again=fresh.getChunkData(cx,cz),neighbor=again.caveCap[j];
assert.equal(again.caveCap[i],cap);assert.equal(fresh.damageRoof(cx,cz,i),true);assert.ok(Number.isNaN(again.caveCap[i]));
assert.equal(again.caveCap[j],neighbor);assert.equal(fresh.damageRoof(cx,cz,i),false);
assert.deepEqual(fresh.exportPersistState().roofDamage,[]);
assert.deepEqual(fresh.exportPersistState().meteorBreaches,[[key,[i]]]);
assert.equal(fresh.breachRoof(cx,cz,j),true,'meteor breaches still immediate');
const reload=new RasterMap(seed);reload.importPersistState(fresh.exportPersistState());reload.ensureData(cx,cz);
assert.ok(Number.isNaN(reload.getChunkData(cx,cz).caveCap[i]));assert.equal(reload.placementHeightAt(wx,wz,cap),reload.surfaceHeightAt(wx,wz),'destroyed roof no longer supports placement');assert.ok(Number.isNaN(reload.getChunkData(cx,cz).caveCap[j]));
const old=new RasterMap(seed);old.importPersistState({levels:[],meteorBreaches:[[key,[j]]]});old.ensureData(cx,cz);
assert.ok(Number.isNaN(old.getChunkData(cx,cz).caveCap[j]));assert.ok(Number.isFinite(old.getChunkData(cx,cz).caveCap[i]));
const tex=new THREE.Texture(),parent=new TerrainMaterial(tex,tex,tex,undefined,true);
const roof=buildCaveCaps(cx,cz,seed,cd.caveCap,parent,cd.caveCeil);
const mat=roof.mesh.material;
assert.equal(mat.name,'cave-rock-surface');assert.equal(mat.uniforms,parent.uniforms);
assert.match(mat.fragmentShader,/oklchShade\(p,roofId,field\)/);
assert.match(mat.fragmentShader,/abs\(Nw.y\)>.65\?vWp.xz:vec2/);
assert.ok(!mat.fragmentShader.split('void main()').at(-1).includes('texture2D(uAlbedo'));
assert.ok(roof.mesh.geometry.attributes.uv.array.every(x=>x>=0&&x<=1));assert.equal(TILE_CAVE_PLATFORM.visual.streaks,undefined);
for(const t of [TILE_CAVE_PLATFORM,TILE_CAVE_FLOOR]){assert.equal(t.visual.material.fnId,'rock');assert.equal(t.visual.borderLine,false);}
roof.mesh.geometry.dispose();mat.dispose();parent.dispose();
console.log('PASS cave roof material table reuse, valid UV, world projection, thickness resistance, partial+complete saves and meteor compatibility', {budget,cap,ceiling:cd.caveCeil[i]});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'cave-roof').slice(0,1800));process.exitCode=1;}
