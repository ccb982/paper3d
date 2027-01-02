// node scripts/haimao-spawn-test.mjs
import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {RasterMap} from './src/services/map/RasterMap';
import {resolveDockSpawn} from './src/services/ship/DockResolver';
import {resolveHaimaoSpawn} from './src/boss/haimao/spawn';
import {PLAYER_RANGE_M} from '@haimao/contract';
import {scanWallClear,HAIMAO_BODY_HEIGHT_M} from '@haimao/wallClearance';

const p={x:100,z:-200};
const flat={ensureData(){},tileDefAt(){return {genRole:'ground'}},canApproach(){return true},surfaceHeightAt(){return 7}};
assert.deepEqual(resolveHaimaoSpawn(flat,p,{x:0,z:-1}),{x:100,z:-218,y:7,nudged:false});
assert.deepEqual(resolveHaimaoSpawn(flat,p,{x:0,z:-1},true),{x:100,z:-242,y:7,nudged:false});
assert.deepEqual(resolveHaimaoSpawn(flat,p,{x:0,z:0},true),{x:142,z:-200,y:7,nudged:false});
const limited={...flat,tileDefAt(x,z){return {genRole:z<p.z-35&&Math.abs(x-p.x)<4?'pit':'ground'}}};
const shifted=resolveHaimaoSpawn(limited,p,{x:0,z:-1},true);
assert.ok(shifted.nudged&&Math.hypot(shifted.x-p.x,shifted.z-p.z)>=36);
assert.notEqual(limited.tileDefAt(shifted.x,shifted.z).genRole,'pit');
let min=Infinity,max=-Infinity,n=0,forward=0,shift=0;
for(const seed of [1,325,745,746,777,654321]) {
  const map=new RasterMap(seed);
  for(const [x,z] of [[0,0],[250,-100],[-650,-400],[720,721]]) for(const dir of [{x:1,z:0},{x:0,z:1},{x:-1,z:-1}]){
    const p={x,z};
    const len=Math.hypot(dir.x,dir.z);
    const normal=resolveDockSpawn(map,x+18*dir.x/len,z+18*dir.z/len);
    const clear=s=>scanWallClear(s.x,s.z,5.75,.5,HAIMAO_BODY_HEIGHT_M,(x,z)=>map.surfaceHeightAtFor(x,z,s.y),s.y);
    const actual=resolveHaimaoSpawn(map,p,dir);
    assert.ok(clear(actual),'normal spawn next to sidewall');
    if(clear(normal))assert.deepEqual(actual,normal);
    const s=resolveHaimaoSpawn(map,p,dir,true);
    const d=Math.hypot(s.x-x,s.z-z);
    assert.ok(d>=36-1e-6&&d<PLAYER_RANGE_M,seed+' '+d);
    assert.notEqual(map.tileDefAt(s.x,s.z).genRole,'pit');
    assert.ok(clear(s),'debug spawn next to sidewall');
    assert.ok(map.canApproach(s.x,s.z));assert.equal(s.y,map.surfaceHeightAt(s.x,s.z));
    min=Math.min(min,d);max=Math.max(max,d);n++;
    if(((s.x-x)*dir.x+(s.z-z)*dir.z)/len/d>Math.cos(Math.PI/4))forward++;
    if(s.nudged)shift++;
  }
}
console.log('PASS debug spawn',{n,min,max,forward,shift});
`;
const result=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'))}catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'spawn-test').slice(0,1600));process.exitCode=1;}
