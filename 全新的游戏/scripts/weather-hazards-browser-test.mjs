import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
const server=await createServer({cacheDir:'node_modules/.vite-weather-qa',server:{host:'127.0.0.1',port:5477,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:process.env.BROWSER_PATH,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:960,height:560});
 await page.goto('http://127.0.0.1:5477/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:150000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.disasters&&!!window.__ppMode?.()?.ship,{timeout:180000});
 await page.evaluate(()=>window.__ppMode().finishDock());
 await page.waitForFunction(()=>window.__ppMode()?.phase==='explore',{timeout:60000});
 const r=await page.evaluate(()=>{
  const m=window.__ppMode(),e=m.disasters,d=e.director,p=m.player,update=e.update.bind(e);
  e.update=()=>{}; m.landingFire.fires.clear(); m.spellWalls.clear();
  const base={x:p.position.x,y:p.position.y,z:p.position.z},g=e.ground;
  for(let i=0;i<20;i++){
    Object.assign(p.position,{x:base.x+4*i,y:g(base.x+4*i,base.z),z:base.z});
    if(!m.raster.underRoof(p.position.x,p.position.y,p.position.z))break;
  }
  if(!e.force('blizzard'))throw Error('storm force rejected');
  const freezes=[];let last=0;
  for(let i=0;i<1300;i++){
    const hp=p.hp;update(.1,m.vis);
    const c=p.cold;
    if(c&&c.freezeCount>last){
      freezes.push({duration:c.remaining,damage:hp-p.hp,stack:c.freezeCount});last=c.freezeCount;
      if(last===2)break;
    }
  }
  const pos=p.position;
  m.spellWalls.spawn(pos.x,pos.z,0,g,null,100);
  update(2,m.vis);
  const warm={sheltered:p.cold?.sheltered,frozen:p.cold?.frozen,speed:p.cold?.speed,damage:m.spellWalls.damageAt(pos.x,g(pos.x,pos.z+1.5),pos.z+1.5)};
  update(6,m.vis);
  const stack=p.cold?.freezeCount;
  update(160,m.vis);m.spellWalls.clear();
  if(!e.force('meteor'))throw Error('meteor force rejected');
  // Select a deterministic test strike outside the ship's hull in the real map.
  const a=d.strikes[0];a.x=base.x+105;a.z=base.z+105;a.y=g(a.x,a.z);
  for(let i=1;i<d.strikes.length;i++){d.strikes[i].x=a.x+100+i*30;d.strikes[i].z=a.z+100;d.strikes[i].y=g(d.strikes[i].x,d.strikes[i].z);}
  Object.assign(p.position,base);p.hp=p.maxHp;
  update(a.at+10,m.vis);const ground=g(a.x,a.z);
  Object.assign(p.position,{x:a.x,y:ground+3,z:a.z});
  let hp=p.hp;update(1,m.vis);const early=hp-p.hp;
  const edgeX=a.x+a.radius*5,edgeGround=g(edgeX,a.z);
  Object.assign(p.position,{x:edgeX,y:edgeGround,z:a.z});hp=p.hp;update(1,m.vis);const edgeEarly=hp-p.hp;
  Object.assign(p.position,base);update(a.at+26-d.age,m.vis);
  Object.assign(p.position,{x:a.x,y:ground,z:a.z});
  hp=p.hp;update(1,m.vis);const both=hp-p.hp;
  p.position.y=ground+3;hp=p.hp;update(1,m.vis);const poison=hp-p.hp;
  p.position.y=ground+10;hp=p.hp;update(1,m.vis);const above=hp-p.hp;
  Object.assign(p.position,base);hp=p.hp;update(1,m.vis);const outside=hp-p.hp;
  update(a.at+45-d.age,m.vis);
  Object.assign(p.position,{x:edgeX,y:edgeGround,z:a.z});hp=p.hp;update(1,m.vis);const edgePeak=hp-p.hp;
  Object.assign(p.position,base);update(a.at+108-d.age,m.vis);
  Object.assign(p.position,{x:a.x,y:ground+3,z:a.z});hp=p.hp;update(1,m.vis);const late=hp-p.hp;
  Object.assign(p.position,base);update(200,m.vis);
  return {freezes,warm,stack,early,edgeEarly,edgePeak,both,poison,late,above,outside,cleared:d.finished&&!e.view};
 });
 console.log(r);
 assert.equal(r.freezes.length,2);assert.ok(r.freezes[0].damage>0&&r.freezes[1].damage>r.freezes[0].damage);
 assert.ok(r.freezes[1].duration>r.freezes[0].duration);
 assert.deepEqual(r.warm,{sheltered:true,frozen:false,speed:1,damage:60});
 assert.ok(r.stack<2);assert.ok(r.both>r.poison&&r.poison>0);assert.ok(r.early<r.poison&&r.late<r.poison);assert.equal(r.edgeEarly,0);assert.ok(r.edgePeak>0);
 assert.equal(r.above,0);assert.equal(r.outside,0);assert.ok(r.cleared);assert.deepEqual(errors,[]);
 console.log('PASS real WorldMode weather damage, Ifrit warmth and attack scaling, poison and scorch boundaries');
}finally{await browser?.close();await server.close()}
