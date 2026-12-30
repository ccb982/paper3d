// Run against a local production build with an isolated browser profile.
// node scripts/meteor-browser-test.mjs <outDir> [--touch]
import {preview} from 'vite';
import puppeteer from 'puppeteer-core';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';

const mobile=process.argv.includes('--touch');
const outDir=process.argv[2]||'dist',port=mobile?5786:5785;
const executablePath=process.env.BROWSER_PATH??[
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'
].find(p=>existsSync(p));
const server=await preview({build:{outDir},preview:{host:'127.0.0.1',open:false,port,strictPort:true}});
let browser;
try{
  mkdirSync('.dbg',{recursive:true});
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:150000,
    args:['--enable-unsafe-swiftshader','--disable-background-timer-throttling','--disable-renderer-backgrounding'],
    defaultViewport:{width:960,height:560}});
  const p=await browser.newPage();
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid|exception/i.test(m.text()))errors.push(m.text().slice(0,800));});
  await p.goto('http://127.0.0.1:'+port+'/?perf=1&seed=745&touch='+(mobile?1:0),{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>window.__ppMode?.()?.baseScene,{timeout:90000});
  await p.evaluate(()=>{window.__ppMode().session.gacha.totalPulls=50; window.__ppEnterWorld()});
  await p.waitForFunction(()=>window.__ppMode()?.disasters&&window.__ppMode()?.chunks,{timeout:110000});
  console.log('entry',await p.evaluate(()=>{
    const m=window.__ppMode(),s=m.ship.position;
    [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
    s.x=2;s.z=2;s.y=3;
    m.chunks.update(s.x,s.z,.05,0,1);m.requestDock(false);m.chunks.forceFineMode();m.beginSettle();
    return {plan:m.disasters.director.plan,ship:s};
  }));
  await new Promise(r=>setTimeout(r,3200));
  await p.evaluate(()=>{const m=window.__ppMode();if(m.landing)m.finishDock();m.chunks.endLandingPhase()});
  await p.waitForFunction(()=>window.__ppMode().phase==='explore'&&document.querySelector('.combat-clock-countdown')?.innerText.includes('距天黑'),{timeout:65000});
  const morning=await p.$eval('.combat-clock-countdown',el=>el.textContent);
  assert.match(morning,/距天黑 (19:|20:00)/);
  await p.waitForFunction(()=>window.__ppMode().chunks.terrainVisuals.has(4096*8192+4096),{timeout:90000});
  // Capture the game render without the inventory and test notices covering the impact site.
  await p.evaluate(()=>{
    const canvas=[...document.querySelectorAll('canvas')].sort((a,b)=>b.width*b.height-a.width*a.height)[0];
    canvas.classList.add('capture-world');
  });
  await p.addStyleTag({content:'body * {visibility:hidden!important} canvas.capture-world {visibility:visible!important}'});
  console.log('land',await p.evaluate(()=>{
    const m=window.__ppMode(),e=m.disasters,d=e.director;
    if(!d.plan)throw Error('expected a shower on the first day of seed 745');
    const advance=e.update.bind(e);
    e.update=(_,vis)=>advance(0,vis);
    window.__ppSetHour(12);
    advance(9,m.vis);
    m.cameraCtrl.update=()=>{};
    const a=d.strikes[0];
    const cam=m.camera;
    window.aim=(x,y,z,dx,dy,dz)=>{
      cam.position.set(x+dx,y+dy,z+dz);
      cam.lookAt(x,y,z);cam.updateMatrixWorld();
    };
    window.aim(a.x,a.y+4,a.z,-32,7,15);
    // Fast-forward both world systems in the same order used by WorldMode.
    // Rendering still ticks between samples, but cannot age a fire a second time.
    const vegetation=m.chunks.vegetation,step=vegetation.update.bind(vegetation);
    let updateArgs;
    vegetation.update=(_, ...args)=>{updateArgs=args;step(0,...args);};
    window.go=age=>{
      const dt=Math.max(0,age-d.age);
      if(updateArgs)step(dt,...updateArgs);
      advance(dt,m.vis);
    };
    window.minHeight=()=>{
      const mesh=m.chunks.terrainVisuals.get(4096*8192+4096).top;
      mesh.updateWorldMatrix(true,false);
      const attr=mesh.geometry.attributes.position;
      const v=cam.position.clone();let min=Infinity;
      for(let i=0;i<attr.count;i++){
        v.fromBufferAttribute(attr,i);
        if(attr.normalized)v.set(v.x*120-30,v.y*208-112,v.z*120-30);
        v.applyMatrix4(mesh.matrixWorld);
        if(Math.hypot(v.x-a.x,v.z-a.z)<1.6)min=Math.min(min,v.y);
      }
      return min;
    };
    // Deferred crater jobs may retain the old cards for several frames. A
    // recorded loss must already be reflected in every visible batch slot.
    function staleCards(){
      let count=0;
      m.scene.traverse(mesh=>{
        if(!mesh.isInstancedMesh||!mesh.name.startsWith('plantBatch:'))return;
        const a=mesh.instanceMatrix.array,c=mesh.geometry.getAttribute('aCondition').array;
        for(let i=0;i<mesh.count;i++){
          if(!a[i*16+5]||c[i*2+1]===255)continue;
          if(m.raster.plantDamage.damage({x:a[i*16+12],z:a[i*16+14]})===1)count++;
        }
      });
      return count;
    }
    window.state=()=>({
      staleCards:staleCards(),
      age:d.age,count:d.impacted,visible:e.view?.plume.mesh.geometry.instanceCount,
      low:e.view?.slots.some(b=>b.low.visible),high:e.view?.slots.some(b=>b.high.visible),
      lost:[...m.raster.plantDamage.lost],
      burning:[...m.raster.plantDamage.burning.keys()],
      holes:d.strikes.map(s=>m.raster.levelAtWorld(Math.floor(s.x),Math.floor(s.z))),
      event:m.session.story.events['disaster:meteor'],hp:m.session.ship.hp,
      time:document.querySelector('.combat-clock-countdown')?.textContent,
      center:m.raster.surfaceHeightAt(a.x,a.z),mesh:window.minHeight()
    });
    return {at:a.at,target:[a.x,a.y,a.z],observer:m.player.position,ship:m.ship.position};
  }));
  const snap=async (name,stage)=>{
    await p.evaluate(stage);
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    const state=await p.evaluate(()=>window.state());
    console.log(name,state);
    assert.equal(state.staleCards,0,name+' still draws a consumed plant');
    await p.screenshot({path:'.dbg/meteor-'+(mobile?'mobile-':'')+name+'.png'});
    return state;
  };
  const warning=await snap('warn',()=>window.go(1));
  assert.equal(warning.count,0);
  const flight=await snap('fall',()=>{
    const s=window.__ppMode().disasters.director.strikes[0];
    window.aim(s.x,s.y+14,s.z,-32,3,14);window.go(s.at-.36);
  });
  assert.equal(flight.high,true);
  const strike=await snap('impact',()=>{
    const s=window.__ppMode().disasters.director.strikes[0];
    window.aim(s.x,s.y+5,s.z,-32,4,14);window.go(s.at+.88);
  });
  assert.equal(strike.count,1);assert.ok(strike.holes[0]>0);
  assert.ok(strike.lost.length>0&&strike.burning.length>0);
  const far=await snap('far',()=>{
    const s=window.__ppMode().disasters.director.strikes[1];
    window.aim(s.x,s.y+18,s.z,-82,8,14);window.go(s.at-.42);
  });
  assert.equal(far.low,true);
  const ash=await snap('ash',()=>{
    const d=window.__ppMode().disasters.director,s=d.strikes[0];
    window.aim(s.x,s.y+17,s.z,-36,-8,19);window.go(45);
  });
  assert.equal(ash.count,ash.holes.length);
  assert.ok(ash.holes.every((n,i)=>n>warning.holes[i]));assert.equal(ash.event.count,1);
  assert.equal(ash.hp,warning.hp/2);
  await p.waitForFunction(()=>window.minHeight()<-2.5,{timeout:35000});
  await snap('crater',()=>{
    const d=window.__ppMode().disasters.director,s=d.strikes[0];
    window.aim(s.x,s.y,s.z,-18,35,8);window.go(144);
  });
  const clear=await snap('clear',()=>{
    const d=window.__ppMode().disasters.director,s=d.strikes[0];
    window.aim(s.x,s.y+17,s.z,-36,-8,19);window.go(190);
  });
  assert.equal(clear.visible,undefined);
  assert.deepEqual(clear.holes,ash.holes);
  assert.ok([...strike.lost,...strike.burning].every(cell=>clear.lost.includes(cell)));
  assert.ok(strike.burning.every(cell=>!clear.burning.includes(cell)));
  await p.evaluate(()=>window.__ppSetHour(18));
  await p.waitForFunction(()=>document.querySelector('.combat-clock-countdown')?.textContent.includes('距天亮'),{timeout:30000});
  const night=await p.$eval('.combat-clock-countdown',el=>el.textContent);
  assert.match(night,/距天亮 (24:|25:00)/);
  console.log('50 pulls',morning,night);
  assert.deepEqual(errors,[]);
  console.log('PASS meteor rendering, low LOD, persistent pits, scorched foliage, clearing sky');
}finally{await browser?.close();server.httpServer.close()}
