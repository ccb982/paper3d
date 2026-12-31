import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-potato-test',server:{host:'127.0.0.1',port:5436,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,720'],protocolTimeout:240000});
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5436/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>window.__ppMode?.()?.baseScene?.gardenPotatoes?.length===1,{timeout:120000});
 const ready=await page.evaluate(async()=>{
   const m=window.__ppMode(),s=m.baseScene,{loadStaticFtxIconCanvas}=await import('/src/services/item/ItemIconRegistry.ts');
   const icon=await loadStaticFtxIconCanvas('potato'),data=icon.getContext('2d').getImageData(0,0,icon.width,icon.height).data;
   let visible=0;for(let k=3;k<data.length;k+=4)if(data[k])visible++;
   const station=s.roomStations.get('garden-potato');
   s.charPos.set(station.x,0,station.z);s.feetY=s.garden.height(station.x-s.roomCenters.get('hydroponics'),station.z);s.grounded=true;s.keys.clear();s.updateInput(1/60);
   return {label:s.activeStation?.label,width:icon.width,height:icon.height,visible,corner:data[3]};
 });
 console.log('Garden icon',ready);assert.equal(ready.label,'采摘土豆');assert.equal(ready.corner,0);assert.ok(ready.visible>50000);
 await page.keyboard.press('f');await page.waitForFunction(()=>window.__ppMode().itemManager.countItem('player','potato')===1,{timeout:15000});
 const harvested=await page.evaluate(async()=>{const m=window.__ppMode(),{SaveSystem}=await import('/src/core/SaveSystem.ts');return {removed:!m.baseScene.roomStations.has('garden-potato')&&m.baseScene.gardenPotatoes.length===0,day:m.session.story.flags['garden.potatoHarvestDay'],count:m.itemManager.countItem('player','potato'),saved:SaveSystem.hasSave()};});
 assert.deepEqual(harvested,{removed:true,day:1,count:1,saved:true});console.log('Harvest',harvested);
 // Simulate three elapsed in-game days without harvesting and reenter the real base.
 await page.evaluate(async()=>{const m=window.__ppMode(),{SaveSystem}=await import('/src/core/SaveSystem.ts');m.session.meta.day=4;SaveSystem.save(m.session);window.__game.enterBase();});
 await page.waitForFunction(()=>window.__ppMode()?.baseScene?.gardenPotatoes?.length===3,{timeout:120000});
 const pile=await page.evaluate(()=>{const m=window.__ppMode(),s=m.baseScene,station=s.roomStations.get('garden-potato');s.charPos.set(station.x,0,station.z);s.feetY=s.garden.height(station.x-s.roomCenters.get('hydroponics'),station.z);s.grounded=true;s.keys.clear();s.updateInput(1/60);return {label:s.activeStation?.label,visible:s.gardenPotatoes.length};});
 assert.deepEqual(pile,{label:'采摘土豆 ×3',visible:3});
 // Real prompt and F dispatch, all unharvested potatoes once.
 await page.keyboard.press('f');await page.waitForFunction(()=>window.__ppMode().itemManager.countItem('player','potato')===4,{timeout:15000});
 const accumulated=await page.evaluate(async()=>{const m=window.__ppMode(),{SaveSystem}=await import('/src/core/SaveSystem.ts');const saved=SaveSystem.load();return {cleared:m.baseScene.gardenPotatoes.length,day:saved.story.flags['garden.potatoHarvestDay'],count:m.itemManager.countItem('player','potato')};});
 assert.deepEqual(accumulated,{cleared:0,day:4,count:4});console.log('Accumulated harvest',accumulated);

 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.potatoFields?.castReady,{timeout:120000});
 const flight=await page.evaluate(async()=>{
  const m=window.__ppMode();m.finishDock();
  const {queryFinalStats}=await import('/src/services/combat/FinalStats.ts');
  const attack=queryFinalStats(m.player).attackPower;
  m.selectedQuickItem='potato';m.firePlayerBullet();
  const field=m.potatoFields,plant=field.plants[0];if(!plant)throw Error('not cast');
  const {x,y,z}=plant.pos;field.advance(plant.cast.arc.duration+.1);
  const mid={age:plant.age,active:plant.cast.planted,damage:field.damageAt(x,y,z)};
  field.advance(119.7);const before=field.damageAt(x,y,z);
  field.advance(.5);field.present((await import('/src/services/render/RenderManager.ts')).renderManager.fxRuntime,m.vis,m.scene);
  return {count:m.itemManager.countItem('player','potato'),mid,before,damage:field.damageAt(x,y,z),expected:Math.max(1,Math.round(attack*.5)),slow:m.aiCtx.areaMovementScale(x,y,z),handle:plant.handle?.active,mature:field.matureCount};
 });
 console.log('Throw & grow',flight);assert.equal(flight.count,3);assert.ok(flight.mid.active);assert.equal(flight.before,0);assert.equal(flight.damage,flight.expected);assert.equal(flight.slow,.55);assert.equal(flight.mature,1);assert.equal(flight.handle,true);
 await new Promise(r=>setTimeout(r,2500));assert.deepEqual(errors,[]);console.log('PASS real BaseMode harvest, save, WorldMode throw, mature and VFX');
}finally{await browser?.close();await server.close();}
