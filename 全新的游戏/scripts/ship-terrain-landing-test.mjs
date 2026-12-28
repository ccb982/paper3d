import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import { RasterMap } from './src/services/map/RasterMap';
import { landformForChunk } from './src/services/map/WorldLandforms';
import { shipGroundSupport, resolveShipDockSpawn } from './src/services/ship/DockResolver';
import { ShipEntity } from './src/entity/ShipEntity';
import { SHIP_HULL_SEGMENTS } from './src/entity/ship/hullShape';
const kinds=new Set(),cases=[];
for(let cx=-28;cx<=28;cx+=4)for(let cz=-28;cz<=28;cz+=4){
 const region=landformForChunk(417,cx,cz,15);
 if(!region||kinds.has(region.kind))continue;
 kinds.add(region.kind);
 for(const [dx,dz] of [[0,0],[4,2],[-4,7]]){
   const raster=new RasterMap(417);
   const x=(region.centerX+dx)*4+2,z=(region.centerZ+dz)*4+2,heading=Math.PI/3;
   const g=shipGroundSupport(raster,x,z,heading);
   const p=resolveShipDockSpawn(raster,x,z,heading), pg=shipGroundSupport(raster,p.x,p.z,heading);
   assert.equal(p.x,x);assert.equal(p.z,z);assert.equal(p.nudged,false);assert.equal(p.y,pg.y);
   if(region.kind==='massif'&&dx===0&&dz===0)assert.ok(pg.center>=g.center-1,'summit should remain landable');
   const ship=Object.create(ShipEntity.prototype);
   Object.assign(ship,{entity:{position:{x,y:g.y+41,z}},heading,pitch:0,roll:.3,speed:8,groundSmY:NaN,syncBody(){},renderer:null});
   ship.beginLanding();
   // 低于上次误锁的43米：必须仍能实时转向、俯仰，且保持前进。
   const before={...ship.position},oldHeading=ship.heading;
   assert.equal(ship.landingStep(.05,18,12,1),false);
   assert.ok(ship.heading<oldHeading && ship.pitch<0);
   assert.ok(Math.hypot(ship.position.x-before.x,ship.position.z-before.z)>0);
   const inputPitch=ship.pitch,inputHeading=ship.heading;
   let frames=0;while(!ship.landingStep(.05,0,0,0)&&++frames<4000){
     const a=ship.position;assert.ok(a.y>=ship.groundSupportAt(a.x,a.z)-1e-7);
   }
   assert.ok(frames<4000,'did not land');
   const a=ship.position;
   assert.ok(Math.abs(a.y-ship.groundSupportAt(a.x,a.z))<=.15);
   assert.equal(ship.pitch,inputPitch);assert.equal(ship.heading,inputHeading);
   cases.push({kind:region.kind,start:g.center,landing:pg.center,relief:pg.relief,shift:Math.hypot(p.x-x,p.z-z),seconds:frames*.05});
 }
}
assert.equal(kinds.size,11);
console.log('PASS new landforms',JSON.stringify(cases));
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}catch(e){console.error(String(e));process.exitCode=1;}
