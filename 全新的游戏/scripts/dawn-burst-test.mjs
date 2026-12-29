import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import {CombatSystem} from './src/systems/combat/CombatSystem';
import {BulletEntity} from './src/services/combat/BulletEntity';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {applyDamage} from './src/services/combat/DamagePipeline';

const em={
  create:({kind,x,y,z})=>({kind,position:{x,y,z},rigidBody:null}),
  register(){},unregister(){},physics:null,
};
const origin={x:0,y:.5,z:0};
const opts={...origin,camp:'player',damage:100,speed:40,dirX:1,dirY:0,dirZ:0};
const contact={x:1,y:.5,z:0};
const actor=(x,z,extra={})=>({
  camp:'enemy',entity:{kind:'enemy'},position:{x,y:0,z},visible:true,
  hp:1000,defense:0,damageReduction:0,lifeState:'active',proxyHitRadius:.45,
  hits:[],onTakeDamage(n){this.hits.push(n);this.hp-=n;},hitAnchorY(){return this.position.y+1;},
  ...extra,
});
function fixture(enemies=[]){
  const swarm=new SwarmSystem(),numbers=[],effects=[];
  const agent=(x,z,extra={})=>{
    const i=swarm.spawn({mobIndex:0,x,y:0,z,scale:1,hp:1000,maxHp:1000,defense:0,
      attackPower:1,meleeDamage:1,meleeRange:1,tier:2,speed:2,aggro:10,wanderSpeed:1,
      role:'ground',attackType:'melee',...extra},true);
    assert.ok(i>=0);swarm.grid.rebuild(swarm.pool);return i;
  };
  const combat=new CombatSystem({swarm,enemies:()=>enemies,terrainHeightAt:()=>0,
    spawnSentinelAt(){},showAgentDamage:(x,y,z,n)=>numbers.push(n)});
  const b=new BulletEntity(em,opts);
  b.onHit=hit=>combat.resolveBulletHit(hit);
  b.hitFx=(_other,p,burst)=>effects.push({p,burst});
  b.activate(opts);
  const collide=t=>b.onCollision(t,true,undefined,contact);
  const sweep=()=>combat.hitAgentOnSegment(b,0,0,4,0,0,2);
  return {b,collide,sweep,agent,numbers,effects,hp:i=>swarm.pool.hp[i]};
}

// Physical hit, primary also in the area list, LOD, team, height and boundary cases.
{
  const hit=actor(1,0),near=actor(4,4,{visible:false}),armored=actor(1,3,{defense:20});
  const safe=[actor(6.01,0),actor(1,0,{position:{x:1,y:3.51,z:0}}),actor(1,1,{camp:'ally'}),
    actor(1,1,{camp:'player'}),actor(1,0,{entity:{kind:'ship'}}),actor(1,0,{tierStashed:true}),
    actor(1,1,{lifeState:'retiring'}),actor(1,1,{hp:0,dead:true})];
  const f=fixture([hit,near,armored,...safe]);
  const inside=f.agent(1,5,{defense:20}),above=f.agent(1,0,{y:3.51}),outside=f.agent(6.01,0);
  f.collide(hit);
  assert.deepEqual(hit.hits,[100,120]);assert.deepEqual(near.hits,[120]);assert.deepEqual(armored.hits,[100]);
  assert.equal(f.hp(inside),900);assert.equal(f.hp(above),1000);assert.equal(f.hp(outside),1000);
  assert.deepEqual(f.numbers,[100]);assert.ok(safe.every(t=>!t.hits.length));
  f.collide(hit);
  assert.deepEqual(hit.hits,[100,120,100]);assert.deepEqual(near.hits,[120]);
  assert.deepEqual(f.effects.map(e=>e.burst),[true,false]);
  f.b.deactivate();f.b.activate({...opts,damage:50});f.collide(hit);
  assert.deepEqual(hit.hits.slice(-2),[50,60]);assert.deepEqual(near.hits,[120,60]);
}
// The genuine swept contact at x=1, not the end of the frame at x=4.
{
  const neighbor=actor(-3.9,0);
  const f=fixture([neighbor]),i=f.agent(1,0),j=f.agent(-3.8,0),outside=f.agent(6.2,0);
  assert.ok(f.sweep());assert.equal(f.hp(i),780);assert.equal(f.hp(j),880);assert.equal(f.hp(outside),1000);
  assert.deepEqual(f.effects,[{p:contact,burst:true}]);assert.deepEqual(f.numbers,[100,120,120]);
  assert.deepEqual(neighbor.hits,[120]);
  f.collide(neighbor);assert.deepEqual(neighbor.hits,[120,100]);assert.equal(f.hp(j),880);
}
// An effect that is culled or unavailable must never suppress gameplay.
{
  const hit=actor(1,0,{hp:10}),neighbor=actor(1,2);
  const f=fixture([hit,neighbor]);f.b.hitFx=null;
  assert.ok(f.sweep());assert.deepEqual(hit.hits,[100]);assert.deepEqual(neighbor.hits,[120]);
}
{
  const hit=actor(1,0),neighbor=actor(1,2);
  const f=fixture([hit,neighbor]);
  f.b.onCollision(null,true,'structure',origin);f.collide(hit);
  assert.deepEqual(f.effects,[{p:origin,burst:false},{p:contact,burst:true}]);
  assert.deepEqual(hit.hits,[100,120]);assert.deepEqual(neighbor.hits,[120]);
}
for(const change of [{camp:'ally'},{camp:'enemy'},{allyOnHit:'zuzong'}]){
  const hit=actor(1,0,{camp:change.camp==='enemy'?'player':'enemy'}),neighbor=actor(1,2);
  const f=fixture([hit,neighbor]);f.b.deactivate();f.b.activate({...opts,...change});
  f.collide(hit);
  assert.deepEqual(neighbor.hits,[]);assert.ok(!f.effects.some(e=>e.burst));
}
// Valid hit floor is identical for materialized enemies and LOD proxies.
{
  const hit=actor(1,0,{defense:1000}),f=fixture([hit]),i=f.agent(1,2,{defense:1000});
  f.collide(hit);
  assert.deepEqual(hit.hits,[1,1]);
  assert.equal(f.hp(i),999);
  assert.deepEqual(f.numbers,[1]);
  const attacker=actor(0,0,{camp:'player'});
  const dodge=actor(1,0,{dodgeRate:1,defense:1000});
  const block=actor(1,0,{blockRate:1,blockMult:0,defense:1000});
  const partial=actor(1,0,{blockRate:1,blockMult:.5,defense:1000});
  assert.equal(applyDamage(10,attacker,dodge).final,0);
  assert.equal(applyDamage(10,attacker,block).final,0);
  assert.equal(applyDamage(10,attacker,partial).final,1);
  assert.equal(applyDamage(0,attacker,hit).final,0);
  assert.deepEqual(dodge.hits,[]);assert.deepEqual(block.hits,[]);
  const swarm=new SwarmSystem();
  const j=swarm.spawn({mobIndex:0,x:0,y:0,z:0,scale:1,hp:100,maxHp:100,defense:1000,
    attackPower:1,meleeDamage:1,meleeRange:1,tier:2,speed:2,aggro:10,wanderSpeed:1,
    role:'ground',attackType:'melee'},true);
  assert.equal(swarm.damageAgent(j,0),0);
  assert.equal(swarm.damageAgent(j,5),1);
  assert.equal(swarm.damageAgent(j,5,true),5);
  assert.equal(swarm.pool.hp[j],94);
}
console.log('Dawn: direct, splash, radius, defense, floor, dodge, block, proxy, fatal hit, sweep, faction, bounce and reuse passed');
`;
const out=await build({stdin:{contents:code,loader:'ts',resolveDir:process.cwd()},loader:{'.wasm':'empty'},
  define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){console.error(e.stack.replace(/data:text[^:]+/g,'test').slice(0,800));process.exitCode=1;}
