// Node 22.18+   node scripts/unseal-test.mjs
import assert from 'node:assert/strict';
import {PackCloth, STEP, SIDES, COLS, at} from '../src/ui/base/unseal/PackCloth.ts';
import {openingLight} from '../src/ui/base/GachaLight.ts';

for(const [rarities,color] of [
  [[], 'white'], [[3],'white'], [[4],'purple'], [[5],'gold'], [[6],'rainbow'],
  [[3,4,3,4,3,3,4,3,3,3],'purple'], [[3,5,4,3,3,4,3,3,4,3],'gold'],
  [[3,4,3,3,6,5,3,3,4,4],'rainbow'],
]){
  assert.equal(openingLight(rarities),color);
  assert.equal(openingLight([...rarities].reverse()),color);
}

const cloth = new PackCloth();
const v = cloth.position;
const advance = (steps=90) => {
  for (let n=0;n<steps;n++) cloth.advance(STEP);
};
const gap = i => v[at(i,SIDES)+2] - v[at(i,0)+2];
const checkClosed = i => {
  const a=at(i,0), b=at(i,SIDES);
  assert.ok(Math.abs(gap(i)-.024)<1e-5 && Math.abs(v[a]-v[b])<1e-5 && Math.abs(v[a+1]-v[b+1])<1e-5,
    '拉头前方的拉链齿应保持咬合');
};
advance();
for(let i=0;i<=COLS;i++) checkClosed(i);
cloth.setZip(.34);
advance();
assert.ok(gap(COLS-6)>.1,'从右端拉开后，右半段应解锁');
for(let i=0;i<=COLS-12;i++) checkClosed(i);
const cursor={x:0,y:0,z:0};
assert.ok(cloth.sliderPoint(0,cursor).x>1.6 && cloth.sliderPoint(1,cursor).x < -1.6);
cloth.setZip(1);
advance();
assert.ok(gap(COLS/2)>.75,'完全打开的中段应能露出内衬');
checkClosed(0);
checkClosed(COLS);
cloth.setZip(0);
advance();
assert.ok(cloth.gap<1e-5,'拉回后可以闭合');
const k=at(13,26);
const initial=v[k+1];
cloth.setGrip({index:k/3,x:v[k]+.16,y:initial+.3,z:v[k+2]+.1});
advance(18);
assert.ok(v[k+1]>initial+.06,'拖拽布面应引起局部形变');
cloth.setGrip(null);
cloth.impulse(.3,-2.7,.17);
cloth.advance(.5);
advance(140);
assert.ok(Math.abs(v[k+1]-initial)<.025,'松手后应回落');

cloth.reset();
const slow=new PackCloth();
for(const x of [.1,.7,1,.5,0]){
  cloth.setZip(x);
  slow.setZip(x);
  for(let i=0;i<12;i++){
    cloth.advance(STEP);cloth.advance(STEP);cloth.advance(STEP);
    slow.advance(3*STEP);
  }
  assert.deepEqual(cloth.position,slow.position,'固定时间步应消除不同帧率的差异');
  for(let i=0;i<=COLS;i++) assert.ok(gap(i)>=.02399);
  for(let i=0;i<v.length;i+=3){
    assert.ok(Number.isFinite(v[i]+v[i+1]+v[i+2]));
    assert.ok(v[i+1]>=-.70601,'布面不应穿过台面');
  }
}
console.log('unseal: star colors, highest of ten, zipper, grip, impact, floor and fixed step passed');
