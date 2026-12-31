// 真实对话、兔头 FTX、小游戏外壳和主画布，手动推时钟以复现空中击倒和两脚落地。
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';

const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe']
  .find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-rabbit-test',
  server:{open:false,host:'127.0.0.1',port:5591,strictPort:true,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:executablePath.includes('headless-shell')?'shell':true,
    args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      ...(process.argv.includes('--no-sandbox')?['--no-sandbox']:[])]});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:1100,height:650,hasTouch:true});
  await page.goto('http://127.0.0.1:5591/rabbit-check.html?manual');
  await page.waitForFunction(()=>!!window.rabbitCheck);
  const start=async()=>{
    await page.click('#talk');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-choice="0"]',{visible:true});
  };
  const choose=i=>page.click('[data-choice="'+i+'"]');
  const tick=(frames,fps=60)=>page.evaluate(([frames,fps])=>{
    const g=rabbitCheck.game;
    for(let i=0;i<frames;i++)g.update(1/fps);
    g.render();
    const {hits,shots,falls,total,elapsed,recent}=g.score;
    const {x,z,phase,hops,recoveries,clearance}=g.motion;
    return {hits,shots,falls,total,elapsed,recent,x,z,phase,hops,recoveries,clearance};
  },[frames,fps]);
  const target=()=>page.evaluate(()=>{
    const g=rabbitCheck.game,p=g.rabbit.target(g.camera.position.clone()).project(g.camera);
    return {x:(1+p.x)*innerWidth/2,y:(1-p.y)*innerHeight/2};
  });
  const restored=()=>page.evaluate(()=>!rabbitCheck.game&&!document.querySelector('[data-mini-game]')&&
    rabbitCheck.canvas.nextElementSibling===document.querySelector('#talk')&&!document.querySelector('#talk').hidden);
  const before=await page.evaluate(()=>JSON.stringify(rabbitCheck.session));
  await start();
  assert.ok(await page.$eval('[data-do=skip]',b=>b.disabled));
  await choose(2);assert.ok(await restored());
  await start();await choose(0);
  assert.ok(await page.evaluate(()=>{
    const {game:g,body,canvas}=rabbitCheck;
    return g.scene.background.getHex()===0xffffff&&g.rabbit.constructor===body.constructor&&
      !!g.rabbit.face.material.map&&canvas.parentElement.dataset.miniGame===g.id;
  }));
  const idle=await tick(53);
  assert.equal(idle.elapsed,0);assert.ok(idle.clearance>0);
  await page.mouse.click(170,220);
  const miss=await tick(60);assert.equal(miss.hits,0);assert.equal(miss.shots,1);
  const aim=await target();
  await page.mouse.click(aim.x,aim.y);
  await page.mouse.click(aim.x,aim.y);
  assert.equal((await tick(1)).total,0);
  const hit=await tick(25);
  assert.equal(hit.total,10);assert.equal(hit.shots,2);assert.equal(hit.hits,1);
  await page.click('.rt-pause');
  assert.deepEqual(await tick(120),hit);
  await page.click('.rt-pause');
  assert.equal((await tick(190)).recent,0);
  await page.click('.rt-retry');
  assert.equal((await tick(0)).total,0);
  await page.click('.rt-lock');
  const fourth=await tick(192);
  assert.equal(fourth.hits,4);assert.equal(fourth.total,40);
  assert.equal(fourth.falls,1);assert.equal(fourth.phase,'fall');
  assert.equal(await page.$eval('.rt-dps',n=>n.textContent),'12.5');
  const recovery=await page.evaluate(()=>{
    const g=rabbitCheck.game,m=g.motion,phases=new Set(),start=m.hops;
    let feet=false,angle=0;
    for(let i=0;i<380;i++){
      g.update(1/120);phases.add(m.phase);angle=Math.max(angle,Math.abs(m.roll));
      if(m.recoveries>0&&m.phase==='hold')feet=m.supported&&m.roll===0&&
        g.rabbit.paws.every(({foot})=>Math.abs(foot.matrixWorld.elements[13]-.16)<1e-6);
      if(m.hops>start)break;
    }
    return {phases:[...phases],angle,feet,recovered:m.recoveries,hits:g.score.hits,falls:g.score.falls};
  });
  assert.deepEqual(recovery.phases,['fall','roll','land','hold','rise2','gather','launch','air']);
  assert.ok(recovery.feet&&recovery.angle>6.2&&recovery.hits>4);
  assert.equal(recovery.recovered,1);assert.equal(recovery.falls,1);
  await page.keyboard.press('Escape');assert.ok(await restored());

  await page.setViewport({width:750,height:355,hasTouch:true});
  await start();await choose(0);await tick(0);
  const mobile=await target();await page.touchscreen.tap(mobile.x,mobile.y);
  assert.equal((await tick(30)).hits,1);
  await page.evaluate(()=>Object.assign(rabbitCheck.stats,{attackPower:51,attackSpeed:100}));
  async function simulate(fps){
    await page.click('.rt-retry');await page.click('.rt-lock');
    return tick(30*fps,fps);
  }
  const slow=await simulate(30),fast=await simulate(60);
  assert.deepEqual(slow,fast);
  assert.equal(slow.total,slow.hits*51);assert.equal(slow.shots,67);
  assert.ok(slow.hops>=9&&slow.recoveries>=9&&slow.falls<=slow.recoveries+1);
  await page.click('.rt-exit');assert.ok(await restored());
  assert.equal(await page.evaluate(()=>JSON.stringify(rabbitCheck.session)),before);
  await start();await choose(1);await page.keyboard.press('Enter');
  assert.match(await page.$eval('.dv-choices',n=>n.innerText),/摸摸兔头/);
  if(process.argv.includes('--world'))await testWorld(page);
  assert.deepEqual(errors,[]);
  console.log('PASS 兔头对话、实弹命中、触屏、暂停重测、击倒与落脚、30/60 FPS 一致、画布与存档隔离',slow);
}finally{
  await browser?.close();await server.close();
}

// 可选的全地图联调。沿用项目的性能测试入口，浏览器临时配置与正常存档隔离。
async function testWorld(page){
  await page.setViewport({width:980,height:550,hasTouch:false});
  await page.goto('http://127.0.0.1:5591/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
  await page.evaluate(()=>window.__ppEnterWorld());
  await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:120000});
  await page.evaluate(()=>{
    const m=window.__ppMode();
    m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
    m.visitorManager.beginDay(m.curDay);
  });
  await page.waitForFunction(()=>window.__ppMode().visitorManager.visitors.some(v=>v.def.id==='tutou'));
  const result=await page.evaluate(async()=>{
    const {renderManager}=await import('/src/services/render/RenderManager.ts');
    const m=window.__ppMode(),visitors=m.visitorManager,v=visitors.visitors.find(v=>v.def.id==='tutou');
    m.startVisitorDialogue(v);m.dialogue.choose(2);
    const declined=!m.rabbitTrial&&!m.player.controlLocked&&!v.paused;
    m.startVisitorDialogue(v);m.dialogue.choose(0);
    const g=m.rabbitTrial,canvas=m.renderer.domElement,sim=m.simT,hour=renderManager.clock.hour;
    g.hud.lock.click();
    for(let i=0;i<155;i++){renderManager.update(1/30);m.update(1/30)}
    m.render();
    const isolated=sim===m.simT&&renderManager.clock.hour===hour&&m.player.controlLocked&&
      g.renderer.domElement===canvas&&g.score.hits>=5&&g.score.total>0;
    g.hud.exit.click();
    const restored=!m.rabbitTrial&&!renderManager.clockPaused&&!m.player.controlLocked&&canvas.parentElement===document.body;
    v.arrive();
    m.player.position.x=m.ship.position.x;m.player.position.z=m.ship.position.z;
    if(!m.enterShipInterior())throw Error('无法进入舱内');
    const room=m.shipInterior,index=room.eventBodies.findIndex(b=>b.id==='tutou'),body=room.eventBodies[index].body;
    room.eventStations.find(s=>s.followBodyIndex===index).cb();
    m.dialogue.choose(0);
    const inside=!!m.rabbitTrial&&!!body.face.material.map&&m.player.controlLocked;
    m.update(1/30);m.render();
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
    const returned=!m.rabbitTrial&&m.player.controlLocked&&renderManager.clockPaused&&
      m.shipInterior===room&&visitors.insiders.includes(v)&&room.eventBodies[index].body===body;
    m.update(1/30);m.render();
    return {declined,isolated,restored,inside,returned};
  });
  assert.ok(Object.values(result).every(Boolean),JSON.stringify(result));
  console.log('PASS 舰外、舱内对话，暂停世界与返回原场景',result);
}
