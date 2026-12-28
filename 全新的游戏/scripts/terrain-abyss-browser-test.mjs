import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-abyss-test',server:{host:'127.0.0.1',port:5414,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1024,700'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5414/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const target=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const candidates=[];
   for(let cx=-36;cx<=36;cx+=4)for(let cz=-36;cz<=36;cz+=4){
     const a=landformForChunk(r.worldSeed,cx,cz,15);
     if(a?.kind==='abyss')candidates.push(a);
   }
   candidates.sort((p,q)=>Math.hypot(p.centerX*4-ship.position.x,p.centerZ*4-ship.position.z)-Math.hypot(q.centerX*4-ship.position.x,q.centerZ*4-ship.position.z));
   const a=candidates[0];if(!a)throw Error('no abyss');
   const x=a.centerX*4+2,z=a.centerZ*4+2;
   m.chunks.bootstrap(x,z);
   const depth=r.heightAt(x,z),support=shipGroundSupport(r,x,z,ship.headingValue);
   Object.assign(ship.position,{x,y:support.y,z});
   m.camBlend=null;m.takeoff=false;m.landing=null;
   m.finishDock();
   window.__abyssInfo={x,z,cx:Math.floor(x/60),cz:Math.floor(z/60)};
   return {x,z,depth,shipY:ship.position.y,playerY:m.player.position.y};
 });
 console.log('Loaded actual abyss',target);
 assert.ok(target.depth<=-44&&target.playerY< -25&&target.shipY< -25);
 await page.waitForFunction(()=>{
   const m=window.__ppMode(),p=window.__abyssInfo;
   const key=(p.cx+4096)*8192+p.cz+4096;
   return !!m.chunks.terrainVisuals.get(key);
 },{timeout:180000});
 const info=await page.evaluate(async()=>{
   const m=window.__ppMode(),p=window.__abyssInfo;
   const {POS_Y_OFF,POS_Y_SPAN}=await import('/src/services/map/FaceBuild.ts');
   const key=(p.cx+4096)*8192+p.cz+4096;
   const mesh=m.chunks.terrainVisuals.get(key);
   const heights=[];
   for(const part of [mesh.top,mesh.wall])if(part){
     const pos=part.geometry.attributes.position;
     for(let i=0;i<pos.count;i++)heights.push(pos.getY(i)*POS_Y_SPAN+POS_Y_OFF);
   }
   if(mesh.sharedTop){const raw=mesh.sharedTop.instanceMatrix.array;for(let i=0;i<raw.length;i+=16)heights.push(raw[i+13]);}
   return {preset:m.raster.getChunkData(p.cx,p.cz).presetKey,min:heights.reduce((a,b)=>Math.min(a,b),Infinity),max:heights.reduce((a,b)=>Math.max(a,b),-Infinity),
     vertices:heights.length,visible:mesh.top.visible,playerY:m.player.position.y,shipY:m.ship.position.y};
 });
 console.log('Real game abyss geometry',info);
 assert.equal(info.preset,'abyss');assert.ok(info.min<-40&&info.vertices>0&&info.visible&&info.playerY< -25&&info.shipY< -25);
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

