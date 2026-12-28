import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-river-test',server:{host:'127.0.0.1',port:5413,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1024,700'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5413/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const target=await page.evaluate(async()=>{
   const m=window.__ppMode(),r=m.raster,ship=m.ship;
   const {landformForChunk}=await import('/src/services/map/WorldLandforms.ts');
   const {shipGroundSupport}=await import('/src/services/ship/DockResolver.ts');
   const pairs=[], all=[];
   for(let cx=-48;cx<=48;cx+=4)for(let cz=-48;cz<=48;cz+=4){
     const a=landformForChunk(r.worldSeed,cx,cz,15),b=landformForChunk(r.worldSeed,cx,cz+4,15);
     if(a?.hasRiver&&b?.hasRiver){all.push({a,b,cx,cz});if(a.kind!==b.kind)pairs.push({a,b,cx,cz});}
   }
   const candidates=pairs.length?pairs:all;
   candidates.sort((p,q)=>Math.hypot(p.a.centerX*4-ship.position.x,p.a.centerZ*4-ship.position.z)-Math.hypot(q.a.centerX*4-ship.position.x,q.a.centerZ*4-ship.position.z));
   const p=candidates[0];if(!p)throw Error('no river seam '+JSON.stringify({seed:r.worldSeed,version:r.terrainVersion}));
   const z=(p.cz+4)*15-2, x0=p.cx*15;
   const row=Array.from({length:60},(_,i)=>x0+i).filter(x=>p.a.sample(x,z).surface==='water');
   const x=row.at(-1)+2;
   const wx=x*4+2,wz=z*4+2;
   m.chunks.bootstrap(wx,wz);
   const support=shipGroundSupport(r,wx,wz,ship.headingValue);
   Object.assign(ship.position,{x:wx,y:support.y,z:wz});
   m.camBlend=null;m.takeoff=false;m.landing=null;
   m.finishDock();
   window.__riverSeam={cx:p.cx,cz:p.cz+4,from:p.a.kind,to:p.b.kind};
   return {x:wx,z:wz,from:p.a.kind,to:p.b.kind,liquidCells:row.length};
 });
 console.log('Loaded river seam',target);
 await page.waitForFunction(()=>{
   const m=window.__ppMode(),p=window.__riverSeam,w=m?.chunks?.water;
   if(!w)return false;
   // Current renderer merges water across chunks by body, not per-chunk meshes.
   const inColumn=k=>Math.floor(k/8192)-4096>=p.cx&&Math.floor(k/8192)-4096<p.cx+4;
   return [...w.bodyChunks.entries()].some(([id,keys])=>(w.bodyMeshes.has(id)||w.farRaws.has(id))&&
     [...keys].some(k=>inColumn(k)&&k%8192-4096===p.cz-1)&&
     [...keys].some(k=>inColumn(k)&&k%8192-4096===p.cz));
 },{timeout:180000});
 const info=await page.evaluate(()=>{
   const m=window.__ppMode(),p=window.__riverSeam,w=m.chunks.water;
   const inColumn=k=>Math.floor(k/8192)-4096>=p.cx&&Math.floor(k/8192)-4096<p.cx+4;
   const found=[...w.bodyChunks.entries()].find(([id,keys])=>(w.bodyMeshes.has(id)||w.farRaws.has(id))&&
     [...keys].some(k=>inColumn(k)&&k%8192-4096===p.cz-1)&&
     [...keys].some(k=>inColumn(k)&&k%8192-4096===p.cz));
   const raw=found&&w.farRaws.get(found[0]);
   const mesh=found&&(w.bodyMeshes.get(found[0])??(raw?w.farMesh:null));
   return {chunks:found?.[1].size??0,visible:w.group.visible&&mesh?.visible,bodyCrosses:!!found,
     level:found?w.bodyLevel(found[0]):null,playerY:m.player.position.y,vertices:raw ? raw.vertices.length/3 : mesh?.geometry.attributes.position?.count??0,merged:!!raw,calls:m.renderer.info.render.calls};
 });
 console.log('Real game water',info);
 assert.ok(info.chunks>=2&&info.vertices>0&&info.bodyCrosses&&info.visible);
 assert.equal(info.level,-8);
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}

