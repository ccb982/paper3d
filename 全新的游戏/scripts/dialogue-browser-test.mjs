import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';

// 用项目自己的舰内场景、两个访客和真实剧情树，浏览器存储与玩家存档隔离。
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-dialogue-test',server:{host:'127.0.0.1',port:5578,strictPort:true,hmr:false,watch:null,open:false},
  plugins:[{name:'dialogue-preview',configureServer(s){
    s.middlewares.use('/dialogue-test',(_,res)=>{
      res.setHeader('Content-Type','text/html; charset=utf-8');
      res.end('<!doctype html><link rel="stylesheet" href="/src/ui/shared/ui-styles.css"><body></body>');
    });
  }}]});
let browser;
try {
 await server.listen();
 browser=await puppeteer.launch({executablePath,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling']});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1280,height:720,hasTouch:true});
 await page.goto('http://127.0.0.1:5578/dialogue-test');
 await page.evaluate(async()=>{
  const THREE=await import('/node_modules/three/build/three.module.js');
  const {BaseScene}=await import('/src/ui/base/BaseScene.ts');
  const {VISITORS}=await import('/src/config/visitors.ts');
  const {loadFtxCached}=await import('/src/services/fx/AssetCache.ts');
  const {DialogueView}=await import('/src/ui/shared/DialogueView.ts');
  const {DialogueSystem}=await import('/src/systems/dialogue/DialogueSystem.ts');
  const {shipRoom}=await (await fetch('/src/config/baseRooms.json')).json();
  const [wv,pur,ow]=await Promise.all(['维维美','普瑞印刷','鹰叫王子'].map(n=>loadFtxCached('/characters/protagonist/'+n+'.ftx3.gz')));
  document.body.style='margin:0;overflow:hidden';
  const scene=new THREE.Scene();
  scene.background=new THREE.Color(0x0b1016);
  const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  document.body.appendChild(renderer.domElement);
  const camera=new THREE.PerspectiveCamera(50,innerWidth/innerHeight,.1,500);
  const room=new BaseScene(scene,{rooms:[shipRoom],protagonistAsset:wv,renderer});
  room.setupCamera(camera);
  const view=new DialogueView(document.body);
  const {createNewSession}=await import('/src/core/Session.ts');
  window.grants=[];
  const story=new DialogueSystem({session:createNewSession(),itemManager:{grantItem:(id,n)=>{grants.push([id,n]);return {ok:true}}},view});
  room.setUiBlocking(()=>story.isActive);
  const a=VISITORS.find(v=>v.id==='puruiyinshua'), b=VISITORS.find(v=>v.id==='yjwangzi');
  const cast=[{id:a.id,x:-4,z:3,model:a.model,asset:pur},{id:b.id,x:-.4,z:-.35,model:b.model,asset:ow}];
  room.setEventBodies(cast);
  const bystander=room.eventBodies[1];
  Object.assign(bystander,{walking:true,timer:5,targetX:3,targetZ:bystander.z});
  room.charPos.set(-6.3,0,3.2);
  const render=(steps=2)=>{
    renderer.setSize(innerWidth,innerHeight);
    camera.aspect=innerWidth/innerHeight;camera.updateProjectionMatrix();
    for(let i=0;i<steps;i++)room.update(.033);
    renderer.render(scene,camera);
    return {pos:camera.position.toArray(),body:room.eventBodies.map(b=>[b.x,b.z,b.timer])};
  };
  story.start('visitor_puruiyinshua');
  room.focusDialogue(story,-4,3,0);
  Object.assign(window,{renderer,room,view,story,render,camera,cast,scene});
});
await page.waitForFunction(()=>window.room.eventBodies.every(e=>e.body.faceTex),{timeout:20000});
const render=(n=15)=>page.evaluate((n)=>window.render(n),n);

 const click=action=>page.click('[data-do='+action+']');
 const ready=()=>page.waitForFunction(()=>!document.querySelector('.dv-rest').textContent);
 const {body}=await render(20);
 assert.equal(body[0][0],-4);
 assert.ok(body[1][0]>0,'未参与交谈的访客应继续走');
 await ready();
 const light=()=>page.evaluate(()=>room.quad.meshObject.material.uniforms.uDialogueLight.value);
 assert.equal(await light(),1);
 await click('hide');
 assert.ok(await page.evaluate(()=>!document.querySelector('.dv-frame').offsetHeight));
 await page.mouse.click(640,400);
 await click('history');
 assert.equal(await page.$$eval('.dv-scroll>div',rows=>rows.length),1);
 await page.keyboard.press('Escape');
 await page.keyboard.press('e');
 await render();
 assert.ok(await light()<.8);
 await click('settings');
 await page.click('.dv-setting button:nth-child(3)');
 await page.keyboard.press('Escape');
 await click('skip');
 await click('confirm');
 assert.equal(await page.$$eval('.dv-choices button',buttons=>buttons.length),2);
 await click('auto');
 await page.setViewport({width:844,height:390,hasTouch:true});
 await render();
 assert.ok(await page.evaluate(()=>{
   const r=document.querySelector('.dv-choices').getBoundingClientRect(), t=document.querySelector('.dv-line').getBoundingClientRect();
   return r.top>45 && r.bottom<t.top && t.bottom<innerHeight && story.isActive && !story.session.story.flags.purui_print_start;
 }));
 await click('history');
 assert.equal(await page.$$eval('.dv-scroll>div',rows=>rows.length),4);
 await page.keyboard.press('Escape');
 await page.tap('[data-choice="1"]');
 await page.waitForFunction(()=>!story.isActive);
 assert.ok(await page.evaluate(()=>{
   const walker=room.eventBodies[1];
   room.setEventBodies([cast[1]]);
   render(1);
   return room.eventBodies[0]===walker && camera.position.z>10 && !document.body.classList.contains('dialogue-live');
 }));
 await page.evaluate(()=>story.start('visitor_zc'));
 await page.keyboard.press('1');
 await click('skip');
 await click('confirm');
 assert.deepEqual(await page.evaluate(()=>grants),[['iron_grain',2]]);
 assert.ok(await page.evaluate(()=>{
   if(!story.session.story.flags.met_zc||story.isActive)return false;
   view.dispose();room.dispose();renderer.dispose();
   return !document.querySelector('.dialogue-view');
 }));
 assert.deepEqual(errors,[]);
 console.log('PASS live dialogue, movement, lights, UI, skip, branch, mobile, grants and camera restoration');
} finally { await browser?.close();await server.close(); }
