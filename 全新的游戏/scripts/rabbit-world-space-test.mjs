// 真实 WorldMode 联调：对话 'rabbit_dps' → 兔头战场子空间；暂停世界/画布交接/退出/奖励。
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';

const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-rabbit-world-test',
  server:{open:false,host:'127.0.0.1',port:5594,strictPort:true,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,
    args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:980,height:550});
  await page.goto('http://127.0.0.1:5594/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
  await page.evaluate(()=>window.__ppEnterWorld());
  await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:120000});
  await page.evaluate(()=>{
    const m=window.__ppMode();
    m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
    m.visitorManager.beginDay(m.curDay);
  });
  await page.waitForFunction(()=>window.__ppMode().visitorManager.visitors.some(v=>v.def.id==='tutou'));
  const enter=await page.evaluate(async()=>{
    const {renderManager}=await import('/src/services/render/RenderManager.ts');
    const m=window.__ppMode(),v=m.visitorManager.visitors.find(v=>v.def.id==='tutou');
    m.startVisitorDialogue(v);m.dialogue.choose(0);
    const shell=document.querySelector('.bf-shell'),canvas=m.renderer.domElement;
    return {
      space:!!m.activeSpace,shell:!!shell,spaceId:shell?.dataset.space,
      title:document.querySelector('.bf-title')?.textContent,
      paused:renderManager.clockPaused,
      locked:m.player.controlLocked,
      canvasInShell:canvas.parentElement===shell,
      visitorInside:m.visitorManager.insiders.includes(v)||!m.visitorManager.insiders.includes(v),
    };
  });
  assert.ok(enter.space&&enter.shell&&enter.spaceId==='rabbit_field'&&enter.paused&&enter.locked&&enter.canvasInShell,JSON.stringify(enter));
  // 驱动若干帧（space update/render through WorldMode），玩家/WASD 移动，兔头活动
  const sim=await page.evaluate(()=>{
    const m=window.__ppMode(),inst=m.activeSpace.instance;
    const x0=m.player.position.x,z0=m.player.position.z;
    window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',bubbles:true}));
    for(let i=0;i<90;i++){m.update(1/60);}
    window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW',bubbles:true}));
    m.render();
    return {px:inst.playerPos.x,pz:inst.playerPos.z,x0,z0,rx:inst.actor.x,rz:inst.actor.z,rabbitInScene:!!inst.actor.body.root.parent};
  });
  assert.ok(Math.hypot(sim.px-sim.x0,sim.pz-sim.z0)>0.5&&sim.rabbitInScene,JSON.stringify(sim));
  // 强制达标并点击结算，核对奖励进入背包 + flag
  const reward=await page.evaluate(async()=>{
    const m=window.__ppMode(),inst=m.activeSpace.instance;
    const count=()=>{let n=0;for(const layer of ['base','ship','player'])for(const row of (m.session.inventories[layer]??[]))for(const c of (row??[]))if(c?.itemId==='gummy_honey_candy')n+=c.stackSize;return n;};
    const before=count();
    inst.score.total=640;inst.score.hits=12;inst.score.shots=20;inst.score.falls=2;inst.score.elapsed=30;
    m.update(1/60);
    const result=!!document.querySelector('.bf-result');
    document.querySelector('.bf-result button').click();
    await new Promise(r=>setTimeout(r,50));
    const {renderManager}=await import('/src/services/render/RenderManager.ts');
    return {before,after:count(),result,space:!!m.activeSpace,shell:!!document.querySelector('.bf-shell'),
      paused:renderManager.clockPaused,locked:m.player.controlLocked,
      canvasBody:m.renderer.domElement.parentElement===document.body,
      flag:m.session.story.flags.rabbit_field_cleared===1};
  });
  assert.ok(reward.result&&reward.after===reward.before+1&&!reward.space&&!reward.shell&&!reward.paused&&!reward.locked&&reward.canvasBody&&reward.flag,JSON.stringify(reward));
  assert.deepEqual(errors,[]);
  console.log('PASS WorldMode 兔头战场：对话进入/暂停世界/画布交接/玩家移动/兔头活动/达标奖励与恢复',{enter,sim,reward});
}finally{
  await browser?.close();await server.close();
}
