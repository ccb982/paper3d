import assert from 'node:assert/strict';
import{createServer}from'vite';
import puppeteer from'puppeteer-core';
import{existsSync}from'node:fs';
import os from'node:os';
import path from'node:path';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-scenery-test',server:{host:'127.0.0.1',port:5439,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox'],protocolTimeout:240000});
 for(const mobile of [false,true]){
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport(mobile?{width:844,height:390,isMobile:true,hasTouch:true}:{width:1280,height:900});
 await page.goto('http://127.0.0.1:5439/terrain-light-check.html?scenery=1&touch='+Number(mobile),{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!document.body.dataset.scenery,{timeout:120000});
 await page.select('#place','ruins');
 await page.waitForFunction(()=>!document.querySelector('#place').disabled&&JSON.parse(document.body.dataset.scenery).some(k=>k!=='scenery_slab'),{timeout:120000});
 const result=await page.evaluate(()=>({props:JSON.parse(document.body.dataset.scenery),error:document.querySelector('#error').textContent,status:document.querySelector('#status').textContent}));
 assert.equal(result.error,'');assert.deepEqual(errors,[]);assert.ok(result.props.length>0);
 const canvas=await page.$('canvas');const shot=path.join(os.tmpdir(),'scenery-ruins-'+(mobile?'mobile':'desktop')+'.png');
 await canvas.screenshot({path:shot});
 console.log('PASS',mobile?'mobile':'desktop',result,'screenshot',shot);
 await page.close();
 }
}finally{await browser?.close();await server.close();}
