import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-ally-hud-test',plugins:[{name:'ally-hud-fixture',configureServer(s){s.middlewares.use('/__ally-hud-test',(req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/src/ui/shared/ui-styles.css"></head><body></body></html>')})}}],server:{host:'127.0.0.1',port:5420,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu','--disable-gpu-sandbox']});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:5420/__ally-hud-test');
 await page.evaluate(async()=>{
  const {AllyHud}=await import('/src/services/ui/AllyHud.ts');
  const manager={getArchetype:id=>({name:id,type:'item',color:{h:.13,s:.5,l:.5}})};
  const hud=new AllyHud(manager);
  hud.update(Array.from({length:9},(_,i)=>({id:'ally'+i,itemId:'fixture'+i,name:i===3?'提丰·莱伊':'友军 '+(i+1),hp:i===0?25:9980,maxHp:i===0?100:10000,slot:i,kind:i<4?'following':'placed',dormant:i===0,iconIds:i===3?['fixture3','fixture4']:undefined})));
  window.hud=hud;
  if(hud.watchSlots.includes('ally0'))throw Error('Dormant object was pinned');
  hud.assign(0,'ally0');if(hud.watchSlots.includes('ally0'))throw Error('Dormant object was manually pinned');
 });
 for(const [width,height] of [[1920,1080],[1280,720],[1024,650],[960,540]]){
  await page.setViewport({width,height});await new Promise(r=>setTimeout(r,350));
  const v=await page.evaluate(()=>{
   const root=document.querySelector('.combat-ally-watch'),slots=[...root.querySelectorAll('.combat-ally-watch-cell')];
   const sizes=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,b:r.bottom,r:r.right}};
   const cards=slots.map(s=>sizes(s)),icons=[...root.querySelectorAll('.combat-ally-icon')].map(sizes);
   const rows=[...root.querySelectorAll('.combat-ally-card')];
   const bar=rows.map(r=>sizes(r.querySelector('.combat-ally-bar')));
   return {root:sizes(root),cards,icons,bar,names:rows.map(r=>parseFloat(getComputedStyle(r.querySelector('.combat-ally-name')).fontSize)),hp:rows.map(r=>parseFloat(getComputedStyle(r.querySelector('.combat-ally-hp')).fontSize)),count:root.querySelector('.combat-ally-count').textContent,clipping:rows.some(r=>{const a=r.querySelector('.combat-ally-icon').getBoundingClientRect(),b=r.getBoundingClientRect();return a.top<b.top||a.bottom>b.bottom;})};
  });
  assert.equal(v.cards.length,8);assert.match(v.count,/8\/8/);
  assert.equal(v.cards[0].x,v.cards[3].x);assert.equal(v.cards[0].y,v.cards[4].y);
  assert.ok(v.cards[3].y>v.cards[0].y && v.cards[4].x>v.cards[0].x);
  assert.ok(v.root.r<=width&&v.root.b<=height&&!v.clipping);
  assert.ok(v.bar.every(b=>b.w>=18&&b.h>=7));
  assert.ok(v.icons.every(i=>i.w>=27&&i.h>=27));
  console.log(width,height,{card:[v.cards[0].w,v.cards[0].h],icon:v.icons[0].w,name:v.names[0],hp:v.hp[0],minBar:Math.min(...v.bar.map(x=>x.w)),bottom:v.root.b});
 }
 await page.evaluate(()=>window.hud.clear(0));assert.equal(await page.$eval('.combat-ally-watch-cell',e=>e.dataset.empty),'true');
}finally{await browser?.close();await server.close();}

