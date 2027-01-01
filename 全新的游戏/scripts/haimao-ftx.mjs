// 从实验场原始纸片重新导出。浏览器按原尺寸解码 WebP，公用图集工具负责 FTX3 打包及游戏端往返验证。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const game=fileURLToPath(new URL('../',import.meta.url));
const dir=resolve(game,'../stickman-lab-v3/public/parts');
const pack=resolve(game,'../另起的绘画网页/scripts/atlas-pack.mjs');
const asset=resolve(game,'public/boss/haimao/haimao.ftx3.gz');
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&existsSync(p));
if (!executablePath) throw Error('请设置 BROWSER_PATH');
const temp=mkdtempSync(join(tmpdir(),'haimao-ftx-'));
let browser;
try {
  browser=await puppeteer.launch({executablePath,headless:true});
  const page=await browser.newPage();
  for (const file of readdirSync(dir).filter(f=>f.endsWith('.webp')).sort()) {
    const png=await page.evaluate(async data=>{
      const img=new Image();
      img.src='data:image/webp;base64,'+data;
      await img.decode();
      const c=document.createElement('canvas');
      c.width=img.naturalWidth;
      c.height=img.naturalHeight;
      c.getContext('2d').drawImage(img,0,0);
      return c.toDataURL('image/png').split(',')[1];
    },readFileSync(join(dir,file)).toString('base64'));
    writeFileSync(join(temp,basename(file,'.webp')+'.png'),Buffer.from(png,'base64'));
  }
  execFileSync(process.execPath,[pack,'--in',temp,'--out',asset,'--height','0','--no-crop'],{stdio:'inherit',windowsHide:true});
} finally {
  await browser?.close();
  rmSync(temp,{recursive:true,force:true});
}
