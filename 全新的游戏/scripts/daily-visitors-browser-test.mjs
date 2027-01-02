import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(executablePath);
const server=await createServer({cacheDir:'node_modules/.vite-hange-npc',server:{open:false,host:'127.0.0.1',port:5598,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath,headless:true,args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:900,height:520});await page.goto('http://127.0.0.1:5598/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:150000});
 await page.evaluate(()=>{const m=window.__ppMode();m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();m.visitorManager.beginDay(m.curDay);});
 await page.waitForFunction(()=>{const m=window.__ppMode(),v=m.visitorManager;return !!v.daily;},{timeout:60000});
 const spot=await page.evaluate(async()=>{
  const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');const m=window.__ppMode(),v=m.visitorManager,d=v.daily,map=m.raster;
  if(d.claims.size){
   const [key,claim]=d.claims.entries().next().value;
   const [bx,bz]=key.slice(5).split(',').map(Number);
   return {key,x:(bx+.5)*4,z:(bz+.5)*4,claim};
  }
  for(let rz=-2;rz<=3;rz++)for(let rx=-2;rx<=3;rx++){
   const region=landformForChunk(map.worldSeed,rx*4,rz*4,15);if(region?.kind!=='ruins')continue;
   for(let z=rz*60;z<(rz+1)*60;z++)for(let x=rx*60;x<(rx+1)*60;x++){
    if(!region.sample(x,z).npcRoom||!d.roomRoll(x,z))continue;
    const cx=Math.floor(x/15),cz=Math.floor(z/15);map.ensureData(cx,cz);
    const data=map.getChunkData(cx,cz),i=(z-cz*15)*15+x-cx*15;if(!data.npcRooms?.[i])continue;
    v.scanRooms(1,(x+.5)*4,(z+.5)*4);return {key:'room:'+x+','+z,x:(x+.5)*4,z:(z+.5)*4,claim:d.claims.get('room:'+x+','+z)};
   }
  }throw Error('no room candidate');
 });
 console.log('Room candidate',spot);assert.ok(spot.claim);
 await page.waitForFunction(id=>window.__ppMode().visitorManager.visitors.some(v=>v.def.id===id&&v.roomResident&&v.dialogueView),{timeout:60000},spot.claim);
 const check=await page.evaluate(async spot=>{
  const {buildVisibility}=await import('/src/services/visibility.ts');
  const m=window.__ppMode(),v=m.visitorManager,actor=v.visitors.find(n=>n.def.id===spot.claim);
  const before={x:actor.position.x,y:actor.position.y,z:actor.position.z};
  // Real scene camera and the real culling system, not a fake seen flag.
  const camera=m.camera;camera.position.set(before.x,before.y+1.6,before.z+7);camera.lookAt(before.x,before.y+1.5,before.z);camera.updateMatrixWorld(true);
  m.entities.cull(buildVisibility(camera));v.recordVisible();
  const seen=actor.seenToday,visible=actor.inFrustum;
  for(let i=0;i<60;i++)actor.onUpdate(.1);
  const move=Math.hypot(actor.position.x-before.x,actor.position.z-before.z);
  return {resident:actor.roomResident,target:actor.distanceToTarget(),roomDistance:Math.hypot(before.x-spot.x,before.z-spot.z),seen,visible,move,seenCount:v.daily.seen.size,traveler:v.daily.claims.has('traveler'),limit:v.daily.limit,claims:v.daily.claims.size,insiders:v.insiders.length,noShip:v.visitors.every(v=>v.roomResident)};
 },spot);
 console.log('Room NPC',check);assert.ok(check.resident&&check.roomDistance<2&&check.seen&&check.visible&&!check.traveler&&check.move>.2&&check.noShip&&check.insiders===0&&check.claims<=check.limit&&check.limit>=1&&check.limit<=3);assert.ok(check.seenCount<=check.limit);
 assert.deepEqual(errors,[]);console.log('DAILY VISITORS BROWSER PASS');
}finally{await browser?.close();await server.close();}
