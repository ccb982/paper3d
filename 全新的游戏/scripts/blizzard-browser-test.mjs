// Run against a local production build with an isolated browser profile.
// node scripts/blizzard-browser-test.mjs <outDir> [--touch] [--gpu]
import {preview} from 'vite';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';

const angle=process.argv.includes('--gpu')?['--enable-gpu','--force-high-performance-gpu']:['--use-angle=swiftshader','--enable-unsafe-swiftshader'];
const mobile=process.argv.includes('--touch');
const outDir=process.argv[2]||'dist',port=mobile?5784:5783;
const executablePath=process.env.BROWSER_PATH??[
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'
].find(p=>existsSync(p));
const server=await preview({build:{outDir},preview:{host:'127.0.0.1',open:false,port,strictPort:true}});
let browser;
try{
  mkdirSync('.dbg',{recursive:true});
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:240000,
    args:[...angle,'--disable-background-timer-throttling','--disable-renderer-backgrounding'],
    defaultViewport:{width:960,height:560}});
  const p=await browser.newPage();
  const errors=[];
  p.on('error',e=>console.error('renderer',e.message));
  p.on('pageerror',e=>{console.error(e.message);errors.push(e.message)});
  p.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid|exception/i.test(m.text()))errors.push(m.text().slice(0,1600));});
  await p.goto('http://127.0.0.1:'+port+'/?perf=1&seed=746&touch='+(mobile?1:0),{waitUntil:'domcontentloaded'});
  console.log('loading',mobile?'touch':'desktop');
  await p.waitForFunction(()=>window.__ppMode?.()?.baseScene,{timeout:150000});
  console.log('base ready');
  await p.evaluate(()=>{window.__ppMode().session.gacha.totalPulls=50; window.__ppEnterWorld()});
  await p.waitForFunction(()=>window.__ppMode()?.disasters&&window.__ppMode()?.chunks,{timeout:180000});
  console.log('entry',await p.evaluate(()=>{
    const m=window.__ppMode(),s=m.ship.position;
    [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
    // Start on the western shore of a generated lake.
    s.x=290;s.z=-298;s.y=3;
    m.chunks.update(s.x,s.z,.05,0,1);m.requestDock(false);m.chunks.forceFineMode();m.beginSettle();
    return {plan:m.disasters.director.plan,ship:s};
  }));
  await new Promise(r=>setTimeout(r,3200));
  await p.evaluate(()=>{const m=window.__ppMode();if(m.landing)m.finishDock();m.chunks.endLandingPhase()});
  await p.waitForFunction(()=>window.__ppMode().phase==='explore'&&document.querySelector('.combat-clock-countdown')?.innerText.includes('距天黑'),{timeout:65000});
  const morning=await p.$eval('.combat-clock-countdown',el=>el.textContent);
  // The fixture above selects the 50-pull, 15-minute daylight schedule.
  assert.match(morning,/^距天黑 (14:[0-5]\d|15:00)$/);
  await p.waitForFunction(()=>window.__ppMode().chunks.terrainVisuals.has((4096+4)*8192+4096-5),{timeout:90000});
  await p.evaluate(()=>{
    const canvas=[...document.querySelectorAll('canvas')].sort((a,b)=>b.width*b.height-a.width*a.height)[0];
    canvas.classList.add('capture-world');
  });
  await p.addStyleTag({content:'body * {visibility:hidden!important} canvas.capture-world,.blizzard-meter,.blizzard-meter *,.blizzard-frost,.blizzard-frost * {visibility:visible!important}'});
  console.log('land',await p.evaluate(()=>{
    const m=window.__ppMode(),e=m.disasters,d=e.director;
    if(d.plan?.kind!=='blizzard')throw Error('expected a blizzard on day one');
    const advance=e.update.bind(e);
    e.update=(_,vis)=>advance(0,vis);
    window.__ppSetHour(14);
    advance(9,m.vis);
    if(!d.active)throw Error('expected a storm warning');
    m.cameraCtrl.update=()=>{};
    const cam=m.camera;
    window.aim=(p,dx,dy,dz)=>{
      cam.position.set(p.x+dx,p.y+dy,p.z+dz);
      cam.lookAt(p.x,p.y+1,p.z);cam.updateMatrixWorld();
    };
    const p=m.player.position,s=m.ship.position;
    m.spawnTurret('dryer',p.x-2,p.z-3,m.raster.placementHeightAt(p.x-2,p.z-3,p.y));
    m.spawnSentinelAt(p.x-3,p.z+4,m.raster.placementHeightAt(p.x-3,p.z+4,p.y));
    m.spawnDroneNearPlayer();
    window.canFire=()=>{
      let called=false;
      const plan=m.playerAim.plan;
      m.playerAim.plan=()=>{called=true;return null};
      try{m.firePlayerBullet()}finally{m.playerAim.plan=plan}
      return called;
    };
    const dist=Math.hypot(p.x-s.x,p.z-s.z)||1;
    window.aim(p,((p.x-s.x)*6+(p.z-s.z)*4)/dist,3.5,((p.z-s.z)*6-(p.x-s.x)*4)/dist);
    // Run two world ticks per capture regardless of how long screenshots take.
    // Otherwise the enemy army can reach the ship during a slow software render.
    const worldFrame=m.update.bind(m);
    m.update=()=>{};
    window.worldFrame=()=>worldFrame(1/60);
    // A scripted advance skips the WorldMode clock. Integrate precipitation too,
    // in bounded steps so a single jump across the front cannot skip the storm.
    window.go=age=>{
      while(d.age<age&&!d.finished){
        const dt=Math.min(1,age-d.age);
        advance(dt,m.vis);m.raster.snow.advance(dt,e.snowWind);
      }
    };
    window.state=()=>({
      age:d.age,frozen:m.player.cold?.frozen,slow:m.player.cold?.speed,ice:!!m.raster.iceLevel,
      allies:m.drones.map(a=>a.cold?.frozen),canFire:window.canFire(),
      shards:e.blizzard?.view.ice.count,visible:e.blizzard?.view.snow.visible,
      fog:e.world.scene.fog.far,units:e.blizzard?.affected.size,proxies:m.swarm.coldByUid?.size,
      event:m.session.story.events['disaster:blizzard'],hp:m.session.ship.hp,
      meter:document.querySelector('.blizzard-meter')?.textContent,
    });
    return {observer:p,ship:s,active:d.active,underRoof:m.raster.underRoof(p.x,p.y,p.z)};
  }));
  const snap=async(name,step)=>{
    await p.evaluate(step);
    await p.evaluate(()=>new Promise(done=>{
      window.worldFrame();requestAnimationFrame(()=>{window.worldFrame();requestAnimationFrame(()=>done());});
    }));
    const state=await p.evaluate(()=>window.state());
    console.log(name,state);
    await p.screenshot({path:'.dbg/blizzard-'+name+(mobile?'-touch':'')+'.png'});
    return state;
  };
  const start=await snap('warning',()=>window.go(8));
  const cold=await snap('cold',()=>window.go(34));
  assert.ok(cold.slow>0&&cold.slow<1);
  assert.ok(cold.canFire);
  const types=await p.evaluate(()=>{
    const m=window.__ppMode(),frozen=new Set();
    let proxy=false;
    for(let i=0;i<50;i++){
      for(const a of m.drones)if(a.cold?.frozen)frozen.add(a);
      proxy||=[...m.swarm.coldByUid.values()].some(c=>c.frozen);
      window.go(34+(i+1)*.115);
    }
    return {allies:frozen.size,proxy};
  });
  console.log('frozen types',types);
  const frozen=await snap('frozen',()=>{
    const m=window.__ppMode(),d=m.disasters.director;
    for(let i=0;i<300&&!m.player.cold?.frozen;i++)window.go(d.age+.11);
  });
  assert.ok(frozen.visible&&frozen.frozen&&frozen.ice&&frozen.shards>0&&frozen.fog<70);
  assert.equal(frozen.slow,0);assert.match(frozen.meter,/冰封/);
  assert.ok(!frozen.canFire);
  const heat=await p.evaluate(()=>{
    const m=window.__ppMode(),pos=m.player.position;
    m.landingFire.fires.ignite(pos.x+4,pos.y,pos.z);
    window.go(m.disasters.director.age+1);
    return {warm:m.player.cold.sheltered,free:!m.player.cold.frozen};
  });
  assert.deepEqual(heat,{warm:true,free:true});
  assert.equal(await p.evaluate(()=>window.canFire()),true);
  await snap('peak',()=>{
    const m=window.__ppMode();
    window.aim(m.ship.position,-21,9,17);
    window.go(82);
  });
  const pond=await p.evaluate(()=>{
    const m=window.__ppMode();
    let nearby=null;
    for(const [key,level] of m.chunks.water.blockLevels){
      const x=(Math.floor(key/8192)-4096)*4+2,z=(key%8192-4096)*4+2;
      const bed=m.raster.surfaceHeightAt(x,z);
      if(m.raster.tileDefAt(x,z).genRole!=='liquid'||bed>level-.4)continue;
      if(!nearby||Math.hypot(x-318,z+294)<Math.hypot(nearby.x-318,nearby.z+294))
        nearby={x,z,bed,level,ground:m.raster.surfaceHeightAtFor(x,z,bed)};
    }
    return nearby;
  });
  console.log('lake',pond);
  assert.ok(pond,'expected a rendered lake at the landing site');
  {
    assert.equal(pond.level,pond.ground);
    const feet=await p.evaluate(({x,z,level,bed})=>{
      const m=window.__ppMode();
      Object.assign(m.player.position,{x,z,y:bed});
      for(let i=0;i<25;i++)m.charClamp.update(m.player,.05);
      window.aim({x,y:level,z},7,6,5);
      return {y:m.player.position.y,depth:m.raster.snow.depthAt(x,z,level)};
    },pond);
    // The frozen water plane stays fixed. A temporary layer of snow can support the player above it.
    console.log('ice support',feet);
    assert.ok(feet.depth>0&&feet.depth<=.46);
    assert.ok(Math.abs(feet.y-(pond.level+feet.depth))<1e-5,JSON.stringify({feet,pond}));
    await snap('lake',()=>window.go(87));
  }
  const thaw=await snap('thaw',()=>window.go(133));
  assert.equal(await p.evaluate(({x,z,level})=>window.__ppMode().raster.surfaceHeightAtFor(x,z,level),pond),pond.bed);
  assert.ok(!thaw.visible&&!thaw.ice&&!thaw.frozen);
  const clear=await snap('clear',()=>window.go(161));
  assert.equal(clear.fog,start.fog);assert.equal(clear.hp,start.hp);
  assert.equal(clear.slow,undefined);assert.equal(clear.proxies,undefined);
  assert.equal(clear.meter,undefined);assert.equal(clear.event.count,1);
  assert.deepEqual(types,{allies:3,proxy:true});
  assert.deepEqual(errors,[]);
  console.log('PASS blizzard rendering, cold, ice, fire, thaw, cleanup');
}finally{await browser?.close();server.httpServer.close()}
