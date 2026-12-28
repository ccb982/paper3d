import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-monster-cat-test',server:{host:'127.0.0.1',port:5425,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try {
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,720'],protocolTimeout:240000});
 const page=await browser.newPage();await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5425/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene&&!!window.__ppMode().techOverlay,{timeout:120000});
 const result=await page.evaluate(async()=>{
  const m=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts'),{SaveSystem}=await import('/src/core/SaveSystem.ts'),{loadStaticFtxIconCanvas}=await import('/src/services/item/ItemIconRegistry.ts');
  const icon=await loadStaticFtxIconCanvas('monster_cat');
  if(!icon)throw Error('No registered FTX icon');
  for(const id of ['sugar','berry','herb','iron_grain','ketone','device','wood','raw_rock','polyester'])m.itemManager.addItem('ship',id,100);
  for(let i=0;i<29;i++)connectRelay(m.session,'0,'+i,s=>SaveSystem.save(s));
  m.session.ship.techTree.push('training_lab','stimulant_lab');
  const locked=m.craftingManager.inspect('monster_cat').locked;
  connectRelay(m.session,'0,29',s=>SaveSystem.save(s));
  m.techOverlay.show();
  return {locked,icon:[icon.width,icon.height]};
 });
 assert.deepEqual(result,{locked:true,icon:[178,256]});
 await page.click('[data-tree="生物培养"]');await page.click('[data-tech="medical_mid"]');
 assert.match(await page.$eval('article',e=>e.innerText),/魔爪小猫/);
 await page.click('.st-install');
 assert.match(await page.$eval('article',e=>e.innerText),/已安装/);
 const made=await page.evaluate(()=>{const m=window.__ppMode();m.session.production.weapon=5;return m.craftingManager.craft('monster_cat','ship','player',3);});
 assert.equal(made,true);
 await page.evaluate(()=>{window.__ppMode().techOverlay.dispose();window.__ppEnterWorld();});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const live=await page.evaluate(()=>{
  const m=window.__ppMode();m.finishDock();const items=m.itemManager;
  const p=m.player;p.hp=30;const atk=p.attackPower,aspd=p.attackSpeed,regen=p.hpRegen;
  const item=items.getItems('player').find(i=>i.itemId==='monster_cat');
  if(!item)throw Error('no transferable crafted item');
  const use=()=>items.useItem('player',item.row,item.col).success;
  const used=[use(),use(),use()];
  const e=p.effects.find(x=>x.id==='monster_cat');
  return {used,remaining:e.remaining,stacks:e.stacks,atk:p.attackPower-atk,aspd:p.attackSpeed-aspd,regen:p.hpRegen-regen};
 });
 assert.deepEqual(live.used,[true,true,true]);assert.equal(live.stacks,3);assert.equal(live.remaining,120);assert.equal(live.aspd,52.5);assert.equal(live.regen,7);assert.ok(live.atk>0);
 await page.waitForFunction(()=>document.querySelector('.combat-player-buff')?.textContent?.includes('魔爪小猫 ×3'),{timeout:15000});
 console.log('Actual game crafting, canonical FTX, active HUD:',result,live,await page.$eval('.combat-player-buff',e=>e.textContent));
} finally {await browser?.close();await server.close();}
