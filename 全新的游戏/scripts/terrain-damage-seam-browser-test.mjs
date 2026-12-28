import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-damage-seam-test',server:{host:'127.0.0.1',port:5418,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=900,600'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5418/?perf=1&seed=1035430296',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 const fixture=await page.evaluate(async()=>{
  const m=window.__ppMode();
  const {saveWorldState,loadWorldState}=await import('/src/core/WorldStateCache.ts');
  const {chunkKeyOf}=await import('/src/services/map/RasterMap.ts');
  const levels=new Map();
  for(let z=-4;z<4;z++)for(let x=-4;x<4;x++)if(x>=0||z>=0){
   const cx=Math.floor(x/60),cz=Math.floor(z/60),key=chunkKeyOf(cx,cz);
   let lv=levels.get(key);if(!lv){lv=new Uint8Array(3600);levels.set(key,lv);}
   lv[(z-cz*60)*60+x-cx*60]=5;
  }
  const seed=m.session.meta.seed;
  saveWorldState({seed,levels:[...levels],mapRecords:[],placedObjects:[],enemyWalls:[],markers:[{x:0,z:0,label:'seam regression',color:'#ffbb00'}],explored:null});
  const st=loadWorldState(seed);
  return {seed,levels:st.levels.length,marker:st.markers[0].label};
 });
 console.log('Isolated saved pit fixture',fixture);assert.equal(fixture.levels,3);
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster;
  const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
  const x=-12,z=-12;
  m.chunks.bootstrap(x,z);
  Object.assign(m.ship.position,{x,y:shipGroundSupport(r,x,z,m.ship.headingValue).y,z});
  m.camBlend=null;m.takeoff=false;m.landing=null;m.finishDock();
  Object.assign(m.player.position,{x:-4,y:r.surfaceHeightAt(-4,-4),z:-4});
  m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);m.player.controlLocked=false;
  m.cameraCtrl.snapTo(m.player.position.x,m.player.position.y,m.player.position.z);
 });
 await page.waitForFunction(()=>{
  const m=window.__ppMode();if(!m.chunks)return false;
  return [[-1,-1],[0,-1],[-1,0],[0,0]].every(([x,z])=>m.chunks.terrainVisuals.has((x+4096)*8192+z+4096));
 },{timeout:180000});
 const result=await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster;
  const {buildFaceTable}=await import('/src/services/map/FaceTable.ts');
  const {topYView,POS_XZ_OFF,POS_XZ_SPAN,POS_Y_OFF,POS_Y_SPAN}=await import('/src/services/map/FaceBuild.ts');
  const pack=(a,off,span)=>Math.max(0,Math.min(65535,Math.round((a-off)*65535/span)));
  const chunks=[];
  for(const [cx,cz] of [[-1,-1],[0,-1],[-1,0],[0,0]]){
   const key=(cx+4096)*8192+cz+4096,v=m.chunks.terrainVisuals.get(key),src=r.chunkSource(cx,cz),t=buildFaceTable(src,cx,cz);
   const bx=cx===0?0:-1,bz=cz===0?0:-1;
   const expected=pack(topYView(t,src,bx,bz,0,0),POS_Y_OFF,POS_Y_SPAN);
   const xq=pack(cx===0?-30:30,POS_XZ_OFF,POS_XZ_SPAN),zq=pack(cz===0?-30:30,POS_XZ_OFF,POS_XZ_SPAN);
   const a=v.top.geometry.getAttribute('position').array;
   const ys=[];
   for(let i=0;i<a.length;i+=3)if(a[i]===xq&&a[i+2]===zq)ys.push(a[i+1]);
   // If the one corner happens to be in a neutral shared instance, that
   // instance's profile is evaluated by the same canonical vertex shader.
   if(!ys.length&&v.sharedTop){
    const {sampleFineTop}=await import('/src/services/map/FineTopProfile.ts');
    const params=v.sharedTop.instanceMatrix.array,ids=v.sharedTop.userData.sharedFineIds;
    const cell=(cz===0?0:59)*60+(cx===0?0:59),i=Array.from(ids).indexOf(cell);
    if(i>=0)ys.push(pack(sampleFineTop(params.subarray(i*16,i*16+16),cx===0?0:1,cz===0?0:1),POS_Y_OFF,POS_Y_SPAN));
   }
   const mismatch=ys.some(y=>Math.abs(y-expected)>1);
   v.top.onBeforeRender=()=>{window.__seamDraws=(window.__seamDraws??0)+1;};
   chunks.push({cx,cz,ys,expected,mismatch,vertices:a.length/3});
  }
  return {depth:r.levelDepthAt(0,0),pit:r.levelDepthAt(1.5,1.5),chunks};
 });
 console.log('Restored actual game mesh corner',result);
 assert.equal(result.depth,0);assert.ok(result.pit>0.1);
 assert.ok(result.chunks.every(c=>c.ys.length>0&&!c.mismatch));
 await page.waitForFunction(()=>window.__seamDraws>0,{timeout:45000});
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

