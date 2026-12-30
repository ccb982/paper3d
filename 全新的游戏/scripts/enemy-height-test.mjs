
import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {behaviorTable,refreshEnemyTarget,targetAttackDistance} from './src/systems/ai/behaviors';
import {conditionTable} from './src/systems/ai/conditions';
import {buildEnemyTargetCandidates} from './src/modes/world/TargetCandidates';
import {EnemyBrain} from './src/entity/enemy/EnemyBrain';
import {SwarmSystem} from './src/systems/swarm/SwarmSystem';
import {WorldSpawner} from './src/systems/spawn/WorldSpawner';
import {shipHullDistance,blastTouchesShip} from './src/entity/ship/hullShape';
import {createNewSession} from './src/core/Session';
import {AttackQueues,queueDistance} from './src/systems/swarm/engine/AttackQueues';
import {EngineBridge} from './src/systems/swarm/engine/EngineBridge';
const actor=(kind,x,y,z)=>({entity:{kind},position:{x,y,z},hp:100,maxHp:100,lifeState:'active',hitAnchorY(){return this.position.y+1;},headingValue:0});
const ship=actor('ship',10,30,0),player=actor('player',60,0,0),enemy=actor('enemy',0,0,0);
Object.assign(enemy,{attackType:'ranged',fireHold:false,aiAttackTimer:0,aiSwingDone:false,directiveKind:'none',entity:{kind:'enemy',position:enemy.position}});
const out=[],slots=Array.from({length:6},()=>({x:0,z:0})),host={covers:[],drones:[],ship,player,explore:true};
const calls=[],ctx={dt:.1,time:0,target:null,findTarget:()=>null,targetCandidates:()=>buildEnemyTargetCandidates(out,slots,enemy,host),attack:o=>calls.push(o),focusY:1};
assert.ok(conditionTable.seePlayer(enemy,ctx,{radius:60}));assert.equal(ctx.target.actor,ship);
Math.random=()=>.5;
behaviorTable.rangedShot(enemy,ctx,{});
assert.equal(calls.length,1);assert.ok(Math.abs(calls[0].dirY-30/Math.hypot(10,30))<1e-6,'entity ranged uses ship anchor instead of player');
ship.position.y=12;refreshEnemyTarget(ctx.target);assert.equal(ctx.target.y,12);assert.equal(ctx.target.aimY,13);
const brain=new EnemyBrain();
brain.parse(enemy,{initial:'patrol',states:{patrol:{behaviors:[{name:'rangedShot',params:{damage:8}}],transitions:[{cond:'inRange',params:{radius:50}}]}}});
brain.tick(enemy,.1,ctx);assert.ok(calls.length===2&&Math.abs(calls[1].dirY-12/Math.hypot(10,12))<1e-6,'fallback uses selected anchor');
enemy.attackType='melee';assert.equal(targetAttackDistance(enemy,ctx.target)>2,true);
assert.equal(blastTouchesShip({x:10,y:1,z:0,radius:2},ship.position,0),false);
assert.equal(blastTouchesShip({x:10,y:11,z:0,radius:2},ship.position,0),true);
// Exact same XZ, different height: near-field ship contact must not be manufactured.
const s=createNewSession(444);s.ship.shield=0;s.ship.armor=0;
const sp=Object.create(WorldSpawner.prototype);sp.deps={session:s,ship,player,drones:[]};
let hp=s.ship.hp;
sp.agentMelee(1,5,10,0,1,2);assert.equal(s.ship.hp,hp);
sp.agentMelee(1,5,10,0,11,2);assert.equal(s.ship.hp,hp-5);
// Proxy think's actual ranged origin and target go through the production hook.
const swarm=new SwarmSystem();
const base={mobIndex:0,x:8,y:0,z:0,hp:100,maxHp:100,defense:0,attackPower:1,speed:2,
 meleeDamage:5,meleeRange:2,tier:2,aggro:60,wanderSpeed:1,scale:1,uid:111};
const i=swarm.pool.push(base),proxyShots=[],hits=[];
const hooks={playerX:60,playerY:0,playerAimY:1,playerZ:0,shipX:10,shipY:12,shipAimY:13,shipZ:0,
 shipMeleeDistance:(x,y,z)=>shipHullDistance({x,y,z},ship.position,0),
 camForwardX:1,camForwardZ:0,entityCount:0,melee:(...a)=>hits.push(a),onAgentRanged:(...a)=>proxyShots.push(a)};
swarm.think(i,hooks,10,1);assert.equal(hits.length,0,'lower floor cannot melee elevated ship');
swarm.pool.y[i]=11;swarm.think(i,hooks,11,1);assert.equal(hits.length,1,'same-height hull can be hit');
const j=swarm.pool.push({...base,uid:112,y:5,ranged:true,meleeRange:50,shotSpeed:28,shotLife:3});
swarm.think(j,hooks,12,1);
assert.equal(proxyShots.length,1);assert.equal(proxyShots[0][0],1);assert.equal(proxyShots[0][10],6);assert.equal(proxyShots[0][11],13);
swarm.dispose();
const queue=new AttackQueues(),latch={allowFire(){},canFire(){return false;}};
queue.setOwner('ship',0,0,30);queue.setOwner('player',8,0,0);
queue.update([{uid:1,x:0,y:0,z:0},{uid:2,x:0,y:30,z:0}],()=>true,latch);
assert.equal(queue.ownerOfUid(1),'player');assert.equal(queue.ownerOfUid(2),'ship');
const bridge=new EngineBridge({player:()=>null,ship:()=>null,squads:()=>[]});
bridge.pos.setShip(0,0,30);bridge.pos.setPlayer(100,0,0);
assert.equal(bridge.canFire(1,new Map([[1,{uid:1,x:0,y:0,z:0,range:20}]])),false);
assert.equal(bridge.canFire(1,new Map([[1,{uid:1,x:0,y:30,z:0,range:20}]])),true);

console.log('PASS entity and proxy 3D targets, actual ship hull, elevated melee isolation, ranged origin/anchor, live target refresh');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'enemy-height').slice(0,1800));process.exitCode=1;}
