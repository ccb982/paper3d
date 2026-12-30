// 在游戏目录执行 node scripts/swarm-movement-test.mjs [地图种子] [秒数] [--assault] [--sliced] [--stress] [--covers] [--trace=队号]
// 真实地图、指挥、代理和物理。无渲染、升格、玩家还击或动态施工写入。性能仅计两次更新。
import {build} from 'esbuild';
import {Buffer} from 'node:buffer';

const code=String.raw`
import assert from 'node:assert/strict';
import {KIND} from './src/systems/swarm/TerrainSemantics';
import {RasterMap} from './src/services/map/RasterMap';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {SunCycle} from './src/services/render/SunCycle';
import {CYCLE_SECONDS,FINAL_WAVE,assaultIntervalSeconds} from './src/core/DayLength';
import {raidGroupLimit} from './src/systems/swarm/engine/ExplorationPressure';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {ENEMY_ROSTER as roster} from './src/config/enemyRoster';
import {DEFAULT_DIFFICULTY} from './src/systems/difficulty/profile';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {wireCommanderPorts} from './src/modes/world/CommanderWiring';
import {createNewSession} from './src/core/Session';
import {ExplorationGuardSites} from './src/systems/world/ExplorationGuardSites';
import {installEngineWiring} from './src/modes/world/EngineWiring';
import {setSimNow} from './src/services/SimClock';
import {NAV, SquadNavigator} from './src/systems/swarm/SquadNavigator';
import {shieldsTorso,viaCoverEnd} from './src/entity/CoverEntity';
import {rangedGarrisonSpot} from './src/systems/swarm/engine/RangedManager';
import {canSegment, localStep, preferTerrain} from './src/systems/swarm/nav/LocalStep';
import {stateFromOrder} from './src/systems/swarm/squad/State';
import {newHoldCoverState,stepHoldCover} from './src/systems/swarm/squad/HoldCover';
import {l2ExecuteDirective} from './src/systems/swarm/tiers/L2';
import {CharacterCore} from './src/entity/base/CharacterCore';
import {AgentPool} from './src/systems/swarm/AgentPool';

const seed=+(process.argv[2]||4242), seconds=+(process.argv[3]||1800);
const assault=process.argv.includes('--assault'), stress=process.argv.includes('--stress');
const draws=process.argv.find(a=>a.startsWith('--pulls='))?.split('=')[1];
const solar=draws===undefined?null:new SunCycle();
solar?.reset(6,Number(draws),1);
assert.ok(Number.isInteger(seed) && Number.isInteger(seconds) && seconds>0);
let rng=65020;
Math.random=()=>((rng=Math.imul(rng,1664525)+1013904223)>>>0)/4294967296;
let now=0;
Object.defineProperty(performance,'now',{value:()=>now*1000});
const ship={x:300,y:1,z:300}, player={x:304,y:0,z:302};
const raster=new RasterMap(seed);
const summit=process.argv.includes('--summit') && landformForChunk(seed,4,4,15);
if(summit){
  assert.equal(summit.kind,'massif');
  ship.x=summit.centerX*4+2; ship.z=summit.centerZ*4+2;
  ship.y=summit.sample(summit.centerX,summit.centerZ).height+2;
  Object.assign(player,{x:ship.x+4,z:ship.z+2,y:ship.y-2});
}
while(raster.updateChunks(ship.x,ship.z,6).length){}
const surfaceAt=(x,z)=>raster.surfaceHeightAt(x,z);
const swarm=new SwarmSystem();
const scene={}, camera={}, entities={}, enemies=[];
const deps={scene,camera,entities,enemies,mobDefs:roster,swarm,raster,ship:{position:ship},player:{position:player},
  difficulty:stress?{...DEFAULT_DIFFICULTY,dailyTotal:200}:DEFAULT_DIFFICULTY,enemyDefs:new Map(),drones:[]};
const spawner=new WorldSpawner(deps);
swarm.ledger.beginDay(deps.difficulty);
wireCommanderPorts({data:swarm.data,spawner,raster,mobDefs:roster,entities,scene,chunks:null,
  surfaceAt,playerPos:()=>ship,canSpawn:()=>swarm.ledger.canSpawn()});
// 可选场景向正常的掩体表输入 12 道开孔墙和工兵本局的建造快照，不创建渲染器。
const useCovers=process.argv.includes('--covers'), walls=[];
swarm.data.buildCover=(x,z,v,face)=>{
  if(!useCovers || walls.some(c=>Math.hypot(x-c.x,z-c.z)<2))return;
  const ref=face??ship;
  walls.push({x,y:surfaceAt(x,z),z,variant:v??'cover',hp:400,hidden:false,heading:Math.atan2(ref.x-x,ref.z-z)});
};
if(useCovers){
  for(let j=0;j<12;j++){
    const a=j*Math.PI/6;
    swarm.data.buildCover(300+40*Math.cos(a),300+40*Math.sin(a),'cover',ship);
  }
  const ht=swarm.data.holeTable, begin=ht.rebuildBegin.bind(ht);
  ht.rebuildBegin=(mask,sem,x,z)=>begin(mask,sem,x,z,walls);
}
const guardSites=new ExplorationGuardSites(createNewSession(seed),raster);
const wire=installEngineWiring({swarm,spawner,raster,scene,entities,chunks:null,enemies:()=>enemies,
  mobDefs:()=>roster,player:()=>player,ship:()=>ship,surfaceAt,explorationSites:at=>guardSites.scan(at,ship)});
let slices=0;
if(process.argv.includes('--sliced')){
  swarm.data.preparePlan(ship.x+160,ship.z,220,ship.x,ship.z);
  // 仿真时钟在开局冻结，零预算确保每次只执行一片。
  while(!swarm.data.stepPlan(0))assert.ok(++slices<3000);
  assert.ok(slices>10);
  assert.ok(swarm.data.commitPlan(0));
  assert.ok(swarm.data.semantics.isReady);
}else swarm.data.planDefense(ship.x+160,ship.z,220,0,ship.x,ship.z);
const p=swarm.pool, table=swarm.data.passTable, cores=globalThis.__wire.cores;
let pits=0, bombs=0, firstMelee=-1, assaultAt=-1, maxOutside=0;
const harassment={teams:new Set(),guards:new Set(),advance:new Set(),patrols:new Set(),commands:0,closest:Infinity,firstAttack:-1,shipHits:0,ranged:0};
const hooks={playerX:player.x,playerZ:player.z,shipX:ship.x,shipZ:ship.z,camForwardX:1,camForwardZ:0,
  dayT01:assault?1:-1,entityCount:0,inView:()=>false,activeUnits:()=>[],
  onAgentKilled:(_mi,x,y,z)=>{if(raster.tileDefAt(x,z).genRole==='pit')pits++},
  melee:(tk)=>{if(firstMelee<0)firstMelee=now;if(assaultAt<0&&tk===1){harassment.shipHits++;if(harassment.firstAttack<0)harassment.firstAttack=now;}},onAgentRanged:(tk)=>{if(assaultAt<0&&tk===1){harassment.ranged++;if(harassment.firstAttack<0)harassment.firstAttack=now;}},onAgentDetonated:()=>{bombs++}};
const radius=(x,z)=>Math.hypot(x-ship.x,z-ship.z);
const times=[], decisionTimes=[], longSearch=[];
const reached10=new Set();
const climbs=new Map();
const traceId=+(process.argv.find(x=>x.startsWith('--trace='))?.split('=')[1]??0);
const marks={ground:new Set(),peakOrders:new Set(),onPeak:new Set(),onPlateau:new Set(),behindWall:new Set()};
let peakTime=0, peakAt=0, peakUnits=0;
const dt=.05;
for(let i=1; i<=seconds/dt; i++){
  now=i*dt;
  if(solar && !assault){solar.update(dt);hooks.dayT01=solar.expeditionProgress;}
  setSimNow(now);
  const calls=swarm.feasDbg.calls, a=process.hrtime.bigint();
  swarm.update(dt,hooks);
  const b=process.hrtime.bigint();
  wire.tick(dt);
  const end=process.hrtime.bigint(), ms=Number(end-a)/1e6;
  peakUnits=Math.max(peakUnits,p.count);
  times.push(ms);
  decisionTimes.push(Number(end-b)/1e6);
  longSearch.push(swarm.feasDbg.calls-calls);
  if(ms>peakTime){peakTime=ms;peakAt=now}
  if(swarm.data.battlePosture==='assault' && assaultAt<0)assaultAt=now;
  if(traceId && i%20===0 && now>=seconds-30){
    const sq=swarm.squads.get(traceId), st=cores.stateOf(traceId);
    if(sq&&st){
      const pts=[...sq.members].map(([uid,m])=>[uid,+m.x.toFixed(2),+m.z.toFixed(2),+(m.y??0).toFixed(2)]);
      const post=wire.bridge.garrisonOf(traceId);
      console.log('TRACE',JSON.stringify([now,sq.leaderUid,pts,post?.x,post?.z,st.order.target,st.coverSlots,!!st.escape,st.watch?.at,st.corridor?.[st.followIdx??0],st.corridor?.length]));
    }
  }
  if(i%20===0){
    if(assaultAt<0){
      const active=[...swarm.squads.all()].filter(sq=>wire.bridge.writer.store.get(sq.id)?.order.mission==='harass');
      assert.ok(active.length<=Math.max(raidGroupLimit(swarm.data.lastT01),raidGroupLimit(Math.max(0,swarm.data.lastT01-1/CYCLE_SECONDS))),JSON.stringify({now,active:active.length,limit:raidGroupLimit(swarm.data.lastT01)}));
      for(const sq of swarm.squads.all()){
        const m=wire.bridge.writer.store.get(sq.id)?.order.mission;
        if(m==='explore-guard')harassment.guards.add(sq.id);
        if(m==='explore-patrol')harassment.patrols.add(sq.id);
        if(m==='explore-advance')harassment.advance.add(sq.id);
      }
      for(const sq of active){
        harassment.teams.add(sq.id);harassment.commands++;
        const m=sq.members.get(sq.leaderUid);
        if(m)harassment.closest=Math.min(harassment.closest,radius(m.x,m.z));
      }
    }
    let outside=0;
    for(let j=0;j<p.count;j++){
      assert.ok(Number.isFinite(p.x[j]+p.y[j]+p.z[j]));
      const sq=swarm.squads.squadOf(p.swarmUid[j]);
      if(sq?.leaderUid===p.swarmUid[j] && !p.isAir[j] && !sq.builders){
        const q={x:p.x[j],z:p.z[j]}, c=cores.get(sq.id)?.hold?.cover;
        if(c && swarm.data.shelters(c,player,q))marks.behindWall.add(sq.id);
        if(roster[sq.mobKind]?.tactics?.engine?.mode==='garrison'){
          marks.ground.add(sq.id);
          const at=wire.bridge.garrisonOf(sq.id), kind=swarm.data.semantics.kindAt(q.x,q.z);
          if(at && swarm.data.semantics.kindAt(at.x,at.z)===KIND.Peak)marks.peakOrders.add(sq.id);
          if(at && cores.stateOf(sq.id)?.execState==='hold' && Math.hypot(q.x-at.x,q.z-at.z)<=8){
            if(kind===KIND.Peak)marks.onPeak.add(sq.id);
            if(kind===KIND.Plateau)marks.onPlateau.add(sq.id);
          }
        }
      }
      if(!p.isAir[j] && !table.canStand(p.x[j],p.z[j]))outside++;
    if(summit && !p.isAir[j] && sq && !sq.builders){
      const uid=p.swarmUid[j], x=p.x[j], z=p.z[j], y=table.heightAt(x,z);
      let r=climbs.get(uid);
      if(!r)climbs.set(uid,r={uid,at:now,start:y,x,z,y,loss:0,length:0});
      if(!r.finish){
        r.loss+=Math.max(0,r.y-y-1);
        r.length+=Math.hypot(x-r.x,z-r.z);
        r.x=x; r.z=z; r.y=y;
        if(radius(x,z)<=10&&y>=ship.y-3)r.finish=now;
      }
    }
    if(assaultAt>0 && radius(p.x[j],p.z[j])<=10 && (!summit||p.isAir[j]||p.y[j]>=ship.y-3))reached10.add(p.swarmUid[j]);
    }
    maxOutside=Math.max(maxOutside,outside);
  }
}
function stats(arr){
  arr.sort((a,b)=>a-b);
  const round=v=>+v.toFixed(3);
  return {mean:round(arr.reduce((a,b)=>a+b,0)/arr.length),p95:round(arr[Math.floor(arr.length*.95)]),
          p99:round(arr[Math.floor(arr.length*.99)]),max:round(arr.at(-1))};
}
let near=0, far140=0, assaultFar=0;
const distant=[], posts=[], failures=[], unreached=[];
const lanes=new Set(), actualLanes=new Set();
const lane=(x,z)=>Math.round(Math.atan2(z-ship.z,x-ship.x)*4/Math.PI)&7;
const shooters={count:0,hold:0,inRange:0,peak:0,high:0,air:0,atPost:0,inside10:0,protected:0};

// 分开统计总攻中已进舰旁、转驻守后主动离开掩体的单位。排除工兵和护卫。
const ground={total:0,in10:0,ever10:0,hold:0,maxD:0}, air={...ground};
for(let i=0;i<p.count;i++){
  const sq=swarm.squads.squadOf(p.swarmUid[i]), r=radius(p.x[i],p.z[i]);
  const st=cores.stateOf(sq.id);
  near+=+(r<=65); far140+=+(r>140);
  if(r>65 && st?.execState==='assault')assaultFar++;
  const def=roster[sq.mobKind], ranged=!sq.builders && def?.tactics?.engine?.mode==='garrison';
  if(assaultAt>0 && ranged){
    const post=wire.bridge.garrisonOf(sq.id);
    const d=post?Math.hypot(post.x-p.x[i],post.z-p.z[i]):Infinity;
    const inRange=r<=spawner.mobAgentStats(def).range;
    const kind=swarm.data.semantics.kindAt(p.x[i],p.z[i]);
    shooters.count++; shooters.hold+=+(st?.execState==='hold'); shooters.inRange+=+inRange;
    shooters.peak+=+(!p.isAir[i]&&kind===KIND.Peak);
    shooters.high+=+(!p.isAir[i]&&kind===KIND.Plateau);
    shooters.air+=p.isAir[i];shooters.atPost+=+(d<=8);shooters.inside10+=+(r<=10);
    const c=cores.get(sq.id)?.hold?.cover;
    if(c&&swarm.data.shelters(c,player,{x:p.x[i],z:p.z[i]}))shooters.protected++;
    if(sq.leaderUid===p.swarmUid[i]&&post)posts.push([sq.id,post.why,Math.round(post.x),Math.round(post.z)]);
    if(!inRange||d>8||r<=10||st?.execState!=='hold')failures.push([sq.id,st?.execState,Math.round(r),Math.round(d),post?.why,p.swarmUid[i]===sq.leaderUid]);
  }
  if(assaultAt>0 && !ranged && !sq.builders && (st?.execState==='assault'||st?.execState==='hold')){
    if(!p.isAir[i] && sq.leaderUid===p.swarmUid[i]){
      const goal=cores.get(sq.id).current().target;
      lanes.add(lane(goal.x,goal.z));
      actualLanes.add(lane(p.x[i],p.z[i]));
    }
    const group=p.isAir[i]?air:ground;
    group.total++;
    if(r<=10) group.in10++;
    if(st.execState==='hold')group.hold++;
    if(reached10.has(p.swarmUid[i]))group.ever10++;
    else unreached.push([sq.id,p.swarmUid[i],sq.leaderUid,Math.round(p.x[i]),Math.round(p.z[i]),st.execState,st.order.target]);
    group.maxD=Math.max(group.maxD,Math.ceil(r));
  }
  if(assaultAt>0 && p.isAir[i] && sq.leaderUid===p.swarmUid[i]){
    // 远程桶中的飞行单位不受地面表外、坑或单向坡影响。
    assert.deepEqual(swarm.data.movementGoal(sq.id,-100,-100),{x:-100,z:-100});
  }
  if(r>65 && sq.leaderUid===p.swarmUid[i]){
    distant.push([sq.id,wire.bridge.squads.get(sq.id)?.role,st?.execState,Math.round(r),
      Math.round(p.x[i]),Math.round(p.z[i]),st?.followIdx,st?.corridor?.length]);
  }
}
console.log(JSON.stringify({seed,seconds,slices,assaultAt,harassment:{...harassment,teams:[...harassment.teams],guards:[...harassment.guards],advance:[...harassment.advance],patrols:[...harassment.patrols]},ground,lanes:lanes.size,actualLanes:actualLanes.size,air,shooters,walls:walls.length,observed:Object.fromEntries(Object.entries(marks).map(([k,v])=>[k,v.size])),failures,posts,firstMelee,peakUnits,count:p.count,recalls:swarm.ledger.recalled,near,far140,assaultFar,distant,unreached,
  pits,bombs,maxOutside,ms:stats(times),decisionMs:stats(decisionTimes),peakAt,longPerTick:stats(longSearch),
  astar:swarm.feasDbg,nav:swarm.navDbg,orders:wire.bridge.writer.dbg.issued}));
assert.equal(maxOutside,0);
if(seed===4242&&seconds>=600&&!assault&&!stress&&draws===undefined&&!summit){
  assert.ok(harassment.teams.size>=2&&harassment.firstAttack>0&&(assaultAt<0||harassment.firstAttack<assaultAt));
  assert.ok(harassment.advance.size>0&&harassment.patrols.size>0);
}
if(summit){
  const entrants=[...climbs.values()], finished=entrants.filter(c=>c.finish);
  if(assault && seconds>=1000){
    assert.ok(ground.total>0);
    assert.equal(ground.ever10,ground.total);
    assert.ok(finished.length>0 && finished.every(c=>c.length>800 && c.start<=.5));
  }
  if(solar && !assault && seconds>=FINAL_WAVE*assaultIntervalSeconds(Number(draws))){
    const final=FINAL_WAVE*assaultIntervalSeconds(Number(draws));
    assert.ok(assaultAt>=final && assaultAt<final+1);
  }
  console.log(JSON.stringify({pattern:summit.ascent,finished:finished.length,total:entrants.length,
    first:Math.min(...finished.map(c=>c.finish)),last:Math.max(...finished.map(c=>c.finish)),
    shortest:Math.min(...finished.map(c=>c.length)),maxStart:Math.max(...entrants.map(c=>c.start)),
    loss:Math.max(...entrants.map(c=>c.loss)),sample:entrants.filter(c=>!c.finish).slice(0,2)}));
}
assert.equal(pits,0);
assert.equal(swarm.ledger.recalled,0);
assert.ok(stats(longSearch).max<=NAV.LEADER_BUDGET+NAV.MEMBER_BUDGET);
if(seconds>=60) assert.ok(p.count>0);
if(seconds===180 && [4242,4244,4245].includes(seed) && stress && assault && useCovers){
  assert.ok(peakUnits===200 && shooters.count>0 && ground.total>0);
  assert.equal(ground.ever10,ground.total);
  assert.equal(shooters.atPost,shooters.count);
  assert.equal(shooters.inRange,shooters.count);
  assert.equal(shooters.hold,shooters.count);
  assert.equal(failures.length,0);
}
if(seconds===CYCLE_SECONDS && [4242,4244,4245].includes(seed) && !assault && !stress){
  assert.ok(firstMelee>0 && assaultAt>0);
  assert.ok(near>p.count/2);
  assert.ok(swarm.feasDbg.calls<5000);
  assert.equal(swarm.feasDbg.outside,0);
  assert.equal(assaultFar,0);
  assert.ok(shooters.count>0 && shooters.inside10===0);
  assert.equal(shooters.hold,shooters.count);
  assert.equal(shooters.inRange,shooters.count);
  assert.equal(shooters.atPost,shooters.count);
  assert.ok(marks.onPeak.size>0);
  assert.ok(swarm.navDbg.terrainRoutes>0);
  if(useCovers){
    assert.ok(marks.behindWall.size>0);
    assert.ok(shooters.protected>0);
  }
  assert.ok(ground.total>0 && ground.maxD<=40 && air.maxD<=40);
  assert.ok(lanes.size>=2 && actualLanes.size>=2);
  for(const group of [ground,air]){
    assert.equal(group.ever10,group.total);
    assert.equal(group.hold,group.total);
  }
}


// 不使用连通片缓存，按四向有向边独立泛洪，比对候选、完整路线和每段格边。
if(seed===4245){
  // 这条硬边是旧地图固定坐标夹具。主模拟与后续独立洪泛仍走新世界。
  const previous=RasterMap.current, legacy=new RasterMap(seed,1), edge=new PassTable();
  while(legacy.updateChunks(448,394,2).length){}
  edge.build(legacy,448,394,24);
  RasterMap.current=previous;
  // 两侧格心差 0.35m，硬边中点实际差 0.65m。不能把它当成双向小台阶。
  assert.equal(edge.canStep(450,394,-1,0),false);
  assert.equal(edge.canStep(446,394,1,0),true);
}
// 即使从同一侧赶来，也应分配不同的接敌方向；复检保持已有位置。
const sides={assaultSpot:new Map(),assaultNoSpot:new Map(),live:{},reachAny:(id,pts)=>pts.map(()=>true)};
const frontOfShip=(id,t)=>wire.bridge.shipSidePoint.call(sides,id,ship.x,ship.z,t,{x:ship.x+100,z:ship.z},false);
const fronts=Array.from({length:8},(_,i)=>frontOfShip(i,10));
assert.equal(new Set(fronts.map(c=>lane(c.x,c.z))).size,8);
assert.deepEqual(frontOfShip(2,13),fronts[2]);
const nav=new SquadNavigator();
nav.setPathTable(table);
const steps=[[1,0],[-1,0],[0,1],[0,-1]];
const cellKey=(x,z)=>Math.floor(x/4)*100000+Math.floor(z/4);
function flood(x,z){
  const seen=new Set(), queue=[[x,z]];
  if(!table.canStand(x,z))return seen;
  seen.add(cellKey(x,z));
  for(let i=0;i<queue.length;i++){
    const [ax,az]=queue[i];
    for(const [dx,dz] of steps){
      const bx=ax+4*dx,bz=az+4*dz,key=cellKey(bx,bz);
      if(seen.has(key)||!table.canStep(ax,az,dx,dz))continue;
      seen.add(key);
      queue.push([bx,bz]);
    }
  }
  return seen;
}
function checkRoute(x,z,path,gx,gz){
  assert.ok(path.length);
  for(const q of path){
    assert.ok(canSegment(table,x,z,q.x,q.z).ok,JSON.stringify({x,z,q}));
    assert.ok(Math.hypot(q.x-x,q.z-z)<=10.0001,JSON.stringify({x,z,q}));
    x=q.x; z=q.z;
  }
  assert.ok(Math.hypot(gx-x,gz-z)<1e-6);
}
rng=1225;
const semantic=Object.create(table);
semantic.scoreAt=(x,z)=>swarm.data.scoreTypeAt('ranged',x,z);
let answers=0,paths=0,short=0;
const coord=()=>ship.x+Math.random()*432-216;
for(let i=0;i<12;i++){
  const x=coord(),z=coord();
  const seen=flood(x,z);
  const goals=Array.from({length:100},()=>({x:coord(),z:coord()}));
  const reach=[];
  nav.feas.reachBatch(x,z,goals,reach);
  for(let j=0;j<goals.length;j++){
    const {x:gx,z:gz}=goals[j];
    const expected=seen.has(cellKey(gx,gz));
    assert.equal(reach[j],expected);
    answers++;
    if(j<8){
      const path=[];
      assert.equal(nav.feas.find(x,z,gx,gz,path)==='ok',expected,JSON.stringify({x,z,gx,gz}));
      if(expected){
        checkRoute(x,z,path,gx,gz);
        if(preferTerrain(semantic,x,z,path))checkRoute(x,z,path,gx,gz);
        paths++;
      }
    }
  }
  for(let j=0;j<8;j++){
    const gx=x+Math.random()*40-20,gz=z+Math.random()*40-20,route=[];
    if(localStep(table,x,z,gx,gz,false,route)){
      checkRoute(x,z,route,gx,gz);
      short++;
    }
  }
}
assert.ok(paths && short);
console.log({answers,paths,short});

// 合成夹角、负坐标、致命坑、单向落差、不可解、队长交接、路径冷却、短绕行和限额。
const grid={
  ready:true,canStand:(x,z)=>Math.abs(x)<64 && Math.abs(z)<64 && !(x>=0&&x<4&&z>=0&&z<4),
  canStep(x,z,dx,dz){
    return this.canStand(x,z) && this.canStand(x+4*dx,z+4*dz) && !(x<8 && x+4*dx>=8)
      && (!dx || !dz || (this.canStep(x,z,dx,0)&&this.canStep(x,z,0,dz)
         &&this.canStep(x+dx*4,z,0,dz)&&this.canStep(x,z+dz*4,dx,0)));
  },
  reachable(x,z,gx,gz){return this.canStand(x,z)&&this.canStand(gx,gz)&&!(x<8&&gx>=8)},
  climbAt:()=>false,climbRunAt:()=>null,waterAt:()=>false,heightAt:()=>0,dropAt:()=>0,
};
assert.equal(canSegment(grid,-2,2,6,2,true).ok,false);
assert.equal(canSegment(grid,-2,2,2,-2).ok,false);
assert.equal(canSegment(grid,7,1,7.9,2).ok,true);
assert.equal(canSegment(grid,7,1,9,2).ok,false);
assert.equal(canSegment(grid,9,2,7,1).ok,true);
const around=[];
assert.ok(localStep(grid,-10,2,6,2,false,around));
assert.ok(around.length>=2);
let sx=-10, sz=2;
for(const q of around){assert.ok(canSegment(grid,sx,sz,q.x,q.z).ok);sx=q.x;sz=q.z}
assert.deepEqual([sx,sz],[6,2]);
// 两条走得通的路，短路线的拉直和长路线的修整都要保留有利地形。
const open={...grid,canStand:()=>true,canStep:()=>true,scoreAt:(x,z)=>z>=4&&z<8?8:0};
const shortPref=[];
assert.ok(localStep(open,2,2,34,2,false,shortPref));
assert.ok(shortPref.some(p=>p.z>=4));
const longPref=Array.from({length:8},(_,i)=>({x:2+(i+1)*8,z:2}));
assert.ok(preferTerrain(open,2,2,longPref));
assert.ok(longPref.some(p=>p.z===6));
assert.deepEqual(longPref.at(-1),{x:66,z:2});
const bandNav=new SquadNavigator();
bandNav.setPathTable({...open,regionAt:x=>+(x>=8),reachable:(x,z,tx,tz)=>x<8||tx>=8});
assert.equal(bandNav.validLanding(7,2,9,2),false);
assert.equal(bandNav.validLanding(7,2,9,2,{x:3,z:2}),false);
assert.equal(bandNav.validLanding(7,2,9,2,{x:13,z:2}),true);
// 同区也可能要走很远才能绕回。推挤不能替主动路线跨过单向边。
bandNav.setPathTable({...grid,regionAt:()=>1,reachable:()=>true});
assert.equal(bandNav.validLanding(9,2,7,2,undefined,true),false);
assert.equal(bandNav.validLanding(9,2,7,2,{x:7,z:2}),true);
const testNav=new SquadNavigator();
testNav.setPathTable(grid);
const order={kind:'patrol',state:'assault',source:'engine',target:{x:-2,z:-10},seq:1,ttl:0};
const st=stateFromOrder(1,order,null,0,0);
st.execState='assault';
const leader={x:-22,z:-10};
const squad={id:1,leaderUid:1,members:new Map([[1,leader],[2,{x:-30,z:-10}]])};
testNav.ensurePath(null,squad,st,0);
assert.ok(st.corridor?.length);
const other=stateFromOrder(1,{...order,state:'patrol'},st,1,0);
assert.equal(other.corridor,undefined);
const move=testNav.movement(1,false,leader.x,leader.z,squad,st,1);
assert.ok(move && move.dx>0);
let entityMove;
testNav.steerEntities([{carrier:'entity',activation:'active',squadId:1,swarmUid:1,isAir:false,
  position:leader,moveSpeed:2,applySteer:v=>entityMove=v}],{get:()=>squad},()=>st,1);
assert.deepEqual([entityMove.dirX,entityMove.dirZ],[move.dx,move.dz]);
const cursor=st.followIdx;
assert.ok(testNav.memberStep(2,-30,-10,leader.x,leader.z,1,st));
const sideStep=testNav.memberStep(2,-30,-10,leader.x,leader.z,1.1+NAV.STUCK_S,st);
assert.ok(sideStep && testNav.dbg.memberDetours===1);
assert.ok(canSegment(grid,-30,-10,sideStep.goal.x,sideStep.goal.z).ok);
assert.equal(st.followIdx,cursor);
assert.equal(testNav.memberStep(3,-2,2,2,2,1,st),null);
testNav.ensurePath(null,squad,st,NAV.STUCK_S+.1);
assert.ok(st.escape && testNav.dbg.detours===1);
assert.deepEqual(st.order.target,order.target);
Object.assign(leader,st.corridor.at(-1));
testNav.ensurePath(null,squad,st,6);
assert.ok(!st.escape && st.corridor?.length);
assert.equal(st.corridor.at(-1).x,order.target.x);
squad.leaderUid=2;
testNav.ensurePath(null,squad,st,7);
assert.equal(st.routeLeader,2);
assert.equal(st.pathFromX,-30);
const blocked=stateFromOrder(1,{...order,target:{x:10,z:2}},null,0,0);
testNav.ensurePath(null,squad,blocked,8);
assert.equal(blocked.corridor,undefined);
const solves=testNav.dbg.solves;
testNav.ensurePath(null,squad,blocked,9);
assert.equal(testNav.dbg.solves,solves);
testNav.ensurePath(null,squad,blocked,12);
assert.equal(testNav.dbg.solves,solves+1);
// 工兵进入施工范围后仍能接近件位，但施工停留不触发横移。
const job=stateFromOrder(1,{...order,mission:'build',target:{x:-23,z:-10}},null,0,0);
const priorDetours=testNav.dbg.detours;
testNav.ensurePath(null,squad,job,12.1);
testNav.ensurePath(null,squad,job,12.1+NAV.STUCK_S+.1);
assert.ok(job.corridor && !job.escape);
assert.equal(testNav.dbg.detours,priorDetours);
// 驻守时队长被队友推离一米，仍要向站位移动，不触发四米横移。
const guardPost=stateFromOrder(1,{...order,kind:'defend',state:'hold',mission:'garrison',target:{x:-29,z:-10}},null,0,0);
guardPost.execState='hold';  // SquadCore.drive 在接令后写入执行标签
testNav.ensurePath(null,squad,guardPost,17.5);
testNav.ensurePath(null,squad,guardPost,17.5+NAV.STUCK_S+.1);
assert.ok(!guardPost.escape && guardPost.corridor?.length);
assert.equal(testNav.dbg.detours,priorDetours);
const burst=Array.from({length:12},(_,i)=>stateFromOrder(i+1,order,null,0,0));
for(const s of burst)testNav.ensurePath(null,{...squad,id:s.squadId},s,23);
assert.equal(burst.filter(s=>s.corridor).length,NAV.LEADER_BUDGET);
for(const now of [23.1,23.2,23.3])for(const s of burst)testNav.ensurePath(null,{...squad,id:s.squadId},s,now);
assert.ok(burst.every(s=>s.corridor));
// 左右都能横移。左侧紧贴下一面墙时，应选择还有前进空间的右侧。
{
  const sideNav=new SquadNavigator();
  const grid={...open,ready:true,canStand:()=>true,reachable:()=>true,
    heightAt:()=>0,climbAt:()=>false,canStep:(x,z,dx,dz)=>!(x<0&&dz>0)};
  sideNav.setPathTable(grid);
  assert.ok(sideNav.escape(2,2,{x:2,z:6},{x:2,z:26},1).x>2);
}
const pool=new AgentPool();
pool.count=2; pool.swarmUid[0]=9090; pool.swarmUid[1]=9091;
const own=pool.core[1];
pool.removeAt(0);
assert.equal(pool.core[0],own);
assert.notEqual(pool.core[1],own);
// 射击指令和低频思考都不能停掉已有位移，取消导航后才停。
pool.speed[0]=2; pool.directiveSpeedMul[0]=0;
assert.equal(l2ExecuteDirective(pool,0,move,1),2);
assert.equal(l2ExecuteDirective(pool,0,null,2),0);
// 5 秒爬坡兜底。真正落顶后沿新任务往回走，不能再用 1.5 秒快速重试反复吸回原坡。
const actor=new CharacterCore();
const rise=x=>x>=2?1:0;
const probe={heightAt:rise,topAt:rise,layerAt:rise,wetAt:()=>false,slopeGradAt:()=>null,
  isWeldEdge:()=>true,climbPoint:()=>({x:0,z:0,ux:1,uz:0,lx:3.5,lz:0,width:1})};
const stepIn={x:0,y:0,z:0,dt:.25,dirX:-1,dirZ:0,speed:1,hx:.3,hz:.3,
  uid:999999,blockCliffClimb:true,climbAnyTerrain:false,suspended:false};
for(let i=0;i<20;i++)assert.ok(!actor.step(stepIn,probe,i*.25).climbing);
assert.ok(actor.step(stepIn,probe,5).climbing);
assert.ok(actor.step({...stepIn,x:3.5,y:1},probe,5.25).landed);
for(let i=0;i<=8;i++)assert.ok(!actor.step(stepIn,probe,5.5+i*.25).climbing);

// 壕和墙可以在同一格。撤销墙不影响壕，驻守失去墙后必须脱离。
const fort=swarm.data.fortify;
fort.recordBuilt(-90,-90,'cover');
fort.recordBuilt(-90,-90,'trench');
assert.equal(fort.countNear(-90,-90,1),1);
fort.forgetCover(-90,-90);
assert.equal(fort.countNear(-90,-90,1),0);
assert.ok([...fort.builtList()].some(c=>c.x===-90 && c.kind==='trench'));
// 有两座山时排除走不到的一座。友军占领后改去别的点，不能向舰心聚集。
const ctx={posture:'assault',ship:{x:0,z:0},player:{x:0,z:0},
  facts:{kindAt:(x,z)=>x===42&&Math.abs(z)===6?KIND.Peak:KIND.Flat,rawHeightAt:()=>0,isPassableAt:()=>true}};
const opts={range:50,standoff:45,occupied:()=>0,secured:[],reachable:(x,z)=>z>=0};
const choose=opt=>rangedGarrisonSpot(ctx,{x:80,z:-10},-1,opt);
assert.deepEqual(choose(opts),{x:42,z:6,why:'peak'});
const spread=choose({...opts,occupied:(x,z)=>Math.hypot(x-42,z-6)<6?90:0});
assert.ok(spread&&Math.hypot(spread.x-42,spread.z-6)>=6);
assert.equal(choose({...opts,reachable:()=>false}),null);
// 射击孔、换边、侧向备用墙、毁墙、投影偏出隐蔽区。只认玩家到实际落脚点的遮挡。
const wall={x:0,z:0,y:0,hp:400,heading:0,variant:'cover'}, side={...wall,x:1,z:2,heading:Math.PI/2};
const guard=newHoldCoverState(0), origin={x:0,z:3}, front={x:0,z:-12}, back={x:0,z:12}, flank={x:13,z:0};
const shelter=(c,t,q)=>shieldsTorso(c,{...t,y:1.6},{...q,y:1.5});
assert.ok(!shelter(wall,front,origin));
assert.ok(shelter({...wall,variant:'wall'},front,origin));
assert.ok(!shieldsTorso(wall,{...front,y:30},{...origin,y:1.5}));
const hide=(now,player,sites,project)=>stepHoldCover(guard,now,origin,front,sites,{anchor:origin,guard:true,player,shelter,project});
const rear=hide(0,front,[wall]);
assert.ok(rear.z>0 && shelter(wall,front,rear));
assert.equal(guard.slots.length,2);
assert.ok(guard.slots.every(q=>shelter(wall,front,q)));
const swapped=hide(.2,back,[wall]);
assert.ok(swapped.z<0 && shelter(wall,back,swapped));
// 沿实际转向逐步换边，途中不能穿过墙。堵一端走另一端，双端堵塞不硬穿。
const edge=viaCoverEnd(wall,rear,swapped,(a,b)=>a.x<0||b.x<0);
assert.ok(edge && edge.x<0);
assert.equal(viaCoverEnd(wall,rear,swapped,()=>false),null);
const mobile={...rear}, aroundWall={id:77,leaderUid:12,members:new Map([[12,mobile]])};
const guardNav=new SquadNavigator();
guardNav.setPathTable(open);
const orderToWall=stateFromOrder(77,{...order,target:swapped,state:'hold'},null,0,0);
Object.assign(orderToWall,{routeLeader:12,coverSlots:guard.slots,coverWall:wall,corridor:[swapped]});
for(let i=0;i<100;i++){
  const a=guardNav.movement(12,false,mobile.x,mobile.z,aroundWall,orderToWall,i*.05);
  if(!a) break;
  mobile.x+=a.dx*.14;mobile.z+=a.dz*.14;
  assert.ok(Math.abs(mobile.z)>.8 || Math.abs(mobile.x)>2.4);
}
assert.ok(Math.hypot(mobile.x-swapped.x,mobile.z-swapped.z)<=.13);
assert.ok(shelter(wall,back,mobile));
const second=hide(.4,flank,[wall,side]);
assert.ok(guard.cover===side&&shelter(side,flank,second));
assert.deepEqual(hide(.5,flank,[wall,{...side,hp:0}]),origin);
assert.equal(guard.cover,null);
assert.deepEqual(hide(2,front,[wall],()=>origin),origin);
assert.equal(guard.phase,'seek');
const hold=newHoldCoverState(0);
stepHoldCover(hold,0,{x:10,z:0},{x:0,z:0},[{x:6,z:0}]);
assert.equal(hold.phase,'hide');
stepHoldCover(hold,1,{x:10,z:0},{x:0,z:0},[]);
assert.equal(hold.phase,'retreat');
swarm.data.attachSpawnPorts({mob:()=>false,builder:()=>false});
assert.equal(swarm.data.spawnRole('melee',10,10),false);
assert.equal(swarm.data.spawnBuilderAt(10,10),false);
console.log('Movement checks passed');

wire.dispose();
swarm.dispose();
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch (error) {
  console.error(error.name, error.message, error.stack?.match(/:\d+:\d+\)?$/gm)?.slice(0,4));
  process.exitCode=1;
}
