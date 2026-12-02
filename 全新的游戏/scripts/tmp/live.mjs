// 临时：连上用户正在看的那个 Edge 标签页（CDP 9223），重载 + 截图
import puppeteer from 'puppeteer-core';

const CDP = process.env.CDP || 'http://127.0.0.1:9223';
const browser = await puppeteer.connect({ browserURL: CDP, defaultViewport: null });
const pages = await browser.pages();
console.log('tabs:', pages.map((p) => p.url()).join(' | '));

const page = pages.find((p) => p.url().includes('5173'));
if (!page) { console.log('找不到 5173 的标签页'); await browser.disconnect(); process.exit(1); }

console.log('target:', page.url());
await page.setViewport({ width: 1600, height: 900, deviceScaleFactor: 1 });
await page.reload({ waitUntil: 'domcontentloaded' });
console.log('reloaded');
await new Promise((r) => setTimeout(r, 9000));
await page.screenshot({ path: 'scripts/tmp/live-1.png' });
console.log('shot1 saved');

// 看看游戏里有哪些可点的 UI 元素（找背包/仓库按钮）
const info = await page.evaluate(() => {
  const out = [];
  document.querySelectorAll('button, .ui-btn, [class*="btn"]').forEach((el) => {
    const t = (el.textContent || '').trim().slice(0, 20);
    const r = el.getBoundingClientRect();
    if (t && r.width > 0) out.push(`${el.className || el.tagName} :: ${t} @${Math.round(r.x)},${Math.round(r.y)}`);
  });
  return out.slice(0, 40);
});
console.log('buttons:\n' + info.join('\n'));
await browser.disconnect();
