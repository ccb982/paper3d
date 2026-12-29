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
import {committedLimitAt} from './src/systems/swarm/PostureFn';
import {explorationReleaseCap} from './src/systems/swarm/engine/ExplorationPressure';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {wireCommanderPorts} from './src/modes/world/CommanderWiring';
import {installEngineWiring} from './src/modes/world/EngineWiring';
import {setSimNow} from './src/services/SimClock';
import {secOfPoint} from './src/systems/swarm/Sectors';

for(let n=1;n<=1000;n++){
 assert.ok(committedLimitAt(n,.45,false)<=Math.floor(n/4));
 assert.ok(n-committedLimitAt(n,.999,false)>=Math.ceil(n/3));
 assert.equal(committedLimitAt(n,.8,true),n);
 assert.ok(explorationReleaseCap(n,0,committedLimitAt(n,0,false))<=Math.floor(n/4));
 assert.equal(explorationReleaseCap(n,.45,committedLimitAt(n,.45,false)),Math.floor(n/4));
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
const raids=new Set();
for(let i=1;i<=13500;i++){
 now=i*.05;setSimNow(now);swarm.update(.05,hooks);wire.tick(.05);
 const t=swarm.data.lastT01;
 if(t<.08)earlyInitial=Math.max(earlyInitial,ledger.committed);
 if(!finalAt)for(const sq of swarm.squads.all())if(wire.bridge.writer.store.get(sq.id)?.order.mission==='harass')raids.add(sq.id);
 if(t<=.45){
  earlyPeak=Math.max(earlyPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(total/4));
  for(let j=0;j<pool.count;j++)if(!observed.has(pool.swarmUid[j])){
   observed.add(pool.swarmUid[j]);sectors.add(secOfPoint(pool.x[j],pool.z[j],ship.x,ship.z));cells.add(Math.floor(pool.x[j]/12)+','+Math.floor(pool.z[j]/12));
  }
 }
 if(!finalAt&&ledger.committedCap===total){
  assert.equal(swarm.data.battlePosture,'assault');
  assert.ok(t>=.65);
  finalAt=now;finalStart=preFinalPeak;
 }
 if(!finalAt){preFinalPeak=Math.max(preFinalPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(2*total/3));}
 peakAlive=Math.max(peakAlive,ledger.alive);
 assert.ok(ledger.committed<=total);
 // Simulate the worst case of instantaneous player kills, without refunding the daily quota.
 if(i%20===0)for(let j=0;j<pool.count;j++)swarm.damageAgent(j,1e9);
 if(finalAt&&ledger.kills===total)break;
}
assert.ok(earlyPeak<=Math.floor(total/4)&&earlyPeak>earlyInitial,'hold future raiding capacity even under instant kills');
console.log('instant-kill raids',raids.size,'initial',earlyInitial,'early peak',earlyPeak);
assert.ok(raids.size>=2,'prioritize scheduled harassment when fresh squads appear');
console.log('distribution', {sectors:[...sectors],cells:cells.size,observed:observed.size,earlyPeak,preFinalPeak,finalAt,finalStart,committed:ledger.committed,kills:ledger.kills});
assert.ok(sectors.size>=2&&cells.size>=6,'scouts need multiple viable sectors and spatially distributed anchors');
assert.ok(finalAt>0&&total-finalStart>=Math.ceil(total/3));
assert.equal(ledger.kills,total);
assert.equal(ledger.alive,0);
console.log('PASS staged cumulative release',JSON.stringify({total,earlyInitial,earlyPeak,raids:raids.size,earlySectors:sectors.size,earlyCells:cells.size,preFinalPeak,finalAt,finalStart,reserve:total-finalStart,kills:ledger.kills,peakAlive}));
wire.dispose();swarm.dispose();
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'deployment-test').slice(0,1500));process.exitCode=1}
