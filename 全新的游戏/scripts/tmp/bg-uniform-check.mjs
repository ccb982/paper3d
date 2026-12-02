// 临时：验证三个仓库页背景为同一固定纯色（读 computed style，禁 GPU，不启动游戏）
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
    const p = document.querySelector('.ui-panel-inner');
    const cs = getComputedStyle(p);
    const slots = document.querySelectorAll('.ui-slot');
    const empty = document.querySelectorAll('.ui-slot--empty');
    const ec = empty[0] ? getComputedStyle(empty[0]) : null;
    return {
      panelBgColor: cs.backgroundColor,
      panelBgImage: cs.backgroundImage,
      slots: slots.length,
      empty: empty.length,
      emptyOpacity: ec ? ec.opacity : null,
      emptyBgImage: ec ? ec.backgroundImage : null,
    };
  });
  await page.close();
  return { mode: mode || 'player', ...data };
}

console.log(JSON.stringify([
  await probe('base'),   // 30×30 格
  await probe(null),     // 4×6 格
], null, 2));
await browser.close();
