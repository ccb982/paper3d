import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-hazard-live-test',server:{host:'127.0.0.1',port:5445,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800'],protocolTimeout:240000});
 const page=await browser.newPage();await page.setViewport({width:1280,height:800});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5445/?perf=1&seed=417',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:120000});
 const spot=await page.evaluate(()=>{
  const m=window.__ppMode(),r=m.raster;
  m.finishDock();const f=t=>t-Math.floor(t);
  const hash=(x,z)=>{let a=f(x*.1031),b=f(z*.1031),c=a;const k=a*(b+33.33)+b*(c+33.33)+c*(a+33.33);a+=k;b+=k;c+=k;return f((a+b)*c);};
  const nearby=[];const cx=Math.floor(m.player.position.x/60),cz=Math.floor(m.player.position.z/60);
  for(let i=-3;i<=3;i++)for(let j=-3;j<=3;j++){
   const a=cx+i,b=cz+j;r.ensureData(a,b);
   const data=r.getChunkData(a,b);if(!data)continue;
   for(let x=2;x<13;x++)for(let z=2;z<13;z++){
    if(data.blockTypes[z*15+x]!==19)continue;
    const tx=a*15+x,tz=b*15+z,wx=tx*4+2,wz=tz*4+2;
    const hx=f(tx/1024)*1024+7.31,hz=f(tz/1024)*1024+7.31;if(hash(hx,hz)>.075)continue;
    let score=0,h=r.surfaceHeightAt(wx,wz);
    for(let v=-2;v<=2;v++)for(let u=-2;u<=2;u++)if(data.blockTypes[(z+v)*15+x+u]===19&&Math.abs(r.surfaceHeightAt(wx+u*4,wz+v*4)-h)<.35)score++;
    nearby.push({x:wx,y:h,z:wz,cx:a,cz:b,score});
   }
  }
  nearby.sort((a,b)=>b.score-a.score);const p=nearby[0];if(!p)throw Error('No marked sand tile');
  m.chunks.bootstrap(p.x,p.z);Object.assign(m.player.position,{x:p.x,y:p.y,z:p.z});m.player.setBodyActive(true);m.entities.onEntityMoved(m.player);
  m.cameraCtrl.snapTo(p.x,p.y,p.z);
  window.__hazardSpot=p;
  return p;
 });
 console.log('Game terrain spot',spot);
 await page.waitForFunction(()=>{const p=window.__hazardSpot,m=window.__ppMode();return m.chunks.terrainVisuals.has((p.cx+4096)*8192+p.cz+4096);},{timeout:180000});
 const results=await page.evaluate(()=>{
  const m=window.__ppMode(),p=window.__hazardSpot,vis=m.chunks.terrainVisuals,cam=m.camera.clone(),renderer=m.renderer,scene=m.scene;
  const materials=new Set();for(const v of vis.values())for(const obj of [v.top,v.wall,v.sharedTop,v.sharedWall])if(obj?.material?.uniforms)materials.add(obj.material);
  // Real game scene, real production tile materials; change ONLY isolated shader uniform values
  // for diagnostic A/B renders. No source/save changes.
  const entries=[],seen=new Set();
  for(const mat of materials){
   const u=mat.uniforms,t=u.uMatTable?.value;
   if(t){if(seen.has(t))continue;seen.add(t);const a=t.image.data,i=19*36;entries.push({a,t,h:i+30,s:i+31,b:i+11,values:[a[i+30],a[i+31],a[i+11]]});}
   else if(u.uMatParams){const a=u.uMatParams.value,b=u.uMatSurface.value;entries.push({a,bArray:b,h:19*16+14,s:19*16+15,b:19*4+3,values:[a[19*16+14],a[19*16+15],b[19*4+3]]});}
  }
  function config(mode){for(const e of entries){e.a[e.h]=mode==='nohazard'?0:e.values[0];e.a[e.s]=mode==='nostripe'?0:e.values[1];(e.bArray??e.a)[e.b]=mode==='nogrid'?0:e.values[2];if(e.t)e.t.needsUpdate=true;}}
  const shots=[];
  for(const [name,x,y,z] of [['near',5,12,7],['far',-15,8,-21],['grazing',-24,4,-14]]){
   cam.position.set(p.x+x,p.y+y,p.z+z);cam.lookAt(p.x,p.y,p.z);cam.updateMatrixWorld(true);
   for(const mode of ['normal','nohazard','nostripe','nogrid']){
    config(mode);renderer.render(scene,cam);
    shots.push({name:name+'-'+mode,image:renderer.domElement.toDataURL('image/png')});
   }
  }
  config('normal');return {materials:entries.length,values:entries.slice(0,4).map(e=>e.values),shots};
 });
 for(const t of results.shots)writeFileSync(path.join(os.tmpdir(),'hazard-live-'+t.name+'.png'),Buffer.from(t.image.split(',')[1],'base64'));
 console.log('Captured',results.materials,results.values,results.shots.map(t=>t.name),errors);
 assert.ok(results.materials>0);assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
