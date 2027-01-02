import {createServer} from 'vite';
import {createRequire} from 'node:module';
import {dirname,resolve,join} from 'node:path';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
const editor=resolve(import.meta.dirname,'..'),game=resolve(editor,'../全新的游戏');
const require=createRequire(join(game,'package.json')),puppeteer=require('puppeteer-core');
const chrome=[process.env.BROWSER_PATH,process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(p=>p&&existsSync(p));if(!chrome)throw Error('Chrome not found');
const server=await createServer({root:editor,cacheDir:'node_modules/.vite-relay-material',server:{host:'127.0.0.1',port:5607,strictPort:true,watch:null,hmr:false}});
let browser;
try{
 await server.listen();browser=await puppeteer.launch({executablePath:chrome,headless:true,args:['--disable-gpu','--no-sandbox'],protocolTimeout:180000});
 const page=await browser.newPage();await page.goto('http://127.0.0.1:5607/relay-materials.html');
 const out=await page.evaluate(async()=>{const {exportRelaySurfaceFtx}=await import('/src/vfx/materials/relaySurface.ts');const encode=bytes=>{let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(binary);};
 const {bytes,palette,color,surface}=exportRelaySurfaceFtx();const high=encode(bytes);
 const mobile=encode(exportRelaySurfaceFtx(1024).bytes);
 return {data:high,mobile,palette,color:color.toDataURL(),surface:surface.toDataURL()};});
 const bytes=gzipSync(Buffer.from(out.data,'base64'),{level:9});
 const file='relay-surfaces.ftx3.gz',shared=join(editor,'vfx-store','ftx'),publicDir=join(game,'public','materials'),source=join(editor,'vfx-store','materials','relay');
 for(const dir of [shared,publicDir,source])mkdirSync(dir,{recursive:true});
 writeFileSync(join(shared,file),bytes);writeFileSync(join(publicDir,file),bytes);
 const mobile=gzipSync(Buffer.from(out.mobile,'base64'),{level:9});writeFileSync(join(publicDir,'relay-surfaces-mobile.ftx3.gz'),mobile);
 writeFileSync(join(source,'relay-albedo.png'),Buffer.from(out.color.split(',')[1],'base64'));
 writeFileSync(join(source,'relay-surface.png'),Buffer.from(out.surface.split(',')[1],'base64'));
 console.log('Editor FTX released',bytes.length,'bytes; mobile',mobile.length,'bytes, palette',out.palette);
}finally{await browser?.close();await server.close();}

