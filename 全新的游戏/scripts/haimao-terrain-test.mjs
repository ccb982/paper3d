// node scripts/haimao-terrain-test.mjs
import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {SceneAdapter} from './src/boss/haimao/sceneAdapter';
import {RasterMap} from './src/services/map/RasterMap';
import {landformForChunk} from './src/services/map/WorldLandforms';
import {TerrainWindow} from '@haimao/terrain';
import {METRES_PER_GAME_UNIT as unit} from '@haimao/contract';
import {GroundSupport,canStand,needsJump} from '../stickman-lab-v3/src/core/chase/groundSupport';
import {jumpArc} from '../stickman-lab-v3/src/core/chase/jumpRoute';
import {CombatArena} from '../stickman-lab-v3/src/core/combat/combatArena';
const eps=1e-4,close=(a,b,msg)=>assert.ok(Math.abs(a-b)<eps,msg+': '+a+' != '+b);
function windowAt(adapter,p){
 const t=new TerrainWindow();
 const r=adapter.read(0,p,p,p,{x:1,z:0},true,true);
 t.patch(r.near,r.far);return t;
}
for(const y of [0,-18,38]){
 const p={x:10005.25,y,z:-503.75};
 const t=windowAt(new SceneAdapter(p,()=>y),p);
 const support=new GroundSupport();support.reset(t,{x:0,z:0});
 close(support.y,y*unit,'positive or negative floor');
 assert.ok(canStand(t,{x:0,y:y*unit,z:0}));
 assert.equal(needsJump(t,{x:0,y:y*unit,z:0},{x:1,y:y*unit,z:0}),false);
}
// 0.5 game seconds elapsed while the worker has only 0.1s of physics budget.
const p0={x:0,y:0,z:0}, a0=new SceneAdapter(p0,()=>0);
a0.read(0,p0,p0,p0,{x:1,z:0},true,true);
const motion=a0.read(.1,p0,{...p0,x:3.75},p0,{x:1,z:0},true,true,.5);
assert.ok(Math.abs(motion.player.vx/unit-7.5)<.06,'actual observation velocity, not capped physics delta');
console.log('PASS sparse worker observation velocity',motion.player.vx/unit);
const origin={x:0,y:-5,z:0};
const slope=x=>-5+x*.18;
const t=windowAt(new SceneAdapter(origin,x=>slope(x)),origin);
const support=new GroundSupport();support.reset(t,{x:0,z:0});
const foot=(x,z)=>({contact:true,fz:340,supportPolygon:[{x:x-.07,z:z-.04},{x:x+.07,z:z-.04},{x:x,z:z+.04}]});
for(let i=1;i<=480;i++){
 const x=i*.002;
 support.follow(t,{x,z:0},[foot(x,-.08),foot(x,.08)]);
 support.advance(.01);
}
assert.ok(support.standingY>-5*unit,'continuous slope did not lift support');
assert.ok(Math.abs(support.y-t.heightAt(.96,0))<.055,'slope smoothing lags');
for(let i=0;i<100;i++)support.advance(.01);
close(support.y,support.standingY,'smooth tracking settled');
assert.ok(canStand(t,{x:.5,z:0,y:t.heightAt(.5,0)}));
const stair=windowAt(new SceneAdapter(origin,x=>x<2?-5:-3),origin);
assert.ok(needsJump(stair,{x:0,z:0,y:-5*unit},{x:5*unit,z:0,y:-3*unit}));
console.log('PASS flat elevated, negative altitude, slope follow, step jump discrimination');
const wallOrigin={x:0,y:0,z:0};
const wall=windowAt(new SceneAdapter(wallOrigin,x=>x>=8?6:0),wallOrigin);
assert.equal(wall.wallClear(2*unit,0,0),true);
assert.equal(wall.wallClear(4*unit,0,0),false);
assert.equal(wall.wallClear(12*unit,0,6*unit),false);
assert.equal(wall.wallClear(14*unit,0,6*unit),true);
assert.equal(wall.segmentBlocked({x:4*unit,z:-4*unit},{x:4*unit,z:4*unit}).blocked,true);
assert.equal(canStand(wall,{x:4*unit,y:0,z:0}),false);
assert.equal(wall.bodyVolumeClear(4*unit,0,0,1.8),false);
assert.equal(wall.bodyVolumeClear(4*unit,0,7*unit,7*unit+1.8),true);
assert.ok(wall.nearestSafe(7*unit,0,0).x/unit<=3);
assert.ok(t.wallClear(.5,0,t.heightAt(.5,0)),'continuous slope not a wall');
console.log('PASS 5m wall band on both sides, path, landing, airborne clearance and slope');
const caveOrigin={x:0,y:-20,z:0};
const fake=new SceneAdapter(caveOrigin,(x,z,y)=>y>0?15:-20,(x,z)=>({ground:-20,roof:15,ceiling:12}));
const roofWindow=windowAt(fake,caveOrigin);
close(roofWindow.heightAt(0,0),-20*unit,'inside cave never snaps roof');
close(roofWindow.heightAtFor(0,0,15*unit),15*unit,'player on roof layer');
assert.ok(roofWindow.lineOfSight({x:-1,z:0,y:-10*unit},{x:1,z:0,y:-10*unit},.01).visible);
assert.ok(!roofWindow.lineOfSight({x:-1,z:0,y:-10*unit},{x:1,z:0,y:18*unit},.01).visible,'roof occlusion');
assert.equal(jumpArc(roofWindow,{x:-1,z:0,y:-20*unit},{x:1,z:0,y:15*unit}),Infinity);
roofWindow.setReference(15*unit);close(roofWindow.heightAt(0,0),15*unit,'roof support retained');
assert.ok(canStand(roofWindow,{x:0,z:0,y:15*unit}));
const arena=new CombatArena({groundAt:(x,z,y)=>roofWindow.heightAtFor(x,z,y??15*unit),autoRespawn:false});
const victim=arena.spawnExternalTarget({x:1,z:0,hp:100,radius:.05});victim.y=-20*unit;victim.height=.2;
const owner={x:0,z:0,y:16*unit},lock={id:victim.id,origin:owner};
const bomb=arena.spawnBomb(owner,{x:1,z:0},lock),wave=arena.spawnSwordWave(owner,{x:1,z:0},lock);
close(bomb.ty,-20*unit+.16,'bomb aim on actual lower layer');
close(wave.ty,-20*unit+.104,'wave aim on actual lower layer');
const seed=745;const map=new RasterMap(seed);
let region;
for(let i=-50;i<=50;i++){const a=landformForChunk(seed,i*4,-4,15);if(a?.kind==='cave'){region=a;break;}}
assert.ok(region);
const cx=Math.floor(region.centerX/15),cz=Math.floor(region.centerZ/15);
map.ensureData(cx,cz);const cd=map.getChunkData(cx,cz);
let i=[...cd.caveCap.keys()].find(i=>Number.isFinite(cd.caveCap[i]));
const x=cx*60+(i%15)*4+2,z=cz*60+Math.floor(i/15)*4+2;
const floor=map.surfaceHeightAtFor(x,z,-Infinity),cap=cd.caveCap[i];
assert.ok(cap>floor);
const inside={x,y:floor,z};
const adapter=SceneAdapter.forRaster(inside,map);
const worker=windowAt(adapter,inside);
close(worker.heightAt(0,0),floor*unit,'real cave floor');
close(worker.heightAtFor(0,0,cap*unit),cap*unit,'real cave roof');
worker.setReference(cap*unit);close(worker.heightAt(0,0),cap*unit,'real standing roof');
const lost=new GroundSupport();lost.reset(worker,{x:0,z:0});
map.breachRoof(cx,cz,i);
const next=adapter.read(1,inside,inside,inside,{x:1,z:0},true,true);
worker.patch(next.near,next.far);
close(worker.heightAt(0,0),floor*unit,'destroyed roof removed');
const gone=windowAt(new SceneAdapter(caveOrigin,()=>-20),caveOrigin);
lost.follow(gone,{x:0,z:0},[foot(0,-.08),foot(0,.08)]);
assert.ok(lost.standingY<cap*unit,'old support layer was not released');
for(let i=0;i<300;i++)lost.advance(.01);
close(lost.y,-20*unit,'support drop converged');
console.log('PASS fake layered cave, roof LOS, real RasterMap cave and breach',{floor,cap});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-test').slice(0,1600));process.exitCode=1;}
