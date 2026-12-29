import assert from 'node:assert/strict';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
import {existsSync} from 'node:fs';
const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-tile-edge-qa',server:{host:'127.0.0.1',port:5443,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--disable-gpu-sandbox'],protocolTimeout:240000});
 for(const mobile of [false,true]){
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(mobile?{width:844,height:390,isMobile:true,hasTouch:true}:{width:1280,height:900});
  await page.goto('http://127.0.0.1:5443/terrain-material-check.html?touch='+Number(mobile),{waitUntil:'domcontentloaded',timeout:90000});
  await page.waitForFunction(()=>document.querySelector('#stats').textContent.includes('20'),{timeout:120000});
  await page.click('button[data-view="2"]');await page.waitForFunction(()=>document.querySelector('#stats').textContent.includes('远景'));
  assert.equal(await page.$eval('#error',e=>e.textContent),'');
  const result=await page.evaluate(async()=>{
   const THREE=await import('/node_modules/three/build/three.module.js');
   const {MATERIAL_GLSL}=await import('/src/services/map/TerrainMaterial.ts');
   const exact=MATERIAL_GLSL.slice(MATERIAL_GLSL.indexOf('float tileLineIntegral('),MATERIAL_GLSL.indexOf('// ==================== OKLab'));
   const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});
   let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const scene=new THREE.Scene(),cam=new THREE.OrthographicCamera(-.5,.5,.5,-.5,.1,100);cam.position.z=4;
   const mat=new THREE.ShaderMaterial({uniforms:{uDist:{value:5},uShift:{value:new THREE.Vector2()},uStretch:{value:new THREE.Vector2(1,1)}},
    vertexShader:'varying vec2 p; void main(){p=position.xy+.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:'varying vec2 p;uniform float uDist;uniform vec2 uShift,uStretch;'+exact+'void main(){float e=tileEdgeMask(p*uStretch+uShift,uDist);gl_FragColor=vec4(vec3(e),1.);}'});
   const g=new THREE.PlaneGeometry(1,1);scene.add(new THREE.Mesh(g,mat));
   function measure(n,dist,shift=0,stretchX=1,stretchY=1){
    renderer.setSize(n,n);mat.uniforms.uDist.value=dist;mat.uniforms.uShift.value.set(shift,shift*.67);mat.uniforms.uStretch.value.set(stretchX,stretchY);renderer.render(scene,cam);
    const buf=new Uint8Array(n*n*4);const gl=renderer.getContext();gl.readPixels(0,0,n,n,gl.RGBA,gl.UNSIGNED_BYTE,buf);
    let sum=0,max=0;for(let i=0;i<buf.length;i+=4){sum+=buf[i];max=Math.max(max,buf[i]);}
    return {mean:sum/n/n,max};
   }
   const near=measure(256,5),mid=[],grazing=[],far=[];
   for(let i=0;i<16;i++){
     mid.push(measure(32,26,i/512).mean);
     grazing.push(measure(64,26,i/512,1,4).mean);
     far.push(measure(64,45,i/512).max);
   }
   renderer.dispose();g.dispose();mat.dispose();
   return {near,midRange:[Math.min(...mid),Math.max(...mid)],grazingRange:[Math.min(...grazing),Math.max(...grazing)],farMax:Math.max(...far),shaderErrors};
  });
  assert.equal(result.shaderErrors,0);assert.ok(result.near.max>200);
  assert.ok(result.midRange[1]-result.midRange[0]<.35,JSON.stringify(result));assert.ok(result.grazingRange[1]-result.grazingRange[0]<.35,JSON.stringify(result));
  assert.equal(result.farMax,0);assert.deepEqual(errors,[]);
  console.log('PASS',mobile?'mobile':'desktop',result);await page.close();
 }
}finally{await browser?.close();await server.close();}
