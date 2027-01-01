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
    const ok = m.tryEnterNetherPortal();
    const shell = document.querySelector('.bf-shell'), inst = m.activeSpace?.instance;
    return {
      ok, shell: !!shell, spaceId: shell?.dataset.space, title: document.querySelector('.bf-title')?.textContent,
      locked: m.player.controlLocked, canvasInShell: m.renderer.domElement.parentElement === shell,
      activeSpace: m.activeSpace?.id,
      protagonistSprite: !!inst?.protagonistSprite,
      enemyNames: (inst?.enemyActors ?? []).map((e) => e.name),
      enemyWithMap: (inst?.enemyActors ?? []).filter((e) => !!e.spriteMat?.map).length,
    };
  });
  assert.ok(enter.ok && enter.shell && enter.spaceId === 'voxel_nether' && enter.locked && enter.canvasInShell && enter.protagSprite !== false, JSON.stringify(enter));
  assert.ok(enter.protagonistSprite, '应使用主角立绘：' + JSON.stringify(enter));
  assert.ok(enter.enemyNames.length >= 2 && enter.enemyWithMap >= 2, '旧敌军名册素材应带贴图：' + JSON.stringify(enter));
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
