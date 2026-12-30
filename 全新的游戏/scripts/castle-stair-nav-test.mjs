import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {RasterMap} from './src/services/map/RasterMap';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {PassTable} from './src/systems/swarm/nav/PassTable';
import {SquadNavigator} from './src/systems/swarm/SquadNavigator';
import {AgentPool} from './src/systems/swarm/AgentPool';
import {stateFromOrder} from './src/systems/swarm/squad/State';
import {EngineBridge} from './src/systems/swarm/engine/EngineBridge';
import {SquadCore} from './src/systems/swarm/squad/SquadCore';
import {setSteerTable} from './src/entity/SteerPick';
import {canSegment} from './src/systems/swarm/nav/LocalStep';
let plan,rx=0,rz=0,seed=777;
outer: for(let z=-9;z<=9;z++)for(let x=-9;x<=9;x++){
 const a=landformForChunk(seed,x*4,z*4,15);if(a?.kind==='ruins'){plan=a;rx=x;rz=z;break outer;}
}
assert.ok(plan);
const map=new RasterMap(seed),table=new PassTable();
for(let z=0;z<4;z++)for(let x=0;x<4;x++)map.ensureData(rx*4+x,rz*4+z);
table.build(map,rx*240+120,rz*240+120,120);
const stairs=[],roof=[];
for(let bz=rz*60;bz<rz*60+60;bz++)for(let bx=rx*60;bx<rx*60+60;bx++){
 const c=plan.sample(bx,bz),p={x:bx*4+2,z:bz*4+2,y:c.height};
 if(c.stair)stairs[c.stair-1]=p;
 if(c.cap===15&&!c.stair)roof.push({...p,y:15});
}
assert.equal(stairs.length,9);
const start={x:plan.centerX*4+2,z:plan.centerZ*4+2,y:0};
const goal=roof.find(p=>Math.abs(p.x-stairs.at(-1).x)+Math.abs(p.z-stairs.at(-1).z)===4);
assert.ok(goal,'upper landing');
assert.equal(table.heightAt(goal.x,goal.z),0);
assert.ok(table.upperAt(goal.x,goal.z,goal.y));
assert.ok(table.reachableLayer(start.x,start.z,start.y,goal.x,goal.z,goal.y));
const nav=new SquadNavigator();nav.setPathTable(table);
const squad={id:1,type:'assault',mobKind:0,leaderUid:1,members:new Map([[1,{...start}]])},lead=squad.members.get(1);
const core=new SquadCore(1,'melee',{report(){},alive:()=>1});
const bridge=new EngineBridge({player:()=>start,ship:()=>goal,squads:()=>[],assault:()=>true,
 groundHeight:(x,z,y)=>map.surfaceHeightAtFor(x,z,y??0),emit:(_id,o)=>core.accept(o)});
assert.ok(bridge.send(1,'assault',goal,.01,{kind:'patrol',force:true}));
assert.equal(bridge.writer.store.get(1).order.target.y,15);
const ports={ensurePath:(st,sq,now)=>nav.ensurePath(null,sq,st,now),leaderTarget:(st,sq,x,z)=>nav.routeCursor(st,x,z,sq.members.get(1).y),
 mobTactics:()=>null,fireAllowed:()=>true,applyDirective(){}};
core.drive(squad,.01,ports);
const state=core.state;
assert.equal(state.order.target.y,15);
assert.ok(state.corridor?.length);
assert.ok(state.corridor.some(p=>p.layer==='roof'));
assert.equal(state.corridor.at(-1).y,15);
console.log('route',state.corridor.map(p=>[Math.round(p.x-start.x),Math.round(p.z-start.z),p.y,p.layer,p.climb]));
setSteerTable({scoreAt:()=>null,canStep:(x,z,dx,dz,y)=>table.layerForLeg(x,z,y,x+dx*4,z+dz*4).canStep(x,z,dx,dz),
 canTraverse:(x,z,tx,tz,y)=>canSegment(table.layerForLeg(x,z,y,tx,tz),x,z,tx,tz).ok,
 climbRunAt:(x,z,dx,dz,y)=>table.layerForLeg(x,z,y,x+dx*4,z+dz*4).climbRunAt(x,z,dx,dz)});
const p=new AgentPool();p.count=1;p.swarmUid[0]=1;p.scale[0]=.6;p.x[0]=start.x;p.y[0]=start.y;p.z[0]=start.z;
let reached=false,maxY=0;const visited=new Set();
for(let i=1;i<4000;i++){
 const now=i*.05;
 Object.assign(lead,{x:p.x[0],y:p.y[0],z:p.z[0]});
 nav.ensurePath(null,squad,state,now);
 const q=nav.movement(1,false,p.x[0],p.z[0],squad,state,now,p.y[0]);
 if(q||p.core[0].climbing){
 const x=p.x[0],y=p.y[0],z=p.z[0], dx=(q?.goal.x??x)-x,dz=(q?.goal.z??z)-z,d=Math.hypot(dx,dz);
 const step=p.stepAgent(0,dx/(d||1),dz/(d||1),p.core[0].climbing?3:Math.min(3,d/.05),.05,now,q?.goal.climb,q?.goal.climbPt);
 const tx=x+step.dx,tz=z+step.dz;
 if(nav.validLanding(x,z,tx,tz,q?.goal,false,y)){p.x[0]=tx;p.z[0]=tz;if(step.landed)nav.forceRepath(1);}else p.y[0]=y;
 }
 const y=p.y[0];maxY=Math.max(maxY,y);
 for(let k=0;k<stairs.length;k++)if(Math.hypot(stairs[k].x-p.x[0],stairs[k].z-p.z[0])<2&&Math.abs(stairs[k].y-y)<2)visited.add(k+1);
 if(Math.hypot(p.x[0]-goal.x,p.z[0]-goal.z)<.7&&Math.abs(y-15)<.3){reached=true;break;}
 if(i%400===0)console.log('step',i,p.x[0]-start.x,p.z[0]-start.z,y,'goal',q?.goal,'next',state.followIdx);
}
console.log('actual enemy movement', {reached,maxY,visited:[...visited],position:[p.x[0],p.y[0],p.z[0]],target:goal});
assert.ok(reached,'ground enemy must actually reach the upper level');
assert.ok(visited.size>=7,'must advance through real stairs');
// Same XZ is not arrival when the layer differs. Execute a reverse route into the covered room.
const downstairs={...goal,y:0};
Object.assign(lead,{x:p.x[0],y:p.y[0],z:p.z[0]});
const down=stateFromOrder(1,{kind:'march',state:'assault',source:'engine',target:downstairs,seq:2,ttl:0},null,201,0);
nav.ensurePath(null,squad,down,201);
assert.ok(down.corridor?.some(p=>p.layer==='roof')&&down.corridor?.some(p=>p.layer==='floor'));
console.log('down route', down.corridor);let descended=false;const descending=new Set();
for(let i=1;i<4000;i++){
 const now=201+i*.05;
 Object.assign(lead,{x:p.x[0],y:p.y[0],z:p.z[0]});
 nav.ensurePath(null,squad,down,now);
 const q=nav.movement(1,false,p.x[0],p.z[0],squad,down,now,p.y[0]);
 if(q||p.core[0].climbing){
 const x=p.x[0],y=p.y[0],z=p.z[0], dx=(q?.goal.x??x)-x,dz=(q?.goal.z??z)-z,d=Math.hypot(dx,dz);
 const step=p.stepAgent(0,dx/(d||1),dz/(d||1),p.core[0].climbing?3:Math.min(3,d/.05),.05,now,q?.goal.climb,q?.goal.climbPt);
 const tx=x+step.dx,tz=z+step.dz;
 if(nav.validLanding(x,z,tx,tz,q?.goal,false,y)){p.x[0]=tx;p.z[0]=tz;if(step.landed)nav.forceRepath(1);}else p.y[0]=y;
 }
 for(let k=0;k<stairs.length;k++)if(Math.hypot(stairs[k].x-p.x[0],stairs[k].z-p.z[0])<2&&Math.abs(stairs[k].y-p.y[0])<2)descending.add(k+1);
 if(Math.hypot(p.x[0]-downstairs.x,p.z[0]-downstairs.z)<.7&&Math.abs(p.y[0])<.3){descended=true;break;}
}
console.log('reverse path to same XZ interior', {descended,descending:[...descending],position:[p.x[0],p.y[0],p.z[0]]});
assert.ok(descended);assert.ok(descending.size>=7);
// Only a local upper view is invalidated when the real persisted roof ledger changes.
const up=table.upperAt(goal.x,goal.z,15);assert.ok(up);
const gen=up.table.gen,before=table.gen;
const cx=Math.floor(goal.x/60),cz=Math.floor(goal.z/60),idx=(Math.floor(goal.z/4)-cz*15)*15+Math.floor(goal.x/4)-cx*15;
assert.ok(map.breachRoof(cx,cz,idx));
assert.equal(table.upperAt(goal.x,goal.z,15),null);
assert.ok(!up.table.canStand(goal.x,goal.z));assert.equal(up.table.gen,gen+1);assert.equal(table.gen,before);
assert.equal(table.reachableLayer(start.x,start.z,0,goal.x,goal.z,15),false);
console.log('PASS actual engine command, castle stair in both directions, same XZ different layers, local roof breach invalidation');
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'castle-stair-nav').slice(0,2000));process.exitCode=1;}
