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
  await page.evaluate(async()=>{
    const m=window.__ppMode();
    m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();
    m.visitorManager.beginDay(m.curDay);await m.visitorManager.spawnDebug('tutou',()=>({x:m.player.position.x+2.5,y:m.player.position.y,z:m.player.position.z,interior:false}));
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
  // Actual isolated player effects must use the same baked bullet texture and authored group.
  const fxCheck=await page.evaluate(async()=>{
    const m=window.__ppMode(),inst=m.activeSpace.instance,f=inst.combatFx,{renderManager}=await import('/src/services/render/RenderManager.ts');
    const from=inst.playerPos.clone().addScalar(0),to=inst.camera.position.clone().addScaledVector(inst.camera.getWorldDirection(inst.playerPos.clone()),8);
    from.y+=1.1;
    f.fire(from,to,true);
    const active=!!f.runtime.studio?.slots.some(s=>s.active&&s.definition?.id==='field-hit-player');
    f.update(1/60,inst.camera);
    return {width:inst.halfX*2,depth:inst.halfZ*2,sharedTexture:f.projectileTexture===m.bullets.visual.getTexture(),
      scoped:f.runtime!==renderManager.fxRuntime,active,count:f.firedCount,impacts:f.impactCount};
  });
  console.log('Rabbit arena shared effects',fxCheck);
  assert.ok(fxCheck.width===60&&fxCheck.depth===44&&fxCheck.sharedTexture&&fxCheck.scoped&&fxCheck.active&&fxCheck.count>0&&fxCheck.impacts>0,JSON.stringify(fxCheck));
  // 强制达标并点击结算，核对奖励进入背包 + flag
  const reward=await page.evaluate(async()=>{
    const m=window.__ppMode(),inst=m.activeSpace.instance;
    const count=()=>{let n=0;for(const layer of ['base','ship','player'])for(const row of (m.session.inventories[layer]??[]))for(const c of (row??[]))if(c?.itemId==='gummy_honey_candy')n+=c.stackSize;return n;};
    const before=count();
    const maskCount=()=>{let n=0;for(const layer of ['base','ship','player'])for(const row of m.session.inventories[layer]??[])for(const c of row??[])if(c?.itemId==='rabbit_mask')n+=c.stackSize;return n;};
    const beforeMask=maskCount();
    inst.score.total=640;inst.score.hits=12;inst.score.shots=20;inst.score.falls=2;inst.score.elapsed=30;
    m.update(1/60);
    const result=!!document.querySelector('.bf-result');
    document.querySelector('.bf-result button').click();
    await new Promise(r=>setTimeout(r,600));
    const {renderManager}=await import('/src/services/render/RenderManager.ts');
    const dialogueActive=m.dialogue.isActive;
    const dialogueLine=document.querySelector('.dv-line')?.innerText?.trim() ?? '';
    const out={before,after:count(),beforeMask,afterMask:maskCount(),maskClaim:m.session.story.flags.rabbit_field_bonus_claimed===1,result,space:!!m.activeSpace,shell:!!document.querySelector('.bf-shell'),
      paused:renderManager.clockPaused,locked:m.player.controlLocked,dialogueActive,dialogueLine,
      canvasBody:m.renderer.domElement.parentElement===document.body,
      flag:m.session.story.flags.rabbit_field_cleared===1};
    if(dialogueActive){m.dialogue.advance();}
    await new Promise(r=>setTimeout(r,50));
    out.lockedAfter= m.player.controlLocked;
    return out;
  });
  assert.ok(reward.result&&reward.afterMask===reward.beforeMask+1&&reward.maskClaim&&reward.after===reward.before+1&&!reward.space&&!reward.shell,JSON.stringify(reward));
  assert.ok(reward.dialogueActive&&reward.dialogueLine.includes('super~big~cup!!!'),JSON.stringify(reward));
  assert.ok(!reward.paused&&!reward.lockedAfter&&reward.canvasBody&&reward.flag,JSON.stringify(reward));
  const equip=await page.evaluate(async()=>{
    const m=window.__ppMode(),im=m.itemManager;
    let loc;
    for(const layer of ['player','ship','base'])for(const [r,row] of m.session.inventories[layer].entries())for(const [c,it] of row.entries())if(it?.itemId==='rabbit_mask')loc={layer,r,c};
    if(!loc)throw Error('reward mask missing');
    const before=im.getEquipmentStats();const result=im.equipToFirstFreeSlot(loc.layer,loc.r,loc.c);
    await m.combatItems.syncLoadout();m.combatItems.update(0);
    const after=im.getEquipmentStats();const mesh=m.player.rendererMesh.getObjectByName('equipment:rabbit_mask');
    const secondGrant=im.grantItem('rabbit_mask',1,'npc');
    const secondLoc=im.getItems(secondGrant.layer).find(it=>it.itemId==='rabbit_mask');
    const second=im.useItem(secondGrant.layer,secondLoc.row,secondLoc.col);
    await m.combatItems.syncLoadout();m.combatItems.update(0);
    const stacked=im.getEquipmentStats();
    const copies=im.getSlots().filter(id=>id==='rabbit_mask').length;
    const visualCopies=m.player.rendererMesh.children.filter(x=>x.name==='equipment:rabbit_mask').length;
    const idx=im.getSlots().indexOf('rabbit_mask');
    const removed=im.removeFromSlot(idx);await m.combatItems.syncLoadout();
    const remaining=im.getEquipmentStats();
    const stillVisible=!!m.player.rendererMesh.getObjectByName('equipment:rabbit_mask');
    const removedSecond=im.removeFromSlot(im.getSlots().indexOf('rabbit_mask'));
    await m.combatItems.syncLoadout();const end=im.getEquipmentStats();
    return {ok:result.success,attack:after.attackPct-before.attackPct,speed:after.attackSpeed-before.attackSpeed,crit:after.critRate-before.critRate,defense:after.defense-before.defense,mounted:!!mesh?.geometry.index,removed,removedSecond,second:second.success,copies,visualCopies,stackAttack:stacked.attackPct-before.attackPct,stackSpeed:stacked.attackSpeed-before.attackSpeed,remainingAttack:remaining.attackPct-before.attackPct,stillVisible,restored:end.attackPct===before.attackPct&&end.attackSpeed===before.attackSpeed,gone:!m.player.rendererMesh.getObjectByName('equipment:rabbit_mask')};
  });
  assert.deepEqual(equip,{ok:true,attack:2,speed:100,crit:.25,defense:15,mounted:true,removed:true,removedSecond:true,second:true,copies:2,visualCopies:1,stackAttack:4,stackSpeed:200,remainingAttack:2,stillVisible:true,restored:true,gone:true});
  console.log('PASS actual reward, inventory equip, stats and removal',equip);
  assert.deepEqual(errors,[]);
  console.log('PASS WorldMode 兔头战场：对话进入/暂停世界/画布交接/玩家移动/兔头活动/达标奖励与恢复',{enter,sim,reward});
}finally{
  await browser?.close();await server.close();
}
