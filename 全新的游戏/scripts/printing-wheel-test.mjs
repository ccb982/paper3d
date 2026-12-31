// node scripts/printing-wheel-test.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const {outputFiles}=await build({entryPoints:['src/minigames/printing/PrintingWheel.ts'],
  platform:'node',format:'esm',bundle:true,write:false});
const {PrintingWheel,PrintingPower,TAU}=await import('data:text/javascript;base64,'+
  Buffer.from(outputFiles[0].contents).toString('base64'));

function flick(w,velocity) {
  assert.ok(w.grab());
  for(let i=0;i<10;i++){w.step(.02);w.drag(velocity*.02,.02);}
  w.release();
}
function roll(speed,hz) {
  const w=new PrintingWheel();
  flick(w,speed);
  for(let frame=0;frame<hz*8 && w.active;frame++)w.step(1/hz);
  assert.ok(w.settled);
  assert.equal(w.velocity,0);
  return w;
}
for(const speed of [.2,1,2,4,6,8,10,12,15,20,25,30,38]) {
  const baseline=roll(speed,60);
  for(const hz of [30,120]) {
    const w=roll(speed,hz);
    assert.equal(w.sector(),baseline.sector());
    assert.ok(Math.abs(w.angle-baseline.angle)<1e-6);
  }
  assert.equal((baseline.sector()+roll(-speed,60).sector())%6,0);
}

// 点一下不能选中。静止确认中可以再次抓盘，长按刹车不应自动结算。
const w=new PrintingWheel();
for(let i=0;i<5;i++){w.grab();w.drag(.009,.005);w.release();w.step(1);}
assert.ok(!w.engaged && !w.active);
flick(w,5);
w.step(.18);
assert.ok(w.velocity>0);
flick(w,19);
assert.ok(w.velocity>12);
flick(w,-21);
assert.ok(w.velocity < -12);
w.grab();
const held=w.angle;
w.step(2);
assert.ok(w.velocity===0 && w.angle===held && !w.settled);
w.drag(TAU/6-w.angle,.2);
w.step(.6);
w.release();
w.step(.32);
assert.ok(w.restProgress>.8 && !w.settled);
w.grab();
assert.equal(w.restProgress,0);
w.drag(TAU/6,.3);
w.step(1);
w.release();
w.step(.37);
assert.ok(w.settled);
assert.equal(w.sector(),4);
w.prepare(6);
assert.ok(!w.active && !w.settled && w.sector()===4);

// 销钉刚推开拨片时松手会退回，越过拨片后则留在下一格。
function drop(angle) {
  const dial=new PrintingWheel();
  dial.grab();dial.drag(angle,.1);dial.step(.4);dial.release();dial.step(3);
  if(dial.engaged)assert.ok(dial.settled,'卡在角度 '+angle);
  return dial.sector();
}
assert.equal(drop(.56),0);
assert.equal(drop(.8),5);
for(let i=0;i<600;i++)drop(TAU*(i+.5)/600);

// 发力条的上下行程随时间缩短，达到上限后稳定。相同的输入时间与帧率无关。
const meter=new PrintingPower();
const peaks=[];
let prev=meter.value,ascending=true;
for(let frame=1;frame<=120*21;frame++){
  meter.step(1/120);
  assert.ok(meter.value>=0 && meter.value<=1);
  if(ascending && meter.value<prev)peaks.push((frame-1)/120);
  ascending=meter.value>=prev;
  prev=meter.value;
}
assert.ok(peaks[0]>1 && peaks[0]<1.25);
assert.ok(peaks[5]-peaks[4]<peaks[1]-peaks[0]);
assert.ok(Math.abs(peaks.at(-1)-peaks.at(-2)-2/2.8)<.01);
function timed(hz) {
  const m=new PrintingPower(), disk=new PrintingWheel();
  for(let frame=0;frame<2*hz;frame++) {
    m.step(1/hz);
    disk.step(1/hz);
    if([.7,1,1.5].includes((frame+1)/hz))disk.strike(frame+1===hz?-1:1,m.value);
  }
  disk.step(6);
  assert.ok(disk.settled);
  return disk.angle;
}
for(const hz of [30,120])assert.ok(Math.abs(timed(hz)-timed(60))<1e-6);
const disk=new PrintingWheel();
assert.ok(disk.strike(1,.25));
const weak=disk.velocity;
disk.strike(1,.25);
assert.equal(disk.velocity,weak*2);
disk.strike(-1,1);
assert.ok(disk.velocity<0);
disk.grab();
assert.ok(!disk.strike(1,1));
disk.step(1);disk.release();disk.step(.3);
assert.ok(disk.restProgress>.7 && !disk.settled);
disk.strike(1,.7);
assert.equal(disk.restProgress,0);
assert.ok(disk.velocity>weak);
for(const level of [0,.05,.3,.6,.9,1]){
  const d=new PrintingWheel(); d.strike(-1,level); d.step(6);
  assert.ok(d.settled && !d.broken);
}
// 普通旋转不损坏转盘。报价锁定、材料不足时，继续高速施力才会过载。
for(let i=0;i<12;i++){w.strike(1,1);w.step(.12);}
assert.ok(!w.broken && w.wear===0);
w.step(6);
w.prepare(6,true);
for(let i=0;i<3;i++){w.strike(-1,.1);w.step(3);}
assert.equal(w.wear,0);
for(let i=0;i<12;i++){w.strike(-1,1);w.step(.12);}
w.step(8);
assert.ok(w.broken && w.wear===100 && w.settled && !w.grab() && !w.strike(1,1));
console.log('PASS meter acceleration, timed impulses, 30/60/120 Hz, re-grab, reverse, brake, 600 releases and overload');
