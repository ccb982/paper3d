import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-plant-fracture-test',plugins:[{name:'plant-fracture',configureServer(s){s.middlewares.use('/plant-fracture',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{background:#17232b;color:#e4ecef;font:15px system-ui;margin:10px}section{display:flex;gap:8px}figure{margin:0;text-align:center}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5622,strictPort:true,hmr:false,watch:null}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1440,height:850});await page.goto('http://127.0.0.1:5622/plant-fracture');
 const result=await page.evaluate(async()=>{
   const [THREE,root,{FtxAsset},{setSimNow},{plantMotionProfile},{plantFractureSlices,PLANT_FRAGMENT_LIFETIME,PLANT_FRACTURE_MASK_GLSL},{ChunkManager},{RasterMap},{PlantEnvironment}]=await Promise.all([import('/test-three.js'),import('/src/services/map/decor/MapEntityDecorBase.ts'),import('/src/vendor/player/FtxAsset.ts'),import('/src/services/SimClock.ts'),import('/src/services/render/PlantMotion.ts'),import('/src/services/render/PlantFracture.ts'),import('/src/services/map/ChunkManager.ts'),import('/src/services/map/RasterMap.ts'),import('/src/services/map/decor/PlantEnvironment.ts'),import('/src/services/map/decor/CollectibleProps.ts')]);
   const scene=new THREE.Scene(),renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});renderer.setSize(350,290);scene.background=new THREE.Color('#30434e');
   const camera=new THREE.OrthographicCamera(-5.8,5.8,4.8,-4.8,.1,100);camera.position.set(9,5,16);camera.lookAt(0,2.6,0);camera.updateMatrixWorld();
   root.attachPlantBatchRoot(scene);
   const gl=renderer.getContext(),read=()=>{renderer.render(scene,camera);const px=new Uint8Array(350*290*4);gl.readPixels(0,0,350,290,gl.RGBA,gl.UNSIGNED_BYTE,px);return px;};
   let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
   const rows=[0,1].map(tree=>{const h=document.createElement('h2');h.textContent=tree?'TREE / FINAL HARVEST':'BERRY / BLAST';document.body.append(h);const row=document.createElement('section');document.body.append(row);return row;});
   const snap=(row,label)=>{const fig=document.createElement('figure'),c=document.createElement('canvas');c.width=350;c.height=290;c.getContext('2d').drawImage(renderer.domElement,0,0);fig.append(c);const cap=document.createElement('figcaption');cap.textContent=label;fig.append(cap);row.append(fig);};
   const compare=(a,b)=>{let n=0;for(let i=0;i<a.length;i+=4)if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>9)n++;return n;};
   const motion=['herb_grass','flower_bloom','berry_bush','young_tree'].map(key=>({key,...plantMotionProfile(key)}));
   const slices=motion.map(({key})=>{const a=plantFractureSlices(key,127),b=plantFractureSlices(key,128);return {key,count:a.length,area:a.reduce((n,r)=>n+r[2]*r[3],0),random:JSON.stringify(a)!==JSON.stringify(b),inside:a.every(r=>r.every(x=>x>=0)&&r[0]+r[2]<=1.000001&&r[1]+r[3]<=1.000001)};});
   // GPU mask test: unique full coverage when every fragment is unseparated;
   // a single piece must differ materially from the straight original box.
   const cutScene=new THREE.Scene(),cutCamera=new THREE.Camera();
   cutScene.background=new THREE.Color(0);
   const cutGeo=new THREE.PlaneGeometry(2,2);
   const sourceSlices=plantFractureSlices('young_tree',127);
   const shaders=[];
   for(const rect of sourceSlices){
     const material=new THREE.ShaderMaterial({uniforms:{uRect:{value:new THREE.Vector4(...rect)}},transparent:true,blending:THREE.AdditiveBlending,depthWrite:false,depthTest:false,
       vertexShader:'uniform vec4 uRect; varying vec4 vCutRect; varying float vCutSeed; varying vec2 p; void main(){vCutRect=uRect;vCutSeed=.45;p=uv;gl_Position=vec4(position.xy,0.,1.);}',
       fragmentShader:PLANT_FRACTURE_MASK_GLSL+'varying vec2 p; void main(){if(!plantFractureInside(p))discard;gl_FragColor=vec4(vec3(8./255.),1.);}'});
     const mesh=new THREE.Mesh(cutGeo,material);shaders.push(mesh);cutScene.add(mesh);
   }
   const readCuts=()=>{renderer.render(cutScene,cutCamera);const a=new Uint8Array(350*290*4);gl.readPixels(0,0,350,290,gl.RGBA,gl.UNSIGNED_BYTE,a);return a;};
   const allCuts=readCuts();let gap=0,overlap=0;
   for(let i=0;i<allCuts.length;i+=4){if(allCuts[i]<7)gap++;if(allCuts[i]>9)overlap++;}
   for(let i=1;i<shaders.length;i++)shaders[i].visible=false;
   const one=readCuts(),r=sourceSlices[0];let jagged=0;
   for(let y=0;y<290;y++)for(let x=0;x<350;x++){const u=(x+.5)/350,v=(y+.5)/290,rect=u>=r[0]&&u<r[0]+r[2]&&v>=r[1]&&v<r[1]+r[3];if((one[(y*350+x)*4]>0)!==rect)jagged++;}
   for(const mesh of shaders){mesh.material.dispose();mesh.removeFromParent();}cutGeo.dispose();
   const maskCheck={gap,overlap,jagged};
   let minWidth=1,minHeight=1;for(const {key} of motion)for(let seed=0;seed<1024;seed++)for(const v of plantFractureSlices(key,seed)){minWidth=Math.min(minWidth,v[2]);minHeight=Math.min(minHeight,v[3]);}
   maskCheck.minWidth=minWidth;maskCheck.minHeight=minHeight;
   const records=[];let trunkMotion=null;
   for(const [j,[key,name]] of [['berry_bush','浆果丛'],['young_tree','树']].entries()){
     const asset=await FtxAsset.load(encodeURI('/textures/'+name+'.ftx3.gz'),{baseFormat:'u8'});root.setPropAtlas(key,asset);
     const p={propKey:key,x:0,y:0,z:0,rotY:.15,scale:1.2,variant:0};
     const h=root.plantHeight(root.mapDecorByKey(key),p),planIndex=j+1;
     const layer=root.buildPropLayer([p],{cx:0,cz:0,originX:0,originZ:0,planIdx:[planIndex]});
     const standing=scene.getObjectByName('plantBatch:'+key);
     // A horizontal camera makes the lower rigid trunk and moving crown
     // distinguishable in a real pixel A/B, without projection overlap.
     const sink=root.mapDecorByKey(key).geometry.params.groundSink??.15;
     const centerY=h*.42,half=Math.max(2,h*.63);
     camera.left=-half*350/290;camera.right=half*350/290;camera.top=half;camera.bottom=-half;
     camera.position.set(0,centerY,12);camera.lookAt(0,centerY,0);camera.updateProjectionMatrix();camera.updateMatrixWorld();
     if(j===1){
       setSimNow(8);const a=read();setSimNow(9.35);const b=read();
       const bottomRow=Math.floor(((h*(.40-sink)-centerY)/half*.5+.5)*290);
       let lower=0,upper=0;
       for(let i=0;i<a.length;i+=4){const delta=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);if(delta>4){if(Math.floor(i/4/350)<bottomRow)lower++;else upper++;}}
       trunkMotion={lower,upper,bottomRow};
     }
     // Three-quarter game view for the fall sequence.
     camera.position.set(9,centerY+2.4,16);camera.lookAt(0,centerY,0);camera.updateMatrixWorld();
     setSimNow(10);const before=read();snap(rows[j],'standing');
     // The same production material's species profile controls all wind and impact response.
     const liveProfile=standing.material.uniforms.uPlantFlex.value.toArray();
     const map=new RasterMap(715);map.beginDay(1);let harvested=false;
     if(j===1){
       // Real cap/harvest entry, only unrelated chunk rebuild plumbing stubbed.
       const cm=Object.assign(Object.create(ChunkManager.prototype),{raster:map,meshes:new Map([[33558528,new THREE.Group()]])});
       cm.teardownPropsOnly=()=>layer.traverse(o=>o.userData.decorDispose?.());cm.resnapProps=()=>{};
       harvested=cm.advanceCollectible(0,0,planIndex,1)&&map.isPropHarvested(0,0,planIndex);
       // In case the constructed key differs, remove the now logically harvested plant.
       layer.traverse(o=>o.userData.decorDispose?.());
     }else{
       const prop={...p,key,cx:0,cz:0,index:planIndex,h};
       const registry=new Map([[33558528,[prop]]]);
       // Use real logical environment blast to create the fragments, with actual chunk key.
       const {chunkKeyOf}=await import('/src/services/map/RasterMap.ts');registry.clear();registry.set(chunkKeyOf(0,0),[prop]);
       const veg=new PlantEnvironment(scene,map,registry);veg.attach(prop);veg.blast({x:-.2,y:0,z:0,radius:3});
       harvested=map.plantDamage.damage(prop)===1;layer.traverse(o=>o.userData.decorDispose?.());
     }
     const pieces=scene.getObjectByName('plantFragments:'+key);if(!pieces)throw Error('missing fragments '+key);
     const originalAtlas=pieces.material.uniforms.uMap.value===standing.material.uniforms.uMap.value,originalResidual=pieces.material.uniforms.uPlantResidual.value===standing.material.uniforms.uPlantResidual.value;
     const count=pieces.count,pose0=read();setSimNow(10.48);root.tickPlantFractures();const pose1=read();snap(rows[j],'0.48 s');setSimNow(11.12);root.tickPlantFractures();const pose2=read();snap(rows[j],'1.12 s');setSimNow(13);root.tickPlantFractures();read();snap(rows[j],'expired');
     records.push({key,harvested,liveProfile,count,originalAtlas,originalResidual,motion1:compare(pose0,pose1),motion2:compare(pose1,pose2),retired:pieces.count===0&&!pieces.visible});
     root.resetPlantFractures();asset.dispose();
   }
   return {motion,slices,records,trunkMotion,maskCheck,shaderErrors,glError:gl.getError()};
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/plant-fracture.png',fullPage:true});console.log(JSON.stringify(result,null,2));assert.deepEqual(errors,[]);assert.equal(result.shaderErrors,0);assert.equal(result.glError,0);
 for(const s of result.slices){assert.ok(s.random&&s.inside&&Math.abs(s.area-1)<1e-5);}
 assert.ok(result.maskCheck.gap<=2&&result.maskCheck.overlap<=2&&result.maskCheck.jagged>40&&result.maskCheck.minWidth>.044&&result.maskCheck.minHeight>.076,JSON.stringify(result.maskCheck));
 assert.ok(result.trunkMotion.lower<=2&&result.trunkMotion.upper>10,JSON.stringify(result.trunkMotion));
 const tree=result.motion.find(p=>p.key==='young_tree');assert.ok(tree.start>=.4&&tree.sway<.025&&tree.gust<.12);
 for(const r of result.records){assert.ok(r.harvested&&r.originalAtlas&&r.originalResidual&&r.count>=20&&r.motion1>25&&r.motion2>25&&r.retired,JSON.stringify(r));}
 console.log('PASS species-specific motion, random partition coverage, real harvest/blast entry, shared FTX and animated fragment pool retirement');
}finally{await browser?.close();await server.close();}
