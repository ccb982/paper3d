import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-terrain-gradient-test',plugins:[{name:'gradient-fixture',configureServer(s){s.middlewares.use('/gradient-fixture',(_req,res)=>{res.setHeader('content-type','text/html;charset=utf-8');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{background:#18232d;color:#dde8ef;font:14px system-ui;margin:10px}section{display:flex;gap:8px;flex-wrap:wrap}figure{margin:0;text-align:center}canvas{display:block}</style><body><section id="results"></section></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5620,strictPort:true,watch:null,hmr:false}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:1100,height:1050});
 await page.goto('http://127.0.0.1:5620/gradient-fixture');
 const records=[];
 for(const table of [false,true]){
 const r=await page.evaluate(async(table)=>{
  const [THREE,{TerrainMaterial,MATERIAL_GLSL,configureTerrainMaterialStorage},{buildTileRenderConfig},{allTiles},{prepareTerrainSurfaces,makeSurfaceTexture,SURFACE_LOD},{SURFACE_LAYERS,SURFACE_SIZE}]=await Promise.all([import('/test-three.js'),import('/src/services/map/TerrainMaterial.ts'),import('/src/services/map/TileRenderConfig.ts'),import('/src/services/map/Tiles.ts'),import('/src/services/map/TerrainSurface.ts'),import('/src/services/map/TerrainSurfaceCatalog.ts')]);
  await prepareTerrainSurfaces();
  const renderer=new THREE.WebGLRenderer({antialias:false,preserveDrawingBuffer:true});renderer.setSize(256,256);
  const gl=renderer.getContext(),storage=[],mips=[];
  const texStorage=gl.texStorage3D.bind(gl),gen=gl.generateMipmap.bind(gl);
  gl.texStorage3D=(...args)=>{storage.push(args);return texStorage(...args);};
  gl.generateMipmap=(target)=>{mips.push(target);return gen(target);};
  configureTerrainMaterialStorage(1024,table);const cfg=buildTileRenderConfig({blockTypes:new Uint8Array(225)});
  const tex=new THREE.DataTexture(new Uint8Array([255,255,255,255]),1,1);tex.needsUpdate=true;
  const prod=new TerrainMaterial(tex,tex,tex,cfg,true);
  const original=prod.uniforms.uSurfaces.value, uniform=prod.uniforms.uSurfaces;
  renderer.initTexture(original);
  const upload=storage.find(x=>x[0]===gl.TEXTURE_2D_ARRAY&&x[2]===gl.RG8&&x[3]===SURFACE_SIZE&&x[5]===SURFACE_LAYERS.length);
  const neutral=makeSurfaceTexture(new Uint8Array(SURFACE_LAYERS.length*2).fill(128),1);
  const test=new THREE.ShaderMaterial({defines:prod.defines,uniforms:{...prod.uniforms,uExtent:{value:4},uOrigin:{value:new THREE.Vector2(-1.75,-1.75)},uDistance:{value:4},uID:{value:0},uMode:{value:0}},
    vertexShader:'varying vec2 q; void main(){q=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:MATERIAL_GLSL+`
      uniform float uExtent,uDistance;
      uniform vec2 uOrigin;
      uniform int uID,uMode;
      varying vec2 q;
      // Numerical derivative is a reference for tests only, not in shipping terrain.
      float exactHeight(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);
      return mix(mix(h21(mod(i,4096.)),h21(mod(i+vec2(1.,0.),4096.)),u.x),mix(h21(mod(i+vec2(0.,1.),4096.)),h21(mod(i+1.,4096.)),u.x),u.y);}
      void main(){
        vec2 p=q*uExtent+uOrigin;
        if(uMode==2){float e=.005;vec2 g=analyticHeightGradient(p);vec2 finite=vec2(exactHeight(p+vec2(e,0.))-exactHeight(p-vec2(e,0.)),exactHeight(p+vec2(0.,e))-exactHeight(p-vec2(0.,e)))/(2.*e);gl_FragColor=vec4(abs(g-finite)*20.,0.,1.);return;}
        SurfaceSample s=terrainSurface(p,uID,uDistance);
        vec3 n=surfaceNormal(vec3(0.,1.,0.),s.slope,true);
        if(uMode==1){gl_FragColor=vec4(n*.5+.5,1.);return;}
        vec3 color=surfaceColor(vec4(matBase(uID).xyz,0.),s);
        float light=.34+.66*max(dot(n,normalize(vec3(.75,.35,.45))),0.);
        gl_FragColor=vec4(pow(max(color*light,vec3(0.)),vec3(1./2.2)),1.);
      }`});
  const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene(),camera=new THREE.Camera();scene.add(new THREE.Mesh(plane,test));let shaderErrors=0;renderer.debug.onShaderError=()=>shaderErrors++;
  const read=()=>{renderer.render(scene,camera);const data=new Uint8Array(256*256*4);gl.readPixels(0,0,256,256,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;};
  const normalDeviation=a=>{let n=0;for(let i=0;i<a.length;i+=4)if(Math.abs(a[i]-128)+Math.abs(a[i+2]-128)>5)n++;return n/(a.length/4);};
  const compare=(a,b)=>{let d=0;for(let i=0;i<a.length;i++)d=Math.max(d,Math.abs(a[i]-b[i]));return d;};
  const samples=[];
  for(const name of ['dirt','brick','wood','rock','sand','mud','ice','cement']){
    const tile=allTiles().find(t=>t.visual.material?.fnId===name);if(!tile)continue;
    test.uniforms.uID.value=tile.id;test.uniforms.uMode.value=1;
    test.uniforms.uExtent.value=4;test.uniforms.uDistance.value=4;const near=read();
    test.uniforms.uDistance.value=SURFACE_LOD.relief[1]+10;const far=read();
    test.uniforms.uDistance.value=4;test.uniforms.uExtent.value=256;const coarse=read();
    test.uniforms.uExtent.value=4;let noTextureDelta=null;
    if(name==='dirt'){uniform.value=neutral;const flat=read();uniform.value=original;noTextureDelta=compare(near,flat);}
    samples.push({name,near:normalDeviation(near),far:normalDeviation(far),coarse:normalDeviation(coarse),noTextureDelta});
    if(!table){test.uniforms.uMode.value=0;read();const f=document.createElement('figure'),c=document.createElement('canvas');c.width=c.height=256;c.getContext('2d').drawImage(renderer.domElement,0,0);f.append(c);const cap=document.createElement('figcaption');cap.textContent=name+' / procedural relief';f.append(cap);document.querySelector('#results').append(f);}
  }
  test.uniforms.uExtent.value=16;test.uniforms.uMode.value=2;const diff=read();let maxError=0;for(let i=0;i<diff.length;i+=4)maxError=Math.max(maxError,diff[i],diff[i+1]);
  const result={table,samples,shaderErrors,upload,generatedMip:mips.includes(gl.TEXTURE_2D_ARRAY),maxGradientError:maxError/(255*20),glError:gl.getError()};
  plane.dispose();test.dispose();prod.dispose();neutral.dispose();tex.dispose();cfg.tileIds.dispose();renderer.dispose();return result;
 },table);records.push(r);
 }
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/terrain-analytic-relief.png',fullPage:true});console.log(JSON.stringify(records,null,2));assert.deepEqual(errors,[]);
 for(const r of records){assert.equal(r.shaderErrors,0);assert.equal(r.glError,0);assert.ok(r.upload&&r.generatedMip);assert.ok(r.maxGradientError<.015,JSON.stringify(r));assert.ok(r.samples.every(s=>s.near>(s.name==='ice'?.025:.10)&&s.far===0&&s.coarse===0),JSON.stringify(r));assert.equal(r.samples.find(s=>s.name==='dirt').noTextureDelta,0);}
 console.log('PASS exact analytic derivative, RG8 upload/mips, texture-independent normals, distant/footprint fade, desktop and mobile table shaders');
}finally{await browser?.close();await server.close();}
