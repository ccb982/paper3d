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
import {committedLimitAt,PostureFn,ASSAULT_RESERVE_EARLIEST,AdaptiveReinforcement,activeForceLimitAt,attackDesireAt,engagementRadius,attackFrequencyScale} from './src/systems/swarm/PostureFn';
import {ExplorationPressure,PlayerPressure,OpeningPatrol,pursuitGroupLimit,raidGroupLimit} from './src/systems/swarm/engine/ExplorationPressure';
import {CYCLE_SECONDS,waveIndexAt,FINAL_WAVE} from './src/core/DayLength';
import {Director} from './src/systems/swarm/Director';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {wireCommanderPorts} from './src/modes/world/CommanderWiring';
import {installEngineWiring} from './src/modes/world/EngineWiring';
import {setSimNow} from './src/services/SimClock';
import {secOfPoint} from './src/systems/swarm/Sectors';

for(let n=1;n<=1000;n++){
 const caps=[.25,.43,.67].map((v,i)=>{const t=(i*300+299.9)/CYCLE_SECONDS;const cap=committedLimitAt(n,t,false);assert.equal(cap,Math.floor(n*v+1e-9));return cap;});
 assert.ok(n-caps[2]>=Math.ceil(n*.33));
 assert.equal(committedLimitAt(n,ASSAULT_RESERVE_EARLIEST,true),n);
 assert.ok(committedLimitAt(n,0,false)===Math.floor(n*.25));
}
const adaptive=new AdaptiveReinforcement();
const strong={committed:25,alive:25,kills:0,shipHpRatio:.95,playerHpRatio:.95};
assert.equal(adaptive.limit(100,0,25,30,strong),25);
assert.equal(adaptive.limit(100,1/6,43,300,strong),26);
assert.equal(adaptive.limit(100,1/6+.005,43,310,{...strong,alive:3}),43);
const attrition=new AdaptiveReinforcement();
assert.equal(attrition.limit(100,450/CYCLE_SECONDS,43,450,{committed:35,alive:25}),40);
assert.equal(attrition.limit(100,450/CYCLE_SECONDS,43,451,{committed:40,alive:30}),40);
assert.equal(attrition.limit(100,450/CYCLE_SECONDS,43,452,{committed:40,alive:20}),43);
const empty=new AdaptiveReinforcement();
// 空场与普通缺口相同，晚落地/未用完编制时不可释放整个阶段。
assert.equal(empty.limit(100,1/6,43,300,{committed:0,alive:0}),26);
assert.equal(empty.limit(100,1/6+.001,43,301,{committed:26,alive:26}),26);
assert.equal(empty.limit(100,450/CYCLE_SECONDS,43,450,{committed:26,alive:0}),43);
const emptyCarry=new AdaptiveReinforcement();
assert.equal(emptyCarry.limit(100,2/6,67,600,{committed:25,alive:0}),58);
assert.equal(emptyCarry.limit(100,2/6,67,601,{committed:58,alive:33}),58);
assert.equal(emptyCarry.limit(100,2/6,67,602,{committed:58,alive:0}),67);
let prev=0;
for(let sec=0;sec<=900;sec++){
 const t=sec/CYCLE_SECONDS,cap=activeForceLimitAt(100,t,sec>=900);
 assert.ok(cap>=prev);prev=cap;
}
assert.equal(activeForceLimitAt(100,0,false),20);
assert.equal(activeForceLimitAt(100,450/CYCLE_SECONDS,false),30);
assert.equal(activeForceLimitAt(100,750/CYCLE_SECONDS,false),36);
assert.equal(activeForceLimitAt(100,900/CYCLE_SECONDS,false),40);
assert.equal(attackDesireAt(0),attackDesireAt(1/6));
assert.ok(attackDesireAt(2/6)>attackDesireAt(1/6)&&attackDesireAt(3/6)===1);
assert.ok(engagementRadius(50,attackDesireAt(0))<25&&engagementRadius(50,1)===50);
assert.ok(attackFrequencyScale(attackDesireAt(0))<.5&&attackFrequencyScale(1)===1);
const patrol=new OpeningPatrol(),ring={x:0,z:0};
const units=Array.from({length:8},(_,i)=>({id:i+1,x:65*Math.cos(i*Math.PI/4),z:65*Math.sin(i*Math.PI/4),alive:1,role:'melee'}));
const all=patrol.update(0,units,ring,(_,pts)=>pts.map(()=>true));
assert.equal(all.size,8);
const survivors=units.filter(u=>u.id!==1&&u.id!==2);
const next=patrol.update(1,survivors,ring,(_,pts)=>pts.map(()=>true));
assert.equal(next.size,6);assert.ok([...next].some(([id,p])=>Math.hypot(p.x-all.get(id).x,p.z-all.get(id).z)>3));
const angles=[...next.values()].map(p=>(Math.atan2(p.z,p.x)+Math.PI*2)%(Math.PI*2)).sort((a,b)=>a-b);
const gaps=angles.map((a,i)=>((angles[(i+1)%angles.length]-a)+Math.PI*2)%(Math.PI*2));
assert.ok(Math.max(...gaps)<1.5,'surviving squads should redistribute around ship');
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
 if(wave>0){assert.equal(second.size,squads.length);assert.ok([...second.values()].every(o=>['harass','explore-advance'].includes(o.mission)));}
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
const useAdaptive=process.argv.includes('--adaptive'),carryOnly=process.argv.includes('--carry');
let now=0;Object.defineProperty(performance,'now',{value:()=>now*1000});
const ship={x:300,y:1,z:300},player={x:304,y:0,z:302},total=101;
const raster=new RasterMap(4242);while(raster.updateChunks(ship.x,ship.z,6).length){}
const surfaceAt=(x,z)=>raster.surfaceHeightAt(x,z);
const swarm=new SwarmSystem(), scene={},camera={},entities={},enemies=[];
const deps={scene,camera,entities,enemies,mobDefs:roster,swarm,raster,ship:{position:ship},player:{position:player},
 difficulty:{...DEFAULT_DIFFICULTY,dailyTotal:total},enemyDefs:new Map(),drones:[]};
const spawner=new WorldSpawner(deps);swarm.ledger.beginDay(deps.difficulty);
wireCommanderPorts({data:swarm.data,spawner,raster,mobDefs:roster,entities,scene,chunks:null,surfaceAt,playerPos:()=>ship,canSpawn:()=>swarm.ledger.canSpawn()});
const wire=installEngineWiring({swarm,spawner,raster,scene,entities,chunks:null,enemies:()=>enemies,mobDefs:()=>roster,player:()=>player,ship:()=>ship,surfaceAt,});
swarm.data.planDefense(ship.x+160,ship.z,220,0,ship.x,ship.z);
const hooks={playerX:player.x,playerZ:player.z,shipX:ship.x,shipZ:ship.z,camForwardX:1,camForwardZ:0,dayT01:-1,
 entityCount:0,inView:()=>false,activeUnits:()=>[],onAgentKilled:()=>{},melee:()=>{},onAgentRanged:()=>{},onAgentDetonated:()=>{}};
const observed=new Set(),openingBuilders=new Set(),lateBuilders=new Set(),sectors=new Set(),cells=new Set(),ledger=swarm.ledger,pool=swarm.pool;
let earlyPeak=0,earlyInitial=0,preFinalPeak=0,finalAt=0,finalStart=0,peakAlive=0,openingFullAt=-1,finalFullAt=-1;
const peakByWave=Array(FINAL_WAVE+1).fill(0);
const raids=new Set();let damagedPeak=0,healthyEarlyPeak=0,carryAt=-1,firstWavePeak=0,firstWaveFullAt=-1,secondWaveFullAt=-1,firstWaveDistances=[];
for(let i=1;i<=36000;i++){
 now=i*.05;setSimNow(now);swarm.update(.05,hooks);wire.tick(.05);
 const t=swarm.data.lastT01,wave=waveIndexAt(t);
 for(let j=0;j<pool.count;j++){
  const uid=pool.swarmUid[j];
  if(roster[pool.mobIndex[j]]?.canBuild){
   if(wave===0)openingBuilders.add(uid);
   else if(!openingBuilders.has(uid))lateBuilders.add(uid);
  }
 }
 peakByWave[wave]=Math.max(peakByWave[wave],ledger.committed);
 if(t<.04)earlyInitial=Math.max(earlyInitial,ledger.committed);
 if(wave===0&&ledger.committed===25&&openingFullAt<0)openingFullAt=now;
 if(wave===FINAL_WAVE&&ledger.committed===total&&finalFullAt<0)finalFullAt=now;
 if(!finalAt)for(const sq of swarm.squads.all())if(['harass','explore-pursuit'].includes(wire.bridge.writer.store.get(sq.id)?.order.mission))raids.add(sq.id);
 if(wave===1&&ledger.committed>=43&&firstWaveFullAt<0){
   firstWaveFullAt=now;
   firstWaveDistances=Array.from({length:pool.count},(_,j)=>Math.hypot(pool.x[j]-ship.x,pool.z[j]-ship.z));
 }
 if(wave===2&&ledger.committed>=67&&secondWaveFullAt<0)secondWaveFullAt=now;
 if(wave===1){if(now<400)damagedPeak=Math.max(damagedPeak,ledger.committed);else healthyEarlyPeak=Math.max(healthyEarlyPeak,ledger.committed);firstWavePeak=Math.max(firstWavePeak,ledger.committed);}
 if(wave===2&&ledger.committedCap>=43&&carryAt<0)carryAt=now;
 if(wave>0 && wave<FINAL_WAVE)assert.ok(ledger.alive<=activeForceLimitAt(total,t,false));
 if(wave===0){
  earlyPeak=Math.max(earlyPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(total*.25));
  for(let j=0;j<pool.count;j++)if(!observed.has(pool.swarmUid[j])){
   observed.add(pool.swarmUid[j]);sectors.add(secOfPoint(pool.x[j],pool.z[j],ship.x,ship.z));cells.add(Math.floor(pool.x[j]/12)+','+Math.floor(pool.z[j]/12));
  }
 }
 if(!finalAt&&ledger.committedCap===total){
  assert.equal(swarm.data.battlePosture,'assault');
  assert.ok(t>=ASSAULT_RESERVE_EARLIEST);
  finalAt=now;finalStart=preFinalPeak;
 }
 if(!finalAt){preFinalPeak=Math.max(preFinalPeak,ledger.committed);assert.ok(ledger.committed<=Math.floor(total*.67));}
 peakAlive=Math.max(peakAlive,ledger.alive);
 assert.ok(ledger.committed<=total);
 // Simulate the worst case of instantaneous player kills, without refunding the daily quota.
 if(i%20===0&&(!carryOnly||finalAt))for(let j=0;j<pool.count;j++)swarm.damageAgent(j,1e9);
 if(finalAt&&ledger.kills===total)break;
}
assert.equal(earlyPeak,25);assert.equal(earlyInitial,25);
assert.equal(openingBuilders.size,3,'开局必须有一支满编工兵队');
if(!carryOnly)assert.equal(lateBuilders.size,0,'清场后优先补战斗兵，不补工兵');
if(!carryOnly){assert.ok(firstWaveFullAt>=300&&firstWaveFullAt<301,JSON.stringify({firstWaveFullAt}));assert.ok(secondWaveFullAt>=600&&secondWaveFullAt<601,JSON.stringify({secondWaveFullAt}));}
if(useAdaptive)assert.equal(damagedPeak,43);
if(!carryOnly)assert.ok(firstWaveDistances.filter(d=>d<=65).length>=Math.ceil((43-25)*.75),JSON.stringify(firstWaveDistances));
console.log('instant-kill raids',raids.size,'initial',earlyInitial,'early peak',earlyPeak);
assert.ok(carryOnly||raids.size>=2,'prioritize shared player/base pressure when fresh squads appear');
console.log('distribution', {sectors:[...sectors],cells:cells.size,observed:observed.size,earlyPeak,preFinalPeak,finalAt,finalStart,committed:ledger.committed,kills:ledger.kills});
assert.ok(sectors.size>=2&&cells.size>=Math.ceil(observed.size/2),'scouts need multiple viable sectors and spatially distributed anchors');
assert.ok(finalAt>=900&&finalAt<902&&total-finalStart>=Math.ceil(total*.33));
assert.ok(carryAt>=600&&carryAt<601,JSON.stringify({carryAt}));
if(carryOnly){assert.ok(firstWaveFullAt===-1||firstWaveFullAt>=300&&firstWaveFullAt<=600);}else{assert.equal(peakByWave[0],25);assert.ok(peakByWave[1]>25&&peakByWave[1]<=43);assert.ok(peakByWave[2]>=43&&peakByWave[2]<=67);assert.equal(peakByWave[3],101);}
assert.ok(openingFullAt>=0&&openingFullAt<2,JSON.stringify({openingFullAt}));
assert.ok(finalFullAt>=finalAt&&finalFullAt-finalAt<1,JSON.stringify({finalAt,finalFullAt}));
assert.equal(ledger.kills,total);
assert.equal(ledger.alive,0);
console.log('PASS staged cumulative release',JSON.stringify({total,earlyInitial,earlyPeak,raids:raids.size,earlySectors:sectors.size,earlyCells:cells.size,preFinalPeak,finalAt,finalStart,reserve:total-finalStart,kills:ledger.kills,peakAlive,peakByWave,openingFullAt,finalFullAt,useAdaptive,carryOnly,carryAt,damagedPeak,healthyEarlyPeak,firstWaveFullAt,secondWaveFullAt,firstWaveNear:firstWaveDistances.filter(d=>d<=65).length,firstWaveDistances}));
wire.dispose();swarm.dispose();
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'deployment-test').slice(0,1500));process.exitCode=1}
