import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-cave-chest-test',server:{host:'127.0.0.1',port:5415,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1024,700'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5415/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const target=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const {locateChest,chestRewards}=await import('/src/systems/world/WorldChests.ts');
   const regions=[];
   for(let rx=-9;rx<=9;rx++)for(let rz=-9;rz<=9;rz++){
     const a=landformForChunk(r.worldSeed,rx*4,rz*4,15);
     if(a?.kind==='cave')regions.push({rx,rz,a});
   }
   regions.sort((p,q)=>Math.hypot(p.a.centerX*4-ship.position.x,p.a.centerZ*4-ship.position.z)-Math.hypot(q.a.centerX*4-ship.position.x,q.a.centerZ*4-ship.position.z));
   let c;
   for(const {rx,rz} of regions){
     for(let j=0;j<4;j++)for(let i=0;i<4;i++)r.ensureData(rx*4+i,rz*4+j);
     for(let j=0;j<2;j++)for(let i=0;i<2;i++){
       const n=locateChest(r,r.worldSeed,rx*2+i,rz*2+j);
       if(n?.kind==='kaltsit'&&n.y<-4)c=n;
     }
     if(c)break;
   }
   if(!c)throw Error('No actual cave secure chest');
   // Simulate loading pressure: cave ceilings must not depend on the ornamental queue.
   m.chunks.decorCooldownUntil=Infinity;
   m.chunks.bootstrap(c.x,c.z);
   const upper=r.surfaceHeightAtFor(c.x,c.z,Infinity);
   Object.assign(ship.position,{x:c.x,y:shipGroundSupport(r,c.x,c.z,ship.headingValue).y,z:c.z});
   m.camBlend=null;m.takeoff=false;m.landing=null;m.finishDock();
   const floor=r.surfaceHeightAt(c.x,c.z),playerRoof=m.player.position.y;
   const relic=chestRewards(m.session.meta.seed,c).find(x=>x.kind==='relic');
   delete m.session.outOfRun.owned.ama10_hair;
   Object.assign(m.player.position,{x:c.x,y:c.y,z:c.z});
   m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);m.player.controlLocked=false;
   m.cameraCtrl.snapTo(c.x,c.y,c.z);m.chests.scan(1,true);
   window.__caveChest={c,relic,old:m.session.outOfRun.owned[relic.itemId]??0};
   return {id:c.id,x:c.x,z:c.z,floor,upper,playerRoof,shipY:ship.position.y,prompt:m.chests.prompt,relic:relic.itemId};
 });
 console.log('Actual cave/secured chest',target);
 assert.ok(target.floor<-4&&target.upper>=16&&target.shipY>=target.upper+1&&target.playerRoof>target.floor+10);
 assert.match(target.prompt,/凯尔希/);
 await page.waitForFunction(()=>{
   const m=window.__ppMode(),c=window.__caveChest.c;
   const key=(Math.floor(c.x/60)+4096)*8192+Math.floor(c.z/60)+4096;
   return !!m.chunks.caveMeshes.get(key)&&!!m.chests.view.groups.get(c.id);
 },{timeout:180000});
 const roof=await page.evaluate(()=>{
   const m=window.__ppMode(),c=window.__caveChest.c,key=(Math.floor(c.x/60)+4096)*8192+Math.floor(c.z/60)+4096;
   const mesh=m.chunks.caveMeshes.get(key);
   const chunks=m.chunks,group=chunks.meshes.get(key),body=chunks.caveBodies.get(key);
   const firstFrame=mesh.parent===group&&body!==undefined&&chunks.decorCooldownUntil===Infinity;
   // Force both decoration removal paths: neither owns the structural roof now.
   chunks.teardownDecorOnly(key,group,true);chunks.removeDecorLayers(group);
   const preserved=chunks.caveMeshes.get(key)===mesh&&mesh.parent===group&&chunks.caveBodies.get(key)===body;
   mesh.onBeforeRender=()=>{window.__caveRoofDraws=(window.__caveRoofDraws??0)+1;};
   chunks.decorCooldownUntil=0;
   return {vertices:mesh.geometry.attributes.position.count,visible:mesh.visible,bounds:[mesh.geometry.boundingBox.min.y,mesh.geometry.boundingBox.max.y],playerY:m.player.position.y,firstFrame,preserved};
 });
 console.log('Real cave render',roof);assert.ok(roof.visible&&roof.vertices>100&&roof.bounds[1]-roof.bounds[0]>7&&roof.playerY<-4&&roof.firstFrame&&roof.preserved);
 await page.waitForFunction(()=>window.__caveRoofDraws>0,{timeout:45000});
 await page.keyboard.press('f');
 await page.waitForFunction(()=>window.__ppMode().worldUIManager.noticeEl?.textContent?.includes('权限不足'),{timeout:45000});
 await page.evaluate(()=>{window.__ppMode().session.outOfRun.owned.ama10_hair=1;});
 await page.keyboard.press('f');
 await page.waitForFunction(()=>window.__ppMode().session.story.events[window.__caveChest.c.id]?.count===1,{timeout:45000});
 const outcome=await page.evaluate(()=>{
   const m=window.__ppMode(),p=window.__caveChest,s=JSON.parse(localStorage.getItem('arknights_rogue_save'));
   return {hair:s.outOfRun.owned.ama10_hair??0,relic:s.outOfRun.owned[p.relic.itemId],old:p.old,events:s.story.events[p.c.id].count,notice:m.worldUIManager.noticeEl.textContent};
 });
 console.log('Actual cave chest relic committed',outcome);
 assert.ok(outcome.hair===0&&outcome.relic===outcome.old+1&&outcome.events===1);
 assert.match(outcome.notice,/校验通过，已消耗 AMA-10的毛 ×1/);
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

