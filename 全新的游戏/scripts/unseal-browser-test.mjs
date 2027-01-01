// node scripts/unseal-browser-test.mjs • 临时浏览器配置，不使用玩家存档。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';

const executablePath=[process.env.CHROME_PATH,
  (process.env.LOCALAPPDATA??'')+'/Google/Chrome/Application/chrome.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium','/usr/bin/google-chrome'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'请用 CHROME_PATH 指定 Chromium');
const port=54682;
const server=await createServer({
  server:{host:'127.0.0.1',port,open:false,strictPort:true,watch:null,hmr:false},
  optimizeDeps:{entries:['gacha-preview.html','src/ui/base/GachaOverlay.ts']},
  plugins:[{name:'test-page',configureServer(s){
    s.middlewares.use('/test-unseal',(_req,res)=>{
      res.setHeader('Content-Type','text/html;charset=utf-8');
      res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><body style="margin:0">');
    });
  }}],
});
let browser;
try{
  await server.listen();
  browser=await puppeteer.launch({executablePath,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport({width:850,height:412});
  await page.goto('http://127.0.0.1:'+port+'/test-unseal');
  const point=await page.evaluate(async()=>{
    const {GachaOverlay}=await import('/src/ui/base/GachaOverlay.ts');
    const {ItemManager}=await import('/src/systems/inventory/ItemManager.ts');
    const {ItemIconRegistry}=await import('/src/services/item/ItemIconRegistry.ts');
    const {createNewSession}=await import('/src/core/Session.ts');
    const {SaveSystem}=await import('/src/core/SaveSystem.ts');
    const session=createNewSession(71);
    session.gacha.bossPity=99;
    const manager=new ItemManager(session),registry=new ItemIconRegistry(manager);
    const game=new GachaOverlay(session,registry,manager);
    let saves=0;
    const save=SaveSystem.save.bind(SaveSystem);
    SaveSystem.save=s=>{saves++;return save(s)};
    await game.load();
    game.show(()=>{throw Error('不应直接出击')});
    window.probe={game,session,saves:()=>saves};
    const {x,y,w,h}=game.buttonHit.right;
    return [(x+w/2)*innerWidth/game.camera.right,(y+h/2)*innerHeight/game.camera.top];
  });
  await page.mouse.click(...point);
  await page.waitForFunction(()=>window.probe.game.opening?.active,{timeout:45000});
  const result=await page.evaluate(async()=>{
    const {game,session,saves}=window.probe;
    cancelAnimationFrame(game.frame);
    const opening=game.opening;
    const query=s=>document.querySelector(s);
    const snapshot=JSON.stringify(session);
    const draws=game.pendingDraw.slice();
    const step=seconds=>{while(seconds>1e-6){const dt=Math.min(.065,seconds);opening.update(dt);seconds-=dt}};
    const check=(condition,msg)=>{if(!condition)throw Error(msg)};
    check(draws.length===10&&draws[0].kind==='boss','未按十连顺序展示保底');
    const covered=await Promise.all(opening.result.entries.map(e=>e.image));
    check(covered.every(Boolean),'奖励预载失败');
    step(1.9);
    query('.so-auto').click();
    step(4.55);
    check(opening.dossier.stack.filter(p=>p.visible).length===9,'十张档案未展开');
    step(1.35);
    for(const [i,r] of draws.entries()){
      check(opening.result.index===i,'漏卡或重复');
      check(!query('.tr-counter')&&!query('.sr-next'),'十连进度或继续提示仍显示');
      if(i%2===0)opening.surface.click();
      else step(2);
      check(query('.sr-dialogue').textContent===r.description,'逐张文案不符');
      check(query('.sr-stars').childElementCount===r.rarity,'星级不符');
      opening.surface.click();
    }
    const cards=[...document.querySelectorAll('.tr-card')];
    check(cards.length===10&&query('.sr-stage')===null,'总览缺卡或揭晓层残留');
    query('.so-skip').click();
    check(opening.active,'最后一次翻页穿透到关闭');
    step(2.1);
    check(!query('.tr-detail')&&!query('.tr-hint'),'结算详情或提示仍然存在');
    const confirm=query('.so-skip');
    for(const [i,card] of cards.entries()){
      const box=card.getBoundingClientRect();
      check(card.tagName==='DIV'&&card.dataset.kind===draws[i].kind,'品类或交互不符');
      check(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===confirm,'卡片未穿透到确认层');
    }
    const box=cards[4].getBoundingClientRect();
    document.elementFromPoint(box.x+box.width/2,box.y+box.height/2).click();
    check(!game.pendingDraw&&!opening.active&&game._departMode,'未回到出击态');
    check(game.resultOverlay.style.display==='none','重复弹出旧结算');
    game.doGacha(10);
    check(snapshot===JSON.stringify(session)&&saves()===1,'结算或保存重复');
    await game.playOpening(draws);
    query('.so-skip').click();
    check(query('.tr-summary')&&game.pendingDraw,'跳过直接关闭了十连');
    step(.5);
    document.elementFromPoint(5,5).click();
    check(!game.pendingDraw&&!opening.active,'空白位置未关闭');
    await game.playOpening(draws);
    query('.so-skip').click();
    game.hide();
    check(!game.pendingDraw&&!query('.tr-stage'),'中途离开未清理');
    game.show(()=>{});cancelAnimationFrame(game.frame);
    await game.playOpening(draws.slice(0,1));
    query('.so-skip').click();
    check(query('.sr-settled')&&!query('.tr-stage'),'单抽跳过异常');
    check(opening.dossier.stack.every(p=>!p.visible),'十连内页残留到单抽');
    query('.so-skip').click();
    check(!game.pendingDraw&&!opening.active&&saves()===1,'单抽关闭异常');
    game.dispose();
    return [session.gacha.totalPulls,session.gacha.tenPulls,saves()];
  });
  assert.deepEqual(result,[10,1,1]);
  assert.deepEqual(errors,[]);
  console.log('unseal: ten-pull button, fan, 10 reveals, any-click summary, one settlement, skip, cleanup and single passed');
}finally{
  await browser?.close();await server.close();
}
