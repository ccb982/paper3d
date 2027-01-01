// 用临时浏览器档从基地进入真实大世界，走和游戏相同的受击、时钟、航行流程。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer, preview } from 'vite';

const production = process.argv.includes('--dist');
const screenshots = process.argv.includes('--screenshots');
if (screenshots) mkdirSync('.tmp',{recursive:true});
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const config={open:false,host:'127.0.0.1',port:5598,strictPort:true};
const server=production ? await preview({preview:config}) : await createServer({
  cacheDir:'node_modules/.vite-haimao-test',server:{...config,hmr:false,watch:null}});
let browser;
try {
  if(!production) await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,
    args:['--disable-breakpad','--enable-unsafe-swiftshader']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>{errors.push(e.message); console.error('page',e.stack);});
  page.on('console',m=>{
    if(/^\[boot\]|^\[shader\]|^\[fx\]/.test(m.text()))console.log(m.text().slice(0,100));
    if (m.type()==='error'||m.text().includes('[海猫]')) { console.error(m.text().slice(0,480)); errors.push(m.text().slice(0,190)); }
    if (m.type()==='warn'&&/image data|shader|texture|worker/i.test(m.text()))console.log(m.text().slice(0,230));
  });
  page.on('response',r=>{if(r.status()>=400)console.error(r.status(),r.url());});
  const shot=async n=>{
    if (!screenshots) return;
    await page.evaluate(()=>window.__drawTestFrame?.());
    await page.screenshot({path:'.tmp/haimao-'+n+'.png'});
  };
  await page.setViewport(screenshots?{width:1280,height:720}:{width:800,height:450});
  await page.goto('http://127.0.0.1:5598/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
  console.log('基地就绪');
  await page.evaluate(()=>{
    // 软件 WebGL 下按需绘图，保留原场景、数据和完整战斗更新。
    window.__ppMode().render=()=>{};
    window.__PP_FPS_HUD=false;
    window.__PP_COORD_HUD=false;
    window.__ppEnterWorld();
  });
  await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:300000,polling:100});
  console.log('世界就绪');
  const field=await page.evaluate(()=>{
    const m=window.__ppMode();
    window.__drawTestFrame=m.render.bind(m);
    m.render=()=>{};
    m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
    const p=m.player.position;
    const spawn={mobIndex:0,x:p.x+24,y:p.y,z:p.z+24,hp:50,maxHp:50,defense:0,attackPower:10,speed:3,
      meleeDamage:5,meleeRange:2,scale:1,tier:1,aggro:20,wanderSpeed:2};
    m.swarm.spawn({...spawn},true);
    for(const pool of [m.enemyBullets,m.enemyBolts])pool.spawn({x:p.x,y:p.y+1,z:p.z+3,dirX:1,dirY:0,dirZ:0,speed:4,camp:'enemy',damage:10});
    const counts=()=>[m.enemies.length,m.swarm.pool.count,m.enemyBullets.activeCount,m.enemyBolts.activeCount];
    const day=counts();
    window.__ppSetHour(18);
    m.update(.01);
    const n=m.night;
    window.__nightTest={m,n,spawn,counts,base:m.player.controller.moveSpeed,actor:n.actor};
    return {day,night:counts(),active:n.active,lock:m.departureLocked,paused:m.swarm.deploymentPaused,
      respawn:m.swarm.spawn({...spawn},true),combatants:m.combatants.length,hp:n.actor?.hp,
      player:{...p},boss:{...n.actor?.position},ship:{...m.ship.position},pHp:m.player.hp,shipHp:m.ship.hp,
      control:m.player.controlLocked,forward:m.cameraCtrl.getFrame().forward};
  });
  console.log('进场',field);
  assert.ok(field.day.slice(1).every(v=>v>0)&&field.night.every(v=>!v)&&field.active&&field.lock&&field.paused&&field.respawn===-1&&field.combatants===1&&!field.control);
  await page.waitForFunction(()=>!!window.__nightTest.n.lastFrame||!window.__nightTest.n.active,{timeout:120000});
  const speed=await page.evaluate(()=>{
    const {m,n,actor}=window.__nightTest;
    if(!n.active)throw Error('海猫加载失败');
    const p=m.player.position, saved={...p}, ctl=m.player.controller, base=ctl.moveSpeed;
    const values=[0,50,50.01,100,100.01,150,150.01].map(d=>{
      p.x=actor.position.x+d;p.z=actor.position.z;p.y+=10;
      n.update(0,{x:1,z:0});
      return +(ctl.moveSpeed/base).toFixed(4);
    });
    ctl.moveSpeed=base*2;
    const equipment=+(ctl.moveSpeed/base).toFixed(4);
    ctl.moveSpeed=base;
    Object.assign(p,saved);n.update(0,{x:1,z:0});
    return {values,equipment,normal:ctl.moveSpeed===base,base};
  });
  console.log('分段速度',speed);
  assert.deepEqual(speed.values,[1,1,.8,.8,.5,.5,.2]);
  assert.ok(speed.equipment===.4&&speed.normal);
  await shot('entrance');
  const lock=await page.evaluate(()=>{
    const {m,n,actor}=window.__nightTest;
    const hour=m.night.clockLabel;
    window.__ppSetHour(10);
    m.update(.05);
    const saved={...m.player.position};
    m.player.position.x=m.ship.position.x+1; m.player.position.z=m.ship.position.z;
    const board=m.tryBoardShip();
    const entered=m.enterShipInterior();
    m.openNavChoice();
    const nav=Array.from(document.querySelectorAll('button')).filter(b=>['起飞','返回罗德岛号'].includes(b.textContent.trim())&&b.getBoundingClientRect().width);
    for(const b of nav)b.click();
    m.beginReturnSequence();m.openReturnConfirm();
    const day=m.session.meta.day;
    window.__game.enterBase();
    m.onReturn?.();
    window.__nightTest.saved=saved;
    return {board,entered,hour,phase:m.phase,enabled:nav.map(b=>!b.disabled),title:document.body.innerText.includes('航行终端已锁定'),
      hidden:!!n.view.root.hidden,still:m===window.__ppMode()&&actor===m.night.actor,
      teleport:m.session.meta.day!==day,returning:m.returning,flight:m.takeoff,locked:m.departureLocked};
  });
  console.log('航行',lock);
  await shot('terminal');
  assert.ok(!lock.board&&lock.entered&&lock.phase==='interior'&&lock.title&&lock.still&&lock.hidden&&
    !lock.teleport&&!lock.returning&&!lock.flight&&lock.locked);
  assert.deepEqual(lock.enabled,[false,false]);
  const resume=await page.evaluate(()=>{
    const {m,n,actor,saved}=window.__nightTest;
    m.worldUIManager.closePanel('interior-nav');
    m.exitShipInterior();
    Object.assign(m.player.position,saved);
    m.cameraCtrl.snapTo(saved.x,saved.y,saved.z);
    const initial=n.lastFrame.time;
    m.update(.05);
    return {initial,visible:!n.view.root.hidden,locked:m.departureLocked,still:m.night.actor===actor,phase:m.phase};
  });
  console.log('出舱',resume);
  assert.ok(resume.visible&&resume.locked&&resume.still&&resume.phase==='explore');
  const combat=await page.evaluate(async production=>{
    const {m,n,actor,counts}=window.__nightTest;
    const rm=production?null:(await import('/src/services/render/RenderManager.ts')).renderManager;
    const hour=rm?.clock.hour,hp=m.player.hp,actions=new Set(),events=[];
    const until=n.lastFrame.time+13;
    const start=performance.now();
    while(n.active&&n.lastFrame.time<until&&performance.now()-start<80000) {
      if(!n.worker.busy) {
        if(rm)rm.update(.075);
        m.update(.075);
        const f=n.lastFrame;
        if(!f)break;
        actions.add(f.attack??f.motion);
        if(f.signals.length)events.push([+f.time.toFixed(2),...f.signals.map(s=>s.type+' '+(s.kind??s.cause)+' '+(s.target??''))]);
      }
      await new Promise(r=>setTimeout(r,5));
    }
    const f=n.lastFrame;
    return {hour,after:rm?.clock.hour,paused:rm?.clockPaused,simTime:f?.time,steps:f?.steps,
      position:{...actor.position},hp,afterHp:m.player.hp,actions:[...actions],events,night:counts(),
      alive:n.active,visible:n.view?.model.root.visible,body:actor.bodyActive,ms:performance.now()-start};
  },production);
  console.log('战斗',combat);
  await shot('battle');
  assert.ok(combat.alive&&combat.visible&&combat.night.every(v=>!v)&&combat.steps>0&&combat.simTime>=resume.initial+12);
  if(!production)assert.ok(combat.paused&&combat.hour===combat.after&&combat.hour>=18&&combat.hour<18.01);
  const end=await page.evaluate(async production=>{
    const {m,n,actor,counts,spawn}=window.__nightTest;
    const rm=production?null:(await import('/src/services/render/RenderManager.ts')).renderManager;
    if (!production) {
      const {applyDamage}=await import('/src/services/combat/DamagePipeline.ts');
      applyDamage(1e6,m.player,actor,{type:'test'});
    } else actor.onTakeDamage(1e6,m.player);
    const killed={locked:m.departureLocked,dead:actor.hp===0,clean:!n.actor&&!n.view&&!n.worker&&!document.querySelector('.night-haimao'),
      speed:m.player.controller.fieldSpeedFactor,paused:rm?.clockPaused,state:n.clockLabel,counts:counts(),respawn:m.swarm.spawn({...spawn},true)};
    if(rm)rm.update(.1);
    const resumed=rm?.clock.hour;
    window.__ppSetHour(0);
    m.update(.05);
    const midnight=!n.actor&&n.exclusive&&!m.departureLocked;
    window.__ppSetHour(6);
    m.update(.05);
    const dawn=!n.exclusive&&!m.swarm.deploymentPaused&&m.swarm.spawn({...spawn},true)>=0;
    window.__ppSetHour(18);
    m.update(.05);
    const next=n.active&&!!n.actor&&n.actor!==actor&&m.departureLocked&&counts().every(v=>!v);
    n.actor?.onTakeDamage(1e6,m.player);
    m.player.position.x=m.ship.position.x+1;m.player.position.z=m.ship.position.z;
    const takeoff=m.tryBoardShip()&&m.phase==='sail'&&m.takeoff;
    return {killed,resumed,midnight,dawn,next,takeoff};
  },production);
  console.log('结束',end);
  assert.ok(!end.killed.locked&&end.killed.dead&&end.killed.clean&&end.killed.speed===1&&end.killed.state==='cleared'&&
    end.killed.counts.every(v=>!v)&&end.killed.respawn===-1&&end.midnight&&end.dawn&&end.next&&end.takeoff);
  if(!production)assert.ok(!end.killed.paused&&end.resumed>combat.after);
  assert.deepEqual(errors,[]);
  console.log('PASS 海猫夜战、禁飞和返航、分段移速、跨夜恢复');
} finally {
  await browser?.close();
  if(production)await new Promise(r=>server.httpServer.close(r)); else await server.close();
}
