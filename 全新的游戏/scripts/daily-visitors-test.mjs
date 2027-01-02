import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {createNewSession} from './src/core/Session';
import {DailyVisitors} from './src/systems/visitors/DailyVisitors';
import {castleCell,landformForChunk} from './src/services/map/WorldLandforms';
import {houseCell} from './src/services/map/ScatteredHouses';
import {RasterMap} from './src/services/map/RasterMap';
import {VisitorManager} from './src/systems/visitors/VisitorManager';
import {VisitorWander} from './src/systems/visitors/VisitorWander';
const s=createNewSession(777), daily=new DailyVisitors(s,1,()=>{});
let rolls=0;for(let x=0;x<100;x++)for(let z=0;z<100;z++)if(daily.roomRoll(x,z))rolls++;
assert.ok(rolls>1850&&rolls<2150);
assert.equal(daily.claim('traveler',0,0),null);
const ids=[];
for(let i=0;i<12;i++){const id=daily.claim('room:'+i,i,1);if(id)ids.push(id);}
assert.equal(ids.length,daily.limit);assert.equal(new Set(ids).size,ids.length);assert.ok(ids.length>=1&&ids.length<=3&&!ids.includes('zc'));assert.equal(daily.seen.size,0);
const m=Object.create(VisitorManager.prototype);
Object.assign(m,{daily,visitors:[],insiders:[],natural:new Map()});
for(let i=0;i<ids.length;i++){
 const v={def:{id:ids[i]},seenToday:false,visible:true,inFrustum:true,viewDistance:i+1,disposed:false,dispose(){this.disposed=true;}};
 m.visitors.push(v);m.natural.set(v,ids[i]);
}
// An extra unseen actor only simulates a legacy/pending oversupply. It must be retired before presentation.
const extra={def:{id:'unseen'},seenToday:false,visible:true,inFrustum:true,viewDistance:100,disposed:false,dispose(){this.disposed=true;}};
m.visitors.push(extra);m.natural.set(extra,'unseen');
const debug={def:{id:'debug'},seenToday:false,visible:true,inFrustum:true,viewDistance:.1,dispose(){throw Error('debug must be excluded')}};
m.visitors.push(debug);m.recordVisible();
assert.equal(daily.seen.size,daily.limit);assert.equal(m.visitors.length,daily.limit+1);assert.ok(extra.disposed);assert.ok(m.visitors.filter(v=>v!==debug).every(v=>v.seenToday));assert.ok(m.visitors.includes(debug));
assert.equal(daily.claim('room:new',3,3),null);
const again=new DailyVisitors(JSON.parse(JSON.stringify(s)),1,()=>{});
assert.equal(again.seen.size,daily.limit);assert.equal(again.claim('room:0',0,1),ids[0]);assert.ok(!again.markSeen('unseen'));
const counts=[0,0,0];for(let day=2;day<302;day++){
 const next=new DailyVisitors(s,day,()=>{});assert.equal(next.seen.size,0);assert.equal(next.claims.size,0);assert.equal(next.claim('traveler',0,0),null);
 for(let i=0;i<12;i++)next.claim('room:'+i,i,1);assert.equal(next.claims.size,next.limit);counts[next.limit-1]++;
}
assert.ok(counts.every(n=>n>65&&n<135));
for(let salt=0;salt<64;salt++){let n=0;for(let x=-22;x<=22;x++)for(let z=-22;z<=22;z++){const c=castleCell(x,z,salt,0,false);if(c.npcRoom){n++;assert.equal(c.roofMaterial,'brick');assert.equal(c.height,0);assert.ok(c.cap!==undefined&&!c.stair);}}assert.equal(n,5);}
for(const h of [{x:0,z:0,halfX:1,halfZ:2,y:0,roof:5,door:0},{x:0,z:0,halfX:2,halfZ:2,y:2,roof:7,door:2}]){
 let n=0;for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)if(houseCell(h,x,z)?.npcRoom)n++;assert.equal(n,1);
}
let scanned=0,roomCount=0;const seed=777,map=new RasterMap(seed);
for(let rz=-4;rz<5&&scanned<3;rz++)for(let rx=-4;rx<5&&scanned<3;rx++){
 const r=landformForChunk(seed,rx*4,rz*4,15);if(r?.kind!=='ruins')continue;
 for(let dz=0;dz<4;dz++)for(let dx=0;dx<4;dx++){const cx=rx*4+dx,cz=rz*4+dz;map.ensureData(cx,cz);const d=map.getChunkData(cx,cz);for(let i=0;i<(d.npcRooms?.length??0);i++)if(d.npcRooms[i]){roomCount++;assert.ok(d.roofMaterial[i]&&Number.isFinite(d.caveCap[i]));}}
 scanned++;
}
assert.equal(scanned,3);assert.ok(roomCount>=12&&roomCount<=15);
const oldMap=RasterMap.current,rand=Math.random;
try{
 const home={x:0,y:0,z:0};
 Math.random=()=>0;
 RasterMap.current={getChunkData:()=>({}),surfaceHeightAtFor:()=>0,tileDefAt:()=>({genRole:'ground'})};
 const walk=new VisitorWander(home);assert.deepEqual(walk.step(home,2),{x:2,z:0});
 RasterMap.current={getChunkData:()=>({}),surfaceHeightAtFor:x=>x>.7?6:0,tileDefAt:()=>({genRole:'ground'})};
 const blocked=new VisitorWander(home);assert.equal(blocked.step(home,2),null);
}finally{RasterMap.current=oldMap;Math.random=rand;}
console.log('DAILY VISITORS PASS',{roomChance:rolls/10000,dailyLimit:daily.limit,distribution:counts,seen:daily.seen.size,remaining:m.visitors.length-1,scanned,roomCount});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'daily-visitors-test').slice(0,2200));process.exitCode=1;}
