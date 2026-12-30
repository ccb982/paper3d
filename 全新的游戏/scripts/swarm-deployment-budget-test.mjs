// Real terrain + production engine and spawn ports; every spawned enemy is immediately killed to stress attrition.
import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import {RasterMap} from './src/services/map/RasterMap';
import {ENEMY_ROSTER as roster} from './src/config/enemyRoster';
import {DEFAULT_DIFFICULTY} from './src/systems/difficulty/profile';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {SwarmLedger} from './src/systems/swarm/SwarmLedger';
import {committedLimitAt,PostureFn,ASSAULT_RESERVE_EARLIEST} from './src/systems/swarm/PostureFn';
import {ExplorationPressure,PlayerPressure,pursuitGroupLimit,raidGroupLimit} from './src/systems/swarm/engine/ExplorationPressure';
import {CYCLE_SECONDS,waveIndexAt,FINAL_WAVE} from './src/core/DayLength';
import {Director} from './src/systems/swarm/Director';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {wireCommanderPorts} from './src/modes/world/CommanderWiring';
import {installEngineWiring} from './src/modes/world/EngineWiring';
import {setSimNow} from './src/services/SimClock';
import {secOfPoint} from './src/systems/swarm/Sectors';

for(let n=1;n<=1000;n++){
 const caps=[.08,.28,.60].map((v,i)=>{const t=(i*300+299.9)/CYCLE_SECONDS;const cap=committedLimitAt(n,t,false);assert.equal(cap,Math.floor(n*v+1e-9));return cap;});
 assert.ok(n-caps[2]>=Math.ceil(n/3));
 assert.equal(committedLimitAt(n,ASSAULT_RESERVE_EARLIEST,true),n);
 assert.ok(committedLimitAt(n,0,false)<=Math.floor(n*.08));
}
const pf=new PostureFn();pf.reset(0);
for(let sec=0;sec<=900;sec++){
 pf.provoke(100);
 const posture=pf.update(1,sec/CYCLE_SECONDS,1,sec).posture;
 assert.equal(posture==='assault',sec>=900);
}
const alerts=[];const director=new Director();
director.beginDay({onAssault:label=>alerts.push(label)});
for(let sec=0;sec<=1800;sec++)director.announce(sec/CYCLE_SECONDS);
assert.equal(alerts.length,3);assert.ok(alerts[2].includes('最终总攻'));
const squads=Array.from({length:12},(_,i)=>({id:i+1,x:50+i*2,z:0,alive:2,role:'melee',range:2}));
for(let wave=0;wave<FINAL_WAVE;wave++){
 const p=new ExplorationPressure(),progress=wave/6;
 const order=p.update(100,squads,{x:0,z:0},[],(_,pts)=>pts.map(()=>true),()=>({x:1,z:0}),undefined,progress);
 const second=p.update(116,squads,{x:0,z:0},[],(_,pts)=>pts.map(()=>true),()=>({x:1,z:0}),undefined,progress);
 assert.equal([...second.values()].filter(o=>o.mission==='harass').length,raidGroupLimit(progress));
}
const pressure=new PlayerPressure();
const target={x:80,z:0},shipTarget={x:0,z:0};
for(let wave=0;wave<=FINAL_WAVE;wave++){
 let orders;
 for(let i=0;i<3;i++)orders=pressure.update(100+wave*300+i*.5,squads,target,shipTarget,wave/6,(_s,p)=>({x:p.x-1,z:p.z}));
 const count=pursuitGroupLimit(squads.length,wave/6,80);
 assert.equal(orders.size,count);
 assert.ok(count<squads.length&&[...orders.values()].every(o=>o.mission==='explore-pursuit'&&o.x===79));
 const shipOrders=new ExplorationPressure().update(200+wave*300,squads.filter(s=>!orders.has(s.id)),shipTarget,[],(_,pts)=>pts.map(()=>true),()=>({x:1,z:0}),undefined,wave/6);
 assert.ok([...shipOrders.values()].some(o=>o.mission==='harass')||wave===0);
}
const testLedger=new SwarmLedger();
testLedger.beginDay({dailyTotal:101});
testLedger.setReleaseLimits(25,25);
for(let i=0;i<25;i++){
 assert.ok(testLedger.canSpawn());testLedger.noteSpawn();testLedger.reportCasualty();
}
assert.equal(testLedger.alive,0);assert.equal(testLedger.canSpawn(),false);
testLedger.setReleaseLimits(20,67);testLedger.noteSpawn(20);
assert.equal(testLedger.remaining,0);testLedger.noteRecall(5);
assert.equal(testLedger.remaining,5);
const snap=testLedger.snapshot();
testLedger.seed(snap);assert.equal(testLedger.remaining,0);
testLedger.setReleaseLimits(101,101);assert.equal(testLedger.remaining,61);

let rng=65020;Math.random=()=>((rng=Math.imul(rng,1664525)+1013904223)>>>0)/4294967296;
let now=0;Object.defineProperty(performance,'now',{value:()=>now*1000});
const ship={x:300,y:1,z:300},player={x:304,y:0,z:302},total=101;
const raster=new RasterMap(4242);while(raster.updateChunks(ship.x,ship.z,6).length){}
const surfaceAt=(x,z)=>raster.surfaceHeightAt(x,z);
const swarm=new SwarmSystem(), scene={},camera={},entities={},enemies=[];
const deps={scene,camera,entities,enemies,mobDefs:roster,swarm,raster,ship:{position:ship},player:{position:player},
 difficulty:{...DEFAULT_DIFFICULTY,dailyTotal:total},enemyDefs:new Map(),drones:[]};
const spawner=new WorldSpawner(deps);swarm.ledger.beginDay(deps.difficulty);
wireCommanderPorts({data:swarm.data,spawner,raster,mobDefs:roster,entities,scene,chunks:null,surfaceAt,playerPos:()=>ship,canSpawn:()=>swarm.ledger.canSpawn()});
const wire=installEngineWiring({swarm,spawner,raster,scene,entities,chunks:null,enemies:()=>enemies,mobDefs:()=>roster,player:()=>player,ship:()=>ship,surfaceAt});
swarm.data.planDefense(ship.x+160,ship.z,220,0,ship.x,ship.z);
const hooks={playerX:player.x,playerZ:player.z,shipX:ship.x,shipZ:ship.z,camForwardX:1,camForwardZ:0,dayT01:-1,
 entityCount:0,inView:()=>false,activeUnits:()=>[],onAgentKilled:()=>{},melee:()=>{},onAgentRanged:()=>{},onAgentDetonated:()=>{}};
const observed=new Set(),sectors=new Set(),cells=new Set(),ledger=swarm.ledger,pool=swarm.pool;
let earlyPeak=0,earlyInitial=0,preFinalPeak=0,finalAt=0,finalStart=0,peakAlive=0;
const peakByWave=Array(FINAL_WAVE+1).fill(0);
const raids=new Set();
for(let i=1;i<=36000;i++){
 now=i*.05;setSimNow(now);swarm.update(.05,hooks);wire.tick(.05);
 const t=swarm.data.lastT01,wave=waveIndexAt(t);
 peakByWave[wave]=Math.max(peakByWave[wave],ledger.committed);
 if(t<.04)earlyInitial=Math.max(earlyInitial,ledger.committed);
 if(!finalAt)for(const sq of swarm.squads.all())if(['harass','explore-pursuit'].includes(wire.bridge.writer.store.get(sq.id)?.order.mission))raids.add(sq.id);
 if(wave===0){
  earlyPeak=Math.max(earlyPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(total*.08));
  for(let j=0;j<pool.count;j++)if(!observed.has(pool.swarmUid[j])){
   observed.add(pool.swarmUid[j]);sectors.add(secOfPoint(pool.x[j],pool.z[j],ship.x,ship.z));cells.add(Math.floor(pool.x[j]/12)+','+Math.floor(pool.z[j]/12));
  }
 }
 if(!finalAt&&ledger.committedCap===total){
  assert.equal(swarm.data.battlePosture,'assault');
  assert.ok(t>=ASSAULT_RESERVE_EARLIEST);
  finalAt=now;finalStart=preFinalPeak;
 }
 if(!finalAt){preFinalPeak=Math.max(preFinalPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(total*.60));}
 peakAlive=Math.max(peakAlive,ledger.alive);
 assert.ok(ledger.committed<=total);
 // Simulate the worst case of instantaneous player kills, without refunding the daily quota.
 if(i%20===0)for(let j=0;j<pool.count;j++)swarm.damageAgent(j,1e9);
 if(finalAt&&ledger.kills===total)break;
}
assert.ok(earlyPeak<=Math.floor(total*.08)&&earlyPeak>earlyInitial,'hold future raiding capacity even under instant kills');
console.log('instant-kill raids',raids.size,'initial',earlyInitial,'early peak',earlyPeak);
assert.ok(raids.size>=2,'prioritize shared player/base pressure when fresh squads appear');
console.log('distribution', {sectors:[...sectors],cells:cells.size,observed:observed.size,earlyPeak,preFinalPeak,finalAt,finalStart,committed:ledger.committed,kills:ledger.kills});
assert.ok(sectors.size>=2&&cells.size>=Math.ceil(observed.size/2),'scouts need multiple viable sectors and spatially distributed anchors');
assert.ok(finalAt>=900&&finalAt<902&&total-finalStart>=Math.ceil(total/3));
assert.deepEqual(peakByWave,[8,28,60,101]);
assert.equal(ledger.kills,total);
assert.equal(ledger.alive,0);
console.log('PASS staged cumulative release',JSON.stringify({total,earlyInitial,earlyPeak,raids:raids.size,earlySectors:sectors.size,earlyCells:cells.size,preFinalPeak,finalAt,finalStart,reserve:total-finalStart,kills:ledger.kills,peakAlive,peakByWave}));
wire.dispose();swarm.dispose();
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'deployment-test').slice(0,1500));process.exitCode=1}
