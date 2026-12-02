// 临时：启动真实游戏 → 进基地 → 点「编队」打开背包页 → 截图（地面真相）
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH
  || 'C:\\Users\\22641\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://localhost:5173';   // ★ ::1 → 全新的游戏
const OUT = process.env.OUT || 'scripts/tmp/live-base.png';
const CLICK_X = Number(process.env.CLICK_X ?? -1);
const CLICK_Y = Number(process.env.CLICK_Y ?? -1);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: { width: 1600, height: 900, deviceScaleFactor: 1 },
  args: ['--window-size=1600,1000', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 });
console.log('booting...');
await new Promise((r) => setTimeout(r, 9000));
await page.evaluate(() => { globalThis.__game?.enterBase?.(); });
console.log('enterBase');
await new Promise((r) => setTimeout(r, 7000));
await page.screenshot({ path: OUT });
console.log('saved', OUT);

if (CLICK_X > 0) {
  await page.mouse.click(CLICK_X, CLICK_Y);
  console.log('clicked', CLICK_X, CLICK_Y);
  await new Promise((r) => setTimeout(r, 2500));
  await page.screenshot({ path: OUT.replace('.png', '-2.png') });
  console.log('saved', OUT.replace('.png', '-2.png'));
  // 抓页签状态
  const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.ui-tab-btn')).map((b) => ({
    txt: (b.textContent || '').trim(),
    cls: b.className,
    bg: getComputedStyle(b).backgroundColor,
  })));
  console.log('tabs:', JSON.stringify(tabs));

  // ★ 切到「基地仓库」再截一张：对比两个仓库的页面亮度
  const tabEls = await page.$$('.ui-tab-btn');
  if (tabEls[0]) {
    await tabEls[0].click();
    await new Promise((r) => setTimeout(r, 1500));
    await page.screenshot({ path: OUT.replace('.png', '-base.png') });
    console.log('saved', OUT.replace('.png', '-base.png'));
    const tabs2 = await page.evaluate(() => Array.from(document.querySelectorAll('.ui-tab-btn')).map((b) => ({
      txt: (b.textContent || '').trim(),
      cls: b.className,
      bg: getComputedStyle(b).backgroundColor,
    })));
    console.log('tabs after click:', JSON.stringify(tabs2));
    // 统计两个仓库页面上"非空白格"的像素占比（粗略衡量密度/亮度）
    const density = await page.evaluate(() => {
      const cells = document.querySelectorAll('.ui-slot');
      const filled = document.querySelectorAll('.ui-slot--filled');
      return { total: cells.length, filled: filled.length };
    });
    console.log('base grid cells:', JSON.stringify(density));
  }
}
await browser.close();
