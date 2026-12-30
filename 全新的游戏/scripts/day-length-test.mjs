import {build} from 'esbuild';
const code = String.raw`
import assert from 'node:assert/strict';
import { SunCycle } from './src/services/render/SunCycle';
import { CYCLE_SECONDS, daylightSeconds, waveIndexAt,FINAL_WAVE,assaultIntervalSeconds } from './src/core/DayLength';
import { clock12 } from './src/services/ui/DayClockHud';
import {computeDifficulty} from './src/systems/difficulty/profile';

assert.equal(CYCLE_SECONDS,1800);
assert.equal(daylightSeconds(-1),1200);
assert.equal(daylightSeconds(NaN),1200);
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b);
for (const pulls of [0,1,10,25,49,50,51,100,9999]) {
  const light=1200-Math.min(pulls,50)*6, dark=1800-light,interval=assaultIntervalSeconds(pulls);
  const progress=sec=>Math.min(1,sec/CYCLE_SECONDS*300/interval);
  const s=new SunCycle();
  s.reset(undefined,pulls,7);
  assert.equal(s.dayCount,6);
  assert.equal(s.current.hour,6);
  assert.equal(s.secondsToChange,light);
  s.update(light/2);
  near(s.current.hour,12);
  assert.equal(clock12(s.current.hour).meridiem,'下午');
  near(s.daylightProgress,.5);
  near(s.expeditionProgress,progress(light/2));
  s.update(light/2-1);
  near(s.secondsToChange,1);
  s.update(1);
  near(s.current.hour,18);
  near(s.current.daylight,0);
  near(s.expeditionProgress,progress(light));
  assert.equal(s.daylightProgress,1);
  near(s.secondsToChange,dark);
  s.update(dark/2);
  near(s.current.hour,0);
  assert.equal(s.dayCount,7);
  near(s.expeditionProgress,progress(light+dark/2));
  s.update(dark/2);
  near(s.current.hour,6);
  assert.equal(s.expeditionProgress,1);
  assert.equal(s.dayCount,7);
  near(s.secondsToChange,light);
  s.update(3*CYCLE_SECONDS+light+1);
  assert.equal(s.dayCount,10);
  near(s.current.hour,18+12/dark);
  s.reset(12);
  near(s.secondsToChange,light/2);
  s.reset(undefined,pulls,1);
  for(let i=0;i<light*60;i++)s.update(1/60);
  near(s.current.hour,18);
  near(s.secondsToChange,dark);
  s.update(dark);
  near(s.current.hour,6);
  near(s.secondsToChange,light);
}
for(const pulls of [0,25,50]){
  const s=new SunCycle();s.reset(6,pulls,1);
  const interval=assaultIntervalSeconds(pulls);
  assert.equal(interval*FINAL_WAVE,900-pulls*6);
  for(let n=0;n<=FINAL_WAVE;n++){
    if(n){s.update(interval-.01);assert.equal(waveIndexAt(s.expeditionProgress),n-1);s.update(.01);}
    assert.equal(waveIndexAt(s.expeditionProgress),n);
  }
  s.update(900);assert.equal(waveIndexAt(s.expeditionProgress),FINAL_WAVE);
}
const difficulty=n=>computeDifficulty({day:1,totalPulls:n,totalTenPulls:0,refHp:100,refAtk:10,refDef:0});
const early=difficulty(0),late=difficulty(50);
assert.ok(late.dailyTotal>early.dailyTotal&&late.strengthMul>early.strengthMul&&late.atkMul>early.atkMul);
console.log('PASS daylight 0–50 draws / fixed 30 min / three progressively earlier wave boundaries / midnight / 60 Hz');
`;
const out=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'))}
catch(e){console.error(e.message);process.exitCode=1;}
