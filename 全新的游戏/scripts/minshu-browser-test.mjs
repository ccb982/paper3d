import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-minshu-test',server:{open:false,host:'127.0.0.1',port:5595,strictPort:true,hmr:false,watch:null}});
let browser;
try {
 await server.listen();
 browser=await puppeteer.launch({executablePath,headless:true,args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:980,height:550});
 await page.goto('http://127.0.0.1:5595/?perf=1&seed=777',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!window.__ppMode?.()?.baseScene,{timeout:120000});
 await page.evaluate(()=>window.__ppEnterWorld());
 await page.waitForFunction(()=>!!window.__ppMode?.()?.visitorManager&&!!window.__ppMode?.()?.relay,{timeout:120000});
 await page.evaluate(async()=>{const m=window.__ppMode(); m.takeoff=false;m.landing=null;m.camBlend=null;m.finishDock();m.visitorManager.beginDay(m.curDay);await m.visitorManager.spawnDebug('minshu',()=>({x:m.player.position.x+2.5,y:m.player.position.y,z:m.player.position.z,interior:false}));});
 await page.waitForFunction(()=>window.__ppMode().visitorManager.visitors.some(v=>v.def.id==='minshu'&&v.bodyRenderer.expressionUv),{timeout:60000});
 const outside=await page.evaluate(()=>{
  const m=window.__ppMode(),v=m.visitorManager.visitors.find(v=>v.def.id==='minshu'),b=v.bodyRenderer,uv=b.expressionUv,tex=b.faceTex;
  m.player.position.x=v.position.x+2;m.player.position.z=v.position.z;m.player.position.y=v.position.y;
  const first=uv.attr.getX(uv.indices[0]);
  m.startVisitorDialogue(v);
  b.update(3);const stable=uv.attr.getX(uv.indices[0]);
  const random=Math.random;
  try{Math.random=()=>.1;m.dialogue.advance();}finally{Math.random=random;}
  const second=uv.attr.getX(uv.indices[0]);
  b.update(3);const stable2=uv.attr.getX(uv.indices[0]);
  try{Math.random=()=>.9;m.dialogue.advance();}finally{Math.random=random;}
  const third=uv.attr.getX(uv.indices[0]);
  const before={name:m.dialogue.speaker,frames:v.anim.source.frameNames(),first,second,third,stable,stable2,oneTexture:tex===b.faceTex,active:b.dialogueTalking};
  m.dialogue.advance();
  return {...before,closed:!m.dialogue.isActive,reset:!b.dialogueTalking&&b.expressionFrame===0&&!v.paused};
 });
 console.log('Outside',outside);assert.equal(outside.name,'岷叔');assert.deepEqual(new Set(outside.frames),new Set(['惊讶','大笑']));
 assert.ok(outside.active&&outside.oneTexture&&outside.closed&&outside.reset&&Math.abs(outside.second-outside.first-.5)<1e-5&&Math.abs(outside.third-outside.second)<1e-5&&outside.stable===outside.first&&outside.stable2===outside.second);
 await page.evaluate(()=>{const m=window.__ppMode(),v=m.visitorManager.visitors.find(v=>v.def.id==='minshu');v.arrive();m.player.position.x=m.ship.position.x;m.player.position.z=m.ship.position.z;m.player.position.y=m.ship.position.y;if(!m.enterShipInterior())throw Error('enter interior');});
 await page.waitForFunction(()=>window.__ppMode().shipInterior?.eventBodies.some(b=>b.id==='minshu'&&b.body.expressionUv),{timeout:60000});
 const inside=await page.evaluate(()=>{const m=window.__ppMode(),i=m.shipInterior,index=i.eventBodies.findIndex(b=>b.id==='minshu'),b=i.eventBodies[index].body,station=i.stations.find(s=>s.followBodyIndex===index);const tex=b.faceTex;station.cb();i.update(3);const first=b.expressionFrame;const random=Math.random;try{Math.random=()=>.1;m.dialogue.advance();}finally{Math.random=random;}const second=b.expressionFrame;i.update(3);const stable=b.expressionFrame;try{Math.random=()=>.9;m.dialogue.advance();}finally{Math.random=random;}const third=b.expressionFrame;const active=m.dialogue.isActive&&b.dialogueTalking&&m.dialogue.speaker==='岷叔';const same=tex===b.faceTex;m.dialogue.advance();return {active,first,second,stable,third,same,closed:!m.dialogue.isActive,departed:!m.visitorManager.insiders.some(v=>v.def.id==='minshu')};});
 console.log('Inside',inside);assert.ok(inside.active&&inside.first===0&&inside.second===1&&inside.stable===1&&inside.third===1&&inside.same&&inside.closed&&inside.departed);assert.deepEqual(errors,[]);
 console.log('MINSHU PASS');
} finally { await browser?.close();await server.close(); }
