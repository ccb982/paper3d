import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-five-waves-world',server:{host:'127.0.0.1',port:5566,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:180000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:844,height:480});
 await page.goto('http://127.0.0.1:5566/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.chests&&!!window.__ppMode?.()?.relay,{timeout:120000});
 const summary=await page.evaluate(async()=>{
  const m=window.__ppMode(), {renderManager}=await import('/src/services/render/RenderManager.ts');
  const {hourFromDawn,daylightSeconds,assaultIntervalSeconds,FINAL_WAVE}=await import('/src/core/DayLength.ts');
  m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
  const total=m.swarm.ledger.total,actual=[];
  for(const pulls of [0,50]){
   m.swarm.data.followRealtime();
   m.swarmDirector.beginDay(m.directorHooks);
   const interval=assaultIntervalSeconds(pulls);
   for(let wave=0;wave<=FINAL_WAVE;wave++){
    const sec=wave*interval+.1;
    renderManager.resetDay(hourFromDawn(sec,daylightSeconds(pulls)),pulls,1);
    // Invoke the real world update, including swarm, engine, Director and UI.
    m.update(.26);m.update(.26);
    const root=document.querySelector('.combat-day-clock');
    actual.push({engineers:[...m.swarm.squads.all()].filter(s=>s.builders).map(s=>s.members.size),pulls,wave,sec,posture:m.swarm.data.battlePosture,cap:m.swarm.ledger.committedCap,committed:m.swarm.ledger.committed,alive:m.swarm.ledger.alive,activeCap:m.swarm.ledger.releaseCap,hour:renderManager.clock.hour,
      label:root.querySelector('.combat-clock-status-row strong').textContent,progress:renderManager.expeditionProgress});
  }
  }
  return {total,actual};
 });
 console.log('Actual game clock & wave HUD',JSON.stringify(summary));
 const expected=[.25,.43,.67,1];
 for(const row of summary.actual){
  const n=row.wave;
  assert.ok(Math.abs(row.progress-(n*300+.1*300/(300-row.pulls*2))/1800)<.001);
  assert.equal(row.posture==='assault',n===3);
  const upper=Math.floor(summary.total*expected[n]+1e-9),lower=Math.floor(summary.total*expected[Math.max(0,n-1)]+1e-9);
  if(n===0||n===3)assert.equal(row.cap,upper);
  else {
    assert.ok(row.cap>=lower&&row.cap<=upper);
    if(row.pulls===0){
      const threshold=Math.floor(summary.total*(.20+.20*Math.min(1,row.progress/.5))+1e-9);
      assert.equal(row.activeCap,threshold);
      assert.ok(row.alive<=threshold);
    }
  }
  if(n===3)assert.equal(row.committed,summary.total);
  if(n===0&&row.pulls===0){
    assert.equal(row.committed,Math.floor(summary.total*.25));
    assert.deepEqual(row.engineers,[3]);
  }
  assert.ok(row.label.includes(n===0?'探索':n===3?'最终总攻':'第'+n+'波攻势'));
 }
 assert.deepEqual(errors,[]);
 console.log('PASS actual WorldMode time, three wave state, daily ledger and HUD (0/50 pulls)');
}finally{await browser?.close();await server.close();}
