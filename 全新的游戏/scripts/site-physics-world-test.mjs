import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-site-physics-world',server:{host:'127.0.0.1',port:5503,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:180000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:844,height:480});
 await page.goto('http://127.0.0.1:5503/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.chests&&!!window.__ppMode?.()?.relay,{timeout:120000});
 const summary=await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster,phys=m.entities.physics,player=m.player;
  const {locateChest}=await import('/src/systems/world/WorldChests.ts');
  const {locateRelay}=await import('/src/systems/world/RelayField.ts');
  const {relaySupportTop}=await import('/src/entity/RelayBeacons.ts');
  const {relayStyle}=await import('/src/entity/RelayBeaconModel.ts');
  const {physicalSurfaceTopAt,queryStaticObstaclesInto}=await import('/src/services/physics/StaticObstacleRegistry.ts');
  m.finishDock();const p=player.position;
  const rx=Math.floor(p.x/120),rz=Math.floor(p.z/120);
  let nc=null,cc=null;
  for(let i=rx-1;i<=rx+1;i++)for(let j=rz-1;j<=rz+1;j++){
   for(let x=i*2;x<i*2+2;x++)for(let z=j*2;z<j*2+2;z++)r.ensureData(x,z);
   const n=locateRelay(r,m.session.meta.seed,i,j);
   const c=locateChest(r,m.session.meta.seed,i,j);
   if(n&&Math.hypot(n.x-m.ship.position.x,n.z-m.ship.position.z)>22&&!nc)nc=n;
   if(c&&!cc)cc=c;
  }
  if(!nc||!cc)throw Error('generated landmarks missing');
  const inspect=(encounter,target,type,h)=>{
   Object.assign(p,{x:target.x+2,y:target.y,z:target.z});player.setBodyActive(true);m.entities.onEntityMoved(player);player.controlLocked=false;
   if(type==='relay')encounter.scan(1,m.ship.position,true);else encounter.scan(1,true);
   const n=encounter.nodes.find(n=>n.id===target.id);if(!n)throw Error(type+' field missing');
   const obs=[];queryStaticObstaclesInto(n.x,n.z,1,obs);
   const own=obs.find(o=>Math.hypot(o.x-n.x,o.z-n.z)<.01&&Math.abs(o.y+o.hy-(n.y+h))<.03);
   const e=own&&m.entities.get(own.id);
   const surface=physicalSurfaceTopAt(n.x,n.z,n.y+h),standing=r.standingHeightAt(n.x,n.z,n.y+h),placement=r.placementHeightAt(n.x,n.z,n.y+h);
   Object.assign(p,{x:n.x,y:n.y+h+.1,z:n.z});player.controller.landOnSupport();
   for(let k=0;k<30;k++)m.charClamp.update(player,1/60);
   return {type,ground:n.y,expected:n.y+h,surface,standing,placement,feet:p.y,body:!!e?.rigidBody,kind:e?.kind};
  };
  return [inspect(m.relay,nc,'relay',relaySupportTop(relayStyle(nc.id),false)),inspect(m.chests,cc,'chest',cc.opened?.68:.8875)];
 });
 console.log('Actual generated sites',summary);
 for(const s of summary){assert.ok(s.body&&s.kind==='structure',JSON.stringify(s));for(const key of ['surface','standing','placement','feet'])assert.ok(Math.abs(s[key]-s.expected)<.03,JSON.stringify(s));}
 assert.deepEqual(errors,[]);
 console.log('PASS actual WorldMode generated relay and chest: collision body, support, placement, CharacterClamp');
}finally{await browser?.close();await server.close();}
