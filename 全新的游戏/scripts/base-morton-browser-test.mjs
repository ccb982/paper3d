import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-base-morton',server:{host:'127.0.0.1',port:5572,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:180000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.setViewport({width:1200,height:760});
 await page.goto('http://127.0.0.1:5572/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.relicProps,{timeout:120000});
 const setup=await page.evaluate(async()=>{
  const m=window.__ppMode(),s=m.baseScene,r=s.relicProps,im=m.itemManager;
  m.session.outOfRun.owned.morton=2;await r.ready;s.syncRelicProps(m.session.outOfRun.owned);
  const bodies=r.instances.get('morton'),a=r.mortons.get(bodies[0]);const old=a.phase,bodyQ=bodies[0].quaternion.toArray();
  r.updateMorton(.5,false);
  const spin=a.phase-old,axis=a.visual.rotation.y,sway=a.visual.rotation.z,bodyUnchanged=bodyQ.every((v,i)=>v===bodies[0].quaternion.toArray()[i]);
  // Actual inventory equip operations, including duplicated gear.
  for(let i=0;i<2;i++){const g=im.grantItem('rabbit_mask',1,'npc'),loc=im.getItems(g.layer).find(v=>v.itemId==='rabbit_mask');if(!im.useItem(g.layer,loc.row,loc.col).success)throw Error('equip failed');}
  s.update(1/60);
  await Promise.all([...r.mortons.values()].flatMap(v=>[v.front.chain,v.back.chain]));
  s.update(1/60);
  const {loadFtxCached}=await import('/src/services/fx/AssetCache.ts'),{RABBIT_HEAD_ASSET}=await import('/src/services/render/FtxRegion.ts');
  const source=await loadFtxCached(RABBIT_HEAD_ASSET);
  const views=[...r.mortons.values()];
  const masks=views.map(v=>({front:v.front.mounted.size,back:v.back.mounted.size,shared:v.front.mounted.get('rabbit_mask').asset===source&&v.back.mounted.get('rabbit_mask').asset===source,mounted:v.front.mounted.get('rabbit_mask').quad.meshObject.parent===v.visual,geometry:v.front.mounted.get('rabbit_mask').quad.meshObject.geometry.index.count}));
  const p=bodies[0].getWorldPosition(s.charPos.clone());s.charPos.set(p.x-1.05,0,p.z);s.feetY=0;s.grounded=true;
  const grabbed=s.toggleRelicHand('left');
  const before=a.phase;s.followCarriedRelic();r.updateMorton(.25,true);
  const carried=grabbed&&r.hasHand('left')&&a.phase!==before;
  const released=s.toggleRelicHand('left');
  const ownership=m.session.outOfRun.owned.morton;
  const one=im.removeFromSlot(im.getSlots().indexOf('rabbit_mask'));s.update(1/60);
  await Promise.all([a.front.chain,a.back.chain]);const retained=a.front.mounted.size===1;
  const two=im.removeFromSlot(im.getSlots().indexOf('rabbit_mask'));s.update(1/60);
  await Promise.all([a.front.chain,a.back.chain]);const cleared=views.every(v=>v.front.mounted.size===0&&v.back.mounted.size===0);
  m.session.outOfRun.owned.morton=1;s.syncRelicProps(m.session.outOfRun.owned);
  return {count:bodies.length,spin,axis,sway,bodyUnchanged,masks,grabbed,carried,released,ownership,one,two,retained,cleared,removed:r.mortons.size};
 });
 console.log('Base Morton',setup);
 assert.ok(Math.abs(setup.spin-1.4)<1e-6&&Math.abs(setup.axis-1.4)<1e-6&&Math.abs(setup.sway)<=8*Math.PI/180&&setup.bodyUnchanged);
 assert.equal(setup.masks.length,2);
 assert.ok(setup.masks.every(v=>v.front===1&&v.back===1&&v.shared&&v.mounted&&v.geometry===24));
 assert.ok(setup.grabbed&&setup.carried&&setup.released&&setup.one&&setup.two&&setup.retained&&setup.cleared);
 assert.equal(setup.ownership,2);assert.equal(setup.removed,1);
 await new Promise(r=>setTimeout(r,1200));assert.deepEqual(errors,[]);
 console.log('PASS actual BaseMode prop rotation, two-sided shared masks, equipment stack, carrying and removal');
}finally{await browser?.close();await server.close();}
