// 临时验证：格子数量 + 空格子是否还会叠加亮度（只渲染静态 DOM，禁 GPU，不启动游戏）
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

async function probe(mode) {
  const page = await browser.newPage();
  await page.goto(`${BASE}/scripts/tmp/inv-preview.html${mode ? `?mode=${mode}` : ''}`,
    { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForFunction('window.__previewReady === true', { timeout: 60000 });
  const data = await page.evaluate(() => {
    const all = document.querySelectorAll('.ui-slot');
    const empty = document.querySelectorAll('.ui-slot--empty');
    const filled = document.querySelectorAll('.ui-slot--filled');
    const e = empty[0];
    const cs = e ? getComputedStyle(e) : null;
    const panel = document.querySelector('.ui-panel-inner');
    const ps = panel ? getComputedStyle(panel) : null;
    return {
      slots: all.length,
      empty: empty.length,
      filled: filled.length,
      emptyStyle: cs ? {
        backgroundImage: cs.backgroundImage,
        backgroundColor: cs.backgroundColor,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
        boxShadow: cs.boxShadow,
        opacity: cs.opacity,
      } : null,
      panelBg: ps ? ps.backgroundImage.replace(/\s+/g, ' ').slice(0, 100) : null,
    };
  });
  await page.close();
  return data;
}

const base = await probe('base');   // 模拟基地仓库：300 格，290 个空格
const small = await probe(null);    // 模拟玩家背包：18 格，全满
console.log(JSON.stringify({ base, small }, null, 2));
await browser.close();
