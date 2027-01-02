import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-plant-relief-test',plugins:[{name:'plant-relief',configureServer(s){s.middlewares.use('/plant-relief',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{background:#18242d;color:#e4ecef;font:15px system-ui;margin:10px}section{display:flex;gap:6px}figure{margin:0;text-align:center}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5621,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1250,height:680});await page.goto('http://127.0.0.1:5621/plant-relief');
 const result=await page.evaluate(async()=>{
   const [THREE,root,{FtxAsset},{updatePlantReliefLight},{compositeFrameToCanvas}]=await Promise.all([import('/test-three.js'),import('/src/services/map/decor/MapEntityDecorBase.ts'),import('/src/vendor/player/FtxAsset.ts'),import('/src/services/render/PlantRelief.ts'),import('/src/fx/tex/ftxComposite.ts'),import('/src/services/map/decor/CollectibleProps.ts')]);
   const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});renderer.setSize(300,300);
   const gl=renderer.getContext(),storage=[];const originalStorage=gl.texStorage3D.bind(gl);
   gl.texStorage3D=(...args)=>{storage.push(args);return originalStorage(...args);};
   const scene=new THREE.Scene();scene.background=new THREE.Color('#2b3b45');root.attachPlantBatchRoot(scene);
   const camera=new THREE.OrthographicCamera(-2.3,2.3,2.3,-2.3,.1,200);
   const items=[['herb_grass','草'],['flower_bloom','花'],['berry_bush','浆果丛'],['young_tree','树']];
   const rows=[0,1].map(on=>{const h=document.createElement('h2');h.textContent=on?'FTX RESIDUAL / REAL-TIME LIGHTING':'FILTERED ALBEDO / NO RELIEF';document.body.append(h);const row=document.createElement('section');document.body.append(row);return row;});
   const read=()=>{renderer.render(scene,camera);let p=new Uint8Array(300*300*4);gl.readPixels(0,0,300,300,gl.RGBA,gl.UNSIGNED_BYTE,p);return p;};const records=[];let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const origCamera=new THREE.Vector3(4,2.0,7);
   updatePlantReliefLight({dir:{x:.65,y:.55,z:.52},daylight:1,intensityScale:1});
   for(const [i,[key,name]] of items.entries()){
     const asset=await FtxAsset.load(encodeURI('/textures/'+name+'.ftx3.gz'),{baseFormat:'u8'});
     root.setPropAtlas(key,asset);
     const def=root.mapDecorByKey(key),plan={propKey:key,x:0,y:0,z:0,rotY:.28,scale:1.25,variant:0};
     const layer=root.buildPropLayer([plan],{cx:0,cz:0,originX:0,originZ:0,planIdx:[i]});
     const mesh=scene.getObjectByName('plantBatch:'+key),m=mesh.material,tex=m.uniforms.uMap.value,res=m.uniforms.uPlantResidual.value;
     const W=tex.image.width,H=tex.image.height,RW=res.image.width,RH=res.image.height;let mismatches=0,nonNeutral=0,maxDelta=0,alphaMismatch=0,originalGrain=0,filteredGrain=0;
     for(let f=0;f<res.image.depth;f++){
       const canvas=compositeFrameToCanvas(asset,f),pix=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,src=asset.getResidualTexture(f).image.data;
       if(canvas.width!==W||canvas.height!==H)throw Error('frame size mismatch');
       for(let y=0;y<H;y++)for(let x=0;x<W;x++){
         const srcI=(y*W+x)*4,dst=f*W*H+(H-1-y)*W+x;
         if(pix[srcI+3]!==tex.image.data[dst*4+3])alphaMismatch++;
         if(x+1<W&&pix[srcI+3]>=128&&pix[srcI+7]>=128){
           for(let k=0;k<3;k++){
             originalGrain+=Math.abs(pix[srcI+k]-pix[srcI+4+k]);
             filteredGrain+=Math.abs(tex.image.data[dst*4+k]-tex.image.data[(dst+1)*4+k]);
           }
         }
       }
       for(let y=0;y<RH;y++)for(let x=0;x<RW;x++){
         let sum=0,n=0;
         for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
           const sx=x*2+dx,sy=y*2+dy;if(sx>=W||sy>=H)continue;
           const srcI=(sy*W+sx)*4;sum+=pix[srcI+3]>=128?src[srcI+2]:128;n++;
         }
         const expect=Math.round(sum/n),dst=f*RW*RH+(RH-1-y)*RW+x;
         if(res.image.data[dst]!==expect)mismatches++;
         const d=Math.abs(expect-128);if(d>1)nonNeutral++;maxDelta=Math.max(maxDelta,d);
       }
     }
     const target=new THREE.Vector3(0,root.plantHeight(def,plan)*.43,0);
     let half=Math.max(.75,root.plantHeight(def,plan)*.58);camera.left=-half;camera.right=half;camera.top=half;camera.bottom=-half;camera.updateProjectionMatrix();
     camera.position.copy(origCamera).add(target);camera.lookAt(target);camera.updateMatrixWorld();
     mesh.visible=false;const background=read();mesh.visible=true;
     const strength=m.uniforms.uPlantReliefStrength.value;
     let before,after;
     for(let on=0;on<=1;on++){
       m.uniforms.uPlantReliefStrength.value=on?strength:0;const pixels=read();
       if(on)after=pixels;else before=pixels;
       const figure=document.createElement('figure'),c=document.createElement('canvas');c.width=c.height=300;c.getContext('2d').drawImage(renderer.domElement,0,0);figure.append(c);const caption=document.createElement('figcaption');caption.textContent=key;figure.append(caption);rows[on].append(figure);
     }
     function difference(a,b,background){
       let occupied=0,changed=0,coverage=0,max=0;
       for(let j=0;j<a.length;j+=4){
         const diff=(p,q)=>Math.abs(p[j]-q[j])+Math.abs(p[j+1]-q[j+1])+Math.abs(p[j+2]-q[j+2]);
         const x=diff(a,background)>2,y=diff(b,background)>2;
         if(x||y)occupied++;if(x!==y)coverage++;const d=diff(a,b);if(d>5)changed++;max=Math.max(max,d);
       }return {occupied,changed,coverage,max};
     }
     const near=difference(before,after,background);
     // Use a perspective camera, not an orthographic close-up, at normal
     // gameplay distances. Also rotate the real directional-light input.
     const gameCam=new THREE.PerspectiveCamera(55,1,.1,200),dir=origCamera.clone().normalize();
     const readGame=()=>{renderer.render(scene,gameCam);const px=new Uint8Array(300*300*4);gl.readPixels(0,0,300,300,gl.RGBA,gl.UNSIGNED_BYTE,px);return px;};
     const gameplay=[];
     for(const distance of [15,25]){
       gameCam.position.copy(dir).multiplyScalar(distance).add(target);gameCam.lookAt(target);gameCam.updateMatrixWorld();
       mesh.visible=false;const sky=readGame();mesh.visible=true;
       m.uniforms.uPlantReliefStrength.value=0;const a=readGame();
       m.uniforms.uPlantReliefStrength.value=strength;const b=readGame();
       updatePlantReliefLight({dir:{x:-.72,y:.57,z:.40},daylight:1,intensityScale:1});const rotated=readGame();
       updatePlantReliefLight({dir:{x:.65,y:.55,z:.52},daylight:1,intensityScale:1});
       gameplay.push({distance,...difference(a,b,sky),directionChange:difference(b,rotated,sky).changed});
     }

     // Hold the sun fixed and orbit the *real camera*. For each view compare
     // exactly the same pixels with reflection on/off, isolating specular
     // changes from projected area and diffuse texture changes.
     const viewResponse=[],viewShots=[];
     const sheen=m.uniforms.uPlantSheen.value;
     for(const angle of [-150,-100,-50,0,50,100,150]){
       const a=angle*Math.PI/180;
       camera.position.set(Math.sin(a)*8,2.8,Math.cos(a)*8).add(target);
       camera.lookAt(target);camera.updateMatrixWorld();
       mesh.visible=false;const sky=read();mesh.visible=true;
       m.uniforms.uPlantSheen.value=0;const matte=read();
       m.uniforms.uPlantSheen.value=sheen;const glossy=read();
       let sum=0,occupied=0,changed=0;
       for(let j=0;j<glossy.length;j+=4){
         const d=Math.abs(matte[j]-sky[j])+Math.abs(matte[j+1]-sky[j+1])+Math.abs(matte[j+2]-sky[j+2]);
         if(d<=2)continue;
         occupied++;const gain=(glossy[j]-matte[j]+glossy[j+1]-matte[j+1]+glossy[j+2]-matte[j+2])/3;
         sum+=gain;if(gain>5)changed++;
       }
       viewResponse.push({angle,mean:sum/Math.max(1,occupied),changed,occupied});
       const shot=document.createElement('canvas');shot.width=shot.height=300;shot.getContext('2d').drawImage(renderer.domElement,0,0);viewShots.push(shot);
     }
     const low=viewResponse.reduce((a,b)=>a.mean<b.mean?a:b),high=viewResponse.reduce((a,b)=>a.mean>b.mean?a:b);
     if(i===0||i===3){
       const title=document.createElement('h2');title.textContent=key+' / SAME SUN, DIFFERENT VIEWPOINT';document.body.append(title);
       const row=document.createElement('section');document.body.append(row);
       for(const v of [low,high]){const f=document.createElement('figure');f.append(viewShots[viewResponse.indexOf(v)]);const c=document.createElement('figcaption');c.textContent=v.angle+'° / reflection +'+v.mean.toFixed(1);f.append(c);row.append(f);}
     }
     // Keep viewing direction and projected size unchanged; only distance crosses the LOD cutoff.
     camera.position.copy(origCamera).multiplyScalar(7).add(target);camera.lookAt(target);camera.updateMatrixWorld();
     m.uniforms.uPlantReliefStrength.value=0;const farBefore=read();m.uniforms.uPlantReliefStrength.value=strength;const farAfter=read();
     const far=difference(farBefore,farAfter,background);
     records.push({key,W,H,RW,RH,frames:res.image.depth,nonNeutral,maxDelta,mismatches,alphaMismatch,grainRatio:filteredGrain/Math.max(1,originalGrain),viewResponse,reflectionRange:high.mean-low.mean,near,far,gameplay,format:res.format,bytes:res.image.data.byteLength,atlasBytes:tex.image.data.byteLength,calls:renderer.info.render.calls});
     layer.traverse(o=>o.userData.decorDispose?.());mesh.visible=false;asset.dispose();
   }
   // Production bake and ChunkManager light sampler: a tall terrain wall
   // shades the first coordinate, while the other plant is exposed.
   const [{bakeChunkMaps,cacheChunkMaps,chunkLightSampler},{ChunkManager},{RasterMap},{tileById},{SunCycle}]=await Promise.all([
     import('/src/services/map/ChunkAppearance.ts'),import('/src/services/map/ChunkManager.ts'),
     import('/src/services/map/RasterMap.ts'),import('/src/services/map/Tiles.ts'),import('/src/services/render/SunCycle.ts')]);
   const map=new RasterMap(17451);map.ensureData(0,0);
   const flat=tileById(0),height=(x,z)=>x<18&&x>0&&z>=34&&z<=38?14:0;
   const maps=bakeChunkMaps({worldSeed:map.worldSeed,heightAt:height,surfaceHeightAt:height,tileDefAt:()=>flat},0,0);
   cacheChunkMaps(map.worldSeed,0,0,maps);
   const ground=chunkLightSampler(maps),shade=ground(8,30),sunlit=ground(35,30);
   const cd=map.getChunkData(0,0);cd.caveCap=new Float32Array(225).fill(NaN);cd.building=undefined;
   const roofIndex=Math.floor(30/4)*15+Math.floor(35/4);
   const host={raster:map,isPropGone:()=>false,crystalRemovedOf:()=>()=>0};
   const sampler=()=>ChunkManager.prototype.plantLightSampler.call(host,0,0);
   const asset=await FtxAsset.load(encodeURI('/textures/树.ftx3.gz'),{baseFormat:'u8'});root.setPropAtlas('young_tree',asset);
   const def=root.mapDecorByKey('young_tree'),targetHeight=3;
   const make=(x)=>{const p={propKey:'young_tree',x,y:0,z:30,rotY:.28,scale:1,variant:0};p.scale=targetHeight/root.plantHeight(def,p);return ChunkManager.prototype.buildDressedProps.call({...host,plantLightSampler:sampler},0,0,{props:[p]});};
   const lightMesh=scene.getObjectByName('plantBatch:young_tree');lightMesh.visible=true;
   const setView=x=>{const t=new THREE.Vector3(x,targetHeight*.43,30);camera.left=-2;camera.right=2;camera.top=2;camera.bottom=-2;camera.updateProjectionMatrix();camera.position.copy(origCamera).add(t);camera.lookAt(t);camera.updateMatrixWorld();};
   const imageMean=()=>{lightMesh.visible=false;const bg=read();lightMesh.visible=true;const pixels=read();let n=0,sum=0;for(let j=0;j<pixels.length;j+=4){if(Math.abs(pixels[j]-bg[j])+Math.abs(pixels[j+1]-bg[j+1])+Math.abs(pixels[j+2]-bg[j+2])<2)continue;n++;sum+=.2126*pixels[j]+.7152*pixels[j+1]+.0722*pixels[j+2];}return sum/n;};
   const slotLight=()=>{const a=lightMesh.geometry.getAttribute('aPlantLight'),slot=Array.from({length:lightMesh.count},(_,j)=>j).find(j=>lightMesh.instanceMatrix.array[j*16+5]>0);return [a.getX(slot),a.getY(slot)];};
   const title=document.createElement('h2');title.textContent='BAKED TERRAIN LIGHT / ROOF / TIME OF DAY';document.body.append(title);
   const row=document.createElement('section');document.body.append(row);
   function capture(label){const lum=imageMean(),light=slotLight(),f=document.createElement('figure'),c=document.createElement('canvas');c.width=c.height=300;c.getContext('2d').drawImage(renderer.domElement,0,0);f.append(c);const caption=document.createElement('figcaption');caption.textContent=label+' / '+lum.toFixed(1);f.append(caption);row.append(f);return {lum,light};}
   updatePlantReliefLight({dir:{x:.65,y:.55,z:.52},daylight:1,intensityScale:1});
   let layer=make(8);setView(8);const shadow=capture('Terrain shadow');layer.traverse(o=>o.userData.decorDispose?.());
   layer=make(35);setView(35);const daylight=capture('Open daylight');
   cd.caveCap[roofIndex]=9;root.refreshPlantChunkLighting(0,0,sampler());const roof=capture('Under roof');
   cd.caveCap[roofIndex]=NaN;root.refreshPlantChunkLighting(0,0,sampler());const restored=imageMean();
   const cycle=new SunCycle();cycle.reset(0);updatePlantReliefLight(cycle.current,cycle.moon);const night=capture('Midnight');
   const lightCheck={shade,sunlit,shadow,daylight,roof,restored,night};
   layer.traverse(o=>o.userData.decorDispose?.());asset.dispose();
   const uploads=storage.filter(x=>x[0]===gl.TEXTURE_2D_ARRAY&&x[2]===gl.R8).length;
   return {records,uploads,lightCheck,shaderErrors,glError:gl.getError(),redFormat:THREE.RedFormat};
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/plant-ftx-relief.png',fullPage:true});console.log(JSON.stringify(result,null,2));
 assert.deepEqual(errors,[]);assert.equal(result.shaderErrors,0);
 const l=result.lightCheck;assert.ok(l.shade[0]<.3&&l.sunlit[0]>.9,JSON.stringify(l));
 assert.ok(l.shadow.lum<l.daylight.lum*.8&&l.roof.lum<l.daylight.lum*.5&&l.night.lum<l.daylight.lum*.65,JSON.stringify(l));
 assert.ok(Math.abs(l.restored-l.daylight.lum)<1,JSON.stringify(l));
assert.equal(result.glError,0);assert.equal(result.uploads,4);
 for(const r of result.records){assert.equal(r.mismatches,0);assert.equal(r.alphaMismatch,0);assert.ok(r.grainRatio<.96,JSON.stringify(r));assert.ok(r.reflectionRange>5,JSON.stringify(r));assert.equal(r.format,result.redFormat);assert.equal(r.bytes*16,r.atlasBytes);assert.ok(r.nonNeutral>100);assert.ok(r.near.changed>15,JSON.stringify(r));assert.ok(r.gameplay[0].changed>3&&r.gameplay[0].directionChange>3,JSON.stringify(r));assert.equal(r.near.coverage,0);assert.equal(r.far.changed,0);assert.equal(r.calls,1);}
 console.log('PASS four real FTX atlases, original alpha, single R8 residual, actual view-dependent reflection, filtered albedo, far cutoff and unchanged draw count');
}finally{await browser?.close();await server.close();}
