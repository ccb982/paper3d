// 临时：用真实 CSS 渲染静态 mock 页，采样“整页背景亮度”（禁 GPU，不启动游戏）
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH
  || 'C:\\Users\\22641\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE || 'http://localhost:5173';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: { width: 1200, height: 900, deviceScaleFactor: 1 },
  args: ['--window-size=1200,940', '--disable-gpu'],
});

async function sample(mode) {
  const page = await browser.newPage();
  await page.goto(`${BASE}/scripts/tmp/inv-preview.html${mode ? `?mode=${mode}` : ''}`,
    { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForFunction('window.__previewReady === true', { timeout: 60000 });

  const rect = await page.evaluate(() => {
    const p = document.querySelector('.ui-panel-inner');
    const r = p.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });

  const shot = await page.screenshot({ fullPage: true, encoding: 'base64' });
  const data = await page.evaluate(async ({ b64, rect }) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);

    const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const rows = [];
    // 沿面板高度取 5 个横向带，每带采样整行宽的平均值（避开格子中心噪点）
    for (let k = 0; k < 5; k++) {
      const cy = Math.round(rect.y + rect.h * (0.1 + k * 0.2));
      const x0 = Math.round(rect.x + rect.w * 0.25);
      const w = Math.round(rect.w * 0.5);
      const band = ctx.getImageData(x0, cy, w, 8).data;
      let sum = 0;
      const n = band.length / 4;
      for (let i = 0; i < band.length; i += 4) sum += lum(band, i);
      rows.push(Math.round(sum / n));
    }
    return { pageH: img.height, panelH: Math.round(rect.h), bands: rows };
  }, { b64: shot, rect });
  await page.close();
  return { mode: mode || 'player(18格)', ...data };
}

console.log(JSON.stringify([
  await sample('base'),    // 300 格，290 空格
  await sample(null),      // 18 格，全满
], null, 2));
await browser.close();
