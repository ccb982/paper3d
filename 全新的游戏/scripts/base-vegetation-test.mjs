// Real game entry regression for the single-draw flexible hydroponics batch.
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,
  path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome,'Set CHROME_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-base-vegetation-test',
  server:{host:'127.0.0.1',port:5399,strictPort:true,open:false}});
let browser;
try {
  await server.listen();
  browser=await puppeteer.launch({executablePath:chrome,headless:true,
    args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800']});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error' && /WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text())});
  await page.goto('http://127.0.0.1:5399/?perf=1',{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.roomPhys,{timeout:120000});
  await page.evaluate(()=>{
    const scene=window.__ppMode().baseScene,x=scene.roomCenters.get('hydroponics');
    scene.charPos.set(x,0,1);scene.windDrift.set(0,0,0);
    scene.camera.position.set(x,8,25);scene.camera.lookAt(x,1,0);scene.camera.updateMatrixWorld(true);
  });
  await page.waitForFunction(()=>{
    const scene=window.__ppMode().baseScene;
    return scene.renderer3d.info.programs?.some(p=>p.cacheKey.includes('room-vegetation-flex-v2'));
  },{timeout:45000});
  await page.evaluate(async()=>{
    const mode=window.__ppMode(), scene=mode.baseScene;
    mode.session.outOfRun.owned.black_crown=2;
    scene.syncRelicProps(mode.session.outOfRun.owned);
    await scene.relicProps.ready;
  });
  await page.waitForFunction(()=>window.__ppMode().baseScene.roomPhys.airborne.size>=2,{timeout:30000});
  const result=await page.evaluate(()=>{
    const scene=window.__ppMode().baseScene, x=scene.roomCenters.get('hydroponics');
    const mesh=scene.root.getObjectByName('hydroponics-flex-plants'), geo=mesh.geometry, mat=mesh.material;
    const position=geo.getAttribute('position'), flex=geo.getAttribute('aPlantFlex'), leaf=geo.getAttribute('aPlantLeaf');
    const count=mesh.userData.flexPlantCount, bufferVersion=position.version;
    const fakeShader={uniforms:{},vertexShader:'#include <common>\nvoid main(){\n#include <beginnormal_vertex>\n#include <begin_vertex>\n}'};
    mesh.onBeforeRender();
    mat.onBeforeCompile(fakeShader,scene.renderer3d);
    const texture=fakeShader.uniforms.uPlantState.value, data=texture.image.data, initial=Array.from(data);
    const version=texture.version;
    let anchorCount=0,tipCount=0;
    const seen=new Set();
    for(let i=0;i<flex.count;i++){
      if(flex.getW(i)<1e-4)anchorCount++;
      if(flex.getW(i)>.999)tipCount++;
      seen.add(leaf.getX(i));
    }
    const anim=scene.facilityAnims.find(e=>e.bounds.min.x<x&&e.bounds.max.x>x).fn;
    const t=scene.t;
    scene.charPos.set(x,0,0);scene.feetY=0;
    for(let i=0;i<90;i++)anim(t+i/60,1/60);
    const ambient=Array.from(data), changed=ambient.some((v,i)=>Math.abs(v-initial[i])>.001);
    // First rear plant: lean into it. All leaves maintain local independent response.
    scene.charPos.set(x-6.45+.25,0,-7.15+.22);
    for(let i=0;i<70;i++)anim(t+1.5+i/60,1/60);
    const brushed=Array.from(data);
    let localBend=0,ambientBend=0,farBend=0;
    for(let i=0;i<4;i++){
      localBend=Math.max(localBend,Math.hypot(...brushed.slice(i*4,i*4+3)));
      ambientBend=Math.max(ambientBend,Math.hypot(...ambient.slice(i*4,i*4+3)));
    }
    for(let i=200;i<count;i++)farBend=Math.max(farBend,Math.hypot(...brushed.slice(i*4,i*4+3)));
    const finite=brushed.every(Number.isFinite);
    let meshes=0;scene.root.traverse(o=>{if(o.name==='hydroponics-flex-plants')meshes++});
    const phys=scene.roomPhys, world=phys.world;
    const roots=geo.getAttribute('aPlantRoot');
    const maxPressure=(first,last)=>{let m=0;for(let i=first;i<last;i++)m=Math.max(m,data[i*4+3]);return m};
    const resetPlayer=(px,py,pz)=>{
      scene.keys.clear();scene.charPos.set(px,0,pz);scene.feetY=py;scene.groundY=py;
      scene.charY=0;scene.vy=0;scene.grounded=true;scene.wantJump=false;scene.windDrift.set(0,0,0);
    };
    // Jump on the front bed via the actual character motor, then stand on the foliage.
    resetPlayer(x-8.5,0,3.25);
    scene.keys.add('s');scene.wantJump=true;
    let stepPeak=0,stepFeet=0;
    for(let i=0;i<100;i++){
      if(i===12)scene.keys.clear();
      phys.step(1/60,t+3+i/60,scene.solids);
      scene.updateInput(1/60);anim(t+3+i/60,1/60);
      stepPeak=Math.max(stepPeak,maxPressure(176,224));stepFeet=Math.max(stepFeet,scene.feetY);
    }
    const standPressure=maxPressure(176,224), standY=scene.feetY, standZ=scene.charPos.z;
    resetPlayer(x,0,0);
    for(let i=0;i<150;i++)anim(t+5+i/60,1/60);
    const releasedFoot=maxPressure(176,224);
    // Drop a genuine existing relic through the canopy; sample real contact bounds and velocity.
    const item=[...phys.airborne][0], body=item.group.children[0];
    world.setPosition(item.id,x-6.45,3.65,-7.15);
    world.setRotation(item.id,{x:0,y:0,z:0,w:1});
    world.setLinearVelocity(item.id,0,-2,0);world.setAngularVelocity(item.id,0,0,0);
    let dropPeak=0,farPressure=0,fallSpeed=0;
    for(let i=0;i<120;i++){
      phys.step(1/60,t+8+i/60,scene.solids);
      fallSpeed=Math.max(fallSpeed,-world.getLinearVelocity(item.id).y);
      anim(t+8+i/60,1/60);dropPeak=Math.max(dropPeak,maxPressure(0,8));
      farPressure=Math.max(farPressure,maxPressure(176,224));
    }
    const picked=phys.beginStandaloneCarry(body);
    if(picked)phys.moveStandaloneCarry(body,x,2,0);
    for(let i=0;i<150;i++)anim(t+10+i/60,1/60);
    const releasedRelic=maxPressure(0,8);
    const rootAttr=roots.count===position.count;
    const pressureResult={stepPeak,stepFeet,standPressure,standY,standZ,releasedFoot,dropPeak,farPressure,fallSpeed,picked,releasedRelic,rootAttr};
    return {count,uniqueLeaves:seen.size,vertices:position.count,anchorCount,tipCount,pressureResult,
      meshes,changed,finite,textureUpdates:texture.version-version,
      bufferUnchanged:position.version===bufferVersion,localBend,ambientBend,farBend,
      shaderDeforms:fakeShader.vertexShader.includes('transformed += plantOffset'),
      shaderNormals:fakeShader.vertexShader.includes('objectNormal = normalize(objectNormal - plantAxis')};
  });
  console.log(JSON.stringify(result,null,2));
  assert.equal(result.count,224);assert.equal(result.uniqueLeaves,224);
  assert.equal(result.meshes,1);assert.ok(result.anchorCount>=224 && result.tipCount>=224);
  assert.ok(result.changed && result.finite && result.textureUpdates>0);
  assert.ok(result.bufferUnchanged && result.shaderDeforms && result.shaderNormals);
  assert.ok(result.localBend>result.ambientBend,'nearby character should bend a local leaf further');
  const q=result.pressureResult;
  assert.ok(q.stepFeet>.9 && q.standY>.75,'character must be able to jump onto the bed');
  assert.ok(q.stepPeak>.7 && q.standPressure>.65,'standing feet must actually fold leaf tips');
  assert.ok(q.releasedFoot<.05,'plant recovers after stepping off');
  assert.ok(q.dropPeak>.7 && q.fallSpeed>2,'actual falling relic must crush plants');
  assert.ok(q.farPressure<.05,'distant bed must not be crushed');
  assert.ok(q.picked && q.releasedRelic<.05 && q.rootAttr,'held relic excluded, leaf recovers and roots anchored');
  assert.deepEqual(errors,[]);
  console.log('Hydroponics: actual character jump and trampling, Rapier relic impact, local fold and recovery passed');
}finally{if(browser)await browser.close();await server.close();}
