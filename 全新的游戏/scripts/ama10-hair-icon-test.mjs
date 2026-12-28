import assert from 'node:assert/strict';
import { createServer } from 'vite';
import puppeteer from 'puppeteer-core';
import { existsSync } from 'node:fs';
import path from 'node:path';
const chrome = [process.env.CHROME_PATH, path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
  'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find(p => p && existsSync(p));
assert.ok(chrome, 'Chromium executable missing');
const server = await createServer({cacheDir:'node_modules/.vite-ama10-icon-test', server:{host:'127.0.0.1',port:5419,strictPort:true,open:false},
  plugins:[{name:'ama10-icon-test-page',configureServer(s){s.middlewares.use('/__ama10_icon_test',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><body></body></html>');});}}]});
let browser;
try {
  await server.listen();
  browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu-sandbox','--no-first-run'],protocolTimeout:120000});
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:5419/__ama10_icon_test');
  const result=await page.evaluate(async()=>{
    const { ItemIconRegistry, loadStaticItemIconCanvas, loadStaticFtxIconCanvas } = await import('/src/services/item/ItemIconRegistry.ts');
    const { RELIC_ITEM_CONFIG }=await import('/src/config/relics.ts');
    const reg=new ItemIconRegistry({getArchetype:()=>undefined});
    const syncCanvas=reg.getIcon('ama10_hair');
    const image=reg.createIconElement('ama10_hair');
    document.body.append(image);
    await image.decode();
    const decoded=await loadStaticItemIconCanvas('ama10_hair');
    const px=decoded.getContext('2d').getImageData(0,0,128,128).data;
    let opaque=0, bright=0, transparent=0;
    for(let i=0;i<px.length;i+=4){
      if(px[i+3]===0) transparent++;
      if(px[i+3]>127) opaque++;
      if(px[i+3]>127&&px[i]>200&&px[i+1]>200&&px[i+2]>200) bright++;
    }
    return {url:RELIC_ITEM_CONFIG.ama10_hair.texture, imgPath:new URL(image.src).pathname, imageTag:image.tagName,
      width:image.naturalWidth, height:image.naturalHeight, sameCanvas:syncCanvas===decoded && decoded===reg.getIcon('ama10_hair'),
      ftxBypass:await loadStaticFtxIconCanvas('ama10_hair')===null, opaque,bright,transparent};
  });
  console.log('AMA-10 icon:',result);
  assert.equal(result.url,'/ui/ama10_hair.svg');
  assert.equal(result.imgPath,result.url);
  assert.equal(result.imageTag,'IMG');
  assert.equal(result.width,128);
  assert.equal(result.height,128);
  assert.ok(result.sameCanvas && result.ftxBypass);
  assert.ok(result.opaque>150 && result.opaque<1200 && result.bright>100 && result.transparent>15000);
  console.log('SVG native image, shared canvas and transparent white hair passed.');
}finally{await browser?.close();await server.close();}