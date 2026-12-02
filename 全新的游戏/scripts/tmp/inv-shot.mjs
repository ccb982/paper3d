// 临时：背包 UI（方舟风）预览截图 —— 只渲染静态 DOM，不启动游戏
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH
  || 'C:\\Users\\22641\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://localhost:5199';
const OUT = process.env.OUT || 'scripts/tmp/inv-preview.png';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: { width: 1200, height: 900, deviceScaleFactor: 1 },
  args: ['--window-size=1200,940', '--disable-gpu'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => { if (m.type() === 'error') console.log('[console]', m.text()); });

await page.goto(`${BASE}/scripts/tmp/inv-preview.html`, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction('window.__previewReady === true', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 600));

await page.screenshot({ path: OUT, fullPage: true });
console.log('saved', OUT);
await browser.close();
