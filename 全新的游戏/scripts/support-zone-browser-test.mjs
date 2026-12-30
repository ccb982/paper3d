import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const chrome=[process.env.CHROME_PATH,path.join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-support-zone-test',server:{host:'127.0.0.1',port:5437,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox','--window-size=1100,700'],protocolTimeout:240000});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1100,height:700});
 await page.goto('http://127.0.0.1:5437/studio-vfx-check.html?verify=1',{waitUntil:'domcontentloaded',timeout:90000});
 await page.waitForFunction(()=>!!document.body.dataset.fxQa,{timeout:120000});
 const qa=await page.evaluate(()=>({qa:document.body.dataset.fxQa,shader:document.body.dataset.shaderErrors,status:document.querySelector('#status')?.textContent}));
 assert.equal(qa.qa,'passed',JSON.stringify(qa));assert.equal(qa.shader,'0');console.log(qa);
 const field=await page.evaluate(async()=>{
   const THREE=await import('/node_modules/three/build/three.module.js');
   const {FxRuntime}=await import('/src/fx/index.ts');
   const {SupportZoneEffects}=await import('/src/services/fx/SupportZoneEffects.ts');
   const {shipAllySupport,RELAY_SUPPORT_RADIUS}=await import('/src/systems/ally/AllyProgression.ts');
   const scene=new THREE.Scene();scene.background=new THREE.Color('#252d31');
   const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
   renderer.setSize(1000,640);document.body.append(renderer.domElement);
   const camera=new THREE.PerspectiveCamera(56,1000/640,.1,300);camera.position.set(10,84,87);camera.lookAt(6,0,0);camera.updateMatrixWorld();
   let bad=0;renderer.debug.onShaderError=()=>bad++;
   const height=(x,z)=>3.7*Math.sin(x*.075)*Math.cos(z*.06)+.032*x;
   const plane=new THREE.PlaneGeometry(180,150,90,75);plane.rotateX(-Math.PI/2);
   const pos=plane.getAttribute('position');for(let i=0;i<pos.count;i++)pos.setY(i,height(pos.getX(i),pos.getZ(i)));plane.computeVertexNormals();
   const ground=new THREE.Mesh(plane,new THREE.MeshBasicMaterial({color:'#53635b'}));scene.add(ground);
   const cloudData=new Uint8Array(64*64*4);for(let y=0;y<64;y++)for(let x=0;x<64;x++)cloudData[(y*64+x)*4+3]=Math.max(0,Math.min(255,124+70*Math.sin(x*.21)*Math.cos(y*.3)+42*Math.sin(x*.52+y*.47)));
   const cloud=new THREE.DataTexture(cloudData,64,64);cloud.needsUpdate=true;cloud.minFilter=THREE.LinearFilter;cloud.magFilter=THREE.LinearFilter;
   const fx=new FxRuntime({scene,renderer,studioViewportHeight:()=>640,studioCloud:()=>({current:cloud,previous:cloud,blend:1})});
   let tech=[],active=true,centers=[{id:'ship',position:{x:-25,y:height(-25,0),z:0}},{id:'relay',position:{x:44,y:height(44,-8),z:-8}}],queries=0;
   const zones=new SupportZoneEffects(fx,()=>active?centers.map(c=>({...c,radius:c.id==="ship"?shipAllySupport(tech,0).radius:RELAY_SUPPORT_RADIUS})):null,(x,z)=>{queries++;return height(x,z)});
   const gl=renderer.getContext();const get=()=>{renderer.render(scene,camera);const p=new Uint8Array(1000*640*4);gl.readPixels(0,0,1000,640,gl.RGBA,gl.UNSIGNED_BYTE,p);return p};
   const base=get();fx.update(.3,camera);fx.update(.3,camera);const pixels=get();
   let changed=0;for(let i=0;i<pixels.length;i+=4)if(pixels[i]-base[i]>7)changed++;
   const draws=renderer.info.render.calls;
   const rings=()=>scene.children.filter(g=>g.isGroup&&g.visible&&g.children.some(m=>m.visible&&m.material?.uniforms?.uKind?.value===1));
   const initial=rings().map(g=>({radius:g.scale.x,projected:g.children.some(m=>m.visible&&Array.from(m.geometry.getAttribute('position').array).some((v,i)=>i%3===2&&Math.abs(v)>.001))}));
   camera.position.set(12,27,95);camera.lookAt(6,3,0);camera.updateMatrixWorld();
   fx.update(.3,camera);const volume=get();
   const image=renderer.domElement.toDataURL('image/png');
   const heights=[];
   for(const group of rings())for(const mesh of group.children)if(mesh.visible&&mesh.material.uniforms.uKind.value===1){
     const rig=mesh.geometry.getAttribute('aRig2');
     heights.push({mode:rig.getW(0),height:rig.getX(0)*group.scale.x,triangles:mesh.geometry.drawRange.count/3});
     rig.setX(0,0);rig.needsUpdate=true;
   }
   const flat=get();let verticalPixels=0;
   for(let i=0;i<volume.length;i+=4)if(volume[i]-flat[i]>4)verticalPixels++;
   for(const group of rings())for(const mesh of group.children)if(mesh.visible&&mesh.material.uniforms.uKind.value===1){
     const rig=mesh.geometry.getAttribute('aRig2');rig.setX(0,.26);rig.needsUpdate=true;
   }
   camera.position.set(10,84,87);camera.lookAt(6,0,0);camera.updateMatrixWorld();
   fx.update(7,camera);get();const sustained=rings().length;
   tech=['cargo'];fx.update(.3,camera);fx.update(.3,camera);get();const expanded=rings().map(g=>g.scale.x);
   centers=centers.slice(1);fx.update(.3,camera);fx.update(.3,camera);get();const removed=rings().length;
   active=false;fx.update(.3,camera);fx.update(.3,camera);get();const hidden=rings().length;
   zones.dispose();fx.dispose();renderer.dispose();plane.dispose();ground.material.dispose();cloud.dispose();
   return {bad,changed,draws,initial,sustained,expanded,removed,hidden,queries,heights,verticalPixels,image};
 });
 assert.equal(field.bad,0);assert.equal(field.initial.length,2);assert.deepEqual(field.initial.map(r=>r.radius).sort((a,b)=>a-b),[10,35]);assert.ok(field.initial.every(r=>r.projected));
 assert.ok(field.changed>1500,JSON.stringify({...field,image:undefined}));assert.equal(field.draws,3);assert.ok(field.verticalPixels>300,JSON.stringify({...field,image:undefined}));assert.ok(field.heights.every(h=>h.mode===2&&h.height>2&&h.triangles<=896));
 assert.ok(field.heights.some(h=>h.height>8)&&field.heights.some(h=>h.height>2&&h.height<3));
 assert.equal(field.sustained,2);assert.deepEqual(field.expanded.sort((a,b)=>a-b),[10,39]);assert.equal(field.removed,1);assert.equal(field.hidden,0);
 const shot=path.join(os.tmpdir(),'support-zone-volume.png');writeFileSync(shot,Buffer.from(field.image.split(',')[1],'base64'));
 delete field.image;console.log('PASS',field,'SCREENSHOT',shot);assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
