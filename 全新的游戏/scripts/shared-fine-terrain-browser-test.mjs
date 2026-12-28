import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-shared-fine-test',server:{host:'127.0.0.1',port:5407,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=960,600'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5407/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 await page.evaluate(()=>window.__ppMode().finishDock());
 await page.waitForFunction(()=>{
   const t=window.__ppMode()?.chunks?.terrainVisuals;if(!t)return false;
   const items=[...t.values()].filter(v=>v.sharedTop?.count>10);
   return items.some((v,i)=>items.slice(i+1).some(w=>w.sharedTop.geometry===v.sharedTop.geometry));
 },{timeout:180000});
 const selected=await page.evaluate(()=>{
   const m=window.__ppMode(),t=m.chunks.terrainVisuals;
   const a=[...t.entries()].filter(([k,v])=>v.sharedTop?.count>10);
   a.sort((a,b)=> Math.hypot(a[1].top.parent.position.x-m.player.position.x,a[1].top.parent.position.z-m.player.position.z)-Math.hypot(b[1].top.parent.position.x-m.player.position.x,b[1].top.parent.position.z-m.player.position.z));
   const found=a.find(([k,v])=>a.some(([l,w])=>l!==k&&w.sharedTop.geometry===v.sharedTop.geometry));
   const [key,v]=found;const group=v.top.parent;
   const ids=v.sharedTop.userData.sharedFineIds;
   const target=[...ids].find(i=>i%60>3&&i%60<56&&Math.floor(i/60)>3&&Math.floor(i/60)<56)??ids[0];
   const x=group.position.x-30+target%60+.5,z=group.position.z-30+Math.floor(target/60)+.5;
   const ref=v.sharedTop.geometry;
   window.__arcTest={key,target,ref,initial:v.sharedTop.count,top:v.top,oldIds:[...ids]};
   const other=a.find(([l,w])=>l!==key&&w.sharedTop.geometry===ref);
   const info={key,target,x,z,count:v.sharedTop.count,wall:v.sharedWall?.count??0,sameRef:other[1].sharedTop.geometry===ref,fs:v.sharedTop.userData.fineS};
   m.chunks.digRect(x,z,.15,.15);
   return info;
 });
 console.log('Real shared terrain',selected);assert.ok(selected.sameRef&&selected.count>10);
 await page.waitForFunction(()=>{
   const a=window.__arcTest,m=window.__ppMode(),v=m.chunks.terrainVisuals.get(a.key);
   return v?.sharedTop&&!v.sharedTop.userData.sharedFineIds.includes(a.target);
 },{timeout:120000});
 const result=await page.evaluate(()=>{
   const a=window.__arcTest,m=window.__ppMode(),v=m.chunks.terrainVisuals.get(a.key);
   return {sameRef:v.sharedTop.geometry===a.ref,remaining:v.sharedTop.count,oldCount:a.initial,topMeshReused:v.top===a.top,
     oldCellStillThere:v.sharedTop.userData.sharedFineIds.includes(a.target),unchangedCount:a.oldIds.filter(i=>v.sharedTop.userData.sharedFineIds.includes(i)).length,renderCalls:m.renderer.info.render.calls,triangles:m.renderer.info.render.triangles};
 });
 console.log('Dig detach',result);assert.ok(result.sameRef&&result.topMeshReused&&!result.oldCellStillThere&&result.unchangedCount>=result.oldCount-9);
 const pixels=await page.evaluate(async()=>{
   const m=window.__ppMode(),a=window.__arcTest;
   const cx=Math.floor(a.key/8192)-4096,cz=a.key%8192-4096;
   const {verifyFineRendering}=await import('/scripts/shared-fine-render-check.ts');
   return verifyFineRendering(m.raster,cx,cz);
 });
 console.log('Production vertex shader image comparison',pixels);
 assert.ok(pixels.occupied>10000 && pixels.coverage/pixels.occupied<.003 && pixels.different/pixels.occupied<.01);
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
