// node scripts/swarm-engineer-test.mjs
// 合成场景只测工单和几何边界。完整地图、实体、地形写入及实际受益见 swarm-role-audit.mjs。
import { build } from 'esbuild';
import { Buffer } from 'node:buffer';

const code=String.raw`
import assert from 'node:assert/strict';
import { EngineerManager, ENGINEER_POLICY, engineerSquadTarget } from './src/systems/swarm/engine/EngineerManager';
import { engineerTerrain, wardPieces, trenchSeat } from './src/systems/swarm/data/EngineerTerrain';
import { rangedGarrisonSpot } from './src/systems/swarm/engine/RangedManager';
import { FortifyPlanner } from './src/systems/swarm/FortifyPlanner';
import { HoleMask } from './src/systems/swarm/HoleMask';
import { shieldsTorso } from './src/entity/CoverEntity';
import { RasterMap } from './src/services/map/RasterMap';
import { secOfPoint } from './src/systems/swarm/Sectors';
import { KIND } from './src/systems/swarm/TerrainSemantics';

const ship={x:0,z:0}, a={x:42,z:10}, b={x:30,z:21};
const post=(q,id=12)=>({...q,from:q,id,high:true});
function setup(){
  const cells=new Map([[1,{x:46,z:10}]]), counts=Array(8).fill(0), walls=[], digs=[];
  const actions={posts:[post(a)],assault:true,retreat:false,blocked:false,liquid:false,access:true};
  const sector=q=>secOfPoint(q.x,q.z,0,0);
  const port={
    ship:()=>ship, band:()=>({rLo:0,rHi:100}), playerOf:()=>ship,
    refreshSector(){}, pickSpot:sec=>sec===0?{...a,score:1}:null, requestSpawn:()=>false,
    aliveOfSquad:id=>cells.has(id)?1:0, noNewBuild:()=>true, assault:()=>actions.assault,
    posts:()=>actions.posts, wardPieces, suspended:()=>actions.retreat, needAt:()=>1,
    canReach:()=>!actions.blocked, canWork:()=>actions.access, canCover:()=>!actions.liquid,
    coverCountsBySector:()=>counts, coversNear:(x,z,r)=>walls.filter(c=>Math.hypot(c.x-x,c.z-z)<=r).length,
    cover:(x,z,variant,face)=>{const q={x,z,face,variant};walls.push(q);counts[sector(q)]++},
    canDig:()=>false, dig:(x,z)=>digs.push({x,z}), markBuiltOnly(){},
  };
  const eng=new EngineerManager({all:()=>[...cells.keys()].map(id=>({id,role:'engineer'}))},()=>port);
  const tick=now=>{
    eng.sync();
    eng.assign({now,pos:{squad:id=>cells.get(id)}});
    assert.equal(eng.spots.size,eng.reserved.size);
    assert.equal(eng.zoneOf.size,eng.zoneTaken.size);
    for(const [id,job] of eng.spots){
      assert.equal(sector(job),eng.zoneOf.get(id));
      assert.equal(job.zone,sector(job));
      assert.ok(eng.targets.has(id));
    }
  };
  return {cells,counts,walls,digs,port,eng,tick,actions};
}

// 计划点固定。队长移动不改墙心，接单和落成均验证分区、存量与预约。
{
  const {cells,counts,walls,eng,tick,actions}=setup();
  cells.set(2,{x:47,z:11});
  counts[0]=4;
  tick(0);
  const q=eng.spots.get(1);
  assert.ok(q&&q.post.id===12);
  assert.equal(eng.spots.size,1);
  cells.set(1,{x:40,z:12});
  tick(.5);tick(1);
  assert.deepEqual(walls,[{x:q.x,z:q.z,face:q.face,variant:'cover'}]);
  assert.equal(eng.reserved.size,0);
  assert.equal(eng.work.size,0);
  assert.equal(counts[0],5);
  actions.posts=[post(b,13)];
  cells.set(1,b);
  tick(3);tick(4);
  assert.equal(walls.length,1);
  walls.length=0;counts[0]=3;
  tick(6);tick(7);
  assert.equal(walls.length,1,'销账后新射手可立即补墙，上一件为掩体也不锁死');
  assert.equal(eng.fortDbg.supported,2);
  eng.clear();
  assert.equal(eng.zoneOf.size+eng.spots.size+eng.reserved.size+eng.work.size+eng.targets.size,0);
  assert.equal(eng.fortDbg.covers,0);
}
for(const reason of ['quota','retreat','relocate','water','unreachable','destroyed']){
  const {cells,counts,walls,eng,actions,tick}=setup();
  tick(0);tick(.5);
  assert.equal(eng.work.get(1),.5);
  if(reason==='quota')counts[0]=5;
  if(reason==='retreat')actions.retreat=true;
  if(reason==='relocate')actions.posts=[];
  if(reason==='water')actions.liquid=true;
  if(reason==='unreachable')actions.blocked=true;
  if(reason==='destroyed')cells.delete(1);
  tick(1);
  assert.equal(walls.length,0,reason);
  assert.equal(eng.work.size+eng.spots.size+eng.reserved.size,0,reason);
}
{
  const {counts,eng,tick,actions}=setup();
  counts[0]=3;actions.assault=false;tick(0);
  assert.equal(eng.spots.size,0);
  actions.assault=true;tick(.5);
  assert.equal(eng.spots.size,1);
}
{
  const {actions,eng,tick,walls,cells}=setup();
  actions.access=false;
  tick(0);tick(1);tick(ENGINEER_POLICY.STUCK_S+1);
  assert.equal(walls.length,0,'虽已在施工半径内，但不能隔崖施工');
  assert.equal(eng.fortDbg.stuck,1);
  assert.equal(eng.reserved.size,0);
  actions.access=true;
  cells.set(1,{x:40,z:10});
  tick(34);tick(35);
  assert.equal(walls.length,1,'位置变化后允许重新评估旧件');
}
{
  const {port,eng,tick,actions,digs,walls}=setup();
  actions.posts=[];
  port.trenchLine=()=>[[a]];
  port.canDig=()=>true;
  port.trenchPlan=()=>({gain:1,layers:3});
  tick(0);
  for(let t=.5;t<=6;t+=.5){
    if(t===1)actions.posts=[post(a)];
    tick(t);
  }
  assert.equal(walls.length,0,'动态掩护请求不得覆盖已开工的战壕');
  assert.equal(digs.length,3);
  assert.ok(digs.every(q=>q.x===42.5&&q.z===10.5));
  assert.equal(eng.fortDbg.trenches,1);
  assert.equal(eng.digs.size+eng.work.size+eng.reserved.size,0);
}

// 阵地几何。用合成平地验证立柱、射孔、背坡、出入口以及同一格中独立的墙账本。
{
  const here={x:42.5,z:10.5};
  let ridge=false, exit=true, water=false, deep=false, protectedArea=false;
  const raster=RasterMap.current={
    surfaceHeightAt:(x,z)=>ridge&&x>19&&x<22?4:deep&&Math.abs(x-here.x)<3.5&&Math.abs(z-here.z)<3.5?-1:0,
    surfaceHeightAtFor:()=>0, isLevelPatched:()=>deep,levelDepthAt:()=>deep?1:0,
  };
  const data={
    passTable:{canStand:()=>true},isWaterAt:()=>water,canAdvanceFrom:()=>true,canTraverse:()=>exit,
    clampToRing:(x,z)=>({x,z}),
    shelters:(c,p,q)=>shieldsTorso(c,{...p,y:1.6},{...q,y:1.5}),
  };
  const h={system:{data,reachFrom:()=>true},battlePosture:'fortify',ship:()=>ship,onShipPlateau:()=>protectedArea};
  const e=engineerTerrain(h);
  const q=wardPieces(a,ship)[0];
  assert.ok(e.canCover(q,ship,post(a)));
  assert.ok(!e.canCover({x:0,z:38.4,face:ship},ship,post({x:0,z:40})));
  protectedArea=true;
  assert.ok(!e.canCover(q,ship,post(a)));
  h.battlePosture='assault';
  assert.ok(e.canCover(q,ship,post(a))&&!e.canCover(q,ship));
  protectedArea=false;water=true;
  assert.ok(!e.canCover(q,ship,post(a))&&!e.canDig(here.x,here.z));
  water=false;
  assert.equal(e.trenchPlan(here,ship,5).layers,5);
  ridge=true;
  assert.equal(e.trenchPlan(here,ship,5),null,'已有山体遮挡无需挖掘');
  ridge=false;exit=false;
  assert.equal(e.trenchPlan(here,ship,5),null,'无撤出路线');
  exit=true;deep=true;
  assert.ok(!e.canDig(here.x,here.z));
  assert.ok(trenchSeat(raster,here,ship));
  const ctx={posture:'assault',ship,player:ship,facts:{
    kindAt:()=>KIND.Flat,rawHeightAt:()=>0,isPassableAt:()=>true}};
  const site=rangedGarrisonSpot(ctx,a,0,{range:50,standoff:44,occupied:()=>0,reachable:()=>true,secured:[],trenches:[here]});
  assert.equal(site.why,'trench');
  const planner=new FortifyPlanner();
  planner.recordBuilt(11,11,'cover');planner.recordBuilt(13,13,'cover');
  planner.forgetCover(11,11);
  assert.ok(planner.hasCover(13,13)&&!planner.hasCover(11,11));
  const mask=new HoleMask();
  mask.build({digDepthAt:(x,z)=>x>170?0.8:0},0,0);
  assert.ok(mask.isDug(175,0)&&!mask.isDug(130,0));
}
{
  const {eng}=setup();
  assert.equal(eng.safeStage({x:42,z:0},{x:-40,z:0},ship),false);
  assert.equal(eng.safeStage({x:42,z:0},{x:0,z:42},ship),true);
  assert.equal(eng.safeStage({x:5,z:0},{x:30,z:0},ship),true);
}
// 编制策略：开局一队，安全期2—3队；在场亏空、交战或总攻时战斗兵优先。
assert.equal(engineerSquadTarget(true,false,0,14,0,0),1);
assert.equal(engineerSquadTarget(false,false,16,16,11,0),2);
assert.equal(engineerSquadTarget(false,false,27,27,21,2),3);
assert.equal(engineerSquadTarget(false,false,10,25,9,0),0);
assert.equal(engineerSquadTarget(false,false,27,27,21,9),0);
assert.equal(engineerSquadTarget(false,true,50,50,40,0),0);
console.log('Engineer checks passed');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch(error) {
  console.error((error.stack??String(error)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'engineer').slice(0,1000));
  process.exitCode=1;
}
