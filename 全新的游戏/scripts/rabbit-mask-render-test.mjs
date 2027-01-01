import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-rabbit-mask-test',server:{host:'127.0.0.1',port:5596,strictPort:true,hmr:false,watch:null},plugins:[{name:'mask-test',configureServer(s){s.middlewares.use('/__mask',(_q,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><body style="margin:0;background:#474f58"></body>');});}}]});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:520,height:520});
 await page.goto('http://127.0.0.1:5596/__mask');
 const result=await page.evaluate(async()=>{
  const THREE=await import('/node_modules/three/build/three.module.js');
  const {FTXQuad}=await import('/src/services/render/FTXQuad.ts');
  const {EquipmentLayer}=await import('/src/systems/itemPlayback/EquipmentLayer.ts');
  const {loadFtxCached}=await import('/src/services/fx/AssetCache.ts');
  const {loadStaticItemIconCanvas}=await import('/src/services/item/ItemIconRegistry.ts');
  const {RABBIT_HEAD_ASSET,RABBIT_HEAD_REGION}=await import('/src/services/render/FtxRegion.ts');
  const scene=new THREE.Scene(),renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.setSize(520,520);scene.background=new THREE.Color(0x474f58);document.body.appendChild(renderer.domElement);
  const cam=new THREE.OrthographicCamera(-1.4,1.4,1.4,-1.4,.1,20);cam.position.z=7;cam.lookAt(0,0,0);
  const player=await loadFtxCached('/characters/protagonist/维维美.ftx3.gz',{baseFormat:'u8'});
  const quad=new FTXQuad(scene,player);quad.setFrameMapping({width:256,height:256},{x:0,y:0,w:256,h:256});quad.setAnchorBottom(false);quad.setScaleKeepAspect(2.4);quad.render({frameIndex:0});
  let front='前',frame='前0';const layer=new EquipmentLayer(scene,quad.meshObject,()=>front,()=>frame);
  const asset=await loadFtxCached(RABBIT_HEAD_ASSET);
  const canvas=await loadStaticItemIconCanvas('rabbit_mask');const d=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  let visible=0,clear=0;for(let i=3;i<d.length;i+=4){if(d[i]>127)visible++;else clear++;}
  renderer.render(scene,cam);const bare=renderer.domElement.toDataURL();
  await layer.apply(['rabbit_mask']);layer.update(0,cam);renderer.render(scene,cam);const equipped=renderer.domElement.toDataURL();
  const mesh=quad.meshObject.getObjectByName('equipment:rabbit_mask'),p=mesh.position.clone();
  let uvMin=1,uvMax=0;const uv=mesh.geometry.attributes.uv;for(let i=0;i<uv.count;i++){uvMin=Math.min(uvMin,uv.getY(i));uvMax=Math.max(uvMax,uv.getY(i));}
  const sameBase=mesh.material.uniforms.uBaseTexture.value===asset.getFramePair(0).base;
  const sameResidual=mesh.material.uniforms.uResidual.value===asset.getFramePair(0).residual;
  frame='前1';quad.render({frameIndex:1});layer.update(.1,cam);const diff=[mesh.position.x-p.x,mesh.position.y-p.y];
  front='后';layer.update(0,cam);const hidden=!mesh.visible;
  front='前';frame='前0';quad.render({frameIndex:0});layer.update(0,cam);renderer.render(scene,cam);
  window.__maskTest={renderer,layer,quad,scene,cam};
  return {size:[canvas.width,canvas.height],visible,clear,sameBase,sameResidual,UV:[uvMin,uvMax],diff,hidden,changed:bare!==equipped,triangles:mesh.geometry.index.count/3};
 });
 console.log(result);assert.deepEqual(errors,[]);assert.deepEqual(result.size,[114,94]);assert.ok(result.visible>4000&&result.clear>1000&&result.sameBase&&result.sameResidual&&result.hidden&&result.changed);assert.ok(result.UV[0]>.26&&result.UV[1]===1&&result.triangles>2);assert.ok(result.diff[0]>0&&result.diff[1]<0);
 await page.screenshot({path:join(process.env.TEMP,'rabbit-mask-render.png')});
 const removed=await page.evaluate(async()=>{const {layer,quad,renderer}=window.__maskTest;await layer.apply([]);const gone=!quad.meshObject.getObjectByName('equipment:rabbit_mask');layer.dispose();quad.dispose();renderer.dispose();return gone;});assert.ok(removed);console.log('PASS clipped original GPU FTX, icon, face motion, rear hide and removal');
}finally{await browser?.close();await server.close();}
