// Real BaseMode + Rapier regression, isolated browser profile and Vite cache.
// Run: node scripts/base-airflow-test.mjs
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome = [process.env.CHROME_PATH,
  path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>p && existsSync(p));
assert.ok(chrome, 'Set CHROME_PATH to a Chromium executable');
const server = await createServer({cacheDir:'node_modules/.vite-base-airflow-test',
  server:{host:'127.0.0.1',port:5398,strictPort:true,open:false}});
let browser;
try {
  await server.listen();
  browser = await puppeteer.launch({executablePath:chrome,headless:true,
    args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800']});
  const page = await browser.newPage();
  const errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  await page.goto('http://127.0.0.1:5398/?perf=1',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.roomPhys,{timeout:120000});
  console.log('Game entered BaseMode');
  await page.evaluate(async()=>{
    const mode=window.__ppMode(), scene=mode.baseScene;
    mode.session.outOfRun.owned.black_crown=3;
    scene.syncRelicProps(mode.session.outOfRun.owned);
    await scene.relicProps.ready;
  });
  await page.waitForFunction(()=>window.__ppMode().baseScene.roomPhys.airborne.size>=3,{timeout:30000});
  const result=await page.evaluate(()=>{
    const scene=window.__ppMode().baseScene;
    const phys=scene.roomPhys, world=phys.world;
    const jets=phys.airJets, items=[...phys.airborne];
    const [a,b,c]=items;
    const x=jets[0].x, x2=jets[1].x;
    const body=item=>item.group.children[0];
    const position=item=>world.getPosition(item.id);
    const set=(item,px,py,pz)=>{
      world.setPosition(item.id,px,py,pz);
      world.setRotation(item.id,{x:0,y:0,z:0,w:1});
      world.setLinearVelocity(item.id,0,0,0);world.setAngularVelocity(item.id,0,0,0);
    };
    set(a,x,1.0,-3.4); set(b,x2,1.0,-3.4);
    set(c,scene.roomCenters.get('storage'),1.0,7.25);
    const count=phys.airborne.size;
    const before=items.map(position);
    let peak=0,travel=0,turn=0,finite=true,maxY=0,maxZ=0;
    // Exercise the production fixed-step physics on actual texture props.
    for(let i=0;i<600;i++){
      phys.step(1/60, i/60, scene.solids);
      for(const item of [a,b]){
        const p=position(item), q=world.getRotation(item.id);
        peak=Math.max(peak,p.y);travel=Math.max(travel,Math.abs(p.z+3.4));
        turn=Math.max(turn,1-Math.abs(q.w));maxY=Math.max(maxY,Math.abs(p.y));maxZ=Math.max(maxZ,Math.abs(p.z));
        finite&&=[p.x,p.y,p.z,q.x,q.y,q.z,q.w].every(Number.isFinite);
      }
    }
    const remote=position(c);
    const held=phys.beginStandaloneCarry(body(a));
    const hand={x,y:1.6,z:-3.4};
    phys.moveStandaloneCarry(body(a),hand.x,hand.y,hand.z);
    for(let i=0;i<60;i++)phys.step(1/60,10+i/60,scene.solids);
    const heldDistance=a.group.position.distanceTo({x:hand.x,y:hand.y,z:hand.z});
    // Place at a clear jet position, re-enable SAME rigid body and test force again.
    const released=phys.endStandaloneCarry(body(a),x,2.3,-2.9);
    let releaseTravel=0;
    if(released)for(let i=0;i<90;i++){phys.step(1/60,11+i/60,scene.solids);releaseTravel=Math.max(releaseTravel,Math.abs(position(a).z+2.9));}
    const countAfter=phys.airborne.size;
    return {jetCount:jets.length,count,countAfter,before,peak,travel,turn,finite,maxY,maxZ,remote,
      held,heldDistance,released,releaseTravel,owned:window.__ppMode().session.outOfRun.owned.black_crown};
  });
  console.log(JSON.stringify(result,null,2));
  assert.equal(result.jetCount,2);
  assert.equal(result.count,result.countAfter);
  assert.ok(result.peak>1.7,'wind must lift the props');
  assert.ok(result.travel>3,'wind must move the props');
  assert.ok(result.turn>.1,'wind must tumble the props');
  assert.ok(Math.abs(result.remote.x-result.before[2].x)<2,'warehouse must not be affected');
  assert.ok(result.finite && result.maxY<12.7 && result.maxZ<9.8,'room bounds and finite positions');
  assert.equal(result.held,true);
  assert.ok(result.heldDistance<.01,'carried prop must not be blown away');
  assert.equal(result.released,true);
  assert.ok(result.releaseTravel>1,'airflow resumes on release');
  assert.equal(result.owned,3);
  const character=await page.evaluate(()=>{
    const scene=window.__ppMode().baseScene, phys=scene.roomPhys, world=phys.world;
    // Move test props back into warehouse before testing the unobstructed character path.
    for(const [i,item] of [...phys.airborne].entries()){
      world.setPosition(item.id,scene.roomCenters.get('storage')-6+i*3,1.25,7.25);
      world.setLinearVelocity(item.id,0,0,0);
    }
    const startX=phys.airJets[0].x, startZ=-3.3;
    const place=(x,z)=>{
      scene.charPos.set(x,0,z);scene.feetY=0;scene.charY=0;scene.groundY=0;
      scene.grounded=true;scene.vy=0;scene.wantJump=false;scene.windDrift.set(0,0,0);
      scene.keys.clear();
    };
    const step=(n)=>{for(let i=0;i<n;i++){phys.step(1/60,i/60,scene.solids);scene.updateInput(1/60);}};
    place(startX,startZ);
    step(90);
    const stationary=scene.charPos.z-startZ, idle=scene.moving===false;
    place(startX,0);
    scene.keys.add('w');step(30);
    const againstWind=scene.charPos.z;
    place(scene.roomCenters.get('storage'),3.8);step(90);
    const remote=Math.hypot(scene.charPos.x-scene.roomCenters.get('storage'),scene.charPos.z-3.8);
    return {stationary,idle,againstWind,remote};
  });
  console.log('Character:',JSON.stringify(character));
  assert.ok(character.stationary>1,'idle character must be blown downstream');
  assert.equal(character.idle,true,'passive drift should not trigger walking');
  assert.ok(character.againstWind<-.5,'player must retain upstream movement');
  assert.ok(character.remote<.1,'other rooms must not drift');
  assert.deepEqual(errors,[]);
  console.log('Base airflow: actual rigid-body lift, travel, tumble, isolation, carry/release, ownership and character drift passed');
} finally {
  if(browser)await browser.close();
  await server.close();
}
