// mem-probe2.mjs —— 内存取证 v2：主线程 + **每个 Worker 单独取堆** + 长时间趋势
//
//   node scripts/perf/mem-probe2.mjs [秒数]
//
// 为什么需要 v2：主线程快照里 native 节点占 290MB，但 6 个 Worker 的堆在**别的 isolate**，
//   主线程快照看不到 —— 而 HUD 自己也写着「W堆 不可查(6台)」。
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PP_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const HOST = process.env.PP_HOST ?? '[::1]';
const PORT = process.env.PORT ?? '5174';
const SECONDS = Number(process.argv[2] ?? 120);
const OUT = path.resolve('.workbuddy/tmp/mem');
fs.mkdirSync(OUT, { recursive: true });

const MB = (n) => (n / 1048576).toFixed(1);
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--window-size=1280,800', '--enable-precise-memory-info',
         '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  defaultViewport: { width: 1280, height: 800 },
});

const page = await browser.newPage();
try {
  await page.goto(`http://${HOST}:${PORT}/?perf=1`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  let hooked = false;
  for (let i = 0; i < 120 && !hooked; i++) {
    hooked = await page.evaluate(() => typeof window.__ppEnterWorld === 'function');
    if (!hooked) await new Promise((r) => setTimeout(r, 1000));
  }
  console.log('→ 进世界');
  await page.evaluate(() => window.__ppEnterWorld());
  const main = await page.createCDPSession();
  await main.send('Performance.enable');

  /** 每个 worker target 单独取堆（Runtime.getHeapUsage 在各自 isolate 里） */
  async function workerHeaps() {
    const out = [];
    for (const t of browser.targets()) {
      if (t.page && t.page() !== page) continue;
      if (t.type() !== 'other' && t.type() !== 'worker' && t.type() !== 'shared_worker') continue;
      try {
        const cdp = await t.createCDPSession();
        const u = await cdp.send('Runtime.getHeapUsage');
        out.push({ name: t.url().split('/').pop().split('?')[0], used: u.usedSize, total: u.totalSize });
        await cdp.detach();
      } catch { /* target 没了 */ }
    }
    return out;
  }
  const hud = () => page.evaluate(() => {
    const txt = (document.body.innerText || '').replace(/\s*\n+\s*/g, ' | ');
    const pick = (re) => (txt.match(re) || [''])[0];
    return {
      vram: pick(/显存[^|]*/), mem: pick(/内存[^|]*/), tex: pick(/纹理 \d+[^|]*/),
      perf: pick(/\d+\.\d+ FPS[^|]*/),
    };
  });

  const rows = [];
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await new Promise((r) => setTimeout(r, 5000));
    const t = ((Date.now() - t0) / 1000).toFixed(0);
    const hu = await main.send('Runtime.getHeapUsage');
    const ws = await workerHeaps();
    const h = await hud();
    const wSum = ws.reduce((a, w) => a + w.used, 0);
    rows.push({ t: +t, main: hu.usedSize, wSum, ws, hud: h });
    console.log(`t=${String(t).padStart(3)}s  主线程 ${MB(hu.usedSize).padStart(7)}MB  worker合计 ${MB(wSum).padStart(7)}MB  `
      + `| ${h.vram} | ${h.mem}`);
    for (const w of ws) console.log(`        worker ${w.name.padEnd(24)} ${MB(w.used).padStart(7)}MB / 总 ${MB(w.total)}MB`);
  }
  fs.writeFileSync(path.join(OUT, 'trend.json'), JSON.stringify(rows, null, 2));
  console.log('\n→ 强制 GC（主线程 + 各 worker）后复测');
  for (const t of browser.targets()) {
    if (t.page && t.page() !== page) continue;
    if (t.type() !== 'other' && t.type() !== 'worker') continue;
    try { const c = await t.createCDPSession(); await c.send('HeapProfiler.enable'); await c.send('HeapProfiler.collectGarbage'); await c.detach(); } catch {}
  }
  try { await main.send('HeapProfiler.enable'); await main.send('HeapProfiler.collectGarbage'); } catch {}
  await new Promise((r) => setTimeout(r, 2000));
  const hu2 = await main.send('Runtime.getHeapUsage');
  const ws2 = await workerHeaps();
  console.log(`  GC 后：主线程 ${MB(hu2.usedSize)}MB  worker合计 ${MB(ws2.reduce((a, w) => a + w.used, 0))}MB`);
  for (const w of ws2) console.log(`        worker ${w.name.padEnd(24)} ${MB(w.used).padStart(7)}MB`);
} finally {
  await browser.close();
}
