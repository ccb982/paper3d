// 兔头战场子空间验收：真实对话进入、画布交接、WASD 自由移动、兔头自由跳跃/被打飞、
// 射击命中、限时达标结算与退出恢复。
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';

const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-rabbit-space-test',
  server:{open:false,host:'127.0.0.1',port:5592,strictPort:true,hmr:false,watch:null}});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,
    args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:1100,height:650});
  await page.goto('http://127.0.0.1:5592/rabbit-check.html?manual');
  await page.waitForFunction(()=>!!window.rabbitCheck);
  await page.click('#talk');
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-choice="0"]',{visible:true});
  await page.click('[data-choice="0"]');
  await page.waitForSelector('.bf-shell');
  assert.equal(await page.evaluate(()=>document.querySelector('.bf-shell')?.dataset.space),'rabbit_field');
  await page.waitForFunction(()=>window.rabbitCheck.game?.instance.combatFx?.ready);
  const info=await page.evaluate(()=>{
    const h=window.rabbitCheck.game, inst=h.instance, c=window.rabbitCheck.canvas;
    return {
      canvasInShell:c.parentElement?.classList.contains('bf-shell'),
      title:document.querySelector('.bf-title')?.textContent,
      hasHud:!!document.querySelector('.bf-hud'),
      protagonist:!!inst.protagonistSprite,
      hasControls:document.querySelector('.bf-bottom-right')?.textContent.includes('WASD'),
      rabbitX:inst.actor.x, rabbitZ:inst.actor.z,
      width:inst.halfX*2,depth:inst.halfZ*2,bulletReady:inst.combatFx.ready,playerZ:inst.playerPos.z, targetDamage:document.querySelector('[data-k="target"]')?.textContent,
    };
  });
  assert.ok(info.canvasInShell&&info.hasHud&&info.hasControls&&info.protagonist,JSON.stringify(info));
  assert.equal(info.width,60);assert.equal(info.depth,44);assert.ok(info.bulletReady);
  assert.ok(info.title?.includes('实战检测场')&&info.targetDamage?.includes('640'),JSON.stringify(info));
  // 手动推进器
  const tick=(n)=>page.evaluate((n)=>{
    const h=window.rabbitCheck.game,inst=h.instance;
    for(let i=0;i<n;i++)h.update(1/60);
    h.render();
    return {px:inst.playerPos.x,pz:inst.playerPos.z,rx:inst.actor.x,rz:inst.actor.z,
      ry:inst.actor.clearance,hits:inst.score.hits,shots:inst.score.shots,total:inst.score.total,
      falls:inst.score.falls,time:inst.time,ended:inst.ended,hp:inst.playerHp};
  },n);
  // 兔头自由活动
  const r0=await page.evaluate(()=>{const a=window.rabbitCheck.game.instance.actor;return {x:a.x,z:a.z};});
  let moved=0;
  for(let i=0;i<8;i++){const s=await tick(20);moved=Math.max(moved,Math.hypot(s.rx-r0.x,s.rz-r0.z));}
  assert.ok(moved>1.0,`兔头应自由移动，实际 ${moved}`);
  // 玩家 WASD 自由移动（W 向前 = -Z；D 向右）
  const p0=await tick(0);
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',bubbles:true})));
  let p1=await tick(40);
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW',bubbles:true})));
  assert.ok(p1.pz<p0.pz-0.8,`W 应前进：${p0.pz} -> ${p1.pz}`);
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyD',bubbles:true})));
  let p2=await tick(30);
  await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyD',bubbles:true})));
  assert.ok(p2.px>p1.px+0.4,`D 应右移：${p1.px} -> ${p2.px}`);
  assert.ok(p1.hp===100&&p2.hp===100);
  // 瞄准兔头连续开火（真实 mousedown + attackHeld；用相机方向瞄准）
  const shot=await page.evaluate(()=>{
    const h=window.rabbitCheck.game,inst=h.instance;
    // 把相机朝向对准兔头躯干中心（真实 updateCamera 输出后测试射线命中）
    window.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true}));
    for(let i=0;i<180;i++){
      // 像真实玩家一样持续跟枪：每帧用相机到兔头躯干中心的方向更新视角。
      inst.updateCamera(1/60);
      const cam=inst.camera, target={x:inst.actor.x,y:1.35+inst.actor.clearance,z:inst.actor.z};
      const dx=target.x-cam.position.x,dy=target.y-cam.position.y,dz=target.z-cam.position.z;
      const len=Math.hypot(dx,dy,dz)||1;
      inst.yaw=Math.atan2(dx/len,-dz/len);
      inst.pitch=-Math.asin(dy/len);
      h.update(1/60);
    }
    window.dispatchEvent(new MouseEvent('mouseup',{button:0,bubbles:true}));
    return {hits:inst.score.hits,shots:inst.score.shots,total:inst.score.total,falls:inst.score.falls,fxShots:inst.combatFx.firedCount,fxHits:inst.combatFx.impactCount};
  });
  assert.ok(shot.hits>0&&shot.total>0&&shot.fxShots===shot.shots&&shot.fxHits>=shot.hits,JSON.stringify(shot));
  // 兔头很轻：击倒时会被打飞（位移 + 离地）
  const fly=await page.evaluate(()=>{
    const inst=window.rabbitCheck.game.instance,a=inst.actor;
    const x0=a.x,z0=a.z;
    a.onHit(999,true,{x:a.x,y:1.35,z:a.z,clone(){return this}},{x:1,y:0,z:0});
    let maxClear=0,maxDist=0;
    for(let i=0;i<90;i++){
      inst.update(1/60);
      maxClear=Math.max(maxClear,a.clearance);
      maxDist=Math.max(maxDist,Math.hypot(a.x-x0,a.z-z0));
    }
    return {maxClear,maxDist};
  });
  assert.ok(fly.maxClear>0.4&&fly.maxDist>1.4,`轻量击飞不足：${JSON.stringify(fly)}`);
  // 时间到未达标 => 失败结算且不给道具
  const fail=await page.evaluate(()=>{
    const h=window.rabbitCheck.game,inst=h.instance;
    inst.score.total=0; inst.time=inst.constructor.TIME_LIMIT ?? 75;
    h.update(1/60);
    return {ended:inst.ended,result:!!document.querySelector('.bf-result'),title:document.querySelector('.bf-result h3')?.textContent};
  });
  assert.ok(fail.ended&&fail.result&&fail.title.includes('检测结束'),JSON.stringify(fail));
  await page.click('.bf-result button');
  await page.waitForFunction(()=>!window.rabbitCheck.game&&!document.querySelector('.bf-shell'));
  assert.ok(await page.evaluate(()=>window.rabbitCheck.canvas.parentElement===document.body));
  // 再次进入，达标 => 成功结算 + 道具奖励
  await page.click('#talk');await page.keyboard.press('Enter');
  await page.waitForSelector('[data-choice="0"]',{visible:true});
  await page.click('[data-choice="0"]');
  await page.waitForSelector('.bf-shell');
  const countCandy=()=>page.evaluate(()=>{
    const s=window.rabbitCheck.session; let n=0;
    for(const layer of ['base','ship','player']) for(const row of (s.inventories?.[layer]??[])) for(const cell of (row??[])) if(cell?.itemId==='gummy_honey_candy') n+=cell.stackSize;
    return n;
  });
  const candyBefore=await countCandy();
  const win=await page.evaluate(()=>{
    const h=window.rabbitCheck.game,inst=h.instance;
    inst.score.total=640; inst.score.hits=12; inst.score.shots=20; inst.score.falls=2; inst.score.elapsed=30;
    h.update(1/60);
    const title=document.querySelector('.bf-result h3')?.textContent;
    document.querySelector('.bf-result button').click();
    return {title,reward:inst.constructor.name};
  });
  assert.ok(win.title?.includes('达标'),JSON.stringify(win));
  await page.waitForFunction(()=>!window.rabbitCheck.game&&!document.querySelector('.bf-shell'));
  const candyAfter=await countCandy();
  assert.equal(candyAfter,candyBefore+1,'达标后应发放 1 个道具奖励');
  assert.deepEqual(errors,[]);
  console.log('PASS 兔头战场：画布交接/玩家自由移动/兔头自由跳跃/射击命中/轻量击飞/限时失败/达标奖励',shot,fly);
}finally{
  await browser?.close();await server.close();
}
