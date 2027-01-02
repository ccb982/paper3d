import assert from 'node:assert/strict';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import puppeteer from 'puppeteer-core';
import {createServer} from 'vite';
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,join(process.env.LOCALAPPDATA??'','Google/Chrome/Application/chrome.exe'),'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));assert.ok(chrome);
const server=await createServer({cacheDir:'node_modules/.vite-relay-model',plugins:[{name:'relay-model-preview',configureServer(s){s.middlewares.use('/relay-model-preview',(_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0;background:#151c23;color:#dce9ed;font:14px sans-serif}h3{margin:12px 18px}canvas{display:block}</style><body></body>');});},resolveId(id){if(id==='/test-three.js')return id;},load(id){if(id==='/test-three.js')return "export * from 'three'";}}],server:{host:'127.0.0.1',port:5602,strictPort:true,open:false,hmr:false,watch:null}});
let browser;
try {
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--no-sandbox']});const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});await page.setViewport({width:960,height:860});await page.goto('http://127.0.0.1:5602/relay-model-preview');
 const details=await page.evaluate(async()=>{
  const [THREE,{RelayBeacons,RELAY_DAMAGED_TOP},{createRelayModelParts,buildRelayModel}]=await Promise.all([import('/test-three.js'),import('/src/entity/RelayBeacons.ts'),import('/src/entity/RelayBeaconModel.ts')]);
  const scene=new THREE.Scene();scene.background=new THREE.Color('#23313b');
  const lights=[new THREE.HemisphereLight(0xddeeff,0x4a3730,1.8),new THREE.DirectionalLight(0xffe3c0,3.1),new THREE.DirectionalLight(0x7cb7dc,1.6)];lights[1].position.set(-4,8,5);lights[2].position.set(6,3,-4);scene.add(...lights);
  const floor=new THREE.Mesh(new THREE.PlaneGeometry(40,40),new THREE.MeshStandardMaterial({color:0x43505a,roughness:.92}));floor.rotation.x=-Math.PI/2;floor.position.y=-.19;scene.add(floor);
  const view=new RelayBeacons(scene,{physics:null}),nodes=[{id:'damaged',x:-2.1,y:0,z:0,online:false},{id:'intact',x:2.1,y:0,z:0,online:true}];
  view.update(nodes,undefined,.25);
  const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(940,400);renderer.setClearAlpha(1);renderer.setPixelRatio(1);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;
  const camera=new THREE.OrthographicCamera(-6.58,6.58,2.8,-2.8,.1,100);camera.position.set(3.0,4.8,10);camera.lookAt(0,2.0,0);camera.updateMatrixWorld();
  function shot(title){const header=document.createElement('h3');header.textContent=title;document.body.append(header);renderer.render(scene,camera);const canvas=document.createElement('canvas');canvas.width=940;canvas.height=400;canvas.getContext('2d').drawImage(renderer.domElement,0,0);document.body.append(canvas);}
  shot('破损节点  /  完好节点');
  nodes[1].x=100;view.update(nodes,undefined,.1);camera.left=-3.76;camera.right=3.76;camera.top=1.6;camera.bottom=-1.6;camera.updateProjectionMatrix();camera.position.set(3.2,3.4,-6.5);camera.lookAt(-2.1,1.16,0);camera.updateMatrixWorld();shot('破损节点：背面内部电路、断裂外壳与裸露电缆');
  const damaged=buildRelayModel('damaged'),intact=buildRelayModel('intact');const parts=createRelayModelParts('damaged');const ids=parts.map(p=>p.id);for(const p of parts)p.geometry.dispose();
  const group=view.groups.get('damaged'),before=group.body.geometry;nodes[0].online=true;view.update(nodes,undefined,.05);const switched=group.body.geometry!==before&&group.body.name==='relay-intact-body'&&group.band.visible&&group.edge.visible&&!group.warning.visible;
  nodes[0].online=false;view.update(nodes,undefined,.05);const back=group.body.geometry===before&&!group.band.visible&&!group.edge.visible;
  const result={damagedTop:RELAY_DAMAGED_TOP,damagedBounds:[damaged.boundingBox.min.toArray(),damaged.boundingBox.max.toArray()],intactBounds:[intact.boundingBox.min.toArray(),intact.boundingBox.max.toArray()],damagedVertices:damaged.attributes.position.count,intactVertices:intact.attributes.position.count,parts:ids.length,unique:ids.length===new Set(ids).size,switched,back};damaged.dispose();intact.dispose();view.dispose();return result;
 });
 mkdirSync('.tmp',{recursive:true});await page.screenshot({path:'.tmp/relay-damaged-model.png',fullPage:true});console.log(JSON.stringify(details));assert.deepEqual(errors,[]);assert.ok(details.unique&&details.switched&&details.back&&details.parts>30);assert.ok(Math.abs(details.damagedBounds[1][1]-details.damagedTop)<.2);console.log('PASS distinct shared models, detailed named damaged parts, online/offline state switch');
}finally{await browser?.close();await server.close()}
