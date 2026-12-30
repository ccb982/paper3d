import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {mkdirSync} from 'node:fs';
const server=await createServer({cacheDir:'node_modules/.vite-castle-qa',server:{host:'127.0.0.1',port:5484,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text().slice(0,1400));});
 await page.setViewport({width:1120,height:700});
 await page.goto('http://127.0.0.1:5484/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:180000});
 const setup=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const {locateChest}=await import('/src/systems/world/WorldChests.ts');
   const regions=[];
   for(let rx=-9;rx<=9;rx++)for(let rz=-9;rz<=9;rz++){
     const a=landformForChunk(r.worldSeed,rx*4,rz*4,15);
     if(a?.kind==='ruins')regions.push({rx,rz,a});
   }
   regions.sort((p,q)=>Math.hypot(p.a.centerX*4-ship.position.x,p.a.centerZ*4-ship.position.z)-Math.hypot(q.a.centerX*4-ship.position.x,q.a.centerZ*4-ship.position.z));
   const {rx,rz,a}=regions[0];
   for(let j=0;j<4;j++)for(let i=0;i<4;i++)r.ensureData(rx*4+i,rz*4+j);
   const boxes=[];
   for(let j=0;j<2;j++)for(let i=0;i<2;i++){const c=locateChest(r,r.worldSeed,rx*2+i,rz*2+j);if(c)boxes.push(c);}
   const c=boxes.find(x=>x.kind==='ordinary')??boxes[0];if(!c)throw Error('no castle chest');
   const x=a.centerX*4+2,z=a.centerZ*4+2;
   const halls=[],stairs=[];
   for(let bz=rz*60;bz<rz*60+60;bz++)for(let bx=rx*60;bx<rx*60+60;bx++){
     const c=a.sample(bx,bz);if(c.cap===15&&c.roofMaterial==='brick'&&!c.stair)halls.push({x:bx*4+2,z:bz*4+2});if(c.stair)stairs[c.stair-1]={x:bx*4+2,z:bz*4+2,y:c.height};
   }
   if(halls.length!==9)throw Error('missing main keep');
   const hall=halls.sort((p,q)=>Math.hypot(p.x-x,p.z-z)-Math.hypot(q.x-x,q.z-z))[7];
   m.chunks.bootstrap(x,z);
   Object.assign(ship.position,{x,y:shipGroundSupport(r,x,z,ship.headingValue).y,z});
   m.camBlend=null;m.takeoff=false;m.landing=null;m.finishDock();
   m.cameraCtrl.update=()=>{};
   m.disasters?.dispose();m.disasters=undefined;
   window.castle={c,x,z,boxes,hall,halls,stairs};
   if(m.scene.fog){m.scene.fog.near=250;m.scene.fog.far=450;} // Test-only overview visibility.
   window.aimCastle=()=>{m.camera.position.set(x+102,104,z+105);m.camera.lookAt(x,0,z);m.camera.updateMatrixWorld(true);};
   window.aimCastle();
   [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
   return {x,z,boxes,keepHeight:r.surfaceHeightAtFor(hall.x,hall.z,Infinity),roomHeight:r.surfaceHeightAtFor(c.x,c.z,Infinity),floor:c.y};
 });
 console.log('castle',setup);assert.ok(setup.boxes.length>=2&&setup.roomHeight===6&&setup.floor===0&&setup.keepHeight===15);
 await page.waitForFunction(()=>{
   const m=window.__ppMode(),c=window.castle.c,k=(Math.floor(c.x/60)+4096)*8192+Math.floor(c.z/60)+4096;
   return m.chunks.caveMeshes.has(k)&&m.chunks.caveBodies.has(k);
 },{timeout:160000});
 await page.evaluate(()=>{window.aimCastle();[...document.querySelectorAll('canvas')].sort((a,b)=>b.width*b.height-a.width*a.height)[0].classList.add('castle-world-canvas');});
 await page.addStyleTag({content:'body *{visibility:hidden!important}canvas.castle-world-canvas{visibility:visible!important}'});
 await new Promise(r=>setTimeout(r,1000));await page.screenshot({path:'.dbg/castle-keep-overview.png'});
 const roof=await page.evaluate(()=>{
   const m=window.__ppMode(),r=m.raster,c=window.castle.c,k=(Math.floor(c.x/60)+4096)*8192+Math.floor(c.z/60)+4096,mesh=m.chunks.caveMeshes.get(k);
   const p=m.player,roof=r.surfaceHeightAtFor(c.x,c.z,Infinity);
   Object.assign(p.position,{x:c.x,y:roof,z:c.z});p.setBodyActive(true);m.charClamp.update(p,.05);
   const onRoof=p.position.y;
   Object.assign(p.position,{x:c.x,y:c.y,z:c.z});p.setBodyActive(true);m.entities.onEntityMoved(p);p.controlLocked=false;m.chests.scan(1,true);
   m.camera.position.set(c.x+2.8,c.y+1.5,c.z+2.4);m.camera.lookAt(c.x,c.y+.8,c.z);m.camera.updateMatrixWorld(true);
   return {onRoof,floor:p.position.y,physical:m.chunks.caveBodies.has(k),brick:[...new Set(mesh.geometry.attributes.aRoofMaterial.array)],under:r.underRoof(c.x,c.y,c.z),prompt:m.chests.prompt};
 });
 console.log('room',roof);assert.ok(roof.onRoof>=5.8&&roof.floor===0&&roof.physical&&roof.under&&roof.brick.every(id=>id===24));assert.match(roof.prompt,/宝箱|物资/);
 await new Promise(r=>setTimeout(r,800));await page.screenshot({path:'.dbg/castle-house-inside.png'});
 const keep=await page.evaluate(()=>{
   const m=window.__ppMode(),r=m.raster,h=window.castle.hall,k=(Math.floor(h.x/60)+4096)*8192+Math.floor(h.z/60)+4096;
   const p=m.player,roof=r.surfaceHeightAtFor(h.x,h.z,Infinity),f=r.surfaceHeightAt(h.x,h.z);
   Object.assign(p.position,{x:h.x,y:roof,z:h.z});p.setBodyActive(true);m.charClamp.update(p,.05);const stand=p.position.y;
   Object.assign(p.position,{x:h.x,y:f,z:h.z});p.setBodyActive(true);m.entities.onEntityMoved(p);
   m.camera.position.set(h.x+.8,f+2.5,h.z+2);m.camera.lookAt(h.x,f+7,h.z-6);m.camera.updateMatrixWorld(true);
   return {stand,floor:f,under:r.underRoof(h.x,f,h.z),body:m.chunks.caveBodies.has(k)};
 });
 console.log('keep',keep);assert.ok(keep.stand>=14.8&&keep.floor===0&&keep.under&&keep.body);
 await new Promise(r=>setTimeout(r,800));await page.screenshot({path:'.dbg/castle-keep-inside.png'});
 const ascent=await page.evaluate(()=>{
   const m=window.__ppMode(),r=m.raster,p=m.player,{stairs,halls}=window.castle;
   const levels=[];Object.assign(p.position,stairs[0]);p.setBodyActive(true);
   for(let n=1;n<stairs.length;n++){
     const a=stairs[n-1],b=stairs[n];
     for(let i=1;i<=40;i++){const u=i/40;Object.assign(p.position,{x:a.x+(b.x-a.x)*u,z:a.z+(b.z-a.z)*u});m.charClamp.update(p,.05);}
     levels.push(p.position.y);
   }
   const end=stairs.at(-1),landing=halls.find(h=>Math.abs(h.x-end.x)+Math.abs(h.z-end.z)===4);
   if(!landing)throw Error('no keep upper landing');
   for(let i=1;i<=40;i++){const u=i/40;Object.assign(p.position,{x:end.x+(landing.x-end.x)*u,z:end.z+(landing.z-end.z)*u});m.charClamp.update(p,.05);}
   const height=p.position.y;
   const a=stairs[0],b=stairs[1];
   m.camera.position.set(a.x,a.y+1.5,a.z);m.camera.lookAt(b.x,b.y+1,b.z);m.camera.updateMatrixWorld(true);
   return {levels,height,landing};
 });
 console.log('stair ascent',ascent);assert.ok(ascent.levels.every((y,i)=>i===0||y>=ascent.levels[i-1]-.2));assert.ok(ascent.height>=14.5);
 await new Promise(r=>setTimeout(r,700));await page.screenshot({path:'.dbg/castle-internal-stairs.png'});

 assert.deepEqual(errors,[]);
 console.log('PASS actual WorldMode castle, masonry roof and chest');
}finally{await browser?.close();await server.close();}
