import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {mkdirSync} from 'node:fs';
const server=await createServer({cacheDir:'node_modules/.vite-poison-field-qa',server:{host:'127.0.0.1',port:5481,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid/i.test(m.text()))errors.push(m.text().slice(0,1000));});
 await page.setViewport({width:1000,height:620});
 await page.goto('http://127.0.0.1:5481/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.disasters&&!!window.__ppMode?.()?.ship,{timeout:180000});
 await page.evaluate(()=>window.__ppMode().finishDock());
 await page.waitForFunction(()=>window.__ppMode()?.phase==='explore',{timeout:60000});
 const stats=await page.evaluate(async()=>{
  const {poisonAtmosphere}=await import('/src/services/render/PoisonAtmosphere.ts');
  const m=window.__ppMode(),e=m.disasters,d=e.director,p=m.player,update=e.update.bind(e);
  e.update=()=>{};m.cameraCtrl.update=()=>{};
  const g=e.ground,pos=p.position;
  [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
  if(!e.force('meteor'))throw Error('meteor force rejected');
  // Keep the real landing terrain and alternate nearby crater; other test strikes are remote.
  const s=d.strikes[0];s.x=pos.x+34;s.z=pos.z+22;s.y=g(s.x,s.z);
  for(let i=1;i<d.strikes.length;i++){d.strikes[i].x=s.x+300+i*30;d.strikes[i].z=s.z+300;d.strikes[i].y=g(d.strikes[i].x,d.strikes[i].z);}
  const cam=m.camera;
  window.aimPoison=(out=false)=>{
    const x=s.x-(out?96:27),z=s.z-17,y=g(x,z)+(out?12:5);
    cam.position.set(x,y,z);cam.lookAt(s.x,g(s.x,s.z)+2,s.z);cam.updateMatrixWorld(true);
  };
  window.aimPoison(false);
  update(s.at+45,m.vis);
  window.poisonStep=()=>{update(.3,m.vis);return {leaseCount:e.view.poison.count,atmosphere:poisonAtmosphere.value,stage:d.age};};
  return {cast:true,center:[s.x,s.z]};
 });
 console.log('real scene',stats);
 await new Promise(r=>setTimeout(r,1600));
 let info=await page.evaluate(()=>window.poisonStep());await new Promise(r=>setTimeout(r,1000));
 info=await page.evaluate(()=>window.poisonStep());console.log('inside',info);
 assert.ok(info.leaseCount>=3&&info.atmosphere>.3);
 await page.screenshot({path:'.dbg/poison-world-inside.png'});
 await page.evaluate(()=>window.aimPoison(true));await new Promise(r=>setTimeout(r,650));
 for(let i=0;i<3;i++)await page.evaluate(()=>window.poisonStep());
 await new Promise(r=>setTimeout(r,550));
 const outside=await page.evaluate(()=>window.poisonStep());console.log('outside',outside);
 assert.ok(outside.atmosphere<info.atmosphere);
 await page.screenshot({path:'.dbg/poison-world-outside.png'});
 assert.deepEqual(errors,[]);
 console.log('PASS actual WorldMode purple fog field and depth atmosphere');
}finally{await browser?.close();await server.close();}
