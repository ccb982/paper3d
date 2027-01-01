// 真实 WorldMode 联调：大世界下界传送门 → 方块下界子空间（旧敌军素材/主角）→ 空间内传送门返回。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const executablePath = [process.env.BROWSER_PATH, process.env.CHROME_PATH,
  'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
assert.ok(executablePath, '请设置 BROWSER_PATH');
const server = await createServer({
  cacheDir: 'node_modules/.vite-voxel-world-test',
  server: { open: false, host: '127.0.0.1', port: 5603, strictPort: true, hmr: false, watch: null },
});
let browser;
try {
  await server.listen();
  browser = await puppeteer.launch({
    executablePath, headless: true,
    args: ['--disable-breakpad', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport({ width: 980, height: 550 });
  await page.goto('http://127.0.0.1:5603/?perf=1&seed=777', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForFunction(() => !!window.__ppMode?.()?.baseScene, { timeout: 120000 });
  await page.evaluate(() => window.__ppEnterWorld());
  await page.waitForFunction(() => !!window.__ppMode?.()?.visitorManager && !!window.__ppMode?.()?.relay, { timeout: 120000 });
  await page.evaluate(() => {
    const m = window.__ppMode();
    m.takeoff = false; m.landing = null; m.camBlend = null; m.finishDock();
  });
  const portal = await page.evaluate(() => {
    const m = window.__ppMode();
    return m.netherPortal ? { x: m.netherPortal.x, y: m.netherPortal.y, z: m.netherPortal.z, inScene: !!m.netherPortal.group.parent } : null;
  });
  assert.ok(portal && portal.inScene, 'finishDock 后应在世界生成下界传送门：' + JSON.stringify(portal));
  const enter = await page.evaluate(() => {
    const m = window.__ppMode();
    m.player.position.x = m.netherPortal.x; m.player.position.z = m.netherPortal.z;
    window.__spaceHudNodes={hp:document.querySelector('.combat-player-hud'),ammo:document.querySelector('.combat-ammo-panel'),cross:m.worldUIManager.crosshair.el,binding:m.binding};
    const ok = m.tryEnterNetherPortal();
    const shell = document.querySelector('.bf-shell'), inst = m.activeSpace?.instance;
    return {
      ok, shell: !!shell, spaceId: shell?.dataset.space, title: document.querySelector('.bf-title')?.textContent,
      locked: m.player.controlLocked, canvasInShell: m.renderer.domElement.parentElement === shell,
      activeSpace: m.activeSpace?.id,
      protagonistSprite: !!inst?.protagonistSprite,
      sameBinding:inst.input.binding===window.__spaceHudNodes.binding,
      sameHud:window.__spaceHudNodes.hp===document.querySelector('.combat-player-hud')&&window.__spaceHudNodes.ammo===document.querySelector('.combat-ammo-panel')&&window.__spaceHudNodes.cross===m.worldUIManager.crosshair.el,
      visibleHud:getComputedStyle(window.__spaceHudNodes.hp).display!=='none'&&getComputedStyle(window.__spaceHudNodes.ammo).display!=='none',
      oneHud:document.querySelectorAll('.combat-player-hud').length===1&&document.querySelectorAll('.combat-ammo-panel').length===1&&!document.querySelector('.bf-quickbar')&&!document.querySelector('.bf-crosshair'),
      canvasPoint:document.elementFromPoint(innerWidth/2,innerHeight/2)===m.renderer.domElement,
      enemyNames: (inst?.enemyActors ?? []).map((e) => e.name),
      enemyWithMap: (inst?.enemyActors ?? []).filter((e) => !!e.spriteMat?.map).length,
    };
  });
  assert.ok(enter.ok && enter.shell && enter.spaceId === 'voxel_nether' && enter.locked && enter.canvasInShell && enter.protagSprite !== false, JSON.stringify(enter));
  assert.ok(enter.protagonistSprite, '应使用主角立绘：' + JSON.stringify(enter));
  assert.ok(enter.enemyNames.length >= 2 && enter.enemyWithMap >= 2, '旧敌军名册素材应带贴图：' + JSON.stringify(enter));
  assert.ok(enter.sameBinding&&enter.sameHud&&enter.visibleHud&&enter.oneHud&&enter.canvasPoint,JSON.stringify(enter));
  // Real shared binding and camera, Tab is the existing inventory; local player never blocks the aiming ray.
  const controls=await page.evaluate(async()=>{
    const m=window.__ppMode(),inst=m.activeSpace.instance, {CameraController}=await import('/src/services/camera/CameraController.ts');
    const yaw=inst.yaw;window.dispatchEvent(new MouseEvent('mousemove',{movementX:150,movementY:35,bubbles:true}));
    m.update(1/60);const rotated=Math.abs(inst.yaw-yaw)>.1;
    const press=code=>{window.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true}));m.update(1/60);window.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true}));};
    press('Tab');const open=m.worldUIManager.isInventoryOpen,p=inst.playerPos.clone();
    window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW',bubbles:true}));for(let i=0;i<20;i++)m.update(1/60);window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW',bubbles:true}));
    const stationary=inst.playerPos.distanceTo(p)<.01;press('Tab');const closed=!m.worldUIManager.isInventoryOpen;
    const y0=inst.playerPos.y;
    window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',bubbles:true}));for(let i=0;i<14;i++)m.update(1/60);window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));
    const jump=inst.playerPos.y-y0>.25&&inst.playerView.controller.isAirborne();
    inst.pitch=.9;m.update(1/60);
    // Same FTX view's own collision check decides whether to hide the obstructing sprite.
    const mesh=inst.protagonistSprite;const eye=inst.playerView.ray;
    const clear=!mesh.visible||eye.intersectObject(mesh,false).length===0;
    return {rotated,open,stationary,closed,clear,jump,camera:inst.cameraCtrl instanceof CameraController};
  });
  console.log('Shared controls',controls);assert.ok(Object.values(controls).every(Boolean),JSON.stringify(controls));
  // 驱动几帧 + 走到返回传送门
  const exit = await page.evaluate(() => {
    const m = window.__ppMode(), inst = m.activeSpace.instance;
    for (let i = 0; i < 10; i++) m.update(1 / 60);
    m.render();
    inst.playerPos.set(inst.exitPortalCenter.x, inst.exitPortalCenter.y - 1.45, inst.exitPortalCenter.z);
    m.update(1 / 60);
    return { exiting: inst.exiting, result: true };
  });
  assert.ok(exit.exiting, JSON.stringify(exit));
  await page.waitForFunction(() => !window.__ppMode().activeSpace && !document.querySelector('.bf-shell'));
  const restore = await page.evaluate(() => {
    const m = window.__ppMode();
    return { space: !!m.activeSpace, shell: !!document.querySelector('.bf-shell'), locked: m.player.controlLocked, canvasBody: m.renderer.domElement.parentElement === document.body };
  });
  assert.ok(!restore.space && !restore.shell && !restore.locked && restore.canvasBody, JSON.stringify(restore));
  assert.deepEqual(errors, []);
  console.log('PASS WorldMode 方块下界：下界传送门进入/主角立绘/旧敌军素材/返回传送门退出', { portal, enter, exit, restore });
} finally {
  await browser?.close();
  await server.close();
}
