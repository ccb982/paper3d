import { build } from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import { advanceSimClock, simNow, simNowMs, setSimNow, advancePeriodicTimer, advanceCooldown } from './src/services/SimClock';
import { HaimaoWorker } from './src/boss/haimao/workerClient';
import { AlignmentTrial } from './src/minigames/games/AlignmentTrial';
setSimNow(0);
let grants=0, timer=0, funded=true;
function step(dt){advanceSimClock(dt);timer=advancePeriodicTimer(timer,60,dt,()=>{if(!funded)return false;grants++;return true})}
for(let i=0;i<1799;i++)step(1/30);assert.equal(grants,0);
for(let i=0;i<30;i++)step(0);assert.equal(grants,0);
step(1/30);assert.equal(grants,1);assert.ok(Math.abs(simNow()-60)<1e-7);assert.equal(simNowMs(),simNow()*1000);
funded=false;step(60);assert.equal(timer,60);assert.equal(grants,1);funded=true;step(0);assert.equal(grants,1);step(1/30);assert.equal(grants,2);assert.ok(timer<.034);
for(const fps of [30,60,120]){
 let cd=2;for(let i=0;i<fps;i++)cd=advanceCooldown(cd,1/fps);assert.ok(Math.abs(cd-1)<1e-7);
 for(let i=0;i<fps;i++)cd=advanceCooldown(cd,0);assert.ok(Math.abs(cd-1)<1e-7);
 for(let i=0;i<fps;i++)cd=advanceCooldown(cd,1/fps);assert.ok(cd<1e-7);
}
class MockWorker {
 static last; messages=[]; constructor(){MockWorker.last=this;}
 postMessage(request){this.messages.push(request);}
 reply(){this.onmessage({data:{time:0,pose:{}}});}
 terminate() {}
}
globalThis.Worker=MockWorker;
const w=new HaimaoWorker(),sample=(dt,observationDt)=>({dt,observationDt});
w.update(.02,sample);const mock=MockWorker.last;assert.equal(mock.messages[0].dt,0);
for(let i=0;i<6;i++)w.update(.05,sample);mock.reply();w.update(.02,sample);assert.equal(mock.messages[1].dt,.02);
for(let i=0;i<6;i++)w.update(.05,sample);mock.reply();w.update(.02,sample);
for(let i=0;i<6;i++){mock.reply();w.update(0,sample)}
const sent=mock.messages.slice(1).map(x=>x.dt);assert.ok(sent.every(dt=>dt<=.1));assert.ok(Math.abs(sent.reduce((a,b)=>a+b,0)-.34)<1e-7);w.dispose();
globalThis.requestAnimationFrame=()=>1;
const trial=new AlignmentTrial();let finished=0;trial.host={finish:()=>finished++};setSimNow(0);
for(let i=0;i<5;i++){
 trial.judge();assert.equal(trial.round,i+1);
 if(i<4){trial.judge();assert.equal(trial.round,i+1);setSimNow(trial.lockUntil/1000+.001);}
}
trial.tick();assert.equal(finished,0);trial.tick();assert.equal(finished,0);setSimNow(trial.finishAt/1000+.001);trial.tick();assert.equal(finished,1);
console.log('PASS alignment trial cooldown and completion use shared game time');
console.log('PASS shared gameplay clock; relic grant 60s, pause, inventory-full retry; attack cooldown 30/60/120fps; Haimao no discarded simulation debt',JSON.stringify(sent));
`;
const bundle=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},define:{'import.meta.url':'"file:///sim-clock-test.mjs"'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
