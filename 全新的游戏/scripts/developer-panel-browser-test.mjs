import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-developer-qa',server:{host:'127.0.0.1',port:5468,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-gpu-sandbox'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1024,height:640});
 await page.goto('http://127.0.0.1:5468/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 assert.equal(await page.$eval('#developer-launcher',e=>getComputedStyle(e).display),'none');
 // Actual settings entry and input elements, not direct state mutation.
 await page.evaluate(()=>window.toggleSettings());
 await page.click('#developer-toggle');
 assert.equal(await page.$eval('#developer-launcher',e=>getComputedStyle(e).display),'block');
 await page.click('#developer-open');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 async function add(kind,id,count){
  await page.select('#developer-kind',kind);await page.select('#developer-item',id);
  await page.$eval('#developer-count',(e,v)=>e.value=String(v),count);
  await page.click('#developer-add');
  return page.$eval('#developer-status',e=>e.textContent);
 }
 const baseResult=await add('item','monster_cat',7);assert.match(baseResult,/玩家背包/);
 assert.match(await add('relic','black_crown',2),/已添加/);
 assert.match(await add('quota','quota',33),/已添加/);
 const granted=await page.evaluate(()=>{
  const m=window.__ppMode(),s=m.session;
  const saved=JSON.parse(localStorage.getItem('arknights_rogue_save'));
  const get=(a)=>a.inventories.player.flat().find(x=>x?.itemId==='monster_cat')?.stackSize;
  return {count:get(s),saved:get(saved),relic:s.outOfRun.owned.black_crown,quota:s.production.quota,savedQuota:saved.production.quota,meteorDisabled:document.querySelector('#developer-meteor').disabled};
 });
 console.log('Base grants',granted);
 assert.equal(granted.count,7);assert.equal(granted.saved,7);assert.ok(granted.relic>=2);assert.ok(granted.quota>=33);assert.equal(granted.quota,granted.savedQuota);assert.ok(granted.meteorDisabled);
 // Every close path must preserve the developer mode and its launcher.
 for(const button of ['#developer-return','#developer-close']){
  await page.click(button);
  assert.equal(await page.$eval('#developer-panel',e=>getComputedStyle(e).display),'none');
  assert.equal(await page.$eval('#developer-launcher',e=>getComputedStyle(e).display),'block');
  assert.equal(await page.evaluate(()=>localStorage.getItem('paper3d_developer_mode')),'1');
  await page.click('#developer-launcher');
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 }
 await page.keyboard.press('Escape');
 assert.equal(await page.$eval('#developer-panel',e=>getComputedStyle(e).display),'none');
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.disasters&&!!window.__ppMode?.()?.ship,{timeout:180000});
 await page.keyboard.press('F8');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 assert.equal(await page.$eval('#developer-meteor',e=>e.disabled),true);
 assert.equal(await page.$eval('#developer-stop',e=>e.disabled),true);
 await page.keyboard.press('Escape');
 await page.evaluate(()=>window.__ppMode().finishDock());
 await page.waitForFunction(()=>window.__ppMode()?.phase==='explore',{timeout:60000});
 await page.keyboard.press('F8');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 assert.match(await add('item','monster_cat',3),/玩家背包/);
 await page.click('#developer-blizzard');
 const storm=await page.evaluate(()=>{const m=window.__ppMode(),d=m.disasters.director;return {kind:d.plan.kind,active:d.active,view:!!m.disasters.blizzard,count:m.session.inventories.player.flat().find(x=>x?.itemId==='monster_cat')?.stackSize};});
 console.log('Blizzard',storm);
 assert.equal(storm.kind,'blizzard');assert.ok(storm.active&&storm.view);assert.equal(storm.count,10);
 await page.click('#developer-meteor');
 assert.match(await page.$eval('#developer-status',e=>e.textContent),/正在进行/);
 // Let the real encounter cross its cleanup phase, then summon the other kind.
 await page.evaluate(()=>{const e=window.__ppMode().disasters;e.update(155,null);});
 await page.click('#developer-meteor');
 const meteor=await page.evaluate(()=>{const e=window.__ppMode().disasters,d=e.director;return {kind:d.plan.kind,active:d.active,strikes:d.strikes.length,view:!!e.view};});
 console.log('Meteor',meteor);
 assert.equal(meteor.kind,'meteor');assert.ok(meteor.active&&meteor.view&&meteor.strikes>=5);
 await page.click('#developer-stop');
 const stopped=await page.evaluate(()=>{
   const e=window.__ppMode().disasters,d=e.director,before=d.impacted;
   e.update(155,null);
   return d.finished&&!d.active&&!e.view&&d.impacted===before;
 });
 assert.ok(stopped,'stopping the event must cancel pending impacts');
 await page.click('#developer-blizzard');
 await page.click('#developer-stop');
 assert.ok(await page.evaluate(()=>!window.__ppMode().disasters.blizzard));
 await page.click('#developer-return');
 assert.equal(await page.$eval('#developer-launcher',e=>getComputedStyle(e).display),'block');
 assert.equal(await page.$eval('#developer-panel',e=>getComputedStyle(e).display),'none');
 await page.keyboard.press('F8');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 assert.equal(await page.evaluate(()=>localStorage.getItem('paper3d_developer_mode')),'1');
 await page.keyboard.press('Escape');
 // Only settings can disable the mode; verify explicit recovery shortcut as well.
 await page.evaluate(()=>window.__game.enterBase());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.toggleSettings());
 await page.click('#developer-toggle');
 assert.equal(await page.$eval('#developer-launcher',e=>getComputedStyle(e).display),'none');
 await page.evaluate(()=>window.toggleSettings());
 await page.keyboard.down('Shift');await page.keyboard.press('F8');await page.keyboard.up('Shift');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
 assert.equal(await page.evaluate(()=>localStorage.getItem('paper3d_developer_mode')),'1');
 assert.deepEqual(errors,[]);
 console.log('Developer UI passed.');
}finally{await browser?.close();await server.close();}
