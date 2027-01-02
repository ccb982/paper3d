// Run from the game directory. A temporary browser profile uses its own seed 417 day.
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,mkdirSync} from 'node:fs';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath);
const benchmark=process.argv.includes('--perf');
const touch=process.argv.includes('--touch'),port=touch?5513:5512;
const dir='.dbg/regional/world'+(touch?'-mobile':'');
mkdirSync(dir,{recursive:true});
const server=await createServer({server:{host:'127.0.0.1',port,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,
    args:['--enable-gpu','--force-high-performance-gpu','--disable-background-timer-throttling','--disable-renderer-backgrounding',
      ...(process.platform==='win32'?['--use-angle=d3d11']:[])],defaultViewport:benchmark?{width:1920,height:1080}:{width:1120,height:700}});
  const page=await browser.newPage(),errors=[];
  if(benchmark)await page.evaluateOnNewDocument(()=>{window.__PP_HUD=false});
  page.on('pageerror',e=>{errors.push(e.message);console.log('page error',e.message.slice(0,440))});
  page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS|INVALID|exception|TypeError/i.test(m.text())){
    errors.push(m.text());console.log('console',m.text().slice(0,740));
  }});
  await page.goto('http://127.0.0.1:'+port+'/?perf=1&seed=417&touch='+(touch?1:0),{waitUntil:'domcontentloaded',timeout:120000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
  console.log('base');
  await page.evaluate(()=>{window.__ppMode().session.gacha.totalPulls=50;window.__ppEnterWorld()});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.regional&&!!window.__ppMode()?.chunks,{timeout:180000});
  console.log('starting',await page.evaluate(()=>{
    const m=window.__ppMode();
    [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
    const x=339,z=838;
    m.chunks.bootstrap(x,z);
    Object.assign(m.ship.position,{x,z,y:m.raster.surfaceHeightAt(x,z)});
    m.camBlend=null;m.takeoff=false;m.landing=null;
    m.finishDock();m.chunks.forceFineMode();m.chunks.endLandingPhase();
    window.place=(x,z)=>{
      const y=m.raster.standingHeightAt(x,z,62);
      Object.assign(m.player.position,{x,y,z});m.cameraCtrl.snapTo(x,y,z);
    };
    window.place(350,852);
    return {seed:m.raster.worldSeed,phase:m.phase,location:m.player.position,key:m.raster.getChunkData(5,14)?.groupKey};
  }));
  await page.waitForFunction(()=>{
    const m=window.__ppMode();return m.phase==='explore'&&m.chunks.snowLighting(5,14)&&m.regional.cover?.batches.size;
  },{timeout:170000});
  await page.evaluate(()=>{
    const m=window.__ppMode();
    m.camBlend=null;window.place(350,852);m.cameraCtrl.update=()=>{};
    window.aim=(x,y,z,dx,dy,dz)=>{
      const c=m.camera;c.position.set(x+dx,y+dy,z+dz);c.lookAt(x,y,z);c.updateMatrixWorld();
    };
    window.aim(352,62.76,852,-3,6,9);
    const canvas=[...document.querySelectorAll('canvas')].sort((a,b)=>b.width*b.height-a.width*a.height)[0];
    canvas.classList.add('capture-snow');
    window.waitFrames=n=>new Promise(resolve=>{const f=()=>--n?requestAnimationFrame(f):resolve(true);requestAnimationFrame(f)});
    window.report=()=>{
      const p=m.player.position,r=m.raster,s=r.snow.sample(p.x,p.z,p.y),q=m.regional.cover;
      return {x:p.x,y:p.y,z:p.z,locked:m.player.controlLocked,paused:m.player.footingLocked,ground:s?.ground,
        depth:s?.depth,ice:s?.ice,phase:m.phase,mountain:r.snow.mountain,lowland:r.snow.lowland,wind:r.snow.wind,
        visible:[...q.batches.values()].filter(b=>b.mesh.visible).length,pages:r.snow.footprintPages,queued:q.jobs.length};
    };
  });
  await page.addStyleTag({content:'body * {visibility:hidden!important} canvas.capture-snow{visibility:visible!important}'});
  const snap=async(name,n=4)=>{
    await page.evaluate(k=>window.waitFrames(k),n);
    const info=await page.evaluate(()=>window.report());
    console.log(name,info);
    await page.screenshot({path:dir+'/'+name+'.png'});
    return info;
  };
  const morning=await snap('morning',32);
  assert.ok(morning.ice&&morning.visible>0&&morning.depth>.004);
  assert.ok(Math.abs(morning.y-morning.ground-morning.depth)<.03);
  const movement=await page.evaluate(()=>{
    const m=window.__ppMode(),p=m.player,foot=p.floorMotion;
    const frame={right:{x:1,z:0},forward:{x:0,z:-1}},input={moveAxis:{x:1,y:0},held:{walk:true,jump:false},pressed:{}};
    const move=(n,dt=1/60)=>{for(let i=0;i<n;i++){p.simulate(dt,input,frame);m.charClamp.update(p,dt);}};
    foot.random=()=>0;
    window.place(347,852);
    const start=p.position.x;
    move(71);
    const walk=p.position.x-start,safe=!p.fallen;
    input.held.walk=false;
    move(35);
    const pose=foot.pose,fall=p.fallen;
    const center=p.position.x;
    input.moveAxis.x=0;move(10);
    const slide=p.position.x-center;
    return {walk,safe,fall,pose,slide,pages:m.raster.snow.footprintPages};
  });
  console.log('movement',movement);
  await snap('fall',2);
  assert.ok(movement.walk>1.5&&movement.walk<4.2&&movement.safe&&movement.fall&&movement.pose>.44&&movement.slide>0&&movement.pages);
  await page.waitForFunction(()=>!window.__ppMode().player.fallen,{timeout:30000});
  const shots=await page.evaluate(async()=>{
    const m=window.__ppMode(),r=m.raster,s=r.snow;
    const entries=[['enemyBullets','enemy'],['enemyBolts','enemy'],['bullets','player'],['turretBullets','ally']];
    const hits=[];
    for(const [pool,camp] of entries){
      const x=348+hits.length*1.72,z=854,y=r.surfaceHeightAt(x,z);
      const b=m[pool].spawn({x,y:y+1,z,dirX:0,dirY:-1,dirZ:0,speed:30,lifetime:.24,damage:1,camp});
      const before=s.sample(x,z,y);
      hits.push({x,z,before:before?.depth,pool,spawned:!!b});
    }
    await window.waitFrames(21);
    for(const h of hits){
      const y=r.surfaceHeightAt(h.x,h.z);
      h.after=s.sample(h.x,h.z,y)?.depth;h.loss=s.loss(h.x,h.z);h.ground=y;
    }
    return hits;
  });
  console.log('actual projectiles',shots);
  await snap('after-shots',12);
  for(const h of shots){
    assert.ok(h.spawned&&h.before>.006&&h.loss>.003&&h.after<h.before,h.pool);
    if(h.pool.startsWith('enemy'))assert.equal(h.ground,62);
  }
  const front=await page.evaluate(()=>{
    const m=window.__ppMode();
    m.disasters.stopActive();const forced=m.disasters.force('blizzard');
    if(forced)m.disasters.update(35,m.vis);
    return forced;
  });
  assert.ok(front);
  const blizzard=await snap('blizzard',28);
  assert.ok(blizzard.wind>.55&&blizzard.lowland>0&&blizzard.mountain>morning.mountain);
  // The screenshot above can take several frames while the storm keeps
  // accumulating. Capture the thaw baseline at the actual stop, atomically.
  const stopped=await page.evaluate(()=>{
    const m=window.__ppMode(),s=window.report();
    if(!m.disasters.stopActive())throw Error('storm already finished');
    return s;
  });
  const calm=await snap('calm',19);
  assert.ok(!calm.wind&&calm.lowland<stopped.lowland&&calm.mountain>=stopped.mountain);
  const next=await page.evaluate(()=>{
    const m=window.__ppMode(),r=m.raster;
    const before=r.snow.mountain;
    r.beginDay(m.curDay+1);
    return {before,mountain:r.snow.mountain,lowland:r.snow.lowland,pages:r.snow.footprintPages,
      depth:r.snow.sample(350,852,62)?.depth};
  });
  console.log('next day',next);
  assert.ok(next.before>0&&next.depth>0&&!next.mountain&&!next.lowland&&!next.pages);
  if(benchmark)await (await import('./perf/regional-snow.mjs')).measureSnow(page,dir);
  assert.deepEqual(errors,[]);
  console.log('PASS snow depth, walking, falling, all four live bullet pools, thaw and new day',touch?'mobile budget':'desktop');
}finally{await browser?.close();await server.close()}
