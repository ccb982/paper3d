// node scripts/terrain-routes-test.mjs [samples per kind and 325 variant]
import { build } from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import { landformForChunk, REGION_CHUNKS, LANDFORM_NAMES } from './src/services/map/WorldLandforms';
import { BLOCKS_PER_SIDE, BLOCK_SIZE } from './src/services/map/ChunkGenerator';
import { field325Corner } from './src/services/map/TerrainPresets';
import { RasterMap } from './src/services/map/RasterMap';
import { PassTable } from './src/systems/swarm/nav/PassTable';
import { FeasibilityPath } from './src/systems/swarm/nav/LongPath';
import { canSegment } from './src/systems/swarm/nav/LocalStep';
import { shipGroundSupport } from './src/services/ship/DockResolver';

const samples=Number(process.argv[2]||5), side=REGION_CHUNKS*BLOCKS_PER_SIDE;
const count={}, ascent={}, dirs=[[1,0],[-1,0],[0,1],[0,-1]];
let tested=0, high=0, ramps=0, blocked=0, caveFloors=0, paths=0;
function check(seed,rx,rz,force=false) {
  const cx=rx*REGION_CHUNKS,cz=rz*REGION_CHUNKS;
  const r=landformForChunk(seed,cx,cz,BLOCKS_PER_SIDE);
  const kind=r?.kind??'field325';
  const variant=(r?.ascent??kind)+(kind==='gorge'&&r?.hasRiver?'Wet':'')+(field325Corner(seed,rx,rz)?'+325':'');
  if(!force && (count[variant]??0)>=samples)return;
  const tag=[variant,seed,rx,rz].join('/');
  count[variant]=(count[variant]??0)+1;
  const map=new RasterMap(seed);
  for(let i=15;i>=0;i--)map.ensureData(cx+i%4,cz+Math.floor(i/4));
  const x0=rx*side,z0=rz*side;
  const X=i=>(x0+i%side+.5)*BLOCK_SIZE, Z=i=>(z0+Math.floor(i/side)+.5)*BLOCK_SIZE;
  const center=r?(r.centerZ-z0)*side+r.centerX-x0:7*side+7;
  const t=new PassTable(), radius=(side-1)*BLOCK_SIZE/2;
  t.build(map,X(0)+radius,Z(0)+radius,radius,true);
  const nav=new FeasibilityPath();nav.setTable(t);
  const base=t.regionAt(X(0),Z(0));
  assert.ok(base>=0,tag);
  const ring=[], cells=[], n=side*side;
  let top=0;
  for(let i=0;i<n;i++){
    const x=X(i),z=Z(i),h=t.heightAt(x,z);
    if(t.regionAt(x,z)!==base)assert.fail('no round trip '+JSON.stringify({tag,i,x,z,h,base,to:t.regionAt(x,z)}));
    if(h>t.heightAt(X(top),Z(top)))top=i;
    if(h>0)high++;
    if(i<side||i>=n-side||i%side===0||i%side===side-1)ring.push(i);
    if(r)cells.push(r.sample(Math.floor(x/BLOCK_SIZE),Math.floor(z/BLOCK_SIZE)));
    tested++;
  }
  ramps+=t.climbRuns.length;
  function route(a,b) {
    const path=[];
    let x=X(a),z=Z(a),length=0;
    assert.equal(nav.find(x,z,X(b),Z(b),path),'ok',tag);
    for(const p of path){
      assert.ok(canSegment(t,x,z,p.x,p.z).ok,'bad segment '+JSON.stringify({tag,x,z,p}));
      length+=Math.hypot(x-p.x,z-p.z);
      x=p.x;z=p.z;
    }
    assert.ok(Math.hypot(x-X(b),z-Z(b))<.001,tag);
    paths++;
    return length;
  }
  route(0,top);
  route(side-1,center);
  if(r?.foot){
    const entry=(r.foot.z-z0)*side+r.foot.x-x0;
    assert.equal(cells[entry].height,0,tag);
    const length=route(entry,center);
    assert.ok(length>800,'short ascent '+tag+' '+length);
    assert.ok(shipGroundSupport(map,X(center),Z(center),.73).stable,tag);
    const a=ascent[r.ascent]??={min:Infinity,max:0};
    a.min=Math.min(a.min,Math.round(length));a.max=Math.max(a.max,Math.round(length));
  }
  // 从整个边界同时进攻。封住主山口、台地双门或城门后均不得翻崖到达核心。
  if(['massif','mesa','ruins'].includes(kind)){
    const seen=new Set(ring);
    for(const i of seen)for(const [dx,dz] of dirs) {
      const j=i+dz*side+dx;
      if(seen.has(j)||!t.canStep(X(i),Z(i),dx,dz))continue;
      const c=cells[j];
      if(kind==='massif'&&['trail','frost'].includes(c.surface)&&c.height===2)continue;
      if(kind==='mesa'&&c.surface==='paving'&&c.height<=3)continue;
      if(kind==='ruins'&&c.surface==='paving'&&Math.max(Math.abs(j%side-center%side),
        Math.abs(Math.floor(j/side)-Math.floor(center/side)))>=12)continue;
      seen.add(j);
    }
    assert.ok(!seen.has(center),'wall bypass '+tag);
    blocked++;
  }
  if(kind==='cave'){
    assert.ok(t.heightAt(X(center),Z(center))>=16,tag);
    t.build(map,X(0)+radius,Z(0)+radius,radius);
    assert.ok(t.heightAt(X(center),Z(center))<0,tag);
    route(0,center);caveFloors++;
  }
}
// 过去被角块切断的两座山和河谷、全 325 地图、两种山道实战种子。
for(const args of [[518,-7,-9],[518,12,-9],[3649,1,22],[132540,-1,1],[27,1,1],[45,1,1]])check(...args,true);
for(let j=0;j<65;j++)for(let x=-14;x<=14;x++)check(417+j*101,x,j-15);
for(const name of Object.keys(LANDFORM_NAMES))for(const variant of name==='massif'?['spiral','switchback']:[name])
  for(const s of ['', '+325'])assert.ok(count[variant+s]>=samples,variant+s);
console.log('PASS terrain routes',{regions:Object.values(count).reduce((a,b)=>a+b,0),tested,high,paths,ramps,blocked,caveFloors,ascent});
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',
  format:'esm',loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},write:false});
try {await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'terrain-routes').slice(0,1000));process.exitCode=1}
