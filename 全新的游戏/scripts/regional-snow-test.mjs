// node scripts/regional-snow-test.mjs
import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import {SnowField,SNOW} from './src/services/map/SnowField';
import {RasterMap} from './src/services/map/RasterMap';
import {IceFooting} from './src/systems/player/IceFooting';
import {CombatSystem} from './src/systems/combat/CombatSystem';
import {blizzardAt} from './src/systems/world/Blizzard';
import {addStaticObstacleRect,removeStaticObstacle} from './src/services/physics/StaticObstacleRegistry';
const close=(x,y,tolerance=1e-6)=>assert.ok(Math.abs(x-y)<tolerance,[x,y].join(' vs '));
const chunk=(cx,cz,high)=>({chunkX:cx,chunkZ:cz,blockTypes:new Uint8Array(225).fill(high?14:11),
  groupKey:high?'kjerag':'rim',landform:true,heights:new Float32Array(225)});
const cd=chunk(-1,-1,true),north=chunk(-1,-2,true),valley=chunk(0,-1,false);
let roof=false,ground=3,water=false;
const map={worldSeed:417,getChunkData:(a,b)=>a===-1&&b===-1?cd:a===-1&&b===-2?north:a===0&&b===-1?valley:undefined,
  underRoof:()=>roof,surfaceHeightAtFor:(x,z,y)=>ground,iceLevel:()=>water?3:undefined};
const snow=new SnowField(map);
const at=(x=-10,z=-10)=>snow.depthAt(x,z,3);
const shot=(x,z,y=3)=>snow.shoot({x,y:y+1,z},{x,y,z},true);
assert.equal(at(),0);
snow.active=true;snow.beginDay(1);
const start=at();
assert.ok(start>.01&&at(10)===0);
snow.advance(60,0);const gentle=at();
assert.ok(gentle>start&&at(10)===0);
snow.advance(60,1);
assert.ok(at()-gentle>3*(gentle-start)&&at(10)>.09);
const land=at(10),mountain=at();
snow.advance(20,0);
assert.ok(at(10)>0&&at(10)<land&&at()>=mountain);
const v=at(10);shot(10,-10);
assert.ok(at(10)<v);
snow.advance(140,0);assert.equal(at(10),0);
assert.ok(at()>=mountain&&at()<=SNOW.maxDepth);
snow.advance(8,1);assert.ok(at(10)>0);
assert.equal(snow.loss(10,-10),0);
for(let i=0;i<3;i++)shot(-10,-10);
assert.ok(at()<.001);
const pages=snow.footprintPages;
assert.equal(shot(-10,-10),undefined);
assert.equal(snow.footprintPages,pages);
snow.advance(160,0);assert.ok(at()>.04);
snow.beginDay(1);assert.ok(snow.footprintPages>0);
snow.beginDay(2);assert.equal(snow.footprintPages,0);close(at(),start);
assert.equal(snow.wind,0);assert.equal(snow.mountain,0);
snow.advance(0,1);assert.equal(snow.wind,0);
const miss=snow.shoot({x:-22,y:4.1,z:-10},{x:-3,y:4,z:-10},false);
assert.equal(miss,undefined);assert.equal(snow.footprintPages,0);
const grazed=snow.shoot({x:-11,y:3.066,z:-10},{x:-9.4,y:3.066,z:-10},false);
assert.ok(grazed&&grazed.x< -9.4&&snow.loss(-10,-10)>.01&&at()>0);
const shallow=at();shot(-10,-10);
assert.ok(at()<shallow&&at()>=0);
assert.equal(snow.loss(-9,-10),0);
assert.ok(snow.pageVersion(-3,-3)>0&&snow.pageVersion(-4,-3)===0);
shot(-12,-12);assert.ok(snow.pageVersion(-4,-4)>0&&snow.cellVersion(-4,-4,15)>0);
shot(-21,-60);
assert.ok(snow.loss(-21,-59.9375)>0&&snow.loss(-21,-60.0625)>0);
snow.reset();roof=true;
assert.equal(at(),0);assert.equal(snow.sample(-10,-10,3),undefined);
assert.equal(shot(-10,-10),undefined);roof=false;
cd.blockTypes.fill(2);assert.equal(at(),0);assert.equal(snow.sample(-10,-10,3),undefined);
cd.caveCap=new Float32Array(225).fill(5);
assert.equal(at(),0);assert.ok(snow.depthAt(-10,-10,5)>0);
delete cd.caveCap;
cd.blockTypes.fill(4);assert.equal(at(),0);water=true;
assert.ok(at()>0&&snow.sample(-10,-10,3)?.ice);water=false;
cd.blockTypes.fill(14);
const player={position:{x:-16,y:3.1,z:-6},controller:{isAirborne:()=>false}};
const walk=(x,z,air=false)=>snow.walk(player,{x,y:3.1,z},!air);
walk(-16,-6);assert.ok(walk(-14.4,-6));
assert.ok(snow.loss(-15.23,-6.11)>.005&&snow.loss(-14.46,-5.89)>.005);
const still=snow.revision;for(let i=0;i<500;i++)walk(-14.4,-6);
walk(-13,-6,true);walk(-12,-6);walk(-2,-6);assert.equal(still,snow.revision);
snow.reset();walk(-15,-10);
assert.ok(!snow.walk(player,{x:-14,y:7,z:-10},true));assert.equal(snow.footprintPages,0);
snow.reset();
const drive=(x,options={})=>{
  const f=new IceFooting(()=>options.random??.06);
  const dt=1/(options.hz??60),p={x,y:3,z:-24};
  let fell=false,first=0,peak=0,slide=0,frames=0;
  for(let i=0;i<3/dt;i++){
    p.y=3+at(p.x,p.z);
    const move=f.move(snow,p,dt,1,0,7.5,options.axis??1,!!options.slow,!!options.lock);
    if(!move)continue;
    if(f.fallen){if(!fell)first=p.x-x;fell=true;peak=Math.max(peak,f.pose);frames++;}
    if(!options.wall)p.x+=move.speed*move.x*dt;
  }
  for(let i=0;i<1/dt;i++){
    const move=f.move(snow,p,dt,0,0,7.5,0,false,false);
    if(move)slide+=move.speed*dt;
  }
  return {fell,first,frames,peak,slide,x:p.x};
};
const normal=drive(-34);
assert.ok(normal.fell&&normal.first>2&&normal.peak>.95&&normal.frames>=52&&normal.frames<63&&normal.slide>.3);
assert.ok(!drive(-34,{slow:true,random:0}).fell&&!drive(-34,{axis:.36,random:0}).fell);
assert.ok(!drive(-34,{lock:true,random:0}).fell&&!drive(-34,{wall:true,random:0}).fell);
assert.ok(!drive(-34,{random:.999}).fell);
close(drive(-34,{hz:30}).first,drive(-34,{hz:144}).first,.43);
assert.ok(!drive(10).fell);
snow.advance(50,1);assert.ok(drive(10).fell);roof=true;assert.ok(!drive(10).fell);roof=false;
snow.advance(1,0);assert.ok(!drive(10).fell);
snow.reset();
// Sustained fire across more tiles than the memory budget. Querying distant
// snow must never allocate impressions or keep evicted ones alive.
const wide=new SnowField({...map,getChunkData:()=>cd});
wide.active=true;wide.beginDay(1);
for(let i=0;i<=SNOW.maxPages;i++){
  const x=2+i*4;
  assert.ok(wide.depthAt(x,2,3)>0);
  assert.equal(wide.footprintPages,i);
  assert.ok(wide.shoot({x,y:4,z:2},{x,y:3,z:2},true));
}
assert.equal(wide.footprintPages,SNOW.maxPages);
assert.equal(wide.bytes,SNOW.maxPages*(4*SNOW.grid*4*SNOW.grid*4+25*4));
assert.equal(wide.loss(2,2),0);assert.ok(wide.loss(2+SNOW.maxPages*4,2)>0);
wide.beginDay(2);assert.equal(wide.bytes,0);
const hitLog=[],seen=[],pools=[];
let pos={x:-5,y:2,z:-7};
const bullet=(camp,start)=>({camp,entity:{rigidBody:{handle:1}},prevPhysPos:start,isActive:true,sweepEndH:{h:null},
  hitRadius:.05,damageAtHit:()=>2,clearWeakAim(){},takeDawnBurst:()=>false});
const c=new CombatSystem({physics:{getPosition:()=>pos,setPosition(){},getLinearVelocity:()=>({x:0,y:-5,z:0}),setLinearVelocity(){}},
  allBulletPools:pools,terrainHeightAt:()=>3,swarm:{count:0},onSceneContact:(a,b)=>seen.push(b),
  chunks:{resolveImpact(){return {water:'none'}},queueBulletImpact(){}},spawnItemDrops(){},
  agitateWaterNear(){},onSnowContact:(a,b,impact)=>{hitLog.push({a,b,impact});snow.shoot(a,b,impact)}});
const b=bullet('enemy',{x:-8,y:3.1,z:-7});
pools.push({forEachActive:fn=>fn(b)});
c.updateGroundHits();
assert.equal(hitLog.length,1);assert.equal(seen.length,0);assert.equal(hitLog[0].a.x,-8);
assert.ok(hitLog[0].b.x< -7);assert.equal(snow.loss(-6,-7),0);
pos={x:-6,y:3.09,z:-9};
b.prevPhysPos={x:-11,y:3.09,z:-9};b.hitStaticByPhysics=true;
c.resolveBulletHit({self:b,other:null,point:{x:-9,y:3.09,z:-9},staticKind:'structure',damage:1});
c.updateGroundHits();
assert.equal(hitLog.length,2);assert.equal(hitLog[1].impact,false);
assert.ok(snow.loss(-10,-9)>0);assert.equal(snow.loss(-7,-9),0);
pos={x:-4,y:3.04,z:-11};b.prevPhysPos={x:-9,y:3.04,z:-11};c.updateGroundHits();
assert.equal(hitLog.length,3);assert.ok(snow.loss(-7,-11)>0);
const raster=new RasterMap(417);raster.beginDay(5);raster.snow.active=true;
for(let a=4;a<=6;a++)for(let b=13;b<=15;b++)raster.ensureData(a,b);
const save=JSON.stringify(raster.exportPersistState());
const wx=350,wz=852,wy=raster.surfaceHeightAt(wx,wz);
assert.equal(wy,62);
const layer=raster.snow.sample(wx,wz,wy);
assert.ok(layer?.high&&layer.ice&&layer.depth>.05);
close(raster.standingHeightAt(wx,wz,wy),wy+layer.depth);
close(raster.placementHeightAt(wx,wz,wy),wy);
addStaticObstacleRect(90017,wx,wy+2.6,wz,2,2,.2,0,true,false,false,true,true);
assert.equal(raster.snow.sample(wx,wz,wy),undefined);
close(raster.standingHeightAt(wx,wz,wy),wy);
removeStaticObstacle(90017);
raster.snow.shoot({x:wx,y:wy+2,z:wz},{x:wx,y:wy,z:wz},true);
assert.ok(raster.standingHeightAt(wx,wz,wy)<wy+.001);
assert.equal(JSON.stringify(raster.exportPersistState()),save);
for(let i=0;i<1540;i++)raster.snow.advance(.1,blizzardAt(i*.1).wind);
assert.ok(raster.snow.mountain>.30&&raster.snow.lowland>.19);
raster.beginDay(5);assert.ok(raster.snow.mountain>.29);
raster.beginDay(6);close(raster.snow.depthAt(wx,wz,wy),layer.depth);
assert.equal(raster.snow.footprintPages,0);assert.equal(JSON.stringify(raster.exportPersistState()),save);
console.log('PASS accumulation, tracks, real height, coverage, melting, ice, shelter, distance risk, clipped bullets and no persistence',
  {firstFall:normal.first,slide:normal.slide,initial:layer.depth});
`;
const result=await build({stdin:{contents:source,loader:'ts',resolveDir:process.cwd()},bundle:true,write:false,
  format:'esm',platform:'node',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'}});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}
catch(e){
  const line=Number(e.stack.match(/:(\d+):\d+\n/)?.[1]);
  if(line)console.error(result.outputFiles[0].text.split('\n').slice(line-2,line+1).join('\n'));
  console.error(e.stack.replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'snow-test').slice(0,1100));process.exitCode=1}