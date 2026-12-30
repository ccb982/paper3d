import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {mkdirSync} from 'node:fs';
const server=await createServer({cacheDir:'node_modules/.vite-placement-height-qa',server:{host:'127.0.0.1',port:5491,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text().slice(0,1400));});
 await page.setViewport({width:1120,height:700});
 await page.goto('http://127.0.0.1:5491/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:180000});
 const setup=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const {locateChest}=await import('/src/systems/world/WorldChests.ts');
   const regions=[];
   for(let rx=-9;rx<=9;rx++)for(let rz=-9;rz<=9;rz++){
     const a=landformForChunk(r.worldSeed,rx*4,rz*4,15);
     if(a?.kind==='ruins')regions.push({rx,rz,a});
   }
   regions.sort((p,q)=>Math.hypot(p.a.centerX*4-ship.position.x,p.a.centerZ*4-ship.position.z)-Math.hypot(q.a.centerX*4-ship.position.x,q.a.centerZ*4-ship.position.z));
   const {rx,rz,a}=regions[0];
   for(let j=0;j<4;j++)for(let i=0;i<4;i++)r.ensureData(rx*4+i,rz*4+j);
   const boxes=[];
   for(let j=0;j<2;j++)for(let i=0;i<2;i++){const c=locateChest(r,r.worldSeed,rx*2+i,rz*2+j);if(c)boxes.push(c);}
   const box=boxes.find(x=>x.kind==='ordinary')??boxes[0];if(!box)throw Error('no castle chest');
   // A closed chest is itself a support. Probe the empty floor in the same
   // room separately so the two height layers are tested without moving loot.
   const c=[[4,0],[-4,0],[0,4],[0,-4]].map(([dx,dz])=>({...box,x:box.x+dx,z:box.z+dz})).find(p=>{
     const cell=a.sample(Math.floor(p.x/4),Math.floor(p.z/4));
     return cell.chest&&cell.surface==='timber'&&!boxes.some(b=>b.x===p.x&&b.z===p.z);
   });
   if(!c)throw Error('missing unoccupied room tile');
   const x=a.centerX*4+2,z=a.centerZ*4+2;
   const halls=[],stairs=[];
   for(let bz=rz*60;bz<rz*60+60;bz++)for(let bx=rx*60;bx<rx*60+60;bx++){
     const c=a.sample(bx,bz);if(c.cap===15&&c.roofMaterial==='brick'&&!c.stair)halls.push({x:bx*4+2,z:bz*4+2});if(c.stair)stairs[c.stair-1]={x:bx*4+2,z:bz*4+2,y:c.height};
   }
   if(halls.length!==9)throw Error('missing main keep');
   const hall=halls.sort((p,q)=>Math.hypot(p.x-x,p.z-z)-Math.hypot(q.x-x,q.z-z))[7];
   m.chunks.bootstrap(x,z);
   Object.assign(ship.position,{x,y:shipGroundSupport(r,x,z,ship.headingValue).y,z});
   m.camBlend=null;m.takeoff=false;m.landing=null;m.finishDock();
   m.cameraCtrl.update=()=>{};
   m.disasters?.dispose();m.disasters=undefined;
   window.castle={c,box,x,z,boxes,hall,halls,stairs};
   if(m.scene.fog){m.scene.fog.near=250;m.scene.fog.far=450;} // Test-only overview visibility.
   window.aimCastle=()=>{m.camera.position.set(x+102,104,z+105);m.camera.lookAt(x,0,z);m.camera.updateMatrixWorld(true);};
   window.aimCastle();
   [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
   return {x,z,boxes,keepHeight:r.surfaceHeightAtFor(hall.x,hall.z,Infinity),roomHeight:r.surfaceHeightAtFor(c.x,c.z,Infinity),floor:c.y};
 });
 console.log('castle',setup);assert.ok(setup.boxes.length>=2&&setup.roomHeight===6&&setup.floor===0&&setup.keepHeight===15);
 const result=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,{c,halls}=window.castle;
   const {addStaticObstacleRect,removeStaticObstacle}=await import('/src/services/physics/StaticObstacleRegistry.ts');
   const {allySystem}=await import('/src/systems/ally/AllySystem.ts');
   const p=m.player,top=r.surfaceHeightAtFor(c.x,c.z,Infinity),floor=r.surfaceHeightAt(c.x,c.z);
   const ray=(x,y,z)=>({origin:{x,y,z},dir:{x:0,y:-1,z:0}});
   const box=window.castle.box;
   const lid=r.placementHeightAt(box.x,box.z,box.y+1.2);
   const lidAim=m.deployAimPoint(5,ray(box.x,box.y+2,box.z));
   assertClose(lidAim.y,lid);
   function assertClose(a,b){if(Math.abs(a-b)>.003)throw Error('chest surface '+[a,b]);}
   const above=m.deployAimPoint(30,ray(c.x,top+10,c.z));
   const inside=m.deployAimPoint(30,ray(c.x,floor+2,c.z));
   if(above.y!==top||inside.y!==floor)throw Error('wrong layer '+JSON.stringify({above,inside,top,floor}));
   // Standable decoration is a placement support, but a ship deck is not.
   const sid=-999999,did=-999998;
   addStaticObstacleRect(sid,c.x,top+3,c.z,1,1,.5,0,true,false,false,false);
   addStaticObstacleRect(did,c.x,top+.2,c.z,.5,.5,.2,0,true,false,true);
   const deco=m.deployAimPoint(30,ray(c.x,top+10,c.z));
   const deck=r.standingHeightAt(c.x,c.z,top+3.5);
   removeStaticObstacle(sid);removeStaticObstacle(did);
   if(Math.abs(deco.y-(top+.4))>1e-5||deck!==top+3.5)throw Error('wrong physical support '+JSON.stringify({deco,deck}));
   // Real gameplay placement entry points. Roof and interior share x/z.
   const aim=(x,y,z,delta=8)=>{
     Object.assign(p.position,{x,y,z});
     m.camera.position.set(x,y+delta,z);m.camera.lookAt(x,y,z);m.camera.updateMatrixWorld(true);
   };
   const grant=id=>{m.itemManager.addItem('player',id,1);m.selectedQuickItem=id;};
   const launch=id=>{grant(id);m.firePlayerBullet();};
   aim(c.x,top,c.z);
   const planned=m.throwItemPlan().aim;
   launch('zuzong');
   m.updateSentinelShots(3);
   const s=m.drones.find(a=>a.itemId==='zuzong'&&Math.abs(a.position.x-c.x)<.1);
   if(!s)throw Error('sentinel not placed');
   s.holdStationY(s.position);
   const sentinel=s.position.y;
   aim(c.x,top,c.z);
   launch('hair_dryer');
   const t=m.drones.find(a=>a.kind==='dryer'&&Math.abs(a.position.x-c.x)<.1);
   if(!t)throw Error('turret not placed');
   t.holdStationY(t.position);
   const turret=t.position.y;
   aim(c.x,floor,c.z,2);
   launch('washing_machine');
   const under=m.drones.find(a=>a.kind==='washer'&&Math.abs(a.position.x-c.x)<.1);
   if(!under)throw Error('under-roof turret merged or missing');
   under.holdStationY(under.position);
   const lower=under.position.y;
   // Wall projectile retains its landing layer across flight and later interpolation.
   const h=halls[0],hTop=r.surfaceHeightAtFor(h.x,h.z,Infinity);
   aim(h.x,hTop,h.z);
   launch('tumu_laojie');m.updateSentinelShots(3);
   const w=m.playerCovers.find(a=>Math.abs(a.position.x-h.x)<.1&&Math.abs(a.position.z-h.z)<.1);
   if(!w)throw Error('wall not placed');
   for(let i=0;i<30;i++)w.onUpdate(.1);
   const wall=w.position.y;
   // Snapshot and actual restoration factory use recorded height and still track the same layer.
   const old=[s,t,under],records=old.map(a=>a.snapshotMapPlacement());
   for(const a of old){allySystem.remove(a);a.retire('mode_cleanup');}
   const pending=m.entities.mapPlacements.restore(records,()=>true,true);
   if(pending.length)throw Error('restore deferred');
   const restored=m.drones.filter(a=>Math.abs(a.position.x-c.x)<.1&&Math.abs(a.position.z-c.z)<.1&&a.mapPlacementType).map(a=>{a.holdStationY(a.position);return a.position.y;}).sort((a,b)=>a-b);
   return {planned:planned.y,top,floor,sentinel,turret,lower,wall,hTop,restored,above:above.y,inside:inside.y,deco:deco.y};
 });
 console.log('placement heights',result);
 assert.equal(result.planned,result.top);
 assert.equal(result.sentinel,result.top+.5);
 assert.equal(result.turret,result.top+.5);
 assert.equal(result.lower,result.floor+.5);
 assert.equal(result.wall,result.hTop);
 assert.deepEqual(result.restored,[result.floor+.5,result.top+.5,result.top+.5]);
 assert.deepEqual(errors,[]);
 console.log('PASS actual game placement, roof vs room, decoration vs ship, stationary and restoration');
}finally{await browser?.close();await server.close();}
