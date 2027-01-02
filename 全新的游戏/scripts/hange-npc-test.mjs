import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath);
const server=await createServer({cacheDir:'node_modules/.vite-hange-npc',server:{open:false,host:'127.0.0.1',port:5597,strictPort:true,hmr:false,watch:null}});
let browser;
try {
 await server.listen();
 browser=await puppeteer.launch({executablePath,headless:true,args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:980,height:550});
 await page.goto('http://127.0.0.1:5597/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 const names=await page.$eval('#developer-npc',e=>Array.from(e.options,o=>o.value));assert.equal(names.length,8);assert.ok(names.includes('hange'));
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:120000});
 await page.evaluate(async names=>{const m=window.__ppMode();m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();m.visitorManager.beginDay(m.curDay);for(const id of names)await m.visitorManager.spawnDebug(id,()=>({x:m.player.position.x+3,y:m.player.position.y,z:m.player.position.z,interior:false}));},names);
 await page.waitForFunction(()=>{const m=window.__ppMode();return [...m.visitorManager.visitors,...m.visitorManager.insiders].some(v=>v.def.id==='hange'&&v.bodyRenderer?.faceTex);},{timeout:60000});
 const field=await page.evaluate(()=>{const m=window.__ppMode(),v=[...m.visitorManager.visitors,...m.visitorManager.insiders].find(v=>v.def.id==='hange');const asset=v.anim.source; if(v.visitPhase==='approaching'){m.startVisitorDialogue(v);const speaker=m.dialogue.speaker;m.dialogue.advance();m.dialogue.advance();m.dialogue.advance();v.arrive();return {speaker,frames:asset.frameNames(),texture:!!v.bodyRenderer.faceTex,closed:!m.dialogue.isActive};}return {speaker:v.def.name,frames:asset.frameNames(),texture:!!v.bodyRenderer.faceTex,closed:true};});
 console.log('Hange field',field);assert.deepEqual(field,{speaker:'寒哥',frames:['前'],texture:true,closed:true});
 await page.evaluate(()=>{const m=window.__ppMode();for(const v of [...m.visitorManager.visitors])v.arrive();m.player.position.x=m.ship.position.x;m.player.position.z=m.ship.position.z;m.player.position.y=m.ship.position.y;if(!m.enterShipInterior())throw Error('enter interior');});
 await page.waitForFunction(()=>window.__ppMode().shipInterior?.eventBodies.some(b=>b.id==='hange'&&b.body.faceTex),{timeout:60000});
 const cabin=await page.evaluate(async()=>{const m=window.__ppMode(),i=m.shipInterior,index=i.eventBodies.findIndex(b=>b.id==='hange');const {interiorVisitors}=await import('/src/systems/visitors/InteriorVisitors.ts');const guests=interiorVisitors(m.visitorManager.insiders,()=>{});i.stations.find(s=>s.followBodyIndex===index).cb();return {speaker:m.dialogue.speaker,models:i.eventBodies.length,anchors:new Set(guests.bodies.map(b=>b.x+','+b.z)).size,all:m.visitorManager.insiders.length};});
 console.log('Hange cabin',cabin);assert.equal(cabin.speaker,'寒哥');assert.equal(cabin.models,cabin.all);assert.equal(cabin.anchors,cabin.all);assert.deepEqual(errors,[]);console.log('HANGE NPC PASS');
}finally{await browser?.close();await server.close();}
