// 临时：确认「固定格子尺寸、放不下往下延」——玩家 6 列不变，飞船 10 列按宽度折行
import puppeteer from 'puppeteer-core';

const CHROME =
  process.env.CHROME_PATH ||
  'C:\\Users\\22641\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  protocolTimeout: 600000,
  defaultViewport: { width: 1400, height: 900 },
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-gpu-sandbox'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await page.goto('http://localhost:5199/?perf=1&wipe=1&seed=1679464028', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => typeof window.__ppEnterWorld === 'function', { timeout: 120000, polling: 200 });
await new Promise((r) => setTimeout(r, 12000));
await page.evaluate(() => window.__ppEnterWorld());
await page.waitForFunction(() => !!(window.__ppMode()?.worldUIManager), { timeout: 90000, polling: 500 });
await new Promise((r) => setTimeout(r, 2500));

// 打开背包 + 切到飞船仓库层
await page.evaluate(() => {
  const m = window.__ppMode();
  const ids = Array.from(m.itemManager.archetypes.keys()).slice(0, 6);
  const ship = m.session.inventories.ship;
  ids.forEach((id, i) => { ship[0][i] = { itemId: id, stackSize: i + 1 }; });
  m.worldUIManager.toggleInventory();
});
await new Promise((r) => setTimeout(r, 800));
await page.evaluate(() => {
  const tabs = Array.from(document.querySelectorAll('.ui-tab-btn'));
  const t = tabs.find((b) => b.textContent.includes('飞船'));
  t?.click();
});
await new Promise((r) => setTimeout(r, 1200));

const metrics = await page.evaluate(() => {
  const cells = Array.from(document.querySelectorAll('.ui-slot'));
  const rects = cells.slice(0, 24).map((c) => c.getBoundingClientRect());
  const tops = [];
  for (const r of rects) {
    if (!tops.some((t) => Math.abs(t - r.top) < 2)) tops.push(r.top);
  }
  const firstRow = rects.filter((r) => Math.abs(r.top - tops[0]) < 2).length;
  const grid = cells[0]?.parentElement;
  return {
    cells: cells.length,
    perRow: firstRow,
    cell: rects[0] ? { w: Math.round(rects[0].width), h: Math.round(rects[0].height) } : null,
    gridW: grid ? Math.round(grid.getBoundingClientRect().width) : null,
    gridScrollW: grid ? grid.scrollWidth : null,
    rowsVisible: tops.length,
  };
});
console.log('ship=' + JSON.stringify(metrics));
await page.screenshot({ path: 'scripts/tmp/bag-ship.png', clip: { x: 380, y: 240, width: 420, height: 300 } });

// 回到玩家背包，确认仍是 6 列
await page.evaluate(() => {
  const tabs = Array.from(document.querySelectorAll('.ui-tab-btn'));
  tabs.find((b) => b.textContent.includes('玩家'))?.click();
});
await new Promise((r) => setTimeout(r, 800));
const player = await page.evaluate(() => {
  const cells = Array.from(document.querySelectorAll('.ui-slot'));
  const rects = cells.slice(0, 24).map((c) => c.getBoundingClientRect());
  const rowTop = rects[0]?.top;
  return {
    perRow: rects.filter((r) => Math.abs(r.top - rowTop) < 2).length,
    cell: rects[0] ? Math.round(rects[0].width) : null,
  };
});
console.log('player=' + JSON.stringify(player));
await browser.close();
