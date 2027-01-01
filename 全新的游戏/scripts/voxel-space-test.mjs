// 方块下界子空间验收：主角立绘/自由移动/挖掘/放置/旧敌人追击与受击/传送门返回。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const executablePath = [process.env.BROWSER_PATH, process.env.CHROME_PATH,
  'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => p && existsSync(p));
assert.ok(executablePath, '请设置 BROWSER_PATH');
const server = await createServer({
  cacheDir: 'node_modules/.vite-voxel-test',
  server: { open: false, host: '127.0.0.1', port: 5602, strictPort: true, hmr: false, watch: null },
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
  await page.setViewport({ width: 1100, height: 650 });
  await page.goto('http://127.0.0.1:5602/voxel-check.html?manual');
  await page.waitForFunction(() => !!window.voxelCheck?.game, { timeout: 30000 });

  const info = await page.evaluate(() => {
    const c = window.voxelCheck.canvas, inst = window.voxelCheck.game.instance;
    return {
      inShell: c.parentElement?.classList.contains('bf-shell'),
      title: document.querySelector('.bf-title')?.textContent,
      hud: !!document.querySelector('.bf-hud'),
      hotbar: document.querySelectorAll('.vf-hotbar .vf-slot').length,
      protagonistSprite: !!inst.protagonistSprite,
      enemies: inst.enemyActors?.length ?? 0,
      enemyNames: (inst.enemyActors ?? []).map((e) => e.name),
      hasWorld: !!inst.blockMeshes && inst.blockMeshes.size > 0,
    };
  });
  assert.ok(info.inShell && info.hud && info.hotbar === 9 && info.protagonistSprite && info.enemies >= 2 && info.hasWorld, JSON.stringify(info));
  assert.ok(info.title?.includes('方块'), JSON.stringify(info));

  const tick = (n) => page.evaluate((n) => {
    const g = window.voxelCheck.game, inst = g.instance;
    for (let i = 0; i < n; i++) g.update(1 / 60);
    g.render();
    return {
      px: inst.playerPos.x, py: inst.playerPos.y, pz: inst.playerPos.z,
      mined: inst.mined, placed: inst.placed, enemies: (inst.enemyActors ?? []).filter((e) => !e.defeated).length,
    };
  }, n);

  const s0 = await tick(2);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true })));
  const s1 = await tick(45);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true })));
  assert.ok(Math.hypot(s1.px - s0.px, s1.pz - s0.pz) > 0.7, `WASD 未移动：${s0.pz}->${s1.pz}`);
  assert.ok(Math.abs(s1.py - s0.py) < 1.2, `应贴地形移动：${s0.py}->${s1.py}`);

  // 敌人：靠近触发旧式索敌/追击
  const enemyMoved = await page.evaluate(() => {
    const g = window.voxelCheck.game, inst = g.instance;
    const e = inst.enemyActors.find((e) => !e.defeated);
    const x0 = e.x, z0 = e.z;
    inst.playerPos.set(e.x + 3, inst.groundHeightAt(e.x + 3, e.z + 0.5), e.z + 0.5);
    for (let i = 0; i < 120; i++) g.update(1 / 60);
    return { name: e.name, moved: Math.hypot(e.x - x0, e.z - z0), hp: e.hp };
  });
  assert.ok(enemyMoved.name && enemyMoved.moved > 0.15, JSON.stringify(enemyMoved));

  // 挖方块：看向脚前地面按住左键，方块被移除并进入快捷栏
  const mine = await page.evaluate(() => {
    const g = window.voxelCheck.game, inst = g.instance;
    inst.playerPos.set(0, inst.groundHeightAt(0, 10), 10);
    const total = () => Object.values(inst.counts).reduce((a, b) => a + b, 0);
    const beforeMined = inst.mined, beforeCount = total();
    inst.mineCooldown = 0;
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    for (let i = 0; i < 24; i++) {
      inst.yaw = 0; inst.pitch = 0.85;
      g.update(1 / 60);
    }
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    return { beforeMined, afterMined: inst.mined, beforeCount, afterCount: total() };
  });
  assert.ok(mine.afterMined > mine.beforeMined && mine.afterCount > mine.beforeCount, JSON.stringify(mine));

  // 放方块：选 1 号草方块，右键放在邻块顶面
  const place = await page.evaluate(() => {
    const g = window.voxelCheck.game, inst = g.instance;
    inst.playerPos.set(0, inst.groundHeightAt(0, 10), 10);
    inst.selected = 0;
    const beforeCount = inst.counts[1] ?? 0;
    const target = { x: 3.5, y: 4.0, z: 8.5 };
    window.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 2, bubbles: true }));
    for (let i = 0; i < 20; i++) {
      for (let k = 0; k < 2; k++) {
        inst.updateCamera(1 / 60);
        const ox = inst.camera.position.x, oy = inst.camera.position.y, oz = inst.camera.position.z;
        const dx = target.x - ox, dy = target.y - oy, dz = target.z - oz;
        const len = Math.hypot(dx, dy, dz) || 1;
        inst.yaw = Math.atan2(dx / len, -dz / len);
        inst.pitch = Math.max(-0.18, Math.min(1.15, -Math.asin(dy / len)));
      }
      g.update(1 / 60);
    }
    return { placed: inst.placed, beforeCount, afterCount: inst.counts[1] ?? 0 };
  });
  assert.ok(place.placed > 0 && place.afterCount < place.beforeCount, JSON.stringify(place));

  // 攻击旧敌人（射击命中/击败）
  const combat = await page.evaluate(() => {
    const g = window.voxelCheck.game, inst = g.instance;
    const e = inst.enemyActors.find((e) => !e.defeated);
    inst.playerPos.set(e.x + 2.5, inst.groundHeightAt(e.x + 2.5, e.z + 1), e.z + 1);
    window.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    for (let i = 0; i < 160; i++) {
      if (e.defeated) break;
      const target = { x: e.x, y: e.y + e.height * 0.5, z: e.z };
      for (let k = 0; k < 2; k++) {
        inst.updateCamera(1 / 60);
        const cam = inst.camera;
        const dx = target.x - cam.position.x, dy = target.y - cam.position.y, dz = target.z - cam.position.z;
        const len = Math.hypot(dx, dy, dz) || 1;
        inst.yaw = Math.atan2(dx / len, -dz / len);
        inst.pitch = Math.max(-0.18, Math.min(1.15, -Math.asin(dy / len)));
      }
      g.update(1 / 60);
    }
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    return { defeated: e.defeated, killedAny: inst.enemyActors.some((x) => x.defeated), hp: e.hp, hits: inst.score.hits, shots: inst.score.shots, total: inst.score.total, name: e.name };
  });
  assert.ok(combat.killedAny || combat.defeated, JSON.stringify(combat));

  // 走入传送门返回主世界
  const exit = await page.evaluate(() => {
    const g = window.voxelCheck.game, inst = g.instance;
    inst.playerPos.set(inst.exitPortalCenter.x, inst.exitPortalCenter.y - 1.45, inst.exitPortalCenter.z);
    g.update(1 / 60);
    return { exiting: inst.exiting, outcome: window.voxelCheck.ended?.outcome ?? null };
  });
  assert.ok(exit.exiting, JSON.stringify(exit));
  await page.waitForFunction(() => !document.querySelector('.bf-shell'));
  assert.ok(await page.evaluate(() => window.voxelCheck?.ended?.outcome === 'exit' && window.voxelCheck.canvas.parentElement === document.body));
  assert.deepEqual(errors, []);
  console.log('PASS 方块下界：主角/自由移动/挖掘/放置/旧敌人战斗/传送门返回', { info, mine: { before: mine.before, after: mine.after }, place, combat, exit });
} finally {
  await browser?.close();
  await server.close();
}
