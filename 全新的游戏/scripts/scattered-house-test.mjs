import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {RasterMap} from './src/services/map/RasterMap';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {locateChest,chestOpened} from './src/systems/world/WorldChests';
import {createNewSession} from './src/core/Session';
import {locateRelay} from './src/systems/world/RelayField';
import {chestSiteHeight} from './src/services/map/ExplorationTerrain';
const counts={};let regions=0,homes=0,boxes=0;
for(let rz=-8;rz<20&&regions<20;rz++)for(let rx=-12;rx<12&&regions<20;rx++){
 const seed=733+rz*19,a=landformForChunk(seed,rx*4,rz*4,15);
 if(!a||!['mesa','karst','impact','dunes','lakeIsles'].includes(a.kind)||(counts[a.kind]??0)>=4)continue;
 const qsites=new Set();let candidates=0;
 for(let z=0;z<60;z++)for(let x=0;x<60;x++){
  const c=a.sample(rx*60+x,rz*60+z);
  if(c.roofMaterial==='brick'&&c.chest){candidates++;qsites.add(Math.floor(x/30)+2*Math.floor(z/30));assert.ok(c.ceiling-c.height>=3);}
 }
 if(!candidates)continue;
 const map=new RasterMap(seed);for(let z=0;z<4;z++)for(let x=0;x<4;x++)map.ensureData(rx*4+x,rz*4+z);
 const table=new PassTable();table.build(map,rx*240+120,rz*240+120,120);
 const saved=createNewSession(seed);
 for(const q of qsites){
  const x=rx*2+(q&1),z=rz*2+(q>>1);
  const c=locateChest(map,seed,x,z),relay=locateRelay(map,seed,x,z);
  assert.ok(c,'home chest missing '+[a.kind,seed,rx,rz,q]);
  assert.ok(relay&&Math.hypot(c.x-relay.x,c.z-relay.z)>=6);
  assert.equal(chestSiteHeight(map,c.x,c.z),c.y);
  assert.ok(map.underRoof(c.x,c.y,c.z));
  assert.ok(table.reachable(rx*240+2,rz*240+2,c.x,c.z),'home unreachable');
  assert.deepEqual(locateChest(map,seed,x,z),c);
  saved.story.events[c.id]={count:1,lastDay:saved.meta.day};
  assert.equal(chestOpened(saved,c.id),true);
  boxes++;
 }
 regions++;homes+=qsites.size;counts[a.kind]=(counts[a.kind]??0)+1;
}
assert.ok(regions>=12&&homes===boxes&&Object.keys(counts).length>=4);
console.log('PASS scattered stone houses & one-shot indoor chests',{regions,homes,boxes,counts});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'house-test').slice(0,1600));process.exitCode=1;}
