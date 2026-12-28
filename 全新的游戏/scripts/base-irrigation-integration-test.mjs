// Isolated real BaseMode: actual F-panel irrigation, muddy transfer, cross-room water,
// shared fan field, same-day save and next-day reset. No player's save is touched.
import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(chrome,'Set CHROME_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-base-irrigation-test',server:{host:'127.0.0.1',port:5403,strictPort:true,open:false}});
let browser;
try{
 await server.listen();
 browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1280,800'],protocolTimeout:240000});
 const page=await browser.newPage(), errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('console',m=>{if(m.type()==='error'&&/WebGLProgram|Shader Error|VALIDATE_STATUS/i.test(m.text()))errors.push(m.text());});
 await page.goto('http://127.0.0.1:5403/?perf=1',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene?.flood,{timeout:120000});
 const marks=await page.evaluate(()=>{
   const mode=window.__ppMode(),s=mode.baseScene,g=s.garden,x=s.roomCenters.get('hydroponics'),eng=s.roomCenters.get('engineering');
   s.charPos.set(x,0,-3.35);s.feetY=g.height(0,-3.35);s.grounded=true;
   s.updateFloodAndMud(1);const m1=s.mudFootprints.mudLoad;
   s.updateFloodAndMud(1);const m2=s.mudFootprints.mudLoad;
   s.updateFloodAndMud(18);
   s.charPos.set(x,0,0);s.feetY=0;s.grounded=true;s.updateFloodAndMud(.12);
   for(let px=x;px>=eng-.6;px-=.1){s.charPos.x=px;s.updateFloodAndMud(.01);}
   const stored=s.mudFootprints.snapshot(),last=stored.marks.at(-1),first=stored.marks[0];
   // After the isolated walking test the actual same-day state should still be populated.
   mode.ecology.show();
   return {m1,m2,load:stored.mud,marks:stored.marks.length,firstX:first?.x,lastX:last?.x,lastOpacity:last?.opacity,eng};
 });
 console.log('Mud',JSON.stringify(marks));
 assert.ok(marks.m2-marks.m1<marks.m1&&marks.marks>170&&marks.lastX<marks.eng+.5&&marks.lastOpacity>.4);
 // Quota panel is now separate. Operate the actual 3-D console in the ecology room.
 assert.equal(await page.$('[data-irrigation]'),null);
 await page.click('.ecology header button');
 const consoleState=await page.evaluate(()=>{
   const s=window.__ppMode().baseScene,b=s.irrigationButton,x=s.roomCenters.get('hydroponics');
   s.charPos.set(x+6.85,0,7.25);s.feetY=0;s.groundY=0;s.charY=0;s.grounded=true;s.keys.clear();
   s.updateInput(1/60);
   return {label:s.activeStation?.label,button:b?.name};
 });
 assert.equal(consoleState.label,'开始浇水');assert.equal(consoleState.button,'irrigation-control-button');
 await page.keyboard.press('f');
 await page.waitForFunction(()=>window.__ppMode().baseScene.irrigating);
 assert.equal(await page.evaluate(()=>window.__ppMode().ecology.isOpen),false);
 // Real off-screen integration: the camera and idle player are in engineering.
 const first=await page.evaluate(()=>{
   const s=window.__ppMode().baseScene,x=s.roomCenters.get('engineering'),f=s.flood;
   s.charPos.set(x,0,0);s.camera.position.set(x,8,25);s.camera.lookAt(x,1,0);s.camera.updateMatrixWorld(true);
   s.feetY=0;s.grounded=true;s.keys.clear();
   const before=f.totalVolume;for(let i=0;i<90;i++)s.update(1/30);
   return {on:s.irrigating,before,after:f.totalVolume};
 });
 console.log('Off-screen irrigation',JSON.stringify(first));
 assert.equal(first.on,true);assert.ok(first.after>first.before+5,'off-camera irrigation must overflow into actual hall');
 const flow=await page.evaluate(()=>{
   const mode=window.__ppMode(),s=mode.baseScene,g=s.garden,f=s.flood,eng=s.roomCenters.get('engineering');
   // Fast-forward the same production solvers (no rendering work while away),
   // using the scene-installed overflow callback and real shared fan sampler.
   const p={x:1e5,y:0,z:1e5},t0=performance.now();
   let time=0,depth=0,oneMinute=0,windWeight=0;
   for(let i=0;i<9000;i++){
     const x=9.25*Math.sin((s.t+i/30)*.26);
     g.update(1/30,p,0,[],x,false);
     f.update(1/30,s.floodAir,s.charPos,[]);
     if(i%150===0){
       depth=f.sampleDepth(eng,0);time=i/30;
       if(i===1800)oneMinute=f.totalVolume;
       if(depth>.035&&time>25)break;
     }
   }
   const out=s.windSample;windWeight=s.floodAir(eng-3.1,.1,-3,out);
   s.floodView.update();
   const meshes=s.floodView.root.children.filter(o=>o.visible&&o.name.startsWith('hall-flood-water-')).length;
   let spray=0;for(let i=0;i<f.spray.length;i+=7)if(f.spray[i+6]>0&&f.spray[i]<eng+13.5)spray++;
   const finite=f.depth.every(Number.isFinite);
   return {time,depth,total:f.totalVolume,injected:f.injectedVolume,oneMinute,windWeight,meshes,spray,finite,ms:performance.now()-t0};
 });
 console.log('Hall flood',JSON.stringify(flow));
 assert.ok(flow.depth>.035&&flow.meshes===5&&flow.finite&&flow.windWeight>0,'flood reaches engineering and shares its fan field');
 assert.ok(Math.abs(flow.total-flow.injected)<Math.max(.05,flow.total*.0001),'hall water volume conserved');
 const clicked=await page.evaluate(()=>{
   const s=window.__ppMode().baseScene,x=s.roomCenters.get('hydroponics'),button=s.irrigationButton,canvas=s.renderer3d.domElement;
   s.charPos.set(x+6.85,0,7.25);s.feetY=0;s.groundY=0;s.charY=0;s.grounded=true;s.keys.clear();
   s.root.updateMatrixWorld(true);
   const pos=button.getWorldPosition(s.charPos.clone());
   s.camera.position.set(pos.x,5.4,12.5);s.camera.lookAt(pos);s.camera.updateMatrixWorld(true);
   const ndc=pos.clone().project(s.camera),rect=canvas.getBoundingClientRect();
   canvas.dispatchEvent(new MouseEvent('click',{bubbles:true,button:0,clientX:rect.left+(ndc.x+1)*rect.width/2,clientY:rect.top+(1-ndc.y)*rect.height/2}));
   return {on:s.irrigating};
 });
 assert.equal(clicked.on,false,'clicking physical console button must stop irrigation');
 const live=await page.evaluate(async()=>{
   const m=window.__ppMode(),s=m.baseScene;
   const {SaveSystem}=await import('/src/core/SaveSystem.ts');
   // Legacy payload must be omitted even if a partially migrated session still has it.
   m.session.baseGarden={day:m.session.meta.day,version:1,legacy:true};
   SaveSystem.write(m.session);
   const q=JSON.parse(localStorage.getItem('arknights_rogue_save'));
   return {day:m.session.meta.day,hasGarden:'baseGarden' in q,marks:s.mudFootprints.count,volume:s.flood.totalVolume,on:s.irrigating};
 });
 console.log('Runtime before next day',JSON.stringify(live));
 assert.equal(live.hasGarden,false);assert.ok(live.volume>100&&live.marks>170);assert.equal(live.on,false);
 await page.evaluate(()=>{window.__ppMode().session.meta.day++;window.__game.enterBase();});
 await page.waitForFunction(()=>!!window.__ppMode().baseScene?.flood);
 const reset=await page.evaluate(()=>{const m=window.__ppMode(),s=m.baseScene,q=JSON.parse(localStorage.getItem('arknights_rogue_save'));return {day:m.session.meta.day,marks:s.mudFootprints.count,volume:s.flood.totalVolume,on:s.irrigating,mud:s.mudFootprints.mudLoad,hasGarden:'baseGarden'in q};});
 console.log('Next day, no saved sandbox',JSON.stringify(reset));
 assert.equal(reset.day,live.day+1);assert.equal(reset.marks,0);assert.equal(reset.mud,0);assert.ok(reset.volume<.01);assert.equal(reset.on,false);assert.equal(reset.hasGarden,false);
 assert.deepEqual(errors,[]);
 console.log('Base irrigation, all-room flood, long mud prints, no save payload and daily reset passed.');
}finally{if(browser)await browser.close();await server.close();}
