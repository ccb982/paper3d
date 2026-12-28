import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-ship-progression-test',server:{host:'127.0.0.1',port:5422,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,720'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5422/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene&&!!window.__ppMode().techOverlay,{timeout:120000});
 await page.evaluate(async()=>{
  const m=window.__ppMode(),{SHIP_TECH}=await import('/src/systems/ship/ShipTech.ts');
  for(const id of new Set(SHIP_TECH.flatMap(n=>n.cost.map(c=>c.itemId))))m.itemManager.addItem('ship',id,500);
  m.techOverlay.show();
 });
 const read=()=>page.evaluate(()=>({text:document.querySelector('.ship-tech article')?.innerText,header:document.querySelector('.st-counts')?.innerText,disabled:document.querySelector('.st-install')?.disabled,nodes:document.querySelectorAll('.st-node').length,trees:document.querySelectorAll('.st-tree-tabs button').length}));
 const choose=async(id)=>page.click('[data-tech="'+id+'"]');
 const install=async(id)=>{await choose(id);const v=await read();assert.equal(v.disabled,false,id+' '+v.text);await page.click('.st-install');assert.match((await read()).text,/已安装/);};
 await page.click('[data-tree="舰船增伤"]');
 await install('support_link');
 let v=await read();assert.match(v.header,/武器配额/);assert.equal(v.nodes,3);assert.equal(v.trees,8);assert.match(v.text,/协同支援网/);
 await page.click('[data-tree="装备研发"]');await install('drone_workshop');
 await choose('field_workshop');v=await read();assert.ok(v.disabled);assert.match(v.text,/维修配额节点/);
 await page.evaluate(async()=>{const m=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts'),{SaveSystem}=await import('/src/core/SaveSystem.ts');connectRelay(m.session,'0,0',s=>SaveSystem.save(s));});
 await install('field_workshop');
 await choose('advanced_sync');v=await read();assert.ok(v.disabled);assert.match(v.text,/1\/4/);
 await page.evaluate(async()=>{const m=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts'),{SaveSystem}=await import('/src/core/SaveSystem.ts');for(const id of ['0,1','1,0','1,1'])connectRelay(m.session,id,s=>SaveSystem.save(s));});
 await install('advanced_sync');
 await page.click('[data-tree="舰船增伤"]');await install('support_array');await install('support_network');
 const research=await page.evaluate(()=>{const m=window.__ppMode(),s=m.session;return {tree:s.ship.techTree,relays:s.production.relays.length,quota:s.production.weapon,issued:s.production.issued,attack:s.player.attackPower,ui:document.querySelector('.st-support-stat').innerText};});
 assert.ok(research.tree.includes('advanced_sync')&&research.relays===4&&research.quota===research.issued&&research.attack===10);assert.match(research.ui,/70m/);
 console.log('Actual technology UI',research);
 await page.evaluate(()=>{window.__ppMode().techOverlay.dispose();window.__ppEnterWorld();});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 await page.evaluate(()=>{window.__ppMode().finishDock();});
 const game=await page.evaluate(async()=>{
  const m=window.__ppMode(),ship=m.ship.position,r=m.raster;
  m.player.attackPower=100;
  const x=ship.x+5,z=ship.z;
  for(const dx of [0,100])r.ensureData(Math.floor((x+dx)/60),Math.floor(z/60));
  m.spawnDroneNearPlayer();const drone=m.drones.at(-1);
  const turret=m.spawnTurret('dryer',x,z),merged=m.spawnTurret('merged',x,z);
  if(!turret||!merged||!drone)throw Error('assets not loaded');
  const set=(a,dx)=>{a.position.x=ship.x+dx;a.position.z=ship.z;};
  set(drone,5);const near=[drone.attackDamage(),turret.attackDamage(),merged.attackDamage()];
  set(drone,100);set(turret,100);set(merged,100);const far=[drone.attackDamage(),turret.attackDamage(),merged.attackDamage()];
  m.player.attackPower=1000;
  const scaled=[drone.attackDamage(),turret.attackDamage(),merged.attackDamage()];
  set(drone,5);m.shipDestroyed=true;const disabled=drone.attackDamage();m.shipDestroyed=false;
  // Verify the same values appear in the full ally list for actual entities.
  const {buildAllyRoster}=await import('/src/modes/world/AllyRosterSnapshot.ts');
  const roster=buildAllyRoster(m.drones,m.entities.mapPlacements,m.pendingPlacedObjects);
  return {near,far,scaled,disabled,roster:roster.map(a=>[a.itemId,a.stats?.attackPower])};
 });
 console.log('Real game allies',game);
 assert.deepEqual(game.near,[45,23,244]);assert.deepEqual(game.far,[12,6,65]);assert.deepEqual(game.scaled,[12,6,650]);assert.equal(game.disabled,12);
 assert.ok(game.roster.some(([id,d])=>id==='kaltsit_drone'&&d===45));assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

