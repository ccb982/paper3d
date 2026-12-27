import {build} from 'esbuild';
import {Buffer} from 'node:buffer';

const code=String.raw`
import assert from 'node:assert/strict';
import {BomberBursts} from './src/services/combat/BomberBursts';
import {executeAttack} from './src/services/combat/Attack';
import {SceneFirePool} from './src/services/fx/SceneFirePool';
import {ShipLandingPresentation} from './src/services/ship/ShipLandingPresentation';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {BOMBER_BLAST} from './src/systems/ai/aiconfig';
import {behaviorTable} from './src/systems/ai/behaviors';

// 正常停靠不采样火点，不清空战斗火场。迫降仍有机尾双焰和六个落点。
const landing=new ShipLandingPresentation();
const forward={x:0,y:0,z:1}, ship={position:{x:0,y:10,z:0},forward};
const noFire=()=>assert.fail('normal landing must not ignite fires');
landing.trigger(null,0,0,forward,noFire,false);
assert.equal(landing.fires.burningCount,0);
landing.fires.ignite(0,0,0);
landing.trigger(null,0,0,forward,noFire,false);
assert.equal(landing.fires.burningCount,1);
let engines=0;
landing.updateEmergencyApproach({spawn(){engines++;return {active:true,dispose(){engines--}}}},ship);
assert.equal(engines,2);
const landingPoints=[];
landing.trigger(null,0,0,forward,(x,z)=>{landingPoints.push([x,z]);return .5},true);
assert.equal(engines,0);
assert.equal(landing.fires.burningCount,7);
assert.equal(landingPoints.length,6);
for(const [x,z] of landingPoints)assert.equal(landing.fires.touchActor(x,.5,z),1);
landing.clear();

const {radius,damage,fuse}=BOMBER_BLAST;
const attackPower=4, hit=damage+attackPower;
const player=actor('player','player'),ally=actor('ally','decoration'),enemy=actor('enemy','enemy');
const excluded=[actor('player','ship'),actor('neutral','decoration'),actor('enemy','decoration'),
  actor('enemy','enemy',radius+.1),actor('enemy','enemy',0,7),actor('enemy','enemy',0,0,{tierStashed:true}),
  actor('enemy','enemy',0,0,{lifeState:'retiring'})];
function actor(camp,kind,x=0,y=0,props={}){
  return {entity:{kind},camp,hp:200,defense:0,damageReduction:0,position:{x,y,z:0},lifeState:'active',
    hitAnchorY(){return this.position.y+1},onTakeDamage(n){this.hp-=n},...props};
}
const targets=[player,ally,enemy,...excluded];
const em={querySphere(x,z,r){return targets.filter(t=>Math.hypot(x-t.position.x,z-t.position.z)<=r)}};
const bursts=new BomberBursts(),fires=new SceneFirePool(),swarm=new SwarmSystem();
const events=[];
function attack(opts){events.push(opts.bomber);executeAttack(em,null,opts)}
const step=(dt,fx=null)=>bursts.update(dt,attack,swarm,()=>.2,fires,fx);
const spawn=(x=0,suicide=false)=>swarm.spawn({mobIndex:1,x,y:1.8,z:0,scale:1,attackPower,defense:1,
  hp:100,maxHp:100,meleeDamage:22,meleeRange:2,tier:2,speed:4,aggro:14,wanderSpeed:3,isAir:true,
  suicide,role:'flyer',attackType:'bombard'},true);
const inside=spawn(),outside=spawn(radius+.1);

// 实体主动引爆。重复执行同一段攻击也只允许一次自爆。
let retired=0;
const bomber=actor('enemy','enemy',0,1.8,{attackPower,aiAttackTimer:0,aiSwingDone:false,onDeath(){retired++}});
for(const dt of [fuse*.5,fuse*.5,.1]){
  behaviorTable.selfDestruct(bomber,{dt,attack},BOMBER_BLAST);
  if(!bomber.aiSwingDone)assert.equal(events.length,0);
}
step(1);
assert.equal(retired,1);
assert.deepEqual(events,['fuse']);
assert.deepEqual([player.hp,ally.hp,enemy.hp],[200-hit,200-hit,200]);
assert.equal(swarm.pool.hp[inside],100);
assert.equal(fires.burningCount,0);

// 被击毁后火种下落，落地才产生与画面无关的火场。代理也要走防御。
const traces=[];
let released=0;
const fx={spawn(spec){
  assert.equal(spec.groupId,'bomber-embers');
  const {vx,vy,vz,gravity}=spec.trajectory;
  const positions=[];
  traces.push({vx,vy,vz,gravity,positions});
  return {active:true,setPosition(x,y,z){positions.push({x,y,z})},dispose(){released++}};
}};
bursts.enqueue('destroyed',0,1.8,0,attackPower);
step(.016,fx);
assert.deepEqual([player.hp,ally.hp,enemy.hp],[200-2*hit,200-2*hit,200-hit]);
assert.equal(swarm.pool.hp[inside],100-hit+1);
assert.equal(swarm.pool.hp[outside],100);
for(const t of excluded)assert.equal(t.hp,200);
assert.equal(traces.length,7);
assert.equal(traces.filter(t=>Math.hypot(t.vx,t.vz)>3).length,6);
step(.12,fx);step(.30,fx);
for(const {vx,vy,vz,gravity,positions} of traces){
  assert.equal(positions.length,2);
  assert.ok(positions[0].y>2.6,'launch upwards');
  for(const [i,t] of [.12,.42].entries()){
    const {x,y,z}=positions[i];
    assert.ok(Math.abs(x-vx*t)<1e-6 && Math.abs(z-vz*t)<1e-6);
    assert.ok(Math.abs(y-(2.6+vy*t-.5*gravity*t*t))<1e-6,'parabola');
  }
}
assert.equal(fires.burningCount,0);
step(.18,fx);
assert.equal(fires.burningCount,1);
step(.14,fx);
assert.ok(fires.burningCount>1 && fires.burningCount<7,'different impact times');
step(.5,fx);
assert.equal(released,7);
assert.equal(fires.burningCount,7);
for(const {vx,vy,vz,gravity} of traces){
  const impact=(vy+Math.sqrt(vy*vy+2*gravity*2.4))/gravity;
  assert.equal(fires.touchActor(vx*impact,.2,vz*impact),1,'fire below its own arc');
}
assert.equal(fires.touchActor(0,.2,0),1);
assert.equal(fires.touchActor(0,2.6,0),0);
assert.deepEqual(events,['fuse','destroyed']);

// 爆炸击杀第二只飞行怪，追加到同帧队尾，不递归攻击。无特效实例时火种照常落地。
const second=actor('enemy','enemy',1,1.8,{hp:1,onTakeDamage(n){
  this.hp-=n;
  if(this.hp<=0)bursts.enqueue('destroyed',1,1.8,0,attackPower);
}});
targets.push(second);
events.length=0;
bursts.enqueue('destroyed',0,1.8,0,attackPower);
step(.016);step(1);
assert.deepEqual(events,['destroyed','destroyed']);
assert.equal(fires.burningCount,21);
bursts.enqueue('destroyed',0,1.8,0,attackPower);step(.01,fx);
bursts.enqueue('destroyed',0,1.8,0,attackPower);bursts.clear();step(1);
assert.equal(fires.burningCount,21);
assert.equal(released,14);
assert.equal(events.length,3);
swarm.dispose();
fires.clear();
// 蜂群代理引信结束或被抢先打爆，只走一种回调。
for(const destroyed of [false,true]){
  const group=new SwarmSystem(),results=[];
  const i=group.spawn({mobIndex:3,x:1,y:1.8,z:0,scale:1,attackPower,defense:0,hp:26,maxHp:26,
    meleeDamage:22,meleeRange:2,tier:2,speed:4,aggro:14,wanderSpeed:3,isAir:true,
    suicide:true,role:'flyer',attackType:'bombard'},true);
  const hooks={playerX:0,playerZ:0,shipX:50,shipZ:0,camForwardX:0,camForwardZ:1,entityCount:0,
    inView:()=>false,melee:()=>assert.fail('bombers do not use melee'),
    onAgentDetonated:(x,y,z,power)=>{assert.equal(power,attackPower);results.push('fuse')},
    onAgentKilled:()=>results.push('destroyed')};
  group.pool.thinkAcc[i]=1;
  group.pool.attackCd[i]=0;
  group.update(.016,hooks);
  assert.equal(group.pool.attackHold[i],fuse);
  group.update(.12,hooks);
  assert.deepEqual(results,[]);
  if(destroyed)group.damageAgent(i,hit);
  group.update(.14,hooks);group.update(.1,hooks);
  assert.equal(group.count,0);
  assert.deepEqual(results,[destroyed?'destroyed':'fuse']);
  group.dispose();
}

console.log('Landing: normal, emergency, retained fires. Bomber: fuse, kill, chain, damage filters, seven arcs, separate impacts and cleanup passed');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try {
  await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
} catch (error) {
  console.error(error.name+': '+error.message);
  process.exitCode=1;
}
