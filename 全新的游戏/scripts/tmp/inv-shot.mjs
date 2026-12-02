// 临时：背包 UI（方舟风）预览截图 —— 只渲染静态 DOM，不启动游戏
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH
  || 'C:\\Users\\22641\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
const BASE = process.env.BASE || 'http://localhost:5199';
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

const PAGE = process.env.PAGE || '/scripts/tmp/inv-preview.html';
await page.goto(`${BASE}${PAGE}`, { waitUntil: 'networkidle0', timeout: 60000 });
await page.waitForFunction('window.__previewReady === true', { timeout: 60000 });
await new Promise((r) => setTimeout(r, 600));

// ★ 点第一个页签「基地仓库」，验证白色高亮会跟着走（修的就是这个 bug）
const tabs = await page.$$('.ui-tab-btn');
if (tabs[0]) await tabs[0].click();
await new Promise((r) => setTimeout(r, 300));
// ★ 再把鼠标悬停到未选中的「飞船仓库」上：hover 应该只是"微微抬起"，
//   不能亮到看着像选中态（选中 = 白底黑字）
if (tabs[1]) await tabs[1].hover();
await new Promise((r) => setTimeout(r, 300));

await page.screenshot({ path: OUT, fullPage: true });
console.log('saved', OUT);
await browser.close();
