import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-physics-support-qa',server:{host:'127.0.0.1',port:5451,strictPort:true,open:false,hmr:false,watch:null}});
server.middlewares.use('/__support_qa',(req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Physics support regression</title>');});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:5451/__support_qa');
 const result=await page.evaluate(async()=>{
  const {PhysicsWorld,ensureRapierReady}=await import('/src/services/physics/PhysicsWorld.ts'),
    {EntityManager}=await import('/src/entity/EntityManager.ts'),
    {RasterMap}=await import('/src/services/map/RasterMap.ts'),
    {physicalSurfaceTopAt,queryStaticObstaclesInto}=await import('/src/services/physics/StaticObstacleRegistry.ts');
  await ensureRapierReady();
  const phys=new PhysicsWorld({x:0,y:0,z:0}),map=new RasterMap(777),em=new EntityManager(phys,map);
  const yaw=Math.PI/2,b=em.create({kind:'structure',x:1,y:.2,z:2,physics:{type:'fixed',options:{
   shape:{type:'cuboid',hx:.8,hy:.2,hz:.35},rotation:{x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)},characterSurface:'step'}}});
  const h=b.rigidBody.handle;
  const initial=physicalSurfaceTopAt(1,2,0),offShape=physicalSurfaceTopAt(1.4,2,0),inside=physicalSurfaceTopAt(1,2.77,0);
  phys.step();
  const hit=phys.castRay({x:1,y:1,z:2},{x:0,y:-1,z:0},1);
  phys.setPosition(h,4,.4,5);
  const old=physicalSurfaceTopAt(1,2,.4),moved=physicalSurfaceTopAt(4,5,.3);
  phys.setBodyEnabled(h,false);const parked=physicalSurfaceTopAt(4,5,.8);
  phys.setBodyEnabled(h,true);const restored=physicalSurfaceTopAt(4,5,.8);
  em.destroy(b.id);const removed=physicalSurfaceTopAt(4,5,.8);
  const points=new Float32Array([-0.2,-.08,-.15,.2,-.08,-.15,.2,-.08,.15,-.2,-.08,.15,-.2,.08,-.15,.2,.08,-.15,.2,.08,.15,-.2,.08,.15]);
  const s=em.create({kind:'structure',x:8,y:.12,z:6,physics:{type:'dynamic',options:{shape:{type:'convexHull',points,hx:.2,hy:.08,hz:.15},characterSurface:'settled'}}});
  const sh=s.rigidBody.handle;
  const awake=physicalSurfaceTopAt(8,6,0);
  phys.sleep(sh);phys.step();
  const stable=physicalSurfaceTopAt(8,6,0),outside=physicalSurfaceTopAt(8.21,6,0);
  const noSelf=physicalSurfaceTopAt(8,6,0,.6,1.6,s.id);
  const staticEntries=[];queryStaticObstaclesInto(8,6,1,staticEntries);
  phys.applyImpulse(sh,1,0,0);const kicked=physicalSurfaceTopAt(8,6,0);phys.step();
  phys.setPosition(sh,9,.12,6);phys.setLinearVelocity(sh,0,0,0);phys.sleep(sh);phys.step();
  const resettled=physicalSurfaceTopAt(9,6,0),former=physicalSurfaceTopAt(8,6,0);
  em.clear();
  const cleared=physicalSurfaceTopAt(9,6,0);
  return {initial,offShape,inside,rayId:hit?.handle,bId:b.id,rayY:hit?.point.y,old,moved,parked,restored,removed,awake,stable,outside,noSelf,staticCount:staticEntries.length,kicked,resettled,former,cleared,bodyCount:phys.stats().bodies};
 });
 console.log('Real Rapier derived support',result,errors);
 for(const k of ['offShape','old','parked','removed','awake','outside','noSelf','kicked','former','cleared'])assert.equal(result[k],null,k);
 assert.ok(Math.abs(result.initial-.4)<1e-5&&Math.abs(result.inside-.4)<1e-5);
 assert.equal(result.rayId,result.bId);assert.ok(Math.abs(result.rayY-result.initial)<1e-5);
 assert.ok(Math.abs(result.moved-.6)<1e-5&&Math.abs(result.restored-.6)<1e-5);
 assert.ok(Math.abs(result.stable-.2)<1e-4&&Math.abs(result.resettled-.2)<1e-4);
 assert.equal(result.staticCount,0);assert.equal(result.bodyCount,0);assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
