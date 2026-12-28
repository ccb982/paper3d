// Isolated real game regression for daily particle soil/water and player / loose-body contact.
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,writeFileSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome,'Set CHROME_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-garden-particles-test',server:{host:'127.0.0.1',port:5400,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800']});
 const page=await browser.newPage(), errors=[];
 if(process.env.GARDEN_SCREENSHOT)await page.setViewport({width:1280,height:800});
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5400/?perf=1',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.garden,{timeout:120000});
 await page.evaluate(async()=>{
   const mode=window.__ppMode(),scene=mode.baseScene,x=scene.roomCenters.get('hydroponics');
   mode.session.outOfRun.owned.black_crown=2;scene.syncRelicProps(mode.session.outOfRun.owned);await scene.relicProps.ready;
   scene.charPos.set(x,0,1);scene.camera.position.set(x,8,25);scene.camera.lookAt(x,1,0);scene.camera.updateMatrixWorld(true);
 });
 await page.waitForFunction(()=>window.__ppMode().baseScene.roomPhys.airborne.size>=2&&window.__ppMode().baseScene.renderer3d.info.programs?.some(p=>p.cacheKey.includes('garden-shallow-water-v3'))&&window.__ppMode().baseScene.renderer3d.info.programs?.some(p=>p.cacheKey.includes('garden-granular-soil-v3')),{timeout:45000});
 const result=await page.evaluate(()=>{
   const mode=window.__ppMode(),scene=mode.baseScene,garden=scene.garden,x=scene.roomCenters.get('hydroponics');
   const b=garden.beds.find(b=>b.spec.id==='front'), rear=garden.beds[0], phys=scene.roomPhys,world=phys.world;
   const initial=Float32Array.from(b.soilDepth);
   const initialRear=Float32Array.from(rear.soilDepth);
   const waterInitial=Float32Array.from(rear.water);
   const anim=scene.facilityAnims.find(e=>e.bounds.min.x<x&&e.bounds.max.x>x).fn;
   let t=scene.t;
   const place=(px,py,pz)=>{scene.charPos.set(px,0,pz);scene.feetY=py;scene.groundY=py;scene.charY=0;scene.vy=0;scene.grounded=true;scene.wantJump=false;scene.windDrift.set(0,0,0);scene.keys.clear();};
   const step=n=>{for(let i=0;i<n;i++){t+=1/60;phys.step(1/60,t,scene.solids);scene.updateInput(1/60);anim(t,1/60);}};
   // Jump from clear aisle onto the enlarged soil bed using the actual character motor.
   place(x-8.5,0,2.8);scene.keys.add('s');scene.wantJump=true;step(15);scene.keys.clear();step(55);
   const landed={y:scene.feetY,z:scene.charPos.z};
   scene.keys.add('d');step(38);scene.keys.clear();step(35);
   const rimOrSoilY=scene.feetY;
   const diff=(a,base)=>({depression:Math.max(...base.map((v,i)=>v-a[i])),ridge:Math.max(...a.map((v,i)=>v-base[i]))});
   const foot=diff(b.soilDepth,initial);
   const footPosition={x:scene.charPos.x-x,z:scene.charPos.z};
   place(x,0,0);
   step(90);
   const retained=diff(b.soilDepth,initial);
   // Real dynamic drop onto the rear bed. Position fix only sets up the fixture.
   const item=[...phys.airborne][0];world.setPosition(item.id,x-5.5,3.8,-6.6);
   world.setRotation(item.id,{x:0,y:0,z:0,w:1});world.setLinearVelocity(item.id,0,-2,0);world.setAngularVelocity(item.id,0,0,0);
   step(130);const crater=diff(rear.soilDepth,initialRear);
   const relic=world.getPosition(item.id);
   let comp=0,moved=0;
   for(let i=0;i<rear.soil.length;i+=5){comp=Math.max(comp,rear.soil[i+4]);}
   for(let i=0;i<rear.water.length;i+=7){
     if(waterInitial[i+6]>.015&&rear.water[i+6]>.015)moved=Math.max(moved,Math.hypot(rear.water[i]-waterInitial[i],rear.water[i+1]-waterInitial[i+1]));
   }
   const finite=garden.beds.every(b=>b.soil.every(Number.isFinite)&&b.water.every(Number.isFinite));
   const maxDepth=Math.max(...garden.beds.map(b=>Math.max(...b.waterDepth)));
   const soilMassCount=garden.beds.reduce((n,b)=>n+b.soil.length/5,0);
   const waterParticles=garden.beds.reduce((n,b)=>n+b.waterCount,0);
   const area=garden.beds.reduce((n,b)=>n+b.spec.width*b.spec.depth,0);
   const waterMass=garden.beds.reduce((sum,b)=>sum+Array.from(b.water).filter((_,i)=>i%7===6).reduce((a,v)=>a+v,0),0);
   const t0=performance.now();for(let i=0;i<30;i++)garden.update(1/30,{x:0,y:0,z:0},0,[],0);
   const simMs=(performance.now()-t0)/30;
   mode.flushGarden();
   const snapshot=JSON.parse(localStorage.getItem('arknights_rogue_save')).baseGarden;
   const day=mode.session.meta.day;
   const soilSaved=Array.from(b.soilDepth);
   return {area,landed,rimOrSoilY,foot,footPosition,retained,crater,relic,comp,moved,finite,maxDepth,soilMassCount,waterParticles,waterMass,simMs,
     snapshotBytes:JSON.stringify(snapshot).length,saveDay:snapshot.day,day,soilSaved};
 });
 const soilSaved=result.soilSaved;delete result.soilSaved;console.log(JSON.stringify(result,null,2));
 assert.ok(result.area>150);
 assert.ok(result.landed.y>.7,'character must land in the expanded planter');
 assert.ok(result.foot.depression>.045 && result.foot.ridge>.015,'foot must create a depression and displaced edge');
 assert.ok(result.retained.depression>.035,'footprint must remain after walking away');
 assert.ok(result.crater.depression>.05 && result.comp>.5,'real relic must compact and displace soil');
 assert.ok(result.moved>.1 && result.waterParticles>0 && result.maxDepth>.005,'water parcels must move and reconstruct a surface');
 assert.ok(result.finite && result.maxDepth<1,'bounded finite solution');
 assert.equal(result.saveDay,result.day);
 const materials=await page.evaluate(()=>{
   const scene=window.__ppMode().baseScene, soil=scene.root.getObjectByName('garden-soil-front'), water=scene.root.getObjectByName('garden-water-front');
   const a=soil.geometry.getAttribute('aSoilInfo');
   let ao=0,compaction=0,wet=0;
   for(let k=0;k<a.count;k++){ao=Math.max(ao,a.getZ(k));compaction=Math.max(compaction,a.getY(k));wet=Math.max(wet,a.getX(k));}
   return {normalMap:!!soil.material.normalMap,soilDepthTest:soil.material.depthTest,soilDepthWrite:soil.material.depthWrite,
     ao,compaction,wet,waterDepthTest:water.material.depthTest,waterDepthWrite:water.material.depthWrite,waterOrder:water.renderOrder};
 });
 console.log('Materials',JSON.stringify(materials));
 assert.ok(materials.normalMap&&materials.soilDepthTest&&materials.soilDepthWrite&&materials.ao>.25&&materials.compaction>.2);
 assert.ok(materials.waterDepthTest&&!materials.waterDepthWrite&&materials.waterOrder>=10);
 if(process.env.GARDEN_SCREENSHOT){
   const data=await page.evaluate(()=>{
     const scene=window.__ppMode().baseScene,x=scene.roomCenters.get('hydroponics'),cam=scene.camera.clone();
     cam.position.set(x-5.8,5.8,12.5);cam.lookAt(x-5.8,.9,5.3);cam.updateMatrixWorld(true);
     scene.renderer3d.render(scene.sceneRef,cam);
     return scene.renderer3d.domElement.toDataURL('image/png').split(',')[1];
   });
   writeFileSync(process.env.GARDEN_SCREENSHOT,Buffer.from(data,'base64'));
 }
 await page.evaluate(()=>window.__game.enterBase());
 await page.waitForFunction(()=>!!window.__ppMode().baseScene?.garden);
 const restored=await page.evaluate(saved=>{
   const b=window.__ppMode().baseScene.garden.beds.find(b=>b.spec.id==='front');
   return Math.max(...Array.from(b.soilDepth,(v,i)=>Math.abs(v-saved[i])));
 },soilSaved);
 console.log('Same-day restore max delta',restored);
 assert.ok(restored<.04,'same-day mark state must survive recreation');
 await page.evaluate(()=>{window.__ppMode().session.meta.day++;window.__game.enterBase();});
 await page.waitForFunction(()=>!!window.__ppMode().baseScene?.garden);
 const reset=await page.evaluate(()=>{
   const mode=window.__ppMode(),garden=mode.baseScene.garden,b=garden.beds.find(b=>b.spec.id==='front');
   return {day:garden.day,oldSaved:mode.session.baseGarden?.day??null,minimum:Math.min(...b.soilDepth),maximum:Math.max(...b.soilDepth)};
 });
 console.log('Next day',JSON.stringify(reset));
 assert.equal(reset.day,result.day+1);assert.ok(reset.minimum>.19&&reset.maximum<.205,'next day must restore untouched soil');
 assert.deepEqual(errors,[]);
 console.log('Garden particles: real rendering, foot/collider deformation, water advection, same-day persistence and next-day reset passed');
}finally{if(browser)await browser.close();await server.close();}
