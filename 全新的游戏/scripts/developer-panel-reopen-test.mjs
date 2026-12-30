import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const html=`<!doctype html><html><body><script type="module">
import {createDeveloperPanel} from '/src/ui/components/DeveloperPanel.ts';
import {createSettingsUI} from '/src/ui/components/SettingsPanel.ts';
import {developerEnabled,isDeveloperPanelOpen} from '/src/services/debug/DeveloperCommands.ts';
let grants=0;
const dev=createDeveloperPanel({canOpen:()=>true,grant:()=>({ok:true,message:String(++grants)}),disaster:()=>({ok:true,message:'ok'}),canDisaster:()=>true});
const settings=createSettingsUI({isHudVisible:()=>false,setHudVisible:()=>{},getSeed:()=>1,isDeveloperEnabled:developerEnabled,setDeveloperEnabled:dev.setEnabled,openDeveloper:dev.open});
dev.setAvailable(true);settings.setVisible(true);
window.qa={dev,settings,state:()=>({enabled:developerEnabled(),open:isDeveloperPanelOpen(),grants,stored:localStorage.getItem('paper3d_developer_mode')})};
</script></body></html>`;
const server=await createServer({cacheDir:'node_modules/.vite-developer-qa',server:{host:'127.0.0.1',port:5470,strictPort:true,open:false,hmr:false,watch:null},plugins:[{name:'dev-close-qa',configureServer(s){s.middlewares.use('/dev-close-test',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end(html);});}}]});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:844,height:390});
 await page.goto('http://127.0.0.1:5470/dev-close-test');await page.waitForFunction(()=>!!window.qa);
 const state=()=>page.evaluate(()=>window.qa.state());
 const display=sel=>page.$eval(sel,e=>getComputedStyle(e).display);
 assert.equal(await display('#developer-launcher'),'none');
 await page.click('.settings-gear');await page.click('#developer-toggle');await page.click('#developer-open');
 const paths=['#developer-return','#developer-close','Escape','F8','outside'];
 for(const how of paths){
  await page.click('#developer-add');
  if(how==='outside')await page.mouse.click(3,3);else if(how.startsWith('#'))await page.click(how);else await page.keyboard.press(how);
  const s=await state();assert.equal(s.open,false);assert.equal(s.enabled,true);assert.equal(s.stored,'1');assert.equal(await display('#developer-launcher'),'block');
  await page.click('#developer-launcher');assert.equal((await state()).open,true);
 }
 await page.evaluate(()=>{window.qa.dev.setAvailable(false);window.qa.dev.setAvailable(true);});
 assert.equal((await state()).enabled,true);assert.equal(await display('#developer-launcher'),'block');
 await page.keyboard.press('F8');
 await page.reload();await page.waitForFunction(()=>!!window.qa);assert.equal((await state()).enabled,true);
 await page.click('.settings-gear');await page.click('#developer-toggle');assert.equal((await state()).enabled,false);
 await page.click('.settings-gear');await page.keyboard.down('Shift');await page.keyboard.press('F8');await page.keyboard.up('Shift');
 assert.deepEqual(await state(),{enabled:true,open:true,grants:0,stored:'1'});
 assert.deepEqual(errors,[]);
 console.log('PASS 5 close paths, repeated opening, mode transfer, reload, explicit disable and Shift+F8 recovery');
}finally{await browser?.close();await server.close();}
