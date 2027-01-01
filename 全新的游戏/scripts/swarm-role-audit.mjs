// 用法 node scripts/swarm-role-audit.mjs 4242 600 [--moving] [--inject] [--assault] [--alert] [--front] [--check] [--details]
// 独立无渲染审计。使用生产编队、施工、地形和掩体实体。无玩家伤害、弹道碰撞、实体升格。
// --inject 在开局人工补一只每种敌人，仅用来查没有正常生成的兵种进入指挥链后的表现。
import {build} from 'esbuild';
import {Buffer} from 'node:buffer';

const code=String.raw`
import assert from 'node:assert/strict';
import {Scene} from 'three';
import {KIND,L1_R} from './src/systems/swarm/TerrainSemantics';
import {secOfPoint} from './src/systems/swarm/Sectors';
import {SWARM} from './src/systems/swarm/SwarmConfig';
import {EngineerManager} from './src/systems/swarm/engine/EngineerManager';
import {wardPieces,trenchSeat} from './src/systems/swarm/data/EngineerTerrain';
import {coveredSlots} from './src/systems/swarm/squad/HoldCover';
import {EntityManager} from './src/entity/EntityManager';
import {CoverEntity,forEachCover,shieldsTorso} from './src/entity/CoverEntity';
import {ChunkManager} from './src/services/map/ChunkManager';
import {CoverLazy} from './src/modes/world/CoverLazy';
import {buildEnemyCover} from './src/modes/world/EnemyCoverBuild';
import {RasterMap} from './src/services/map/RasterMap';
import {ENEMY_ROSTER as roster} from './src/config/enemyRoster';
import {DEFAULT_DIFFICULTY} from './src/systems/difficulty/profile';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {wireCommanderPorts} from './src/modes/world/CommanderWiring';
import {installEngineWiring} from './src/modes/world/EngineWiring';
import {setSimNow} from './src/services/SimClock';

const seed=+(process.argv[2]||4242), seconds=+(process.argv[3]||600);
const moving=process.argv.includes('--moving'), inject=process.argv.includes('--inject');
assert.ok(Number.isInteger(seed)&&Number.isInteger(seconds)&&seconds>0);
let now=0, rng=65020;
Math.random=()=>((rng=Math.imul(rng,1664525)+1013904223)>>>0)/4294967296;
Object.defineProperty(performance,'now',{value:()=>now*1000});
// --front 单独复测玩家逼近东侧防线，默认种子和原始玩家位置不变。
const front=process.argv.includes('--front');
const ship={x:300,y:1,z:300}, player=front?{x:448,y:0,z:300}:{x:304,y:0,z:302};
const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z), sec=q=>secOfPoint(q.x,q.z,ship.x,ship.z);
const count=(xs,fn)=>xs.filter(fn).length;
const bump=(obj,key)=>obj[key]=(obj[key]||0)+1;
// 原图仅作观察，恢复随机数状态，并确保活动地图最后创建。
const snapshot=rng, baseline=new RasterMap(seed);
while(baseline.updateChunks(300,300,6).length){}
rng=snapshot;
const raster=new RasterMap(seed);
while(raster.updateChunks(300,300,6).length){}
const surfaceAt=(x,z)=>raster.surfaceHeightAt(x,z);
for(let x=100;x<=500;x+=5)for(let z=100;z<=500;z+=5){
  assert.equal(surfaceAt(x,z),baseline.surfaceHeightAt(x,z));
}
const scene=new Scene(), camera={}, entities=new EntityManager(null,raster), enemies=[];
CoverEntity.prototype.createRenderer=()=>null;
const swarm=new SwarmSystem(), data=swarm.data;
const spawner=new WorldSpawner({scene,camera,entities,enemies,mobDefs:roster,swarm,raster,
  ship:{position:ship},player:{position:player},difficulty:process.argv.includes('--engineer-large')?{...DEFAULT_DIFFICULTY,dailyTotal:150}:DEFAULT_DIFFICULTY,enemyDefs:new Map(),drones:[]});
swarm.ledger.beginDay(process.argv.includes('--engineer-large')?{...DEFAULT_DIFFICULTY,dailyTotal:150}:DEFAULT_DIFFICULTY);

// 保留 digRectBatch → applyDigGroups → RasterMap.digCells → onTerrainDig，跳过渲染分块更新。
const chunks=Object.assign(Object.create(ChunkManager.prototype),{
  raster,meshes:new Map(),voidKeys:new Set(),markNeighborsForDug(){}});
wireCommanderPorts({data,spawner,raster,mobDefs:roster,entities,scene,chunks,surfaceAt,
  playerPos:()=>ship,canSpawn:()=>swarm.ledger.canSpawn()});
const lazy=new CoverLazy((x,z,v,face)=>buildEnemyCover(entities,scene,x,raster.surfaceHeightAtFor(x,z,0),
  z,v,data.defensePlan,face??ship));
data.coverCountsBySector=()=>{
  const counts=Array(8).fill(0);
  forEachCover(c=>{if(c.owner==='enemy'&&c.hp>0)counts[sec(c.position)]++});
  lazy.forEachPending((x,z)=>counts[sec({x,z})]++);
  return counts;
};
const wire=installEngineWiring({swarm,spawner,raster,scene,entities,chunks,enemies:()=>enemies,
  mobDefs:()=>roster,player:()=>player,ship:()=>ship,surfaceAt});
data.preparePlan(ship.x+160,ship.z,220,ship.x,ship.z);
let slices=0;
while(!data.stepPlan(0))assert.ok(++slices<3000);
assert.ok(data.commitPlan(0));
const pool=swarm.pool, bridge=wire.bridge, eng=bridge.engineer, cores=globalThis.__wire.cores;
// 只在当前 Node 进程内包裹管理器，保留原来的求值顺序和返回值。
const records=[], digStarts=[], digs=[], digCosts=[], selection={}, attempts={}, used=new Set(), fuse=[];
const mob=roster.map(def=>({id:def.id,seen:0,teams:new Set(),orders:{},actions:0,
  workTicks:0,holdPeak:0,shielded:0,dug:0,final:0,close:0}));
let openingEngineerCount=0,openingEngineerMembers=0;
let job=null, wardAttempts=0, overCap=0, assaultAt=-1, maxBuilders=0, losses=0;
const dropped={wrongSector:0,sameAsPrevious:0,occupied:0,tactical:0,started:0,other:0};
const seenDrops=new Map();
let abandons=0;
// 每次释放预约时区分正常交件、卡住和复检弃件。
const free=eng.releaseFor;
eng.releaseFor=function(id){
  const spot=this.spots.get(id);
  if(spot&&this.fortDbg.abandon>abandons){
    abandons=this.fortDbg.abandon;
    const tactical=spot.tactic==='choke'||spot.tactic==='sentry';
    const tag=cell(spot.x,spot.z);
    if(this.built.has(tag))dropped.occupied++;
    else if(!tactical&&this.zoneOf.get(id)!==sec(spot))dropped.wrongSector++;
    else if(tactical)dropped.tactical++;
    else dropped.other++;
    if((this.work.get(id)??0)>0)dropped.started++;
    if(seenDrops.get(id)===tag)dropped.sameAsPrevious++;
    seenDrops.set(id,tag);
  }
  return free.call(this,id);
};
const assign=eng.assign, decisionCosts=[];
eng.assign=function(ctx){
  const t0=process.hrtime.bigint();
  const ret=assign.call(this,ctx);
  decisionCosts.push(Number(process.hrtime.bigint()-t0)/1e6);
  assert.equal(this.spots.size,this.reserved.size);
  assert.equal(this.zoneOf.size,new Set(this.zoneOf.values()).size);
  const clients=new Set(), counts=data.coverCountsBySector();
  for(const [id,q] of this.spots){
    assert.equal(this.zoneOf.get(id),sec(q));
    assert.equal(this.reserved.get(cell(q.x,q.z)),id);
    assert.ok(this.targets.has(id));
    if(q.post){assert.ok(!clients.has(q.post.id));clients.add(q.post.id)}
    if(q.kind==='cover')assert.ok(++counts[sec(q)]<=5);
  }
  for(const id of this.work.keys())assert.ok(this.spots.has(id));
  return ret;
};
const cell=(x,z)=>Math.floor(x)+','+Math.floor(z);
function watchMethod(name,after){
  const original=eng[name];
  eng[name]=function(...args){
    const result=original.apply(this,args);
    after(result,args);
    return result;
  };
}
for(const method of ['pickWard','pickTrench','pickTactic']){
  watchMethod(method,(r)=>{if(r)bump(selection,method)});
}
const perform=eng.buildAt;
eng.buildAt=function(port,id,s,spot,dt){
  const kind=spot.kind;
  const ward=kind==='cover'&&!!spot.post;
  const owner=ward?spot.post.id:null;
  const target=owner!=null?swarm.squads.get(owner):null;
  const mate=target?.members.get(target.leaderUid);
  const type=ward?'ward':spot.tactic??kind;
  job={id,type,time:now,zone:eng.zoneOf.get(id),x:spot.x,z:spot.z,worker:{x:s.x,z:s.z},
    owner,mate:mate?{x:mate.x,z:mate.z}:null,stage:data.stage};
  if(ward)wardAttempts++;
  const result=perform.call(this,port,id,s,spot,dt);
  if(result==='done'){
    bump(attempts,type);
    if(kind==='trench'){
      job.seat=trenchSeat(raster,job,player);
      job.depth=raster.levelDepthAt(job.x,job.z);
      job.exit=[[5,0],[-5,0],[0,5],[0,-5]].some(([x,z])=>
        !data.isWaterAt(job.x+x,job.z+z)&&data.canTraverse(job.x,job.z,job.x+x,job.z+z)&&
        data.canTraverse(job.x+x,job.z+z,job.x,job.z));
      digStarts.push(job);
    }
  }
  job=null;
  return result;
};
const dig=data.digTrenchBatch;
data.digTrenchBatch=points=>{
  for(const q of points)digs.push({...q,id:job.id,time:now});
  const begin=process.hrtime.bigint();
  dig(points);
  digCosts.push(Number(process.hrtime.bigint()-begin)/1e6);
};
data.buildCover=(x,z,v,face)=>{
  const actual={x,z}, position=sec(actual), before=data.coverCountsBySector()[position];
  const wall={...job,at:actual,position,error:dist(job,actual),ever:new Set(),held:new Set(),
    ground:data.semantics.kindAt(x,z),water:data.isWaterAt(x,z),under:before,live:false,post:false,
    canShield:false,canServe:false,client:false,shieldAtBirth:false,adjacent:false,heldTicks:0};
  if(before>=5)overCap++;
  records.push(wall);
  lazy.queueOrBuild(x,z,v,ship.x,ship.z,player.x,player.z,SWARM.COVER_LAZY_RADIUS,face);
  wall.queued=dist(ship,actual)>SWARM.COVER_LAZY_RADIUS&&dist(player,actual)>SWARM.COVER_LAZY_RADIUS;
  if(!wall.queued){
    const c={x,z,y:raster.surfaceHeightAtFor(x,z,0),heading:Math.atan2((face??ship).x-x,(face??ship).z-z),variant:v};
    if(job.mate)wall.shieldAtBirth=data.shelters(c,player,job.mate);
  }
};
function attack(t,d,x,z){
  for(let i=0;i<pool.count;i++)if(pool.x[i]===x&&pool.z[i]===z){
    mob[pool.mobIndex[i]].actions++;
    return;
  }
}
const hooks={playerX:player.x,playerZ:player.z,shipX:ship.x,shipZ:ship.z,camForwardX:1,camForwardZ:0,
  dayT01:process.argv.includes('--assault')?1:-1,entityCount:0,inView:()=>false,activeUnits:()=>[],mobTactics:i=>roster[i]?.tactics,
  onAgentKilled:()=>losses++,melee:attack,onAgentRanged:attack,
  onAgentDetonated:()=>mob.find(m=>m.id==='bomber').actions++};
if(inject){
  swarm.ledger.releaseCap=roster.length;
  for(const def of roster){
    const q=data.deploymentPoint(420,300,!!def.isAir)??{x:420,z:300};
    assert.ok(spawner.spawnSingle(def,q.x,surfaceAt(q.x,q.z),q.z,-1,true));
  }
}
// 同坐标对照，不把天然低地或仅有开挖标签的格子算成新增遮蔽。每 0.5 米采样一次。
const terrain={lowered:0,heldLowerBody:0,missingMask:0,staleCenters:0,outsideMask:0,held:0,becameHidden:0,heldHidden:0,becameExposed:0,holdRanged:0,rangedHidden:0};
function blocked(map,q,height=1.5){
  const n=Math.ceil(dist(player,q)/.5), start=map.surfaceHeightAt(player.x,player.z)+1.6;
  const end=map.surfaceHeightAt(q.x,q.z)+height;
  for(let j=1;j<n;j++){
    const t=j/n;
    if(map.surfaceHeightAt(player.x+(q.x-player.x)*t,player.z+(q.z-player.z)*t)>start+(end-start)*t)return true;
  }
  return false;
}
const ids=new Set(), streaks=new Map(), postures={}, fuses=new Map();
const siteLog=[], approaches=new Map(), wings={left:0,right:0,arrived:0};
const rosterSeen=new Map(), guardSeconds={}, garrisonSeconds={};
const metrics={blockedGuard:0,guardSamples:0,airOnStation:0,airInRange:0,airSupport:0};
let anyDug=0, maxPending=0;
// 在 320 秒向最近的工兵队注入单次遇袭事件，不修改血量或开火许可。
const alertTest=process.argv.includes('--alert'), alerts=[];
let alerted=null;
function leaderOf(id){
  const q=swarm.squads.get(id);
  return q?.members.get(q.leaderUid);
}
function observeAlert(){
  if(!alerted||![320,321,324,328,330,338,345].includes(now))return;
  const p=leaderOf(alerted);
  if(!p)return;
  const observe=id=>{
    const q=swarm.squads.get(id), a=leaderOf(id);
    if(!q||!a)return null;
    const o=cores.get(id)?.current();
    return [roster[q.mobKind].id,o?.mission??o?.state,Math.round(dist(a,p))];
  };
  const o=cores.get(alerted)?.current();
  const flyer=[...bridge.flyerSupport].find(([id,s])=>s.atkId===alerted)?.[0];
  alerts.push({now,alerted,order:o?.mission??o?.state,playerDistance:Math.round(dist(p,player)),
    targetDistance:o?Math.round(dist(o.target,player)):null,
    protector:observe(bridge.protectorOf.get(alerted)),melee:observe(bridge.supportOf.get(alerted)),
    air:observe(flyer)});
  if(process.argv.includes('--details')){
    const used=new Set([...bridge.protectorOf.values(),...bridge.supportOf.values()]);
    alerts.at(-1).shields=bridge.live.squads().filter(r=>r.doctrine?.mode==='screen').map(r=>{
      const q=bridge.movementCandidate(r.id,p.x,p.z);
      return {id:r.id,distance:Math.round(dist(r,p)),projectedGap:Math.round(dist(q,p)),
        free:!used.has(r.id),reachable:swarm.reachFrom(r.id,q.x,q.z)};
    });
  }
}
const dt=.05;
for(let i=1;i<=seconds/dt;i++){
  now=i*dt;
  setSimNow(now);
  if(moving && now>=300){
    const a=(now-300)/25;
    player.x=300+Math.cos(a)*42;player.z=300+Math.sin(a)*42;
    hooks.playerX=player.x;hooks.playerZ=player.z;
  }
  lazy.realize(player.x,player.z,player.x,player.z,SWARM.COVER_LAZY_RADIUS);
  forEachCover(c=>c.onUpdate(dt));
  if(alertTest&&now===320){
    const ids=[...eng.squads].filter(id=>leaderOf(id));
    alerted=ids.sort((a,b)=>dist(leaderOf(a),player)-dist(leaderOf(b),player))[0];
    if(alerted!=null)swarm.noteHit(alerted,now);
  }
  swarm.update(dt,hooks);
  wire.tick(dt);
  maxPending=Math.max(maxPending,lazy.pendingCount);
  if(assaultAt<0&&data.battlePosture==='assault')assaultAt=now;
  for(let j=0;j<pool.count;j++){
    const uid=pool.swarmUid[j];
    if(!ids.has(uid)){
      ids.add(uid);mob[pool.mobIndex[j]].seen++;
      const key=roster[pool.mobIndex[j]].id;
      if (!rosterSeen.has(key)) rosterSeen.set(key,+now.toFixed(2));
    }
  }
  if(i%20)continue;
  if(alertTest)observeAlert();
  bump(postures,data.battlePosture);
  const live=[];
  const identified=new Set();
  for(const c of data.holeTable.covers){
    const w=records.find(w=>w.at.x===c.x&&w.at.z===c.z&&!identified.has(w));
    identified.add(w);
    assert.ok(w);
    live.push([w,c]);
    w.live=true;
    if(!w.canServe){
      const slots=coveredSlots(c,player,{shelter:(a,b,q)=>data.shelters(a,b,q)});
      if(slots.length)w.canShield=true;
      if(slots.some(q=>data.passTable.canStand(q.x,q.z)&&!data.isWaterAt(q.x,q.z)
          &&data.canAdvanceFrom(q.x,q.z)))w.canServe=true;
    }
    if(w.mate&&now-w.time<=20){
      const sq=swarm.squads.get(w.owner);
      const pos=sq?.members.get(sq.leaderUid);
      if(pos&&dist(c,pos)<=6){
        w.adjacent=true;
        if(data.shelters(c,player,pos))w.client=true;
      }
    }
  }
  let builders=0;
  for(let j=0;j<pool.count;j++){
    const uid=pool.swarmUid[j],sq=swarm.squads.squadOf(uid), x=pool.x[j], z=pool.z[j], pos={x,z};
    const m=mob[pool.mobIndex[j]], leader=sq.leaderUid===uid;
    if(leader&&sq.builders){const spot=eng.spots.get(sq.id);if(spot&&dist(spot,pos)<=8)m.onSite=(m.onSite??0)+1;}
    const st=cores.stateOf(sq.id), o=cores.get(sq.id)?.current();
    if(pool.suicide[j]){
      const d=Math.min(dist(pos,ship),dist(pos,player));
      const outside=d>pool.meleeRange[j]+SWARM.MELEE_PAD;
      fuses.set(uid,st?.execState==='hold'&&d<=3&&outside?(fuses.get(uid)??0)+1:0);
    }
    if(now===seconds){
      m.final++;
      if(dist(pos,ship)<=10)m.close++;
      if(pool.suicide[j])fuse.push({id:sq.id,state:st?.execState,d:+Math.min(dist(pos,ship),dist(pos,player)).toFixed(2),
        secondsOutside:fuses.get(uid),range:+(pool.meleeRange[j]+SWARM.MELEE_PAD).toFixed(2),permit:bridge.hasFirePermit(uid),fire:pool.atomFire[j]});
    }
    if(leader){
      m.teams.add(sq.id);
      const label=o?.mission||o?.state||'idle';
      bump(m.orders,label);
      if(o?.mission==='flank' && data.battlePosture==='assault'){
        let a=approaches.get(sq.id);
        if(!a){
          a={from:pos,to:o.target,arrived:false};
          approaches.set(sq.id,a);
          const turn=(x-ship.x)*(o.target.z-ship.z)-(z-ship.z)*(o.target.x-ship.x);
          if(turn>0)wings.left++;else wings.right++;
        }
        if(!a.arrived&&dist(pos,a.to)<=6){wings.arrived++;a.arrived=true}
      }
      if(o?.kind==='protect'){
        bump(guardSeconds,m.id);
        const ward=[...bridge.protectorOf].find(([,v])=>v===sq.id)?.[0];
        const q=leaderOf(ward);
        if(q && dist(q,pos)<=12){
          metrics.guardSamples++;
          const v=(x-q.x)*(player.x-q.x)+(z-q.z)*(player.z-q.z);
          const cross=Math.abs((x-q.x)*(player.z-q.z)-(z-q.z)*(player.x-q.x));
          if(v>=0&&v<=dist(q,player)**2&&cross<=dist(q,player)*3)metrics.blockedGuard++;
        }
      }
      if(bridge.flyerSupport.has(sq.id)){
        metrics.airSupport++;
        if(dist(pos,o.target)<=8){
          metrics.airOnStation++;
          if(dist(pos,player)<=pool.meleeRange[j])metrics.airInRange++;
        }
      }
      if(o?.mission==='garrison'){
        const q=bridge.garrisonOf(sq.id);
        if(q) bump(garrisonSeconds,q.why);
        if(q && process.argv.includes('--details') && now%10===0){
          siteLog.push([now,sq.id,Math.round(x),Math.round(z),q.why,Math.round(q.x),Math.round(q.z),Math.round(dist(q,player)),sec(q)]);
        }
      }
      if(sq.builders){
        builders++;
        if(eng.work.has(sq.id))m.workTicks++;
      }
      if(!pool.isAir[j]&&st?.execState==='hold'&&data.semantics.kindAt(x,z)===KIND.Peak)m.holdPeak++;
    }
    if(sq.builders||pool.isAir[j])continue;
    if(data.holeMask.isDug(x,z)){m.dug++;anyDug++}
    if(baseline.surfaceHeightAt(x,z)-raster.surfaceHeightAt(x,z)>=.15){
      const before=blocked(baseline,pos), after=blocked(raster,pos), hold=st?.execState==='hold';
      terrain.lowered++;
      if(!data.holeMask.isDug(x,z)){
        terrain.missingMask++;
        // 区分格心缓存失效与坑缘连续高度、1 米格心采样的差异。
        const d=raster.levelDepthAt(Math.floor(x)+.5,Math.floor(z)+.5);
        if(Math.abs(data.holeMask.depthAt(x,z)-d)>1e-5)terrain.staleCenters++;
      }
      const anchor=data.holeMask.anchor;
      if(x<anchor.x-L1_R||x>=anchor.x+L1_R||z<anchor.z-L1_R||z>=anchor.z+L1_R)terrain.outsideMask++;
      terrain.held+=+hold;
      if(hold && !blocked(baseline,pos,.8)&&blocked(raster,pos,.8))terrain.heldLowerBody++;
      terrain.becameHidden+=+(!before&&after);
      terrain.heldHidden+=+(!before&&after&&hold);
      terrain.becameExposed+=+(before&&!after);
      if(hold&&pool.ranged[j]){
        terrain.holdRanged++;
        terrain.rangedHidden+=+(!before&&after);
      }
    }
    const selected=st?.coverWall;
    let shielded=false;
    for(const [w,c] of live){
      if((c.x-x)**2+(c.z-z)**2>36||!data.shelters(c,player,pos))continue;
      shielded=true;
      w.ever.add(uid);
      if(st?.execState!=='hold'||c.x!==selected?.x||c.z!==selected?.z)continue;
      w.heldTicks++;
      const last=streaks.get(uid);
      const n=last?.w===w&&last.time===now-1?last.n+1:1;
      streaks.set(uid,{w,time:now,n});
      if(n>=3){w.held.add(uid);used.add(uid);if(pool.ranged[j])w.rangedHeld=true}
    }
    if(shielded)m.shielded++;
  }
  maxBuilders=Math.max(maxBuilders,builders);
  if(now===1){
    openingEngineerCount=builders;
    openingEngineerMembers=[...swarm.squads.all()].filter(s=>s.builders).reduce((n,s)=>n+s.members.size,0);
  }
}
const walls=records.filter(w=>w.live), guards=records.filter(w=>w.type==='ward');
const kinds={};
for(const w of records){
  const k=kinds[w.type]??={total:0,live:0,slot:0,stood:0,held:0,rangedHeld:0,water:0,overCap:0,far:0};
  k.water+=+w.water;k.overCap+=+(w.under>=5);k.far+=+(dist(w.at,ship)>55);
  k.total++;k.live+=+w.live;k.slot+=+w.canServe;k.stood+=+(w.ever.size>0);k.held+=+(w.held.size>0);k.rangedHeld+=+!!w.rangedHeld;
}
const union=(ps)=>new Set(ps.map(p=>cell(p.x,p.z))).size;
const errors=guards.map(w=>w.error).sort((a,b)=>a-b);
assert.equal(eng.fortDbg.abandon,dropped.wrongSector+dropped.occupied+dropped.tactical+dropped.other);
// 单独复现守护点到落墙的偏移，不计入整局。模拟工兵与受保护射手相隔 6 米。
function wardProbe(){
  const worker={id:41,x:6,z:40}, mate={id:42,x:0,z:40}, threat={x:0,z:0};
  const planned=wardPieces(mate,threat)[0];
  if(!planned)return {planned:null};
  let actual;
  const port={ship:()=>threat,playerOf:()=>threat,cover:(x,z,variant,face)=>{actual={x,z,variant,face}},markBuiltOnly:()=>{}};
  const isolated=new EngineerManager(bridge.squads);
  planned.zone=0;planned.kind='cover';
  const status=isolated.buildAt(port,worker.id,worker,planned,.85);
  const blocks=q=>shieldsTorso({...q,y:0,heading:Math.atan2((q.face??threat).x-q.x,(q.face??threat).z-q.z),
    variant:q.variant??'cover',hp:400},{...threat,y:1.6},{...mate,y:1.5});
  return {planned,status,actual,error:actual?dist(planned,actual):null,planBlocks:blocks(planned),actualBlocks:!!actual&&blocks(actual)};
}
digCosts.sort((a,b)=>a-b);
decisionCosts.sort((a,b)=>a-b);
const decisionMs={p95:+(decisionCosts[Math.floor(.95*decisionCosts.length)]??0).toFixed(3),
  max:+(decisionCosts.at(-1)??0).toFixed(3),sweeps:data.fortify.dbg.sweeps,calls:decisionCosts.length};
const result={seed,seconds,front,decisionMs,moving,inject,wardProbe:wardProbe(),assaultAt,postures,maxBuilders,losses,maskAnchor:data.holeMask.anchor,recalls:swarm.ledger.recalled,
  units:mob.map(({teams,...m})=>({...m,teams:teams.size})),attempts,selection,kinds,
  walls:{total:records.length,liveWater:count(walls,w=>w.water),
    assaultWalls:count(records,w=>w.time>=assaultAt&&assaultAt>0),
    finalBuilders:[...eng.squads].map(id=>{
      const q=swarm.squads.get(id),p=q?.members.get(q.leaderUid);
      return p?[id,eng.zoneOf.get(id),sec(p),Math.round(dist(p,ship)),eng.lastKind.get(id)]:[];
    }),
    live:walls.length,pending:lazy.pendingCount,maxPending,bySector:data.coverCountsBySector(),
    overCap,otherSector:count(records,w=>w.zone!==undefined&&w.zone!==sec(w.at)),
    water:count(records,w=>w.water),sameCell:records.length-union(records.map(w=>w.at)),
    lessThan2m:count(records,(w,i)=>records.slice(0,i).some(a=>dist(w.at,a.at)<2)),
    canShield:count(walls,w=>w.canShield),canServe:count(walls,w=>w.canServe),
    stood:count(walls,w=>w.ever.size>0),held:count(walls,w=>w.held.size>0),occupants:used.size,
    in55:count(walls,w=>dist(w.at,ship)<=55),sentryCenters:count(records,w=>w.type==='sentry'&&w.ground===KIND.Peak)},
  wards:{candidates:eng.fortDbg.requests,deferredCap:eng.fortDbg.deferredCap,wardAttempts,total:guards.length,actualMismatch:count(guards,w=>w.error>1),median:errors[Math.floor(errors.length/2)]??0,max:errors.at(-1)??0,
    immediate:count(guards,w=>w.shieldAtBirth),near20:count(guards,w=>w.adjacent),protected20:count(guards,w=>w.client)},
  trenches:{jobs:digStarts.length,usableAtFinish:count(digStarts,t=>t.seat&&t.exit),
  noExit:count(digStarts,t=>!t.exit),maxDepth:Math.max(0,...digStarts.map(t=>t.depth)),
  p95DigMs:+(digCosts[Math.floor(.95*digCosts.length)]??0).toFixed(3),unique:union(digStarts),digPoints:digs.length,uniqueDigs:union(digs),
    dugUnitSeconds:anyDug,underWall:count(records,w=>digs.some(d=>d.time>w.time&&Math.abs(d.x-w.at.x)<3&&Math.abs(d.z-w.at.z)<3))},
  dropped,terrain,fuse,alerts,debug:eng.fortDbg,firstSeen:Object.fromEntries(rosterSeen),wings,guardSeconds,garrisonSeconds,metrics};
// 最后一秒刚生成的实体可能尚未进入半秒刷新的掩体表。
result.walls.awaitingSample=records.length-walls.length-lazy.pendingCount;
assert.ok(result.walls.awaitingSample>=0);
assert.equal(result.walls.total,result.walls.bySector.reduce((a,b)=>a+b,0));
if(process.argv.includes('--check')){
  const w=result.walls,p=result.wardProbe;
  assert.ok(p.planBlocks&&p.actualBlocks&&p.error===0);
  if(!inject) assert.equal(rosterSeen.has('rock_giant'),false,'单体首领混入正常补兵');
  if(alertTest && seconds>=328 && !front && !inject && !moving && [4242,4244,4245].includes(seed)){
    const first=alerts.find(a=>a.now===321), later=alerts.find(a=>a.now===328);
    assert.equal(first?.order,'march');
    // 防区锁和现有占用可能令近处预备队先顶上。要求当场有人护送，8 秒内可见盾卫接替。
    assert.equal(first?.protector?.[1],'protect');
    assert.ok(alerts.some(a=>a.now>=321 && a.now<=328 && a.protector?.[0]==='shield_guard' &&
      a.protector[1]==='protect'),'受袭窗口内没有盾卫护送');
    assert.equal(first?.air?.[0],'war_caster');
    assert.ok(later.playerDistance>alerts[0].playerDistance);
  }
  for(const key of ['overCap','otherSector','water','sameCell','lessThan2m'])assert.equal(w[key],0,key);
  assert.equal(result.wards.actualMismatch,0);
  assert.equal(result.trenches.jobs,result.trenches.unique);
  assert.equal(result.trenches.underWall,0);
  assert.equal(result.trenches.noExit,0);
  assert.equal(terrain.staleCenters,0);
  assert.ok(result.trenches.maxDepth<=1.001);
  assert.ok(!result.trenches.jobs || result.trenches.digPoints<=5*result.trenches.uniqueDigs);
  if(!inject&&!process.argv.includes('--assault'))assert.ok(maxBuilders<=3);
  if(seconds===600&&[4242,4244,4245].includes(seed)&&!front&&!inject&&!alertTest&&!process.argv.includes('--assault')){
    for(const u of result.units) if(u.id!=='rock_giant') assert.ok(u.seen>0,u.id+' 未出场');
    const byName=id=>result.units.find(u=>u.id===id);
    assert.equal(byName('laojie').seen,1);
    for(const [name,mission] of [['rock_bug','flank'],['laojie','flank'],['sea_monster','press'],
      ['sarkaz_swordsman','reserve'],['shield_guard','screen'],['war_caster','garrison'],
      ['crossbow','garrison'],['amp_caster','garrison']])assert.ok(byName(name).orders[mission]>0,name+' 缺少任务 '+mission);
    assert.ok(wings.left&&wings.right&&wings.arrived);
    assert.ok(guardSeconds.shield_guard>0&&metrics.blockedGuard>0);
    assert.equal(byName('bomber').actions,byName('bomber').seen,'自爆单位未完成接近');
    assert.equal(fuse.length,0);
    assert.ok(result.wards.protected20>0);
    assert.ok(w.assaultWalls>0&&w.held>0);
  }
  if(front&&seed===4242&&seconds>=340&&!moving&&!inject&&!alertTest&&!process.argv.includes('--assault')){
    assert.ok(result.trenches.usableAtFinish>0);
    assert.ok(terrain.holdRanged>0);
  }
  assert.equal(result.dropped.wrongSector,0);
}
if(process.argv.includes('--engineer-formation')){
  assert.equal(openingEngineerCount,1);
  assert.equal(openingEngineerMembers,3);
  assert.ok(records.some(r=>r.time<300 && r.live),'开局真实场景没有工事');
  assert.ok(maxBuilders>=(process.argv.includes('--engineer-large')?3:2) && maxBuilders<=3);
  assert.equal(result.walls.overCap,0);
  assert.equal(result.walls.water,0);
  assert.equal(result.walls.otherSector,0);
  console.log('PASS engineer formation',JSON.stringify({openingEngineerCount,openingEngineerMembers,maxBuilders,covers:records.length,trenches:digStarts.length}));
}
if(process.argv.includes('--details')){result.digDetails=digStarts;result.siteLog=siteLog;}
if(process.argv.includes('--details'))result.details=records.map(w=>({...w,ever:[...w.ever],held:[...w.held]}));
console.log(JSON.stringify(result));
wire.dispose();swarm.dispose();
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch(error) {
  const stack=(error.stack??'').replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'audit');
  console.error(stack.slice(0,1000));process.exitCode=1;
}
