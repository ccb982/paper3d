// node scripts/regional-lava-test.mjs [--bench]
import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import * as T from 'three';
import {RasterMap,chunkKeyOf} from './src/services/map/RasterMap';
import {PlantEnvironment} from './src/services/map/decor/PlantEnvironment';
import {LAVA,LavaField} from './src/services/map/LavaField';
import {LavaSurface} from './src/services/map/LavaSurface';
import {VolcanicEncounter} from './src/modes/world/VolcanicEncounter';
import {SceneFirePool} from './src/services/fx/SceneFirePool';
import {addStaticObstacleRect,removeStaticObstacle} from './src/services/physics/StaticObstacleRegistry';

function landscape(surface=(x,z)=>0){
  const blockTypes=new Uint8Array(225).fill(11),reserved=new Uint8Array(225);
  const chunk={landform:true,presetKey:'impact',groupKey:'siesta',blockTypes,building:{reserved}};
  return {worldSeed:417,getChunkData:()=>chunk,surfaceHeightAt:surface,levelAtWorld:()=>2,underRoof:()=>false};
}
const quiet=()=>{};
const at=(field,x,z)=>field.hotAt(x,field.map.surfaceHeightAt(x,z),z);
{
  const m=landscape(),c=m.getChunkData(),f=new LavaField(m,quiet);
  c.presetKey='abyss';assert.equal(f.breach(1,1),false);
  c.presetKey='impact';c.blockTypes[0]=4;assert.equal(f.breach(1,1),false);
  c.blockTypes[0]=11;c.building.reserved[0]=1;assert.equal(f.breach(1,1),false);
  c.building.reserved[0]=0;m.underRoof=()=>true;assert.equal(f.breach(1,1),false);
  m.underRoof=()=>false;
  assert.equal(f.breach(1,1,6),false,'wall hit above the floor');
  c.chestSites=new Uint8Array(225);c.chestSites[0]=1;assert.equal(f.breach(1,1),false);
  c.chestSites[0]=0;
  assert.ok(f.breach(1,1));assert.ok(!f.breach(1,1)&&!f.breach(2,2));
  f.advance(LAVA.delay-.01);assert.ok(!f.cells.size);
  f.advance(.01);assert.ok(at(f,1.5,1.5));
  assert.ok(!f.hotAt(1.5,2,1.5)&&!f.hotAt(1.5,-2,1.5));
  f.advance(3);assert.ok(f.cells.size>20&&at(f,3.5,1.5));
  m.getChunkData=()=>undefined;f.advance(.25);assert.ok(!f.active);
}
{
  // Equal results at different render cadences, including a negative chunk boundary.
  const signature=steps=>{
    const f=new LavaField(landscape(),quiet);f.breach(-60.5,-60.5);
    for(let i=0;i<steps;i++)f.advance(4/steps);
    assert.ok(at(f,-59.5,-59.5));
    return Array.from(f.cells.values(),a=>[a.x,a.z,a.volume,a.heat]);
  };
  assert.deepEqual(signature(240),signature(92));
  assert.deepEqual(signature(32),signature(1));
}
{
  const terrain=landscape((x,z)=>-.24*x);
  const f=new LavaField(terrain,quiet);
  f.breach(.5,.5);f.advance(4);
  const xs=[...f.cells.values()].filter(c=>c.fill>.6).map(c=>c.x);
  assert.ok(Math.max(...xs)>3&&Math.max(...xs)>-Math.min(...xs)+2);
  for(const barrier of [2,-4]){
    const m=landscape(x=>x>=2?barrier:0),pool=new LavaField(m,quiet);
    pool.breach(.5,.5);pool.advance(8);
    assert.ok(![...pool.cells.values()].some(a=>a.x>=2),'jumped a cliff');
  }
  const bank=landscape();
  const base=bank.getChunkData();bank.getChunkData=(x,z)=>x<0?base:undefined;
  const cut=new LavaField(bank,quiet);cut.breach(-.5,.5);cut.advance(8);
  assert.ok(![...cut.cells.values()].some(a=>a.x>=0),'generated beyond a stream boundary');
  addStaticObstacleRect(5001,2,.81,0,.065,26,.81,0);
  try{
    const pool=new LavaField(landscape(),quiet);
    pool.breach(.5,.5);pool.advance(8);
    assert.ok(![...pool.cells.values()].some(a=>a.x>=2),'passed through a wall');
  }finally{removeStaticObstacle(5001);}
}
{
  const scene=new T.Scene(),map=landscape(),pool=new LavaField(map,quiet);
  const layer=new LavaSurface(pool,scene);
  for(let i=0;i<LAVA.outlets;i++)assert.ok(pool.breach(i*15+.5,.5));
  assert.ok(!pool.breach(-19,.5));
  let peak=0;
  for(let i=0;i<200;i++){
    pool.advance(.125);layer.update();
    assert.ok(pool.cells.size<=LAVA.cap&&scene.children.length<=1);
    peak=Math.max(pool.cells.size,peak);
    const g=layer.mesh.geometry;
    if(layer.mesh.parent){
      assert.ok(g.drawRange.count<=g.index.count&&Number.isFinite(g.boundingSphere.radius));
      assert.ok(g.attributes.position.data.array.every(Number.isFinite));
    }
  }
  assert.equal(peak,LAVA.cap);assert.ok(!pool.active&&!layer.mesh.parent);layer.dispose();
  console.log('peak',peak,'cells, at most one lava mesh');
}
{
  const mk=(kind='enemy')=>({hp:180,position:{x:.5,y:0,z:.5},entity:{kind},camp:kind,lifeState:'active',
    defense:999,blockRate:1,dodgeRate:1,onTakeDamage(n){this.hp-=n;}});
  const player=mk('player'),foe=mk(),ally=Object.assign(mk('decoration'),{camp:'ally',slotIndex:1}),
    drone=Object.assign(mk(),{airborne:true}),jump=Object.assign(mk(),{controller:{isAirborne:()=>true}}),
    asleep=Object.assign(mk(),{tierStashed:true}),ship=mk('ship'),item=mk('item'),
    boss=Object.assign(mk('decoration'),{footContacts:()=>[foe.position,ally.position]});
  const actors=[player,foe,ally,boss,drone,jump,asleep,ship,item],agent=[180,180,180,180],flags=[];
  const w={scene:new T.Scene(),raster:landscape(),player,fires:new SceneFirePool(),notice:quiet,chunks:{},
    entities:{fillBasesInto(o){o.length=0;o.push(...actors);}},
    swarm:{count:4,pool:{isAir:[0,1,0,0]},agentAlive:i=>i!==2,agentX:i=>i===3?19.5:.5,agentY:()=>0,agentZ:()=>.5,
      damageAgent(i,n,ambient){assert.ok(ambient);agent[i]-=n;}}};
  const v=new VolcanicEncounter(w,{vent(x,y,z,kind){flags.push(kind);}});
  v.breach(.5,.5);v.scan(.74,false);assert.equal(player.hp,180);
  v.scan(.51,false);assert.deepEqual(actors.map(e=>e.hp),[171,171,171,171,180,180,180,180,180]);
  assert.deepEqual(agent,[171,180,180,180]);
  v.present();assert.equal(w.scene.children.length,1);
  foe.position.x=12;v.scan(.5,false);assert.equal(foe.hp,171);assert.equal(player.hp,162);
  v.scan(21,false);v.present();const after=agent[0];v.scan(5,false);assert.equal(agent[0],after);
  assert.ok(!v.field.active&&!w.scene.children.length);
  assert.ok(['pressure','eruption','lava','cooling'].every(k=>flags.includes(k)));
  v.scan(.1,true);assert.ok(flags.includes('kindle')&&!w.fires.size);
  v.scan(.9,true);assert.equal(w.fires.burningCount,1);
  w.fires.update(5,null);assert.equal(w.fires.burningCount,0);
  v.clear();w.fires.clear();assert.equal(w.scene.children.length,0);
}
{
  const m=new RasterMap(417);
  for(let cx=-3;cx<1;cx++)for(let cz=4;cz<=7;cz++)m.ensureData(cx,cz);
  const x=-50.5,z=346.5,field=new LavaField(m,quiet);
  m.snow.active=true;m.beginDay(1);m.snow.advance(60,1);
  m.digCells(-1,5,[{lx:9,lz:46}]);assert.equal(field.breach(x,z),false);
  m.digCells(-1,5,[{lx:9,lz:46}]);assert.ok(field.breach(x,z));
  const y=m.surfaceHeightAt(x,z);
  assert.ok(m.snow.depthAt(x,z,y)>.04);
  field.advance(2);assert.equal(m.snow.depthAt(x,z,y),0);
  assert.ok(at(field,x,z)&&m.snow.depthAt(x+7,z,y)>.04);
  const tree={x,y,z,cx:-1,cz:5,index:1,key:'young_tree',h:4},rock={...tree,index:2,key:'depleted_crystal'};
  const high={...tree,index:3,y:y+8};
  const veg=new PlantEnvironment(new T.Scene(),m,new Map([[chunkKeyOf(-1,5),[tree,rock,high]]]));
  veg.lavaContact(field);
  assert.ok(tree.burn>0&&tree.unavailable&&!rock.burn&&!high.burn);
  veg.dispose();
  field.advance(25);assert.equal(field.active,false);
  m.beginDay(2);m.snow.active=false;
  if(process.argv.includes('--bench')){
    const bench=(count)=>{
      const spots=[];
      for(let j=343;j<377&&spots.length<count;j+=11)for(let i=-54;i<-13&&spots.length<count;i+=11){
        const y=field.open(i+.5,j+.5);if(!Number.isFinite(y))continue;
        m.digCells(-1,Math.floor(j/60),[{lx:i+60,lz:j%60,layers:2}]);spots.push([i+.5,j+.5]);
      }
      assert.equal(spots.length,count);
      const samples=[],sim=[],geometry=[],scene=new T.Scene(),layer=new LavaSurface(field,scene);
      let peak=0;
      for(let round=0;round<6;round++){
        field.clear();for(const [x,z] of spots)assert.ok(field.breach(x,z));
        for(let i=0;i<136;i++){
          const start=performance.now();field.advance(.125);const mid=performance.now();
          layer.update();const end=performance.now();peak=Math.max(peak,field.cells.size);
          if(round&&field.cells.size){samples.push(end-start);sim.push(mid-start);geometry.push(end-mid);}
        }
      }
      const avg=a=>+(a.reduce((s,n)=>s+n,0)/a.length).toFixed(3);
      samples.sort((a,b)=>a-b);
      console.log('CPU ms per 125ms step (live terrain, no draw or combat)',{count,peak,sim:avg(sim),geometry:avg(geometry),
        total:avg(samples),p95:+samples[Math.floor(samples.length*.95)].toFixed(3),samples:samples.length});
      layer.dispose();field.clear();
    };
    bench(1);bench(6);
  }
}
console.log('PASS lava flow, cliffs, wall, damage, air exemption, snow melt, lifetime and limits');
`;
const out=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',platform:'node',
  loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));}
catch(e){
  const line=Number(/:(\d+):\d+/.exec(e.stack)?.[1]);
  console.error(String(e),line?out.outputFiles[0].text.split('\n')[line-1]:'');
  process.exitCode=1;
}
