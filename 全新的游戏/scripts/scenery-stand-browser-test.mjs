import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-scenery-stand-qa',server:{host:'127.0.0.1',port:5448,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1024,640'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1024,height:640});
 await page.goto('http://127.0.0.1:5448/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 await page.waitForFunction(()=>document.querySelector("#altVal")?.textContent?.endsWith("m"),{timeout:90000});
 const init=await page.evaluate(()=>{
   const m=window.__ppMode(),r=m.raster,s=m.ship,p=s.position;
   const clearance=p.y-r.surfaceHeightAt(p.x,p.z);
   const display=Number(document.querySelector("#altVal")?.textContent?.replace("m","")??NaN);
   m.finishDock();const x=-12*60+30,z=-13*60+30;m.chunks.bootstrap(x,z);
   Object.assign(m.player.position,{x,y:r.surfaceHeightAt(x,z),z});m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);m.cameraCtrl.snapTo(x,m.player.position.y,z);
   return {world:clearance,display};
 });
 console.log('Initial clearance',init);assert.ok(Math.abs(init.world-240)<.1&&Math.abs(init.display-6000)<5,JSON.stringify(init));
 await page.waitForFunction(async()=>{
   const m=window.__ppMode(),{chunkKeyOf}=await import('/src/services/map/RasterMap.ts');
   const k=chunkKeyOf(-12,-13);return m.chunks.hasSceneryLayer(k)&&m.chunks.propBodies.has(k);
 },{timeout:180000});
 const result=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,p=m.player,{chunkKeyOf}=await import('/src/services/map/RasterMap.ts'),
      {queryStaticObstaclesInto,physicalSurfaceTopAt}=await import('/src/services/physics/StaticObstacleRegistry.ts'),
      {createInputActions}=await import('/src/platform/input/InputActions.ts');
   const k=chunkKeyOf(-12,-13),plan=m.chunks.decorCache.get(k),results=[];
   const input=createInputActions(),frame={right:{x:1,z:0},forward:{x:0,z:1}};
   p.controlLocked=false;
   const tick=()=>{p.onUpdate(1/60,input,frame);m.charClamp.update(p,1/60);};
   for(const type of ['scenery_vent','scenery_conduit','scenery_service']){
     const q=plan.props.find(p=>p.propKey===type);if(!q)throw Error(type+' missing');
     const x=-12*60+q.x,z=-13*60+q.z,obs=[];queryStaticObstaclesInto(x,z,1,obs);
     const ob=obs.find(o=>o.stepSurface&&Math.hypot(o.x-x,o.z-z)<.1);
     if(!ob)throw Error(type+' not registered as walkable surface');
     const top=ob.y+ob.hy,base=r.surfaceHeightAt(ob.x,ob.z);
     p.controller.landOnSupport();p.wasAirborne=false;
     Object.assign(p.position,{x:ob.x,y:base,z:ob.z});m.entities.onEntityMoved(p);
     for(let i=0;i<30;i++)tick();
     const standing=p.position.y,distance=Math.hypot(p.position.x-ob.x,p.position.z-ob.z);
     input.held.jump=true;tick();input.held.jump=false;
     let peak=p.position.y;
     for(let i=0;i<100;i++){tick();peak=Math.max(peak,p.position.y);}
     const landed=p.position.y;
     const dir={x:Math.sin(ob.yaw??0),z:Math.cos(ob.yaw??0)};
     input.moveAxis={x:dir.x,y:-dir.z};
     const limit=ob.hl+.5;
     let f=0;while(Math.hypot(p.position.x-ob.x,p.position.z-ob.z)<limit&&f++<100)tick();
     input.moveAxis={x:0,y:0};for(let i=0;i<40;i++)tick();
     const walkedOff=physicalSurfaceTopAt(p.position.x,p.position.z,p.position.y)===null;
     results.push({type,top,standing,peak,landed,distance,walkedOff,offY:p.position.y,offGround:r.surfaceHeightAt(p.position.x,p.position.z)});
   }
   return results;
 });
 console.log('Actual player support',result,errors);
 assert.ok(result.every(x=>Math.abs(x.standing-x.top)<.015&&x.peak>x.top+.5&&Math.abs(x.landed-x.top)<.015&&x.distance<.05&&x.walkedOff&&Math.abs(x.offY-x.offGround)<.03),JSON.stringify(result));
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
