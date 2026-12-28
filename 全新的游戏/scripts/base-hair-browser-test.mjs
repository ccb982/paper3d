import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-base-hair-test',server:{host:'127.0.0.1',port:5405,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5405/?perf=1',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.relicProps,{timeout:120000});
 const start=await page.evaluate(()=>{
   const m=window.__ppMode(),s=m.baseScene,r=s.relicProps;m.session.outOfRun.owned.ama10_hair=3;s.syncRelicProps(m.session.outOfRun.owned);
   const h=[...r.hair.values()];return {lengths:h.map(v=>v.strand.restLength),radii:h.map(v=>v.strand.rootRadius),count:h.length,rigid:s.roomPhys.airborne.size,meshes:h.map(v=>v.mesh.name)};
 });
 console.log('Real hair instances',start);assert.equal(start.count,3);assert.equal(new Set(start.lengths).size,3);assert.equal(new Set(start.radii).size,3);assert.ok(start.meshes.every(n=>n==='base-relic-prop:ama10_hair'));
 const result=await page.evaluate(()=>{
   const m=window.__ppMode(),s=m.baseScene,r=s.relicProps,phys=s.roomPhys,hs=[...r.hair.values()],h=hs[0].strand;
   function move(v,x,y,z){
     const c=v.strand.centroid(v.mesh.position.clone()),d=c.set(x-c.x,y-c.y,z-c.z);
     for(let i=0;i<v.strand.points.length;i++){v.strand.points[i].add(d);v.strand.previous[i].copy(v.strand.points[i]);v.strand.velocities[i].set(0,0,0);}
     v.refresh();
   }
   const storage=s.roomCenters.get('storage');
   move(hs[0],storage,1.1,0);move(hs[1],storage+5,1.2,0);move(hs[2],storage-5,1.2,0);
   phys.step(1/60,s.t,s.solids);
   s.charPos.set(storage-1.1,0,.1);s.feetY=0;s.grounded=true;
   const prompt=r.handPrompts(s.charPos.x,s.feetY,s.charPos.z).left?.name;
   const grabbed=s.toggleRelicHand('left');
   for(let i=0;i<60;i++){s.followCarriedRelic();s.updateHairStrands(1/60);}
   const carried=r.hasHand('left')&&h.pinned, handGap=Math.min(...h.points.map(p=>p.distanceTo(s.charPos.clone().set(s.charPos.x-1.12,1.38,s.charPos.z+.38))));
   const release=s.toggleRelicHand('left'),released=!r.hasHand('left')&&!h.pinned;
   const jet=phys.airJets[0];move(hs[0],jet.x,1.5,-3.2);s.charPos.set(storage,0,0);
   const p0=h.centroid(hs[0].mesh.position.clone()).clone();let peak=p0.y,maxZ=p0.z;
   for(let i=0;i<90;i++){phys.step(1/60,s.t+i/60,s.solids);s.updateHairStrands(1/60);const p=h.centroid(hs[0].mesh.position.clone());peak=Math.max(peak,p.y);maxZ=Math.max(maxZ,p.z);}
   // Introduce real hall water parcels and sample the same field used by the production strand.
   const hydro=s.roomCenters.get('hydroponics');move(hs[1],hydro,0.14,0);
   for(let x=hydro-2;x<=hydro+2;x+=.45)for(let z=-1.5;z<=1.5;z+=.45)s.flood.inject(x,z,.10,1.5,0);
   for(let i=0;i<120;i++){s.updateFloodAndMud(1/60);s.updateHairStrands(1/60);}
   const wetness=hs[1].strand.wetness,valid=hs.every(v=>v.strand.points.every(p=>[p.x,p.y,p.z].every(Number.isFinite)));
   const dry=hs[2].strand.wetness,available=m.session.outOfRun.owned.ama10_hair;
   // Removing a used key removes its replica without changing unrelated physics.
   m.session.outOfRun.owned.ama10_hair=2;s.syncRelicProps(m.session.outOfRun.owned);
   return {prompt,grabbed,carried,handGap,release,released,travel:maxZ-p0.z,lift:peak-p0.y,wetness,dry,valid,available,count:r.hair.size,removed:!hs[2].mesh.parent};
 });
 console.log('Real hair interactions',result);assert.equal(result.prompt,'AMA-10的毛');assert.ok(result.grabbed&&result.carried&&result.handGap<.02&&result.release&&result.released);
 assert.ok(result.travel>1&&result.lift>.5);assert.ok(result.wetness>.35&&result.dry<.15&&result.valid);assert.equal(result.available,3);assert.equal(result.count,2);assert.ok(result.removed);
 await new Promise(r=>setTimeout(r,1500));assert.deepEqual(errors,[]);
 console.log('Actual BaseMode random fiber, hand, shared fan, hall water, removal, WebGL passed.');
}finally{await browser?.close();await server.close();}
