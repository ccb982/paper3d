import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-ship-landing-test',server:{host:'127.0.0.1',port:5406,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:5406/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const before=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const candidates=[];
   for(let cx=-8;cx<=8;cx+=4)for(let cz=-8;cz<=8;cz+=4){
      const a=landformForChunk(r.worldSeed,cx,cz,15);
      if(a?.kind==='massif') candidates.push(a);
   }
   candidates.sort((a,b)=>Math.hypot(a.centerX*4-ship.position.x,a.centerZ*4-ship.position.z)-Math.hypot(b.centerX*4-ship.position.x,b.centerZ*4-ship.position.z));
   const a=candidates[0]; const x=a.centerX*4+2,z=a.centerZ*4+2;
   const g=shipGroundSupport(r,x,z,ship.headingValue);
   Object.assign(ship.position,{x,y:g.y+1.6,z});
   ship.pitch=-.3;ship.roll=.25;ship.speed=8;
   m.camBlend=null;m.takeoff=false;m.landing=null;
   return {x,z,ground:g.center,initial:g.y,version:r.terrainVersion};
 });
 console.log('Summit start',before);assert.ok(before.ground>=48 && before.version===2);
 await page.keyboard.press('f');
 await page.waitForFunction(()=>!!window.__ppMode()?.landing,{timeout:45000});
 const result=await page.evaluate(async()=>{
   const m=window.__ppMode(),s=m.ship;
   let steps=0;
   if(m.landing?.phase==='approach'){
     const oldHeading=s.heading,oldPitch=s.pitch;
     let done=s.landingStep(.05,8,4,1);
     if(s.heading>=oldHeading||s.pitch>=oldPitch)throw Error('Landing input ignored');
     while(!done&&++steps<1500){done=s.landingStep(.05,0,0,0);}
     if(steps===1500)return {failed:true};
     const touch={...s.position};
     m.beginSettle();
     if(m.landing.toX!==touch.x||m.landing.toZ!==touch.z)throw Error('Touchdown relocated');
     // 观察镜头单独步进，不允许写舰船世界坐标。
     m.updateCamBlend(.15);
     if(s.position.x!==touch.x||s.position.z!==touch.z)throw Error('Camera moved ship');

   }
   const target={x:m.landing.toX,z:m.landing.toZ};
   const yBefore=s.position.y;
   for(let i=0;i<8&&m.landing;i++){
     m.updateSettle(.2);m.updateCamBlend(.2);
     if(Math.hypot(s.position.x-target.x,s.position.z-target.z)>1e-8)throw Error('Settle relocated ship');
   }
   if(m.landing)m.updateSettle(10);
   s.onUpdate(1/60);
   const p={...s.position},rb=s.em.physics.getPosition(s.entity.rigidBody.handle);
   return {phase:m.phase,steps,target,p,rb,ground:m.raster.surfaceHeightAt(p.x,p.z),support:s.groundSupportAt(p.x,p.z),yBefore,exit:{...m.player.position}};
 });
 console.log('Actual summit landing',result);
 assert.equal(result.phase,'explore');
 assert.ok(result.ground>=before.ground-3);
 assert.ok(Math.hypot(result.p.x-result.target.x,result.p.z-result.target.z)<.01);
 assert.ok(Math.abs(result.p.y-result.support)<.01);
 assert.ok(Math.abs(result.rb.y-result.p.y)<.01);
 assert.deepEqual(errors,[]);
 console.log('PASS F -> approach -> touchdown -> crater -> settle -> fixed body');
}finally{await browser?.close();await server.close();}
