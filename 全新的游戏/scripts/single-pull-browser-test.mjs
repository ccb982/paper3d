// 独立跑抽卡页的开包和确认流程。使用已结算样本，不启动世界，也不读写玩家存档。
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';

const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe']
  .find(p=>p&&existsSync(p));
assert.ok(executablePath,'请设置 BROWSER_PATH');
const server=await createServer({cacheDir:'node_modules/.vite-single-test',
  server:{open:false,host:'127.0.0.1',port:5583,strictPort:true,hmr:false,watch:null}});
let browser;
try {
  server.middlewares.use('/single-test',(_,res)=>{
    res.setHeader('Content-Type','text/html');
    res.end('<!doctype html><meta charset="utf-8"><body></body>');
  });
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:executablePath.includes('headless-shell')?'shell':true,
    args:['--disable-breakpad','--use-angle=swiftshader','--enable-unsafe-swiftshader',
      ...(process.argv.includes('--no-sandbox')?['--no-sandbox']:[])]});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',e=>{if(e.type()==='error')console.error(e.text().slice(0,250))});
  await page.setViewport({width:844,height:390,hasTouch:true});
  await page.goto('http://127.0.0.1:5583/single-test');
  await page.evaluate(async()=>{
    const {GachaOverlay}=await import('/src/ui/base/GachaOverlay.ts');
    const {priestessCare}=await import('/src/core/PriestessCare.ts');
    const {RELIC_ITEM_CONFIG}=await import('/src/config/relics.ts');
    const items=await (await fetch('/src/config/items.json')).json();
    const line=priestessCare.lines[0];
    const item=items.items.find(i=>i.id==='ifrit_residual_flame');
    window.samples=[
      {kind:'care',id:line.id,rarity:3,name:priestessCare.name,description:line.text,isNew:true},
      {kind:'inRun',id:item.id,rarity:4,name:item.name,description:item.description+'（背包与仓库已满，无法入账）',isNew:false},
      {kind:'outRun',id:'gravel_love',rarity:5,name:RELIC_ITEM_CONFIG.gravel_love.name,description:RELIC_ITEM_CONFIG.gravel_love.description,isNew:false},
      {kind:'boss',id:'priestess',rarity:6,name:'普瑞塞斯',description:RELIC_ITEM_CONFIG.priestess.description,isNew:true}
    ];
    const session={outOfRun:{owned:{gravel_love:2}}};
    window.overlay=new GachaOverlay(session,{createIconElement:()=>document.createElement('img')},{});
    overlay.root.style.display='block';
    overlay.syncSize();overlay._departMode=true;
    window.play=async idx=>{
      await overlay.playOpening(idx===10?Array(10).fill(samples[0]):[samples[idx]]);
      window.opening=overlay.opening;
    };
    window.step=seconds=>{
      // 中间帧照常演算布料，只提交最后一帧的 WebGL 绘制。
      const renderer=overlay.renderer,draw=renderer.render;
      renderer.render=()=>{};
      try{for(let i=0;i<Math.round(seconds*30);i++)opening.update(1/30)}
      finally{renderer.render=draw}
      opening.update(0);
    };
    await play(3);
  });
  const phase=()=>page.$eval('.supply-opening',el=>el.dataset.phase);
  const check=async i=>{
    await page.waitForSelector('.sr-hero canvas');
    await page.waitForSelector('.sr-stars canvas');
    assert.equal(await phase(),'result');
    assert.deepEqual(await page.evaluate(i=>{
      const el=document.querySelector('.sr-stage'),r=samples[i],caption=el.querySelector('.sr-dialogue');
      const box=caption.getBoundingClientRect();
      return [el.dataset.kind===r.kind,el.classList.contains('sr-settled'),
        el.querySelectorAll('.sr-stars canvas').length===r.rarity,
        el.querySelector('strong').textContent===r.name,caption.textContent===r.description,
        !!el.querySelector('.sr-id b')===r.isNew,box.bottom<=innerHeight&&box.width>0,
        overlay.pendingDraw.length===1,overlay.resultOverlay.style.display==='none'];
    },i),Array(9).fill(true),'单抽显示 '+i);
    await page.touchscreen.tap(300,195);
    assert.equal(await phase(),'off');
    assert.ok(await page.evaluate(()=>!overlay.pendingDraw&&overlay.isOpen()&&
      !overlay.root.style.getPropertyValue('--gacha-layer')&&!document.querySelector('.sr-stage')&&
      overlay.resultOverlay.style.display==='none'&&overlay.session.outOfRun.owned.gravel_love===2));
  };

  await page.evaluate(()=>step(1.8));assert.equal(await phase(),'ready');
  await page.click('.so-auto');
  await page.evaluate(()=>step(2.8));assert.equal(await phase(),'reveal');
  assert.ok(await page.evaluate(()=>opening.dossier.root.visible));
  await page.evaluate(()=>step(3.8));assert.equal(await phase(),'result');
  const visible=()=>page.$$eval('.sr-stars span',els=>els.filter(el=>Number(el.style.opacity)>0).length);
  const n=await visible();assert.ok(n>0&&n<6);
  await page.evaluate(()=>step(.7));assert.equal(await visible(),6);
  await page.evaluate(()=>step(3.6));await check(3);

  await page.setViewport({width:640,height:360,hasTouch:true});
  for(const i of [0,1,2]){
    await page.evaluate(idx=>play(idx),i);
    if(i===2)assert.equal(await page.evaluate(()=>opening.single.reward.iconFrame),1);
    if(i===1)await page.keyboard.press('Escape');
    else await page.click('.so-skip');
    await check(i);
  }
  await page.evaluate(()=>play(10));
  await page.click('.so-skip');
  assert.equal(await phase(),'off');
  assert.equal(await page.$$eval('.result-item',list=>list.length),10);
  await page.click('#gacha-close-result');
  const missing=await page.evaluate(async()=>{
    const {loadRewardArt}=await import('/src/ui/base/unseal/RewardArt.ts');
    const pool=await (await fetch('/src/config/gachaPool.json')).json(),missing=[];
    for(const {id} of [...pool.items,...pool.outOfRunItems]){
      const image=await loadRewardArt({id,kind:'inRun'});
      if(!image?.width||!image.height)missing.push(id);
    }
    return missing;
  });
  assert.deepEqual(missing,[]);
  await page.evaluate(()=>overlay.dispose());
  assert.deepEqual(errors,[]);
  console.log('单抽四类、逐星显示、长说明、重复遗物、跳过与触屏确认、十连列表通过');
} finally {
  await browser?.close();await server.close();
}
