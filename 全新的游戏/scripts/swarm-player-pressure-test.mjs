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

let rng=65020;Math.random=()=>((rng=Math.imul(rng,1664525)+1013904223)>>>0)/4294967296;
let now=0;Object.defineProperty(performance,'now',{value:()=>now*1000});
const ship={x:300,y:1,z:300},player={x:304,y:0,z:302},total=101;
const raster=new RasterMap(4242);while(raster.updateChunks(ship.x,ship.z,6).length){}
const surfaceAt=(x,z)=>raster.surfaceHeightAt(x,z);
const swarm=new SwarmSystem(), scene={},camera={},entities={},enemies=[];
const deps={scene,camera,entities,enemies,mobDefs:roster,swarm,raster,ship:{position:ship},player:{position:player},
 difficulty:{...DEFAULT_DIFFICULTY,dailyTotal:total},enemyDefs:new Map(),drones:[]};
const spawner=new WorldSpawner(deps);swarm.ledger.beginDay(deps.difficulty);
wireCommanderPorts({data:swarm.data,spawner,raster,mobDefs:roster,entities,scene,chunks:null,surfaceAt,playerPos:()=>ship,actorPos:()=>player,canSpawn:()=>swarm.ledger.canSpawn()});
const wire=installEngineWiring({swarm,spawner,raster,scene,entities,chunks:null,enemies:()=>enemies,mobDefs:()=>roster,player:()=>player,ship:()=>ship,surfaceAt});
swarm.data.planDefense(ship.x+160,ship.z,220,0,ship.x,ship.z);
const hits={};
const hooks={playerX:player.x,playerZ:player.z,shipX:ship.x,shipZ:ship.z,camForwardX:1,camForwardZ:0,dayT01:-1,
 entityCount:0,inView:()=>false,activeUnits:()=>[],onAgentKilled:()=>{},melee:(tk)=>hits[tk]=(hits[tk]??0)+1,onAgentRanged:(tk)=>hits[tk]=(hits[tk]??0)+1,onAgentDetonated:()=>{}};

const t=swarm.data.passTable;
const choose=(radius,offset=0)=>{
 for(let i=0;i<16;i++){
   const a=offset+i*Math.PI/8,x=ship.x+Math.cos(a)*radius,z=ship.z+Math.sin(a)*radius;
   if(t.canStand(x,z)&&t.reachable(x,z,ship.x,ship.z)&&t.reachable(ship.x,ship.z,x,z))return {x,y:surfaceAt(x,z),z};
 }
 throw Error('no reachable player test location');
};
Object.assign(player,choose(70));
const initial={...player},pool=swarm.pool;
const states=[0,0,0],near={player:0,ship:0,both:0},counts={pursuit:0,harass:0},closeOrders=new Set();
let firstPursuit=-1,moved=false,afterMove=false,firstPlayerNear=-1,firstShipNear=-1;
for(let i=1;i<=11000;i++){
 now=i*.05;
 if(now>=400&&!moved){Object.assign(player,choose(65,Math.PI));moved=true;}
 Object.assign(hooks,{playerX:player.x,playerZ:player.z,playerY:player.y,shipY:ship.y,dayT01:now/CYCLE_SECONDS});
 setSimNow(now);swarm.update(.05,hooks);wire.tick(.05);
 if(i%20!==0)continue;
 let np=0,ns=0,cp=0,cs=0;
 for(let j=0;j<pool.count;j++){
   if(Math.hypot(pool.x[j]-player.x,pool.z[j]-player.z)<=25)np++;
   if(Math.hypot(pool.x[j]-ship.x,pool.z[j]-ship.z)<=25)ns++;
 }
 for(const sq of swarm.squads.all()){
   const o=wire.bridge.writer.store.get(sq.id)?.order;
   if(o?.mission==='explore-pursuit'){
     cp++;if(firstPursuit<0)firstPursuit=now;
     if(Math.hypot(o.target.x-player.x,o.target.z-player.z)<20)closeOrders.add(sq.id);
     if(moved&&Math.hypot(o.target.x-player.x,o.target.z-player.z)<20)afterMove=true;
   }
   if(o?.mission==='harass')cs++;
 }
 if(now>=300){
   counts.pursuit=Math.max(counts.pursuit,cp);counts.harass=Math.max(counts.harass,cs);
   near.player=Math.max(near.player,np);near.ship=Math.max(near.ship,ns);
   if(np>0&&ns>0)near.both++;
 }
 if(np&&firstPlayerNear<0)firstPlayerNear=now;
 if(ns&&firstShipNear<0)firstShipNear=now;
 assert.ok(swarm.ledger.committed<=committedLimitAt(total,swarm.data.lastT01,false));
}
console.log('Player/ship pressure',JSON.stringify({initial,player,firstPursuit,firstPlayerNear,firstShipNear,counts,near,afterMove,orders:closeOrders.size,hits,committed:swarm.ledger.committed}));
assert.ok(firstPursuit>=300&&firstPursuit<302);
assert.ok(counts.pursuit>0&&counts.harass>0&&near.player>0&&near.ship>0&&near.both>0);
assert.ok(afterMove&&closeOrders.size>=2);
wire.dispose();swarm.dispose();

`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'deployment-test').slice(0,1500));process.exitCode=1}
