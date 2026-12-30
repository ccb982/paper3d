import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
import {existsSync} from 'node:fs';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-printing-test',server:{open:false,host:'127.0.0.1',port:5577,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling']});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>{console.log(e.message);errors.push(e.message);});
 const addr='http://127.0.0.1:5577/';
 await page.setViewport({width:1280,height:740,hasTouch:true});

 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const read=sel=>page.$eval(sel,n=>n.textContent);
 const state=()=>read('.printing-motion');
 const status=()=>read('.printing-status');
 const waitForText=(sel,text)=>page.waitForFunction((sel,text)=>document.querySelector(sel)?.textContent.includes(text),{timeout:7000},sel,text);
 const enter=async funded=>{
  await page.goto(addr+'printing-check.html?funded='+(funded?1:0));
  await page.waitForFunction(()=>window.printCheck);
  await page.evaluate(()=>{const d=printCheck.dialogue;d.skip();d.choose(0);});
  await page.click('[data-item="gummy_honey_candy"]');
  await page.waitForSelector('.printing-wheel',{visible:true});
 };
 const arcPoint=async a=>page.$eval('.printing-wheel',(node,a)=>{
  const {left,top,width,height}=node.getBoundingClientRect();
  return [left+width*(.5+.35*Math.cos(a)),top+height*(.5+.35*Math.sin(a))];
 },a);
 const arc=async(from,to,touch=false,steps=10)=>{
  const start=await arcPoint(from);
  if(touch)await page.touchscreen.touchStart(...start);
  else {await page.mouse.move(...start);await page.mouse.down();}
  for(let i=1;i<=steps;i++){
    const at=await arcPoint(from+(to-from)*i/steps);
    if(touch)await page.touchscreen.touchMove(...at);
    else await page.mouse.move(...at);
  }
 };
 const release=touch=>touch?page.touchscreen.touchEnd():page.mouse.up();
 await enter(true);
 assert.equal(await state(),'拖动盘缘');
 await page.mouse.click(...await arcPoint(0));
 await wait(500);
 assert.match(await status(),/第一步/);
 await arc(0,2.8);
 await release(false);
 await wait(60);
 assert.equal(await state(),'惯性滑行');
 assert.match(await status(),/第一步/);
 await arc(2.8,-.25);
 await wait(600);
 assert.equal(await state(),'手动控盘');
 const quantity=await read('.printing-value');
 await release(false);
 await wait(100);
 await arc(-.25,-1.32);
 // 惯性滑行后的绝对角度受鼠标采样间隔影响。找到下一条分格线，再向前半格，避开销钉回弹区。
 await wait(50);
 const value=await read('.printing-value');
 let a=-1.32;
 for(let i=0;i<10 && await read('.printing-value')===value;i++) {
  a-=.12;
  await page.mouse.move(...await arcPoint(a));
  await wait(35);
 }
 await page.mouse.move(...await arcPoint(a-.46));
 await wait(500);
 assert.match(await status(),/第一步/);
 const final=await read('.printing-value');
 assert.notEqual(quantity,final);
 await release(false);
 await waitForText('.printing-status','第二步');
 assert.equal(await read('.printing-quantity'),'× '+final);
 await page.setViewport({width:844,height:390,hasTouch:true});
 await arc(3,-.42,true,14);
 await wait(400);
 const material=await read('.printing-value');
 await release(true);
 await waitForText('.printing-status','第三步');
 assert.equal(await read('.printing-price-row b'),material.split(' / ')[0]);
 for(const id of material.split(' / ')){
  await waitForText('.printing-status',id);
  await arc(2.88,3.98,true);
  await wait(300);
  await release(true);
 }
 await waitForText('.printing-status','报价已锁定');
 await page.tap('.printing-pay');
 await waitForText('.printing-status','印刷完毕');
 assert.deepEqual(await page.evaluate(()=>printCheck.grants.map(g=>g.count)),[Number(final)]);
 await enter(false);
 for(let i=0;i<4;i++){
  const now=await status();
  if(now.includes('材料不够'))break;
  await arc(.5,1.55,true,5);await wait(300);await release(true);
  await page.waitForFunction(s=>document.querySelector('.printing-status').textContent!==s,{timeout:5000},now);
 }
 assert.match(await status(),/材料不够/);
 const quote=await read('.printing-info');
 await arc(.4,3.1,true);
 await release(true);
 await wait(100);
 assert.equal(await read('.printing-info'),quote);
 assert.equal(await read('.printing-value'),'材料不足');
 await page.keyboard.down('ArrowRight');
 await waitForText('.printing-status','转轴断');
 await page.keyboard.up('ArrowRight');
 await page.waitForFunction(()=>!printCheck.isMiniGameRunning(),{timeout:5000});
 assert.deepEqual(await page.evaluate(()=>printCheck.grants.map(g=>[g.id,g.success])),[['gummy_honey_candy',true]]);
 assert.deepEqual(errors,[]);
 console.log('PASS tap, flick, capture, reverse, regrab at rest, touch, quote, payment, wear and one-time gift');
}finally{await browser?.close();await server.close();}
