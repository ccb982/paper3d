import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-placement-activation-test',server:{host:'127.0.0.1',port:5421,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=900,600'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5421/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 const fixture=await page.evaluate(async()=>{
  const m=window.__ppMode(),{saveWorldState}=await import('/src/core/WorldStateCache.ts'),{RasterMap}=await import('/src/services/map/RasterMap.ts');
  const seed=m.session.meta.seed,r=new RasterMap(seed,m.session.meta.terrainVersion??1);
  const coords=[[0,0],[60,0],[600,600],[604,600]];
  for(const [x,z] of coords)for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++)r.ensureData(Math.floor(x/60)+dx,Math.floor(z/60)+dz);
  const y=(x,z)=>r.surfaceHeightAt(x,z)+.5;
  const placedObjects=[
   {type:'turret',x:0,y:y(0,0),z:0,hp:31,maxHp:80,data:{variant:'dryer',stationaryBaseY:y(0,0)}},
   {type:'turret',x:60,y:y(60,0),z:0,hp:42,maxHp:90,data:{variant:'washer',stationaryBaseY:y(60,0)}},
   {type:'sentinel',x:600,y:y(600,600),z:600,hp:53,maxHp:100,data:{itemId:'zuzong',stationaryBaseY:y(600,600)}},
   {type:'wall',x:604,y:y(604,600),z:600,hp:65,maxHp:100,data:{variant:'wall',heading:0,baseMaxHp:100}}
  ];
  saveWorldState({seed,levels:[],mapRecords:[],enemyWalls:[],placedObjects,markers:[],explored:null});
  return {seed,placedObjects:placedObjects.length};
 });
 console.log('Fixture',fixture);
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship&&window.__ppMode().pendingPlacedObjects?.length===3,{timeout:120000});
 const initial=await page.evaluate(()=>{
  const m=window.__ppMode();return {pending:m.pendingPlacedObjects.length,records:m.entities.mapPlacements.snapshot().map(r=>r.type),allies:m.drones.length};
 });
 assert.deepEqual(initial,{pending:3,records:['wall'],allies:0});console.log('Aircraft initial state',initial);
 await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster,{shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
  const x=60,z=0;m.chunks.bootstrap(x,z);
  Object.assign(m.ship.position,{x,y:shipGroundSupport(r,x,z,m.ship.headingValue).y,z});
  m.camBlend=null;m.takeoff=false;m.landing=null;m.finishDock();
 });
 await page.waitForFunction(()=>{const m=window.__ppMode();return m.pendingPlacedObjects.length===2&&m.drones.some(a=>a.kind==='washer'&&!a.dormant);},{timeout:45000});
 const dock=await page.evaluate(()=>{const m=window.__ppMode();return {pending:m.pendingPlacedObjects.map(r=>r.x),active:m.drones.filter(a=>a.mapPlacementType).map(a=>({kind:a.kind,hp:a.hp,dormant:a.dormant}))}});
 assert.deepEqual(dock.pending,[0,600]);assert.deepEqual(dock.active,[{kind:'washer',hp:42,dormant:false}]);console.log('Ship proximity',dock);
 await page.evaluate(()=>{const m=window.__ppMode(),p=m.player,r=m.raster;Object.assign(p.position,{x:0,y:r.surfaceHeightAt(0,0),z:0});p.controlLocked=false;p.setBodyActive(true);m.entities.onEntityMoved(p);m.cameraCtrl.snapTo(p.position.x,p.position.y,p.position.z);});
 await page.waitForFunction(()=>{const m=window.__ppMode();return m.pendingPlacedObjects.length===1&&m.worldUIManager.allyHud.entries.some(a=>a.dormant)&&m.worldUIManager.allyHud.entries.some(a=>a.itemId==='hair_dryer'&&!a.dormant);},{timeout:45000});
 const walked=await page.evaluate(async()=>{
  const m=window.__ppMode(),{loadWorldState}=await import('/src/core/WorldStateCache.ts');
  m.saveWorldStateNow();
  const hud=m.worldUIManager.allyHud,st=loadWorldState(m.session.meta.seed);
  return {pending:m.pendingPlacedObjects.length,active:m.drones.filter(a=>a.mapPlacementType).map(a=>({kind:a.kind,hp:a.hp,dormant:a.dormant})),saved:st.placedObjects.length,watchedDormant:hud.watchSlots.some(id=>id&&hud.getEntry(id)?.dormant),remoteExists:hud.entries.some(a=>a.dormant&&a.x===600)};
 });
 assert.equal(walked.saved,4);assert.equal(walked.pending,1);assert.ok(walked.active.some(a=>a.kind==='dryer'&&a.hp===31&&!a.dormant));assert.ok(!walked.watchedDormant&&walked.remoteExists);console.log('Player and roster activation',walked);
 await page.evaluate(()=>{const m=window.__ppMode();m.camBlend=null;Object.assign(m.player.position,{...m.ship.position});m.tryBoardShip();});
 await page.waitForFunction(()=>{const m=window.__ppMode();return m.phase==='sail'&&m.pendingPlacedObjects.length===3;},{timeout:45000});
 const takeoff=await page.evaluate(()=>{const m=window.__ppMode();return {pending:m.pendingPlacedObjects.length,active:m.drones.length,records:m.entities.mapPlacements.snapshot().map(r=>r.type)}});
 assert.deepEqual(takeoff,{pending:3,active:0,records:['wall']});console.log('Relocation',takeoff);
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

