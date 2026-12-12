// mem-drive.mjs —— 有头浏览器 + 真实流程驱动（不跳落地），逐步截图 + 读内存 HUD
//
//   node scripts/perf/mem-drive.mjs "wait:9000" "shot:menu" "click:640,520" "wait:4000" "shot:s1" ...
//
// 步骤语法：
//   wait:<ms>              等待
//   shot:<名字>            截图（存 .workbuddy/tmp/mem/shot-<名字>.png）
//   click:<x>,<y>          在视口坐标点击
//   key:<Key>              按键
//   mem                    打印当前 HUD 内存行
//   sample:<标签>          记一条内存采样（写 trend.json）
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PP_CHROME ?? 'C:/Users/22641/AppData/Local/Google/Chrome/Application/chrome.exe';
const HOST = process.env.PP_HOST ?? '[::1]';
const PORT = process.env.PORT ?? '5174';
const URL = process.env.PP_URL ?? `http://${HOST}:${PORT}/`;     // ★ 原始地址（无参数 = 真实版本）
const OUT = path.resolve('.workbuddy/tmp/mem');
fs.mkdirSync(OUT, { recursive: true });

const steps = process.argv.slice(2);
const MB = (n) => (n / 1048576).toFixed(1);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: false,                                   // ★ 有头
  args: ['--no-sandbox', '--disable-gpu-sandbox', '--window-size=1920,1080', '--enable-precise-memory-info',
         '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  defaultViewport: { width: 1920, height: 1080 },
  protocolTimeout: 600000,
});
const page = (await browser.pages())[0] ?? await browser.newPage();
await page.setViewport({ width: 1920, height: 1080 });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 200)));
page.on('console', (m) => { const t = m.text(); if (/error|Error/.test(t)) console.log('[page]', t.slice(0, 160)); });

console.log('→ 打开', URL);
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });

const readMem = () => page.evaluate(() => {
  const txt = (document.body.innerText || '').replace(/\s*\n+\s*/g, ' | ');
  const g = (re) => (txt.match(re) || [''])[0];
  return {
    vram: g(/显存[^|]*/), mem: g(/内存[^|]*/), perf: g(/[\d.]+ FPS[^|]*/),
    peak: g(/峰值[^|]*/),
    pm: performance.memory ? { used: performance.memory.usedJSHeapSize, total: performance.memory.totalJSHeapSize } : null,
  };
});

const samples = [];
for (const s of steps) {
  const [cmd, arg] = [s.slice(0, s.indexOf(':') >= 0 ? s.indexOf(':') : s.length), s.slice(s.indexOf(':') + 1)];
  if (cmd === 'wait') await new Promise((r) => setTimeout(r, Number(arg)));
  else if (cmd === 'shot') {
    const f = path.join(OUT, `shot-${arg}.png`);
    await page.screenshot({ path: f });
    console.log(`  截图 → ${f}`);
  } else if (cmd === 'click') {
    const [x, y] = arg.split(',').map(Number);
    await page.mouse.click(x, y);
    console.log(`  点击 ${x},${y}`);
  } else if (cmd === 'key') {
    await page.keyboard.press(arg);
    console.log(`  按键 ${arg}`);
  } else if (cmd === 'domlist') {
    const list = await page.evaluate(() => {
      const out = [];
      document.querySelectorAll('button, [role="button"], .btn, a').forEach((e) => {
        const t = (e.textContent || '').trim().slice(0, 24);
        const r = e.getBoundingClientRect();
        if (t && r.width > 0) out.push({ t, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
      });
      return out;
    });
    console.log('  可点元素:', JSON.stringify(list));
  } else if (cmd === 'domclick') {
    const hit = await page.evaluate((txt) => {
      const els = [...document.querySelectorAll('button, [role="button"], a, div')];
      const e = els.find((x) => (x.textContent || '').trim() === txt)
             || els.find((x) => (x.textContent || '').includes(txt) && x.children.length === 0);
      if (!e) return null;
      const r = e.getBoundingClientRect();
      e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, arg);
    console.log(hit ? `  DOM 点击「${arg}」@ ${hit.x},${hit.y}` : `  ✘ 没找到「${arg}」`);
  } else if (cmd === 'mem') {
    const m = await readMem();
    console.log(`  ${m.perf}\n  ${m.vram}\n  ${m.mem}\n  ${m.peak}`);
  } else if (cmd === 'sample') {
    const m = await readMem();
    samples.push({ tag: arg, ...m });
    console.log(`  [${arg}] ${m.vram} ｜ ${m.mem}`);
  }
}
fs.writeFileSync(path.join(OUT, 'drive-samples.json'), JSON.stringify(samples, null, 2));
console.log('完成');
await browser.close();
