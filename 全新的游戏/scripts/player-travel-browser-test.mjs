import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
const server=await createServer({cacheDir:'node_modules/.vite-player-travel-test',server:{host:'127.0.0.1',port:5486,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5486/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:180000});
 const out=await page.evaluate(async()=>{
   const m=window.__ppMode(),p=m.player;
   const {CharacterCore}=await import('/src/entity/base/CharacterCore.ts');
   const {CameraController}=await import('/src/services/camera/CameraController.ts');
   const THREE=await import('/node_modules/three/build/three.module.js');
   m.finishDock();m.refreshPlayerStats();
   const size=[Math.abs(p.rendererMesh.scale.x),Math.abs(p.rendererMesh.scale.y)];
   const flat={heightAt:()=>0,wetAt:()=>false,slopeGradAt:()=>null,isWeldEdge:()=>false,layerAt:()=>0};
   const run=(speed,hz)=>{const core=new CharacterCore();let x=0,z=0,y=0;for(let i=0;i<10*hz;i++){
     const r=core.step({x,y,z,dt:1/hz,dirX:1,dirZ:0,speed,blockCliffClimb:false,climbAnyTerrain:false,wallJumpAssist:true,hx:.28,hz:.15,suspended:false},flat,i/hz);x+=r.dx;z+=r.dz;y=r.gy;
   }return Math.hypot(x,z)};
   const normal=p.controller.moveSpeed,walk30=run(normal,30),walk60=run(normal,60);
   const collision=JSON.stringify(p.collisionVolume);
   const slots=m.session.player.slots,old=slots[0];slots[0]='yuandeng';m.refreshPlayerStats();
   const rideSpeed=p.controller.moveSpeed,rideSize=p.vehicleRide.baseSize,ride=p.rideVehicle;
   slots[0]=old;m.refreshPlayerStats();const restored=p.controller.moveSpeed;
   const cam=new THREE.PerspectiveCamera(60,16/9,.1,300);
   const ctrl=new CameraController(cam);ctrl.snapTo(0,0,0);ctrl.update(1,{x:0,y:0},0,{x:0,y:0,z:0,height:0,jump:0},false);
   const ray=cam.getWorldDirection(new THREE.Vector3());const t=-cam.position.z/ray.z,aimHeight=cam.position.y+ray.y*t;
   return {size,normal,walk30,walk60,collision,rideSpeed,rideSize,ride,restored,aimHeight,clearance:aimHeight-size[1]};
 });
 console.log(out);assert.ok(out.size.every(v=>Math.abs(v-2.4)<.001));assert.equal(out.normal,7.5);assert.ok(Math.abs(out.walk30-75)<.001&&Math.abs(out.walk60-75)<.001);assert.equal(out.rideSpeed,15);assert.equal(out.rideSize,2.4);assert.equal(out.ride,true);assert.equal(out.restored,7.5);assert.ok(out.clearance>.2);assert.deepEqual(JSON.parse(out.collision),{shape:{type:'cuboid',hx:.28,hy:1,hz:.15},offsetY:1});assert.deepEqual(errors,[]);console.log('PASS real player texture, travel at 30/60Hz, unchanged collision, vehicle speed and camera clearance');
}finally{await browser?.close();await server.close();}
