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
 await page.waitForSelector('.ship-tech nav .st-node');
 const read=()=>page.evaluate(()=>{
  const r=document.querySelector('.ship-tech'),rect=e=>{const b=e.getBoundingClientRect();return{x:b.x,y:b.y,w:b.width,h:b.height,b:b.bottom,r:b.right}};
  return {tabs:r.querySelectorAll('.st-tree-tabs button').length,model:rect(r.querySelector('.st-stage')),detail:rect(r.querySelector('article')),graph:rect(r.querySelector('nav')),action:rect(r.querySelector('.st-install')),nodes:[...r.querySelectorAll('.st-node')].map(e=>({...rect(e),name:e.querySelector('b').textContent,label:rect(e.querySelector('b')),scroll:e.scrollHeight,client:e.clientHeight})),links:[...r.querySelectorAll('path.link')].map(e=>e.getAttribute('d'))};
 });
 function check(s,w,h,expected){
  assert.equal(s.tabs,5);assert.equal(s.nodes.length,expected);assert.equal(s.model.w,0);
  assert.ok(s.graph.w>s.detail.w&&s.graph.h>=h*.45&&s.action.b<=h+1,JSON.stringify(s));
  for(const n of s.nodes)assert.ok(n.x>=s.graph.x-15&&n.r<=s.graph.r+1&&n.y>=s.graph.y-1&&n.b<=s.graph.b+1&&n.scroll<=n.client+5&&n.label.w>=25&&n.label.h>=9&&n.label.x>n.x+n.w/2&&n.label.r<=s.detail.x+1,JSON.stringify(n));
  for(let i=0;i<s.nodes.length;i++)for(let j=i+1;j<s.nodes.length;j++){const a=s.nodes[i],b=s.nodes[j];assert.ok(a.r<=b.x+1||b.r<=a.x+1||a.b<=b.y+1||b.b<=a.y+1,'Overlapping nodes '+a.name+' / '+b.name);}
 }
 await page.click('[data-tree="制造研发"]');
 assert.ok(await page.$('.st-route-head .st-support-stat'));await page.click('.st-support-stat summary');assert.equal(await page.$$eval('.st-support-values strong',e=>e.length),9);assert.match(await page.$eval('.st-support-stat summary',e=>e.innerText),/35m.*10m/);await page.keyboard.press('Escape');
 for(const [w,h] of [[1280,720],[1920,1080],[1024,600],[844,390],[667,375]]){
  await page.setViewport({width:w,height:h});await new Promise(r=>setTimeout(r,150));
  const state=await read();check(state,w,h,21);assert.equal(state.links.length,16);
  assert.ok(state.links.every(d=>{const t=d.split(' ');return t.length===5&&t[0]==='M'&&t[3]==='V'&&[1,2,4].every(i=>Number.isFinite(Number(t[i])));}));
  console.log('All vertical trees',w,h,Math.round(state.graph.w),Math.round(state.graph.h));
  if(w===1280||w===844){const shot=path.join(os.tmpdir(),'ship-tech-vertical-'+w+'.png');await page.screenshot({path:shot});console.log('SCREENSHOT',shot);}
  await page.click('[data-tree="舰体防护"]');assert.equal((await read()).nodes.length,21);
  await page.click('[data-tree="制造研发"]');assert.equal((await read()).nodes.length,21);
 }
 await page.setViewport({width:1280,height:720});
 await page.click('[data-tree="航行补给"]');await page.click('[data-tech="tanks2"]');
 const locked=await page.$eval('.st-install',e=>({text:e.textContent,disabled:e.disabled}));
 assert.match(locked.text,/查看/);
 await page.click('.st-install');assert.equal(await page.$eval('.st-heading h2',e=>e.textContent),'远航油箱');
 await page.click('.st-preview-toggle');await page.waitForSelector('.st-stage',{visible:true});assert.ok((await read()).model.w>500);
 await page.click('.st-compare button:last-child');
 await new Promise(r=>setTimeout(r,500));
 const preview=path.join(os.tmpdir(),'ship-tech-preview-1280.png');await page.screenshot({path:preview});console.log('SCREENSHOT',preview);
 await page.keyboard.press('Escape');await page.waitForSelector('.st-route',{visible:true});assert.equal((await read()).model.w,0);
 await page.keyboard.press('Escape');assert.equal(await page.$('.ship-tech'),null);assert.deepEqual(errors,[]);
 console.log('PASS graph priority, all lanes, five viewport sizes, preview, prerequisites, navigation and close');
}finally{await browser?.close();await server.close();}

