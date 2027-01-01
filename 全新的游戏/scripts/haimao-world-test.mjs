// 用临时浏览器档从基地进入真实大世界，走和游戏相同的受击、时钟、航行流程。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { createServer, preview } from 'vite';

const production = process.argv.includes('--dist');
const panel = process.argv.includes('--panel');
const nightFirst = process.argv.includes('--night-first');
const screenshots = process.argv.includes('--screenshots');
const spawnOnly = process.argv.includes('--spawn-only');
if(spawnOnly)assert.ok(panel&&nightFirst,'--spawn-only requires --panel --night-first');
if (screenshots) mkdirSync('.tmp',{recursive:true});
if (production) {
  assert.deepEqual(readdirSync('dist/boss/haimao'), ['haimao.ftx3.gz']);
  for (const name of readdirSync('dist/assets').filter(f=>f.endsWith('.js'))) {
    const script=readFileSync(join('dist/assets',name),'utf8');
    assert.ok(!/parts\/[\w-]+\.webp|海猫_抠图/i.test(script),'脚本残留实验室素材路径 '+name);
  }
}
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
    protocolTimeout:300000,args:['--disable-breakpad','--enable-gpu','--enable-unsafe-swiftshader','--disable-background-timer-throttling']});
  const page=await browser.newPage(),errors=[];
  page.on('request',r=>{
    if (/\/(?:boss\/haimao|parts)\/[^?]*\.webp(?:\?|$)/i.test(r.url())) errors.push('请求了旧贴图 '+r.url());
  });
  page.on('pageerror',e=>{errors.push(e.message); console.error('page',e.stack);});
  page.on('console',m=>{
    if(/^\[boot\]|^\[shader\]|^\[fx\]/.test(m.text()))console.log(m.text().slice(0,100));
    if (m.type()==='error'||m.text().includes('[海猫]')) { console.error(m.text().slice(0,480)); errors.push(m.text().slice(0,190)); }
    if (m.type()==='warn'&&/image data|shader|worker/i.test(m.text()))console.log(m.text().slice(0,230));
  });
  page.on('response',r=>{if(r.status()>=400)console.error(r.status(),r.url());});
  const shot=async n=>{
    if (!screenshots) return;
    await page.evaluate(()=>window.__drawTestFrame?.());
    await page.screenshot({path:'.tmp/haimao-'+n+'.png'});
  };
  await page.setViewport(screenshots?{width:1280,height:720}:{width:800,height:450});
  await page.evaluateOnNewDocument(()=>{window.__PP_HUD=false;});
  await page.goto('http://127.0.0.1:5598/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
  console.log('基地就绪');
  await page.evaluate(()=>{
    // 软件 WebGL 下按需绘图，保留原场景、数据和完整战斗更新。
    window.__ppMode().render=()=>{};
    window.setHudVisible(false);
  });
  const clickBoss=async id=>{
    const button='#developer-boss-'+id;
    assert.equal(await page.$eval(button,b=>b.disabled),false,button+' 不可用');
    await page.click(button);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='none');
  };
  if(panel) {
    await page.keyboard.down('Shift');await page.keyboard.press('F8');await page.keyboard.up('Shift');
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('#developer-panel')).display==='grid');
    await shot('panel');
    await clickBoss(nightFirst?'haimao':'priestess');
  } else await page.evaluate(()=>window.__ppEnterWorld());
  await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:300000,polling:100});
  console.log('世界就绪');
  await page.evaluate(()=>{
    const m=window.__ppMode();
    window.__drawTestFrame=m.render.bind(m);
    // 控制画面提交和仿真时序，避免在测试断言之间穿插真实帧。
    m.render=()=>{};
  });
  if(panel&&!nightFirst) {
    const priestess=await page.evaluate(()=>{
      const m=window.__ppMode();
      const p=m.bossEntity, night=m.night;
      if(!p)throw Error('普瑞赛斯未生成，当前阶段 '+m.phase);
      const old=m.session.meta.bossCleared,prior=m.session.outOfRun.owned.priestess;
      const active=m.bossRun&&m.chunks.isBoss4D&&m.practicePriestess&&p.hp>0&&m.enemies.includes(p)&&!night?.active;
      const locked=m.departureLocked;
      const other=m.developerBoss('haimao');
      p.onTakeDamage(p.hp,m.player);
      return {active,locked,other:other.ok,normal:!m.bossEntity&&!m.bossRun&&!m.chunks.isBoss4D,
        progress:old===m.session.meta.bossCleared&&prior===m.session.outOfRun.owned.priestess};
    });
    console.log('四维空间',priestess);
    assert.deepEqual(priestess,{active:true,locked:false,other:false,normal:true,progress:true});
    await page.keyboard.press('F8');
    await clickBoss('haimao');
  }
  const field=await page.evaluate(panel=>{
    const m=window.__ppMode();
    if(!panel){m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();}
    const p=m.player.position;
    const spawn={mobIndex:0,x:p.x+24,y:p.y,z:p.z+24,hp:50,maxHp:50,defense:0,attackPower:10,speed:3,
      meleeDamage:5,meleeRange:2,scale:1,tier:1,aggro:20,wanderSpeed:2};
    if(!panel)m.swarm.spawn({...spawn},true);
    if(!panel)for(const pool of [m.enemyBullets,m.enemyBolts])pool.spawn({x:p.x,y:p.y+1,z:p.z+3,dirX:1,dirY:0,dirZ:0,speed:4,camp:'enemy',damage:10});
    const counts=()=>[m.enemies.length,m.swarm.pool.count,m.enemyBullets.activeCount,m.enemyBolts.activeCount];
    const day=counts();
    if(!panel)window.__ppSetHour(20);
    m.update(.01);
    const n=m.night;
    window.__nightTest={m,n,spawn,counts,base:m.player.controller.moveSpeed,actor:n.actor};
    return {day,night:counts(),active:n.active,lock:m.departureLocked,paused:m.swarm.deploymentPaused,
      respawn:m.swarm.spawn({...spawn},true),combatants:m.combatants.length,hp:n.actor?.hp,
      player:{...p},boss:{...n.actor?.position},ship:{...m.ship.position},pHp:m.player.hp,shipHp:m.ship.hp,
      control:m.player.controlLocked,forward:m.cameraCtrl.getFrame().forward};
  },panel);
  console.log('进场',field);
  assert.ok((panel||field.day.slice(1).every(v=>v>0))&&field.night.every(v=>!v)&&field.active&&field.lock&&field.paused&&field.respawn===-1&&field.combatants===1&&!field.control);
  if(panel){
    const d=Math.hypot(field.boss.x-field.player.x,field.boss.z-field.player.z);
    assert.ok(d>=35&&d<50,'调试首领出生距离 '+d);
  }
  if(spawnOnly){
    await page.evaluate(()=>{const {m,n,actor}=window.__nightTest;actor.onTakeDamage(1e6,m.player);m.update(.01);});
    await page.keyboard.press('F8');
    await clickBoss('haimao');
    const restart=await page.evaluate(()=>{
      const m=window.__ppMode(),n=m.night,p=m.player.position,b=n.actor.position;
      const d=Math.hypot(b.x-p.x,b.z-p.z);
      return {d,phase:m.phase,active:n.active};
    });
    assert.ok(restart.d>=35&&restart.d<50&&restart.active&&restart.phase==='explore');
    console.log('PASS developer panel initial landing and field respawn',restart);
  }else{
  await page.waitForFunction(()=>!!window.__nightTest.n.lastFrame||!window.__nightTest.n.active,{timeout:120000});
  if(panel){
    await page.keyboard.press('F8');
    const blocked=await page.evaluate(()=>['haimao','priestess'].every(id=>document.getElementById('developer-boss-'+id).disabled));
    assert.ok(blocked);
    await page.keyboard.press('Escape');
  }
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
  const firing=await page.evaluate(()=>{
    const {m,actor}=window.__nightTest;
    const p=m.player.position, a=actor.position;
    const origin={x:p.x,y:p.y+1.1,z:p.z}, dx=a.x-p.x,dy=actor.aimAnchorY()-origin.y,dz=a.z-p.z;
    const len=Math.hypot(dx,dy,dz);
    m.playerAim.beginRay({origin,dir:{x:dx/len,y:dy/len,z:dz/len}},null);
    const locked=m.playerAim.locked?.entity===actor;
    const before=actor.hp;
    m.selectedQuickItem='default';
    m.firePlayerBullet();
    const fired=m.bullets.activeCount;
    for(let i=0;i<60&&actor.hp===before;i++)m.update(.025);
    m.bullets.recallAll();
    const hit=actor.hp<before;
    // 同一枚玩家弹的游戏命中入口，在 50 m 两侧分别结算。
    const saved={...p};
    const edge=[50.01,50].map(d=>{
      p.x=a.x+d;p.z=a.z;
      const b=m.bullets.spawn({x:a.x,y:a.y+3,z:a.z,dirX:1,dirY:0,dirZ:0,speed:30,camp:'player',owner:m.player,damage:100});
      const start=actor.hp;
      m.combatSystem.resolveBulletHit({self:b,other:actor,point:{x:a.x,y:a.y+3,z:a.z},damage:100});
      m.bullets.recallAll();
      return start-actor.hp;
    });
    Object.assign(p,saved);
    return {locked,before,hp:actor.hp,fired,hit,edge};
  });
  console.log('玩家实弹',firing);
  assert.ok(firing.locked&&firing.fired&&firing.hit&&firing.edge[0]===0&&firing.edge[1]>0);
  const combat=await page.evaluate(async production=>{
    const {m,n,actor,counts}=window.__nightTest;
    const rm=production?null:(await import('/src/services/render/RenderManager.ts')).renderManager;
    const hour=rm?.clock.hour,hp=m.player.hp,actions=new Set(),events=[];
    const until=n.lastFrame.time+13;
    const original=m.update.bind(m);
    m.update=()=>{};
    const start=performance.now();
    while(n.active&&n.lastFrame.time<until&&performance.now()-start<80000) {
      if(!n.worker.busy) {
        if(rm)rm.update(.075);
        original(.075);
        const f=n.lastFrame;
        if(!f)break;
        if(!m.player.dead && (f.target!=='player'||f.signals.some(s=>s.type==='hit' && s.target!=='player')))
          throw Error('玩家存活时锁定或击中了舰船');
        actions.add(f.attack??f.motion);
        if(f.signals.length)events.push([+f.time.toFixed(2),...f.signals.map(s=>s.type+' '+(s.kind??s.cause)+' '+(s.target??''))]);
      }
      await new Promise(r=>setTimeout(r,5));
    }
    m.update=original;
    const f=n.lastFrame;
    return {hour,after:rm?.clock.hour,paused:rm?.clockPaused,simTime:f?.time,steps:f?.steps,
      position:{...actor.position},hp,afterHp:m.player.hp,actions:[...actions],events,night:counts(),
      alive:n.active,visible:n.view?.model.root.visible,body:actor.bodyActive,ms:performance.now()-start};
  },production);
  console.log('战斗',combat);
  await shot('battle');
  assert.ok(combat.afterHp<combat.hp&&combat.actions.includes('swordWave'));
  assert.ok(combat.alive&&combat.visible&&combat.night.every(v=>!v)&&combat.steps>0&&combat.simTime>=resume.initial+12);
  if(!production)assert.ok(combat.paused&&combat.hour===combat.after&&combat.hour>=20-1e-8&&combat.hour<20.01);
  const revival=await page.evaluate(async()=>{
    const {m,n,actor}=window.__nightTest;
    const update=m.update.bind(m);
    m.update=()=>{};
    try {
      // 首次死亡倒计时为零，第二次有 5 秒可观察舰船接替。
      m.player.onTakeDamage(1e6,actor);update(.05);
      const first=!m.player.dead&&m.departureLocked;
      m.player.onTakeDamage(1e6,actor);
      const target=async name=>{
        const start=performance.now();
        while(n.lastFrame?.target!==name&&performance.now()-start<18000) {
          if(!n.worker.busy)update(.05);
          await new Promise(r=>setTimeout(r,5));
        }
        return n.lastFrame?.target===name;
      };
      const ship=await target('ship');
      const waiting=m.player.dead&&m.departureLocked&&n.actor===actor;
      m.playerPipeline.update(6);
      const player=await target('player');
      const ok=!m.player.dead&&m.departureLocked&&!m.tryBoardShip()&&n.actor===actor;
      const focus=n.view.detail.textContent.includes('锁定玩家');
      // 模拟复活时一帧在途的旧命中，主世界也必须拒绝。
      const before=m.ship.hp;
      n.consume({...n.lastFrame,signals:[{type:'hit',target:'ship',kind:'swordWave',damage:20,at:n.lastFrame.pose.center}]},actor,n.adapter);
      return {first,ship,waiting,player,ok,focus,protectedShip:before===m.ship.hp};
    } finally {m.update=update;}
  });
  console.log('死亡复活',revival);
  assert.ok(Object.values(revival).every(Boolean));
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
    window.__ppSetHour(20);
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
  if(panel&&nightFirst) {
    // 在飞行中跨过日出并在下一夜着陆，不能继承上一晚的击杀状态。
    const redock=await page.evaluate(()=>{
      const m=window.__ppMode(),n=m.night;
      m.takeoff=false;m.landing=null;m.camBlend=null;
      window.__ppSetHour(6);m.update(.05);
      const reset=!n.exclusive&&!m.swarm.deploymentPaused;
      window.__ppSetHour(20);m.update(.05);
      const flying=m.phase==='sail'&&!n.active;
      m.finishDock();
      const landed=m.phase==='explore'&&n.active&&m.departureLocked&&m.swarm.deploymentPaused;
      n.actor?.onTakeDamage(1e6,m.player);
      return {reset,flying,landed,unlocked:!m.departureLocked};
    });
    console.log('飞过黎明再入夜',redock);
    assert.ok(Object.values(redock).every(Boolean));
    await page.keyboard.press('F8');
    await clickBoss('priestess');
    const switched=await page.evaluate(()=>{
      const m=window.__ppMode();
      const active=m.bossRun&&m.chunks.isBoss4D&&!!m.bossEntity&&!m.night?.exclusive;
      m.bossEntity?.onTakeDamage(1e6,m.player);
      return active&&!m.bossRun&&!m.session.meta.bossCleared;
    });
    assert.ok(switched);
  }
  const returned=await page.evaluate(()=>{
    const m=window.__ppMode(),session=m.session,day=session.meta.day,cleared=session.meta.bossCleared;
    if(m.phase==='sail'){m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();}
    m.beginReturnSequence();
    m.finishReturnSequence();
    const base=window.__ppMode();
    return {base:!!base?.baseScene,advanced:session.meta.day===day+1,
      progress:session.meta.bossCleared===cleared,clean:!document.querySelector('.night-haimao')};
  });
  console.log('解锁后返航',returned);
  assert.ok(Object.values(returned).every(Boolean));
  assert.deepEqual(errors,[]);
  console.log('PASS 海猫夜战、禁飞和返航、分段移速、跨夜恢复');
  }
} finally {
  await browser?.close();
  if(production)await new Promise(r=>server.httpServer.close(r)); else await server.close();
}
