import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-ecology-mobile-test',server:{host:'127.0.0.1',port:5499,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,720'],protocolTimeout:240000});
 const page=await browser.newPage();
 await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5499/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene&&!!window.__ppMode().ecology,{timeout:120000});
 await page.evaluate(async()=>{
  const mode=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts');
  for(let i=0;i<4;i++)if(!connectRelay(mode.session,'23,'+i,()=>true))throw new Error('fixture relay');
  mode.ecology.show();
 });
 await page.waitForSelector('.ecology[open]');
 const read=()=>page.evaluate(()=>{
  const q=s=>document.querySelector(s),rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom,r:r.right}};
  const sec=q('.ecology section');
  return {panel:rect(q('.ecology')),header:rect(q('.ecology header')),footer:rect(q('.ecology footer')),action:rect(q('.ecology footer button')),section:rect(sec),overflow:getComputedStyle(sec).overflowY,scroll:sec.scrollHeight,client:sec.clientHeight,text:sec.textContent};
 });
 let desktop=await read();assert.ok(desktop.panel.w>=600);
 assert.ok(desktop.text.includes('据点支援')&&desktop.text.includes('0 / 5 / 10 / 15 / 30')&&desktop.text.includes('攻击 12%')&&desktop.text.includes('永久增产'));
 for(const [w,h] of [[844,390],[667,375],[780,360],[390,844]]){
  await page.setViewport({width:w,height:h});await new Promise(r=>setTimeout(r,200));
  const s=await read();
  assert.ok(s.panel.w<=w*.87&&s.panel.w<=470&&s.panel.h<=h*.77,JSON.stringify(s));
  assert.ok(s.header.y>=s.panel.y&&s.action.b<=s.panel.b&&s.footer.b<=s.panel.b+1&&s.section.h>=55&&s.overflow==='auto');
  assert.ok(s.text.includes('+1 / +2 / +3')&&s.text.includes('已维修 4 座')&&s.text.includes('下一座 +3'));
  if(s.scroll>s.client)assert.ok(await page.evaluate(()=>{const e=document.querySelector('.ecology section');e.scrollTop=e.scrollHeight;return e.scrollTop>0;}));
  if(w===844){const file=path.join(os.tmpdir(),'ecology-mobile-844.png');await page.screenshot({path:file});console.log('SCREENSHOT',file);}
  console.log(w,h,Math.round(s.panel.w),Math.round(s.panel.h),'instructions',s.client,s.scroll);
 }
 await page.setViewport({width:844,height:390});
 await page.click('.ecology header button');assert.equal(await page.$('.ecology[open]'),null);
 await page.evaluate(()=>window.__ppMode().ecology.show());await page.click('.ecology footer button');
 assert.equal(await page.$('.ecology[open]'),null);
 await page.waitForSelector('#crafting-overlay[data-open]',{timeout:20000});
 console.log('PASS compact ecology modal, four mobile sizes, desktop, close and craft handoff');
}finally{await browser?.close();await server.close();}
