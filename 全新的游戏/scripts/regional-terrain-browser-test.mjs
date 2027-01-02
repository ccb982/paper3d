// Isolated preview. Record the real draw order and compare the same frozen frame
// three ways, including the exposed substrate at a projectile impact.
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'vite';
import puppeteer from 'puppeteer-core';

const touch=process.argv.includes('--touch'),perf=process.argv.includes('--lava-perf');
const dir='.dbg/regional/preview'+(touch?'-mobile':'');
const executablePath=[process.env.BROWSER_PATH,process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe','/usr/bin/chromium'].find(p=>p&&existsSync(p));
assert.ok(executablePath,'Set BROWSER_PATH to a local Chromium browser');
mkdirSync(dir,{recursive:true});
const server=await createServer({server:{host:'127.0.0.1',port:0,open:false,hmr:false,watch:null}});
const cases={
  pit:[3.92,'hoist'],kjerag:[1.4,'flue'],columbia:[1.01,'rail'],siesta:[1.86,'eruption'],rim:[.38,'drill'],
  leithanien:[1.1,'fast'],iberia:[1.26,'guide'],aegir:[1.6,'scan'],victoria:[.38,'bell'],
};
let browser;
try{
  await server.listen();
  const base=server.resolvedUrls.local[0];
  browser=await puppeteer.launch({executablePath,headless:true,protocolTimeout:180000,
    args:['--enable-gpu','--force-high-performance-gpu',...(process.platform==='win32'?['--use-angle=d3d11']:[])]});
  for(const [region,[duration,suffix]] of Object.entries(cases)){
    if(perf&&region!=='siesta')continue;
    if(process.argv.includes('--landmarks')&&!['pit','siesta','leithanien'].includes(region))continue;
    const page=await browser.newPage(),errors=[];
    const key=region==='pit'?'rim':region;
    page.on('pageerror',e=>errors.push(e.message.slice(0,700)));
    page.on('console',m=>{if(m.type()==='error'&&/shader|webgl|invalid|exception/i.test(m.text()))errors.push(m.text().slice(0,700));});
    await page.goto(base+'terrain-region-check.html?qa&region='+key+(region==='pit'?'&pit=1':'')+'&width='+(perf?1920:960)+'&touch='+Number(touch),
      {waitUntil:'domcontentloaded',timeout:100000});
    await page.waitForFunction(()=>document.body.dataset.ready||document.querySelector('#error').textContent,{timeout:180000});
    assert.equal(await page.$eval('#error',e=>e.textContent),'');
    const shot=async name=>{
      const png=await page.evaluate(()=>window.regionCheck.renderer.domElement.toDataURL('image/png').split(',')[1]);
      writeFileSync(dir+'/'+region+'-'+name+'.png',Buffer.from(png,'base64'));
    };
    const groups=await page.evaluate(dt=>{
      const q=window.regionCheck;
      window.settle=()=>{
        q.frame(0);
        for(let i=0;i<500&&q.peek().cover.jobs.length;i++)q.frame(0);
        if(q.peek().cover.jobs.length)throw Error('snow queue did not settle');
      };
      window.advance=seconds=>{
        while(seconds>.1){q.frame(.1);seconds-=.1;}
        q.frame(Math.max(0,seconds));
      };
      window.advance(.75);window.settle();
      document.querySelector('#act').click();window.advance(dt);
      return q.fx.studio.slots.filter(s=>s.active&&s.group.visible).map(s=>s.definition.id);
    },duration);
    await shot('action');
    assert.ok(groups.includes('terrain-'+key+'-'+suffix),region+' '+JSON.stringify(groups));
    if(region==='pit'){
      const lift=await page.evaluate(()=>{
        const q=window.regionCheck,device=[...q.peek().live.values()].find(d=>d.x===90&&d.z===1126);
        const raised=device.part.position.y;
        window.advance(5.3);
        const down=device.part.position.y;
        document.querySelector('#overlook').click();
        return [raised,down];
      });
      console.log('skip',lift);await shot('overlook');
      assert.ok(lift[0]>2&&lift[1]<-14);
    }
    if(region==='leithanien'){
      const step=async(seconds,activate=false)=>page.evaluate(([seconds,activate])=>{
        if(activate)document.querySelector('#practice').click();
        window.advance(seconds);const q=window.regionCheck;
        return {speed:q.player.attackSpeed,ids:q.fx.studio.slots.filter(s=>s.active&&s.group.visible).map(s=>s.definition.id)};
      },[seconds,activate]);
      const charging=await step(1.61,true);await shot('focus');
      const done=await step(1.78);await shot('concord');
      console.log('practice',charging,done);
      assert.equal(charging.speed,0);assert.equal(done.speed,20);
      assert.ok(charging.ids.includes('terrain-leithanien-focus')&&done.ids.includes('terrain-leithanien-concord'));
    }
    if(region==='siesta'){
      const test=async(seconds,hit=false)=>page.evaluate(([seconds,hit])=>{
        if(hit)document.querySelector('#dig').click();
        window.advance(seconds);
        const q=window.regionCheck,v=q.peek().volcano;
        return {springs:v.field.springs.length,area:v.field.cells.size,hp:q.player.hp,foe:q.enemy.hp,
          burning:q.fires.burningCount,meshes:q.scene.children.filter(c=>c===v.surface?.mesh).length};
      },[seconds,hit]);
      const first=await test(.13,true),early=await test(.34,true);
      await shot('breach');
      const start=await test(.87);await shot('start');
      const flow=await test(2.84);await shot('flow');
      await page.evaluate(()=>window.regionCheck.enable(false));
      if(perf)await (await import('./perf/regional-lava.mjs')).measureLavaDraw(page);
      const muted=await test(1.08);await shot('muted');
      const cooled=await test(9.4);await shot('crust');
      const end=await test(9);
      console.log('lava',{first,early,start,flow,muted,cooled,end});
      assert.ok(!first.springs&&early.springs&&!early.area&&early.hp===360);
      assert.ok(flow.area>start.area&&flow.foe<360&&flow.hp<flow.foe&&flow.burning>0&&flow.meshes===1);
      assert.ok(muted.hp<flow.hp&&muted.meshes===1&&end.area===0&&!end.meshes);
      const reset=await page.evaluate(()=>{
        const q=window.regionCheck;
        q.reset();q.frame(.02);q.weather(true);q.dig();q.dig();window.advance(2.4);window.settle();
        const field=q.peek().volcano.field;
        const melt=q.raster.snow.depthAt(-50.5,346.5,-.2);
        const area=field.cells.size;
        document.querySelector('#day').click();window.settle();
        return {area,melt,active:field.active,shown:!!q.peek().volcano.surface?.mesh.parent};
      });
      assert.ok(reset.area>0&&reset.melt<.01&&!reset.active&&!reset.shown,JSON.stringify(reset));
    }
    if(region==='kjerag'){
      const result=await page.evaluate(()=>{
        const q=window.regionCheck,{renderer,scene,camera}=q;
        const gl=renderer.getContext(),w=gl.drawingBufferWidth,h=gl.drawingBufferHeight;
        const pixels=()=>{
          renderer.render(scene,camera);
          const a=new Uint8Array(w*h*4);
          gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,a);
          return a;
        };
        q.reset();q.enable(false);q.snowAction(false);window.advance(2.6);window.settle();
        const before=pixels();
        q.snowAction(true);window.settle();
        const snow=[...q.peek().cover.batches.values()].filter(b=>b.mesh.visible);
        const tops=snow.map(b=>b.top),meshes=snow.map(b=>b.mesh);
        const order=[],restore=[];
        scene.traverse(obj=>{
          const layer=meshes.includes(obj)?'snow':tops.includes(obj.material)?'ground':null;
          if(!layer)return;
          const original=obj.onBeforeRender;
          obj.onBeforeRender=function(...args){order.push(layer);original.apply(this,args);};
          restore.push(()=>{obj.onBeforeRender=original;});
        });
        const front=pixels();
        for(const undo of restore)undo();
        for(const mesh of meshes)mesh.visible=false;
        const off=pixels();
        const originalOrders=meshes.map(m=>m.renderOrder);
        for(const mesh of meshes){mesh.visible=true;mesh.renderOrder=1;}
        const back=pixels();
        meshes.forEach((m,i)=>{m.renderOrder=originalOrders[i];});
        pixels();
        let differs=0,covered=0,exposed=0;
        for(let i=0;i<off.length;i+=4){
          const diff=(a,b)=>Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
          if(diff(front,back)>9)differs++;
          if(diff(off,front)>24)covered++;
          if(diff(off,before)>48&&diff(off,front)<4)exposed++;
        }
        return {order,pixels:w*h,covered,differs,exposed,pages:q.raster.snow.footprintPages,
          writes:meshes.every(m=>m.material.depthWrite&&m.material.depthTest&&!m.material.transparent)};
      });
      console.log('depth',result);
      await shot('tracks');
      assert.ok(result.order.includes('snow')&&result.order.includes('ground')&&result.writes);
      assert.ok(result.order.lastIndexOf('snow')<result.order.indexOf('ground'));
      assert.ok(result.covered>result.pixels*.25&&result.differs<result.pixels*.002);
      assert.ok(result.exposed>8&&result.pages>0,'bullets must reveal the actual ground even with Studio disabled');
    }
    if(region==='columbia'||region==='kjerag'){
      const stats=await page.evaluate(()=>{
        const q=window.regionCheck,s=q.raster.snow,{x,y,z}=q.focus;
        const sample=()=>({depth:s.depthAt(x,z,y),pages:s.footprintPages,low:s.lowland,high:s.mountain,
          draws:[...q.peek().cover.batches.values()].filter(b=>b.mesh.visible).length});
        const click=id=>{document.getElementById(id).click();window.settle();return sample();};
        q.reset();q.enable(true);window.settle();
        const initial=sample(),storm=click('storm');
        q.snowAction(false);window.advance(2.65);window.settle();
        const walked=sample(),thaw=click('melt'),clear=click('melt'),day=click('day');
        return {initial,storm,walked,thaw,clear,day};
      });
      const {initial,storm,walked,thaw,clear,day}=stats;
      assert.ok(storm.depth>initial.depth&&storm.draws>0&&walked.pages>0,JSON.stringify(stats));
      assert.ok(thaw.low>0&&thaw.low<walked.low&&clear.low===0);
      if(region==='kjerag')assert.ok(initial.depth>0&&clear.depth>=storm.depth&&day.depth>0);
      else assert.ok(!initial.depth&&!clear.depth&&!clear.draws&&!day.draws);
      assert.ok(!day.pages&&Math.abs(day.depth-initial.depth)<.001);
    }
    const gl=await page.evaluate(()=>{
      document.querySelector('#light').value='22';document.querySelector('#far').click();
      return [window.regionCheck.renderer.getContext().getError(),document.querySelector('#error').textContent];
    });
    assert.deepEqual(gl,[0,'']);assert.deepEqual(errors,[]);
    console.log('PASS',region,suffix);
    await page.close();
  }
  console.log('PASS',perf?'volcano draw timing':process.argv.includes('--landmarks')?'three landmarks':
    'eight Studio interactions, open pit, depth order, bullet holes, snow and thaw',touch?'mobile budget':'desktop');
}finally{await browser?.close();await server.close();}
