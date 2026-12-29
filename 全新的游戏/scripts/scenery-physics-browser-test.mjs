import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-scenery-physics-qa',server:{host:'127.0.0.1',port:5447,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1100,700'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1100,height:700});
 await page.goto('http://127.0.0.1:5447/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const spot=await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster; m.finishDock();
  const {planChunkProps}=await import('/src/services/map/decor/MapEntityDecorBase.ts');
  const cx=Math.floor(m.player.position.x/60),cz=Math.floor(m.player.position.z/60);
  const spots=[];
  for(let j=-2;j<=2;j++)for(let i=-2;i<=2;i++){
   const x=cx+i,z=cz+j;r.ensureData(x,z);const data=r.getChunkData(x,z);if(!data)continue;
   for(const p of planChunkProps({seed:r.worldSeed,cx:x,cz:z,groupKey:data.groupKey,blockTypes:data.blockTypes,surfaceHeightAt:(wx,wz)=>r.surfaceHeightAt(wx,wz)})){
    if(p.propKey==='scenery_slab')spots.push({x:x*60+p.x,z:z*60+p.z,y:p.y,cx:x,cz:z});
   }
  }
  spots.sort((a,b)=>Math.hypot(a.x-m.player.position.x,a.z-m.player.position.z)-Math.hypot(b.x-m.player.position.x,b.z-m.player.position.z));
  const p=spots[0];if(!p)throw Error('No slab in real chunks');
  m.chunks.bootstrap(p.x,p.z);Object.assign(m.player.position,{x:p.x+8,y:r.surfaceHeightAt(p.x+8,p.z),z:p.z});m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);m.cameraCtrl.snapTo(m.player.position.x,m.player.position.y,m.player.position.z);
  window.__slabSpot=p;return p;
 });
 console.log('Slab scene',spot);
 await page.waitForFunction(()=>{const m=window.__ppMode(),p=window.__slabSpot;return m.chunks.queryScenerySlabs(p.x,p.z,1).length>0;},{timeout:180000});
 const result=await page.evaluate(async()=>{
   const m=window.__ppMode(),p=window.__slabSpot,s=m.sceneryPhysics,phys=m.physics;
   const place=m.chunks.queryScenerySlabs(p.x,p.z,1)[0];const id=place.key+':'+place.local;
   s.clear();const away={x:place.x+20,y:place.y+1,z:place.z+20};
   s.prepare(away,[],1/60);const absent=!s.clusters.has(id);
   s.prepare({x:place.x,y:place.y,z:place.z},[],1/60);let cluster=s.clusters.get(id);
   if(!cluster)throw Error('Player proximity failed');
   const count=cluster.pieces.length,playerBodies=cluster.pieces.filter(f=>f.body!==undefined).length;
   const rest=cluster.pieces.map(f=>f.mesh.position.clone());
   const initiallySleeping=cluster.pieces.every(f=>phys.isSleeping(f.body));
   let restDrift=0;
   for(let i=0;i<45;i++){phys.step();s.syncAfterPhysics();for(let j=0;j<count;j++)restDrift=Math.max(restDrift,cluster.pieces[j].mesh.position.distanceTo(rest[j]));}
   // Real terrain penetration guard: deliberately force a test fragment under the floor.
   const buried=cluster.pieces[0],by=m.entities.groundHeightAt(buried.mesh.position.x,buried.mesh.position.z,buried.mesh.position.y+.3);
   phys.setPosition(buried.body,buried.mesh.position.x,by-.12,buried.mesh.position.z);
   phys.setLinearVelocity(buried.body,1,-1,0);s.syncAfterPhysics();
   const recovered=buried.mesh.position.y>=by&&phys.getLinearVelocity(buried.body).x>.9;
   // Move out of range: remove every physics body, keep temporary fragment appearance.
   s.prepare(away,[],1/60);const parked=cluster.pieces.every(f=>f.body===undefined);
   s.clear();
   // Actual projectile from the game's pooled BulletManager approaches a real fragment in 3D.
   const {scenerySlabPieces}=await import('/src/services/map/decor/SceneryGeometry.ts');
   const part=scenerySlabPieces(place.variant)[0],co=Math.cos(place.rotY),si=Math.sin(place.rotY);
   const tx=place.x+(part.center.x*co+part.center.z*si)*place.scale,tz=place.z+(-part.center.x*si+part.center.z*co)*place.scale;
   const ty=place.y+.035+part.center.y*place.scale;
   const bullet=m.bullets.spawn({x:tx,y:ty+2.4,z:tz,dirX:0,dirY:-1,dirZ:0,speed:28,camp:'player',damage:1,lifetime:2});
   s.prepare(away,[m.bullets],.09);cluster=s.clusters.get(id);
   if(!cluster)throw Error('Projectile proximity failed');
   const projectileBodies=cluster.pieces.filter(f=>f.body!==undefined).length;
   const initial=cluster.pieces.map(f=>f.mesh.position.clone());
   let maxSpeed=0,maxDisplacement=0;
   for(let i=0;i<15;i++){
    phys.step();s.syncAfterPhysics();
    for(let j=0;j<cluster.pieces.length;j++){
     const f=cluster.pieces[j];
     const v=phys.getLinearVelocity(f.body);
     maxSpeed=Math.max(maxSpeed,Math.hypot(v.x,v.y,v.z));
     maxDisplacement=Math.max(maxDisplacement,f.mesh.position.distanceTo(initial[j]));
    }
   }
   bullet?.deactivate();bullet?.recycle?.();s.prepare(away,[],1/60);
   const finalPark=cluster.pieces.every(f=>f.body===undefined);
   const screenshotCamera=m.camera.clone();screenshotCamera.position.set(place.x+3,place.y+4,place.z+3);screenshotCamera.lookAt(place.x,place.y,place.z);screenshotCamera.updateMatrixWorld();
   m.renderer.render(m.scene,screenshotCamera);
   const image=m.renderer.domElement.toDataURL('image/png');
   s.clear();return {absent,parked,count,playerBodies,projectileBodies,maxSpeed,maxDisplacement,initiallySleeping,restDrift,recovered,finalPark,remaining:s.stats.bodies,image};
 });
 const {image,...stats}=result;
 const {writeFileSync}=await import('node:fs');writeFileSync(path.join(os.tmpdir(),'scenery-physics-live.png'),Buffer.from(image.split(',')[1],'base64'));
 console.log('Actual physics',stats,errors);
 assert.ok(stats.absent&&stats.parked&&stats.finalPark);assert.ok(stats.count>=2&&stats.count<=6);
 assert.equal(stats.initiallySleeping,true);assert.equal(stats.recovered,true);assert.ok(stats.restDrift<.003,JSON.stringify(stats));assert.equal(stats.playerBodies,stats.count);assert.equal(stats.projectileBodies,stats.count);assert.equal(stats.remaining,0);
 assert.ok(stats.maxSpeed>.4&&stats.maxDisplacement>.03,JSON.stringify(stats));assert.deepEqual(errors,[]);
 // Locate an actual industrial chunk with all fixed scenery models, using the same world generator.
 const industrial=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster;
   const {planChunkProps}=await import('/src/services/map/decor/MapEntityDecorBase.ts');
   const cx=Math.floor(m.player.position.x/60),cz=Math.floor(m.player.position.z/60);
   for(let d=0;d<=9;d++)for(let j=-d;j<=d;j++)for(let i=-d;i<=d;i++){
     if(Math.max(Math.abs(i),Math.abs(j))!==d)continue;
     const x=cx+i,z=cz+j;r.ensureData(x,z);const data=r.getChunkData(x,z);if(!data)continue;
     const props=planChunkProps({seed:r.worldSeed,cx:x,cz:z,groupKey:data.groupKey,blockTypes:data.blockTypes,surfaceHeightAt:(wx,wz)=>r.surfaceHeightAt(wx,wz)});
     const models=new Set(props.filter(p=>p.propKey.startsWith('scenery_')&&p.propKey!=='scenery_slab').map(p=>p.propKey));
     if(models.size!==3)continue;
     m.chunks.bootstrap(x*60+30,z*60+30);
     const wx=x*60+30,wz=z*60+30;
     Object.assign(m.player.position,{x:wx,y:r.surfaceHeightAt(wx,wz),z:wz});m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);m.cameraCtrl.snapTo(wx,m.player.position.y,wz);
     window.__industrial={cx:x,cz:z};return window.__industrial;
   }
   throw Error('No industrial chunk with all three fixed models');
 });
 console.log('Industrial scene',industrial);
 await page.waitForFunction(async()=>{
   const m=window.__ppMode(),p=window.__industrial,{chunkKeyOf}=await import('/src/services/map/RasterMap.ts');
   const k=chunkKeyOf(p.cx,p.cz);return m.chunks.propLayers.has(k)&&m.chunks.propBodies.has(k);
 },{timeout:180000});
 const fixed=await page.evaluate(async()=>{
   const m=window.__ppMode(),p=window.__industrial,
     {chunkKeyOf}=await import('/src/services/map/RasterMap.ts'),
     {queryStaticObstaclesInto}=await import('/src/services/physics/StaticObstacleRegistry.ts');
   const k=chunkKeyOf(p.cx,p.cz),plan=m.chunks.decorCache.get(k);
   const types=['scenery_vent','scenery_conduit','scenery_service'],out=[];
   for(const type of types){
     const q=plan.props.find(p=>p.propKey===type);if(!q)throw Error(type+' not present');
     const x=p.cx*60+q.x,z=p.cz*60+q.z,obs=[];queryStaticObstaclesInto(x,z,1,obs);
     const ob=obs.find(o=>m.chunks.propBodies.get(k).includes(o.id)&&o.hw!==undefined&&Math.hypot(o.x-x,o.z-z)<.1);
     if(!ob)throw Error(type+' missing static obstacle');
     m.physics.step();
     const hit=m.physics.castRay({x:ob.x,y:ob.y+ob.hy+.5,z:ob.z},{x:0,y:-1,z:0},.55);
     out.push({type,kind:m.entities.get(ob.id)?.kind,fixed:m.entities.get(ob.id)?.rigidBody.type,hit:hit?.handle===ob.id,rect:ob.hw!==ob.hl});
   }
   return out;
 });
 console.log('Fixed scenery',fixed,errors);
 assert.equal(fixed.length,3);assert.ok(fixed.every(x=>x.kind==='structure'&&x.fixed==='fixed'&&x.hit&&x.rect),JSON.stringify(fixed));assert.deepEqual(errors,[]);

}finally{await browser?.close();await server.close();}
