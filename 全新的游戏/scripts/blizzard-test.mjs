// node scripts/blizzard-test.mjs
import { build } from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {DisasterDirector, dailyDisaster} from './src/systems/world/DisasterDirector';
import {BLIZZARD, ColdState, blizzardAt} from './src/systems/world/Blizzard';
import {RasterMap} from './src/services/map/RasterMap';
import {buildFaceTable} from './src/services/map/FaceTable';
import {buildWaterSurface,worldBlockKey} from './src/services/map/WaterSurface';
import {CharacterClamp} from './src/systems/world/CharacterClamp';
import {SceneFirePool} from './src/services/fx/SceneFirePool';
import {winter} from './src/services/render/BlizzardWeather';
import {ImpactHaze} from './src/services/render/ImpactHaze';
import {SunCycle} from './src/services/render/SunCycle';
const seed=746,day=1,d=new DisasterDirector(seed,day,false);
assert.equal(d.plan?.kind,'blizzard');
assert.equal(new DisasterDirector(seed,day,true).finished,true);
assert.equal(dailyDisaster(745,day)?.kind,'meteor');
assert.equal(dailyDisaster(743,day),null);
let warnings=0;
const fail=()=>assert.fail('blizzards must not create meteor sites or impacts');
const advance=(t,p=.6)=>d.advance(t,p,fail,()=>warnings++,fail);
advance(5);advance(4,.02);assert.equal(warnings,0);
advance(1);advance(12);assert.equal(warnings,1);assert.equal(d.age,12);
assert.deepEqual(blizzardAt(12),{wind:0,snow:0,ice:0,solid:false});
assert.equal(blizzardAt(33).solid,false);
assert.equal(blizzardAt(40).solid,true);
assert.equal(blizzardAt(60).snow,1);
assert.equal(blizzardAt(133).solid,false);
advance(160);advance(100);
assert.equal(d.finished,true);assert.equal(d.strikes.length,0);assert.equal(warnings,1);
assert.deepEqual(blizzardAt(BLIZZARD.end),{wind:0,snow:0,ice:0,solid:false});
const times=[];
for(const kind of ['stationary','unit','player']){
  const cold=new ColdState(kind);
  let frozenAt=0,thawAt=0;
  for(let i=1;i<=1540;i++){
    const t=i/10;
    cold.step(.1,blizzardAt(t).wind,false);
    if(cold.frozen){
      assert.equal(cold.speed,0);
      if(!frozenAt)frozenAt=t;
    }else if(frozenAt&&!thawAt)thawAt=t;
  }
  times.push(frozenAt);assert.ok(frozenAt>20&&thawAt-frozenAt>=2);
  assert.equal(cold.speed,1);assert.equal(cold.remaining,0);
}
assert.ok(times[0]<times[1]&&times[1]<times[2]);
const player=new ColdState('player');
for(let i=0;i<1100;i++)player.step(.1,1,true);
assert.equal(player.speed,1);
for(let i=0;i<140;i++)player.step(.1,1,false);
assert.ok(player.speed>=.25&&player.speed<.5);
for(let i=0;i<34;i++)player.step(.1,1,false);
assert.ok(player.frozen);
for(let i=0;i<8;i++)player.step(.1,1,true);
assert.ok(!player.frozen);
const chain=new ColdState('player'),freezes=[];
for(let i=0;i<1500;i++){
 const loss=chain.step(.1,1,false);
 if(loss)freezes.push({loss,duration:chain.remaining});
}
assert.ok(freezes.length>=4);
for(let i=1;i<4;i++){assert.ok(freezes[i].loss>freezes[i-1].loss);assert.ok(freezes[i].duration>freezes[i-1].duration);}
assert.ok(freezes.every(s=>s.loss<=.15&&s.duration<=12));
const count=chain.freezeCount;
for(let i=0;i<51;i++)chain.step(.1,1,true);
assert.equal(chain.freezeCount,count-1);
assert.ok(!chain.frozen&&chain.speed===1);
for(let i=0;i<450;i++)chain.step(.1,1,true);
assert.equal(chain.freezeCount,0);
const fire=new SceneFirePool();
fire.ignite(15,2,1);
assert.ok(fire.warms(19,2,1));
assert.ok(!fire.warms(19,6,1)&&!fire.warms(22,2,1));
fire.clear();assert.ok(!fire.warms(19,2,1));
const map=new RasterMap(seed);
for(let x=4;x<=6;x++)for(let z=-6;z<=-4;z++)map.ensureData(x,z);
const source=map.chunkSource(5,-5),table=buildFaceTable(source,5,-5);
const {blockLevels}=buildWaterSurface(table,source);
const x=318,z=-294,bed=map.surfaceHeightAt(x,z);
const level=blockLevels.get(worldBlockKey(Math.floor(x/4),Math.floor(z/4)));
assert.equal(map.tileDefAt(x,z).genRole,'liquid');assert.ok(level-bed>1);
const actor={position:{x,z,y:bed},controller:{isAirborne:()=>false}};
const clamp=new CharacterClamp({player:actor,raster:map});
map.iceLevel=()=>undefined;
assert.equal(map.surfaceHeightAtFor(x,z,level),bed);
map.iceLevel=(bx,bz)=>blockLevels.get(worldBlockKey(bx,bz));
for(let i=0;i<25;i++)clamp.update(actor,.05);
assert.equal(actor.position.y,level);
assert.equal(map.surfaceHeightAt(x,z),bed);
map.iceLevel=undefined;
for(let i=0;i<25;i++)clamp.update(actor,.05);
assert.equal(actor.position.y,bed);
const sun=new SunCycle(),haze=new ImpactHaze();
sun.reset(12,50);
const seconds=sun.secondsToChange;
winter.value.set(1,1,1);
assert.ok(haze.sun(sun.current).intensityScale<sun.current.intensityScale*.4);
assert.notEqual(haze.sky(sun.sky,1).horizon,sun.sky.horizon);
winter.value.set(0,0,0);
assert.equal(haze.sun(sun.current),sun.current);
assert.equal(sun.secondsToChange,seconds);
console.log('PASS blizzard schedule, freezing, fire/shelter, walkable ice, solar clock and thaw',{times});
`;
const result=await build({stdin:{contents:code,loader:'ts',resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'blizzard-test').slice(0,1200));process.exitCode=1;}
