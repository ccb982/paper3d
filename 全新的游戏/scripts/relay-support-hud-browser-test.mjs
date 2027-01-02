
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,mkdirSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-hud-qa',server:{host:'127.0.0.1',port:5493,strictPort:true,hmr:false,open:false,watch:null}});
let browser;
try{
 await server.listen();mkdirSync('.dbg',{recursive:true});
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text().slice(0,1000));});
 await page.setViewport({width:1280,height:720});
 await page.goto('http://127.0.0.1:5493/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship,{timeout:180000});
 assert.equal(await page.$eval('.combat-day-clock',e=>getComputedStyle(e).display),'none','flight HUD hidden');
 await page.evaluate(()=>{
   const m=window.__ppMode();m.finishDock();
   [...document.querySelectorAll('button')].find(b=>b.textContent==='关闭 ×')?.click();
 });
 const waitStatus=async(n,atk,hp)=>page.waitForFunction((n,atk,hp)=>{
   const root=document.querySelector('.combat-relay-support');
   return root&&!root.hidden&&getComputedStyle(root).display!=='none'&&root.parentElement===document.body&&
    root.querySelector('.combat-relay-count').textContent==='已修 '+n&&root.querySelector('.combat-relay-attack').textContent===atk&&
    root.querySelector('.combat-relay-health').textContent===hp;
 },{timeout:90000},n,atk,hp);
 await waitStatus(0,'10%','10%');
 await page.evaluate(async()=>{const m=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts');if(!connectRelay(m.session,'998,0',()=>true))throw Error('relay fixture failed');});
 await waitStatus(1,'10.5%','10.5%');
 await page.evaluate(async()=>{
   const m=window.__ppMode(),{connectRelay}=await import('/src/core/Production.ts');
   for(let n=1;n<30;n++)if(!connectRelay(m.session,'998,'+n,()=>true))throw Error('relay fixture failed');
   m.session.ship.techTree.push('research_l1','research_l2','research_l3','research_l4','research_l5');
 });
 await waitStatus(30,'55%','25%');
 const snapshot=()=>page.evaluate(()=>{
   const rect=e=>{const r=document.querySelector(e).getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,bottom:r.bottom,right:r.right};};
   return {panel:rect('.combat-relay-support'),clock:rect('.combat-day-clock'),allies:rect('.combat-ally-watch'),map:rect('.combat-minimap-base'),
    panelText:document.querySelector('.combat-relay-support').innerText,range:document.querySelector('.combat-relay-support').getAttribute('aria-label')};
 });
 const desktop=await snapshot();console.log('Desktop',desktop);
 assert.ok(desktop.panel.w<=desktop.clock.w&&desktop.panel.y>=desktop.clock.bottom+5&&desktop.panel.bottom<desktop.allies.y);
 if(!process.env.RELAY_FAST_TEST)await page.screenshot({path:'.dbg/relay-support-hud-desktop.png'});
 const btn='.combat-relay-help-button',help='.combat-relay-help';
 await page.keyboard.press('KeyH');
 await page.waitForFunction(()=>window.__ppMode().worldUIManager.isRelayHelpOpen);
 await page.waitForFunction(()=>!document.pointerLockElement);
 const guide=await page.$eval(help,e=>e.innerText);
 for(const item of ['为什么要修节点','永久增产','据点支援','科技解锁','+1 / +2 / +3','0 / 5 / 10 / 15 / 30','攻击 55%','生命 25%','40 秒','24 秒','20m','节点 10m'])assert.ok(guide.includes(item),item);
 assert.equal(await page.$eval(btn,e=>e.getAttribute('aria-expanded')),'true');
 if(!process.env.RELAY_FAST_TEST)await page.screenshot({path:'.dbg/relay-support-guide-desktop.png'});
 await page.keyboard.press('KeyH');await page.waitForFunction(()=>document.querySelector('.combat-relay-help').hidden);
 // Explicit mouse enter/leave verifies transient hover independent of pointer-lock availability.
 await page.$eval('.combat-relay-help-dock',e=>e.dispatchEvent(new PointerEvent('pointerenter',{pointerType:'mouse'})));
 await page.waitForFunction(()=>!document.querySelector('.combat-relay-help').hidden);
 await page.$eval('.combat-relay-help-dock',e=>e.dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'})));
 await page.waitForFunction(()=>document.querySelector('.combat-relay-help').hidden);

 // Same retained HUD with the real mobile CSS breakpoints and safe-area variables.
 await page.evaluate(()=>document.documentElement.classList.add('touch-mode'));
 await page.setViewport({width:844,height:390});
 await new Promise(r=>setTimeout(r,500));
 const mobile=await snapshot();console.log('Mobile layout',mobile);
 assert.ok(mobile.panel.right<844&&mobile.panel.y>=mobile.clock.bottom+5&&mobile.panel.bottom<mobile.allies.y,'standalone node metrics must not overlap clock or ally count');
 const overflow=await page.$eval('.combat-relay-values',e=>e.scrollWidth>e.clientWidth+1);
 assert.equal(overflow,false);
 if(!process.env.RELAY_FAST_TEST)await page.screenshot({path:'.dbg/relay-support-hud-mobile.png'});
 // Touch hardware interaction is covered by relay-guide-interaction-test.mjs; avoid changing emulation mid-world (reloads Chrome).
 await page.$eval(btn,e=>e.click());
 await page.waitForFunction(()=>!document.querySelector('.combat-relay-help').hidden);
 const helpRect=await page.$eval(help,e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,h:r.height,scroll:e.scrollHeight,client:e.clientHeight};});
 assert.ok(helpRect.x>=0&&helpRect.right<=844&&helpRect.y>=0&&helpRect.bottom<=390,JSON.stringify(helpRect));
 if(!process.env.RELAY_FAST_TEST)await page.screenshot({path:'.dbg/relay-support-guide-mobile.png'});
 await page.$eval('.combat-relay-help-title button',e=>e.click());
 await page.waitForFunction(()=>document.querySelector('.combat-relay-help').hidden);
 await page.evaluate(()=>window.__ppMode().worldUIManager.setCombatHudVisible(false));
 assert.equal(await page.$eval('.combat-day-clock',e=>getComputedStyle(e).display),'none');
 assert.equal(await page.$eval('.combat-relay-support',e=>getComputedStyle(e).display),'none');
 assert.deepEqual(errors,[]);
 console.log('PASS real game world relay HUD refresh, mobile CSS layout and visibility');
}finally{await browser?.close();await server.close();}
