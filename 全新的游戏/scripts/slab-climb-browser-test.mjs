import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-slab-climb-test',server:{host:'127.0.0.1',port:5565,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-timer-throttling'],protocolTimeout:180000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:844,height:480});
 await page.goto('http://127.0.0.1:5565/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.ship&&!!window.__ppMode?.()?.charClamp,{timeout:120000});
 const result=await page.evaluate(async()=>{
  const m=window.__ppMode(),r=m.raster,p=m.player;
  const {CoverEntity}=await import('/src/entity/CoverEntity.ts');
  const {createInputActions}=await import('/src/platform/input/InputActions.ts');
  const {queryStaticObstaclesInto,slabMantleAt}=await import('/src/services/physics/StaticObstacleRegistry.ts');
  m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();p.controlLocked=false;
  let site;
  const obs=[];
  outer:for(let cx=-3;cx<=3;cx++)for(let cz=-3;cz<=3;cz++){
    r.ensureData(cx,cz);
    for(let i=10;i<50;i+=8)for(let j=10;j<50;j+=8){
      const x=cx*60+i,z=cz*60+j,y=r.surfaceHeightAt(x,z);
      if(!Number.isFinite(y)||r.tileDefAt(x,z).genRole==='pit'||Math.hypot(x-m.ship.position.x,z-m.ship.position.z)<30)continue;
      let flat=true;
      for(let a=-4;a<=4;a++)for(let b=-4;b<=4;b++)if(Math.abs(r.surfaceHeightAt(x+a,z+b)-y)>.025||r.tileDefAt(x+a,z+b).genRole==='liquid')flat=false;
      queryStaticObstaclesInto(x,z,5,obs);
      if(flat&&!obs.some(o=>Math.hypot(o.x-x,o.z-z)<o.br+5)){site={x,y,z};break outer;}
    }
  }
  if(!site)throw Error('no flat test location');
  const {x,y,z}=site, frame={forward:{x:1,z:0},right:{x:0,z:1}};
  const add=(height,heading=0,ox=0,oz=0)=>new CoverEntity(m.entities,m.scene,{x:x+ox,y:y+height,z:z+oz,owner:'player',variant:'slab',heading,buildTime:0,anchored:true});
  const reset=(ox,oz)=>{p.climbT=-1;p.climbCdUntil=0;p.wasAirborne=false;p.controller.landOnSupport();Object.assign(p.position,{x:x+ox,y,z:z+oz});m.entities.onEntityMoved(p);};
  const run=(ox,oz,dx,dz,jump,fps,sec=1.1)=>{
    reset(ox,oz);
    const input=createInputActions();input.moveAxis={x:dz,y:-dx};input.held.jump=jump;
    let high=0,climbed=false,landed=false;
    for(let i=0;i<Math.floor(fps*sec);i++){
      p.simulate(1/fps,input,frame);m.charClamp.update(p,1/fps);
      high=Math.max(high,p.position.y-y);if(p.isClimbing){climbed=true;input.moveAxis={x:0,y:0};input.held.jump=false;}
      if(climbed&&!p.isClimbing){landed=true;break;}
    }
    return {high,climbed,landed,y:p.position.y-y,x:p.position.x-x,z:p.position.z-z,air:p.controller.isAirborne()};
  };
  const plate=add(4.5);
  const cases=[run(-2.5,0,1,0,true,60),run(0,-2.5,0,1,true,30),run(2.5,0,-1,0,true,120)];
  const under=run(0,0,0,0,true,60),walk=run(-2.5,0,1,0,false,60);
  reset(.7,.4);p.position.y=y+4.61;
  const still=createInputActions();p.simulate(1/60,still,frame);
  const embedded={y:p.position.y-y,x:p.position.x-x,z:p.position.z-z,air:p.controller.isAirborne()};
  const top=r.standingHeightAt(x,z,y+4.82)-y;
  const blocked=add(5.4,0,-2.5,0);
  const canopy=slabMantleAt(x-2.5,z,y,y,1,0,.28,2);
  blocked.dispose();plate.dispose();
  const rotated=add(3.12,Math.PI/4);
  const angle=Math.PI/4,rx=-Math.cos(angle)*2.5,rz=Math.sin(angle)*2.5;
  const diagonal=run(rx,rz,Math.cos(angle),-Math.sin(angle),true,60);
  rotated.dispose();
  const ceiling=add(2.2);
  const head=run(0,0,0,0,true,60,.5);ceiling.dispose();
  const low=add(0);
  const floor=run(-2.6,0,1,0,false,60,.4);
  low.dispose();
  return {site,cases,under,walk,embedded,top,canopy,diagonal,head,floor};
 });
 console.log(JSON.stringify(result,null,2));
 for(const c of result.cases){assert.ok(c.climbed&&c.landed&&!c.air&&Math.abs(c.y-4.82)<.05,JSON.stringify(c));assert.ok(Math.abs(c.x)<2&&Math.abs(c.z)<2);}
 assert.ok(!result.under.climbed&&result.under.high<1);
 assert.ok(!result.walk.climbed&&result.walk.high<.1);
 assert.ok(Math.abs(result.top-4.82)<.01);
 assert.ok(Math.abs(result.embedded.y-4.82)<.001&&Math.abs(result.embedded.x-.7)<.001&&Math.abs(result.embedded.z-.4)<.001&&!result.embedded.air,JSON.stringify(result.embedded));
 assert.equal(result.canopy,null);
 assert.ok(result.diagonal.climbed&&result.diagonal.landed&&Math.abs(result.diagonal.y-3.44)<.05);
 assert.ok(result.head.high<=.221&&!result.head.climbed,JSON.stringify(result.head));
 assert.ok(!result.floor.climbed&&result.floor.high>.25&&result.floor.high<.4);
 assert.deepEqual(errors,[]);
 console.log('PASS real Player movement, raised slab mantle 30/60/120Hz, rotated slab, underneath, overhead obstruction and ordinary floor step');
}finally{await browser?.close();await server.close();}
