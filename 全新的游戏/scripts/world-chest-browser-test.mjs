import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-world-chest-test',server:{host:'127.0.0.1',port:5404,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5404/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.chests,{timeout:120000});
 await page.evaluate(()=>window.__ppMode().finishDock());
 await page.waitForFunction(()=>window.__ppMode()?.phase==='explore'&&!window.__ppMode()?.player.controlLocked,{timeout:120000});
 const chest=await page.evaluate(async()=>{
   const m=window.__ppMode(),f=m.chests, p=m.player.position;
   f.scan(1,true);
   let c=f.nodes.filter(n=>n.kind==='kaltsit').sort((a,b)=>Math.hypot(a.x-p.x,a.z-p.z)-Math.hypot(b.x-p.x,b.z-p.z))[0];
   if(!c) {
     const {locateChest}=await import('/src/systems/world/WorldChests.ts');
     const rx=Math.floor(p.x/120),rz=Math.floor(p.z/120);
     for(let x=rx-2;x<=rx+2&&!c;x++)for(let z=rz-2;z<=rz+2&&!c;z++){
       for(let i=x*2;i<x*2+2;i++)for(let j=z*2;j<z*2+2;j++)m.raster.ensureData(i,j);
       const n=locateChest(m.raster,m.session.meta.seed,x,z);
       if(n?.kind==='kaltsit') c=n;
     }
   }
   if(!c) return null;
   // Reposition only the isolated test player, not the real save.
   Object.assign(p,{x:c.x,y:c.y,z:c.z});m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);
   m.player.controlLocked=false;delete m.session.outOfRun.owned.ama10_hair;
   f.scan(1,true);return {id:c.id,x:c.x,y:c.y,z:c.z,prompt:f.prompt,group:!!f.view.groups.get(c.id)};
 });
 console.log('Real world chest',chest);
 assert.ok(chest?.group);assert.match(chest.prompt,/凯尔希/);
 // Real F input through WorldMode's installed binding and UI.
 await page.keyboard.press('f');
 await page.waitForFunction(()=>window.__ppMode().worldUIManager.noticeEl?.textContent?.includes('权限不足'),{timeout:45000});
 console.log('Locked UI',await page.evaluate(()=>window.__ppMode().worldUIManager.noticeEl.textContent));
 await page.evaluate(()=>{const m=window.__ppMode();m.session.outOfRun.owned.ama10_hair=1;});
 await page.keyboard.press('f');
 await page.waitForFunction(id=>window.__ppMode().session.story.events[id]?.count===1,{timeout:45000},chest.id);
 const outcome=await page.evaluate(id=>{
   const m=window.__ppMode(),s=JSON.parse(localStorage.getItem('arknights_rogue_save'));
   return {notice:m.worldUIManager.noticeEl.textContent,saved:s.story.events[id],hair:s.outOfRun.owned.ama10_hair??0,liveHair:m.session.outOfRun.owned.ama10_hair??0,opened:m.chests.nodes.find(n=>n.id===id)?.opened,group:m.chests.view.groups.get(id)?.group.name};
 },chest.id);
 console.log('Opened UI/save',outcome);assert.ok(outcome.opened&&outcome.saved.count===1&&outcome.hair===0&&outcome.liveHair===0&&outcome.group);assert.match(outcome.notice,/校验通过，已消耗 AMA-10的毛 ×1/);
 assert.deepEqual(errors,[]);
 console.log('Actual WorldMode F and rendered supply box passed.');
}finally{await browser?.close();await server.close();}
