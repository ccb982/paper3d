import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-ship-tech-ui-test',server:{host:'127.0.0.1',port:5423,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,720'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5423/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene&&!!window.__ppMode().techOverlay,{timeout:120000});
 await page.evaluate(()=>window.__ppMode().techOverlay.show());
 await page.waitForSelector('.ship-tech .st-stage');
 await page.click('[data-tree="舰船增伤"]');
 await page.waitForFunction(()=>document.querySelector('.st-tree-title')?.textContent.includes('舰船增伤'));
 const stats=await page.evaluate(()=>{
  const r=document.querySelector('.ship-tech'),rect=e=>{const b=e.getBoundingClientRect();return{x:b.x,y:b.y,w:b.width,h:b.height,b:b.bottom,r:b.right}};
  return {tabs:r.querySelectorAll('.st-tree-tabs button').length,nodes:r.querySelectorAll('.st-node').length,sidebar:rect(r.querySelector('.st-sidebar')),model:rect(r.querySelector('.st-stage')),details:rect(r.querySelector('article')),route:rect(r.querySelector('nav')),action:rect(r.querySelector('.st-install')),title:r.querySelector('.st-heading h2').textContent,theme:getComputedStyle(r.querySelector('article')).backgroundColor};
 });
 assert.equal(stats.tabs,5);assert.equal(stats.nodes,4);assert.ok(stats.model.w>360&&stats.model.h>180);
 assert.ok(stats.sidebar.r<=stats.model.x&&stats.model.r<=stats.details.x&&stats.action.b<=720);
 console.log('1280x720 layout',stats);
 await new Promise(r=>setTimeout(r,1000));
 const shot=path.join(os.tmpdir(),'ship-tech-industrial-1280.png');await page.screenshot({path:shot});console.log('SCREENSHOT',shot);
 for(const [width,height] of [[1920,1080],[1024,600]]){
  await page.setViewport({width,height});await new Promise(r=>setTimeout(r,650));
  const dimensions=await page.evaluate(()=>{const q=s=>document.querySelector(s).getBoundingClientRect(),r=q('.ship-tech'),a=q('.st-install'),m=q('.st-stage'),n=q('.ship-tech nav');return {root:[r.width,r.height],buttonBottom:a.bottom,model:[m.width,m.height],nodeArea:n.height,nodes:[...document.querySelectorAll('.st-node')].map(e=>[e.getBoundingClientRect().width,e.getBoundingClientRect().height])}});
  assert.ok(dimensions.buttonBottom<=height+1&&dimensions.model[0]>280&&dimensions.model[1]>150&&dimensions.nodes.every(n=>n[0]>65&&n[1]>55));
  console.log(width,height,dimensions);
 }
 await page.setViewport({width:1280,height:720});
 await page.click('[data-tree="航行补给"]');await page.click('[data-tech="tanks2"]');
 assert.equal(await page.$$eval('.st-node',n=>n.length),8);
 for(const [width,height] of [[1280,720],[1920,1080],[1024,600]]){
   await page.setViewport({width,height});
   const layout=await page.$$eval('.st-node',ns=>ns.map(e=>{const b=e.getBoundingClientRect();return {h:b.height,w:b.width,scroll:e.scrollHeight,client:e.clientHeight,name:e.querySelector('b').textContent}}));
   assert.ok(layout.every(n=>n.h>=55&&n.w>=65&&n.scroll<=n.client+2),JSON.stringify(layout));
 }
 await page.setViewport({width:1280,height:720});
 const locked=await page.$eval('.st-install',e=>({text:e.textContent,disabled:e.disabled}));
 assert.match(locked.text,/查看/);
 await page.click('.st-install');
 assert.equal(await page.$eval('.st-heading h2',e=>e.textContent),'远航油箱');
 await page.keyboard.press('Escape');assert.equal(await page.$('.ship-tech'),null);assert.deepEqual(errors,[]);
 console.log('Navigation and close verified');
}finally{await browser?.close();await server.close();}

