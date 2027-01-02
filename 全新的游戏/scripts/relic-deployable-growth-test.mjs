import {build} from 'esbuild';
const code=String.raw`
import assert from 'node:assert/strict';
import {createNewSession} from './src/core/Session';
import {RELIC_ITEM_CONFIG} from './src/config/relics';
import {relicDeployableGrowthFor,relicTimedFor,EMPTY_DEPLOYABLE_GROWTH} from './src/core/RelicEffects';
import {resolveAllyDamage,shipAllySupport} from './src/systems/ally/AllyProgression';
import {deployableHp,DEPLOYABLE_HP} from './src/config/deployableHp';
import {SentinelAlly} from './src/entity/ally/SentinelAlly';
import {CoverEntity} from './src/entity/CoverEntity';
const session=createNewSession(5);session.outOfRun.owned={zuzong_launcher:1,grudge_hatred:1};
const read=()=>relicDeployableGrowthFor(session,RELIC_ITEM_CONFIG);
assert.equal(read().size,0);
session.outOfRun.owned.zuzong_launcher=3;session.outOfRun.owned.grudge_hatred=3;
const growth=read(),s=growth.get('zuzong'),w=growth.get('cover');
assert.deepEqual(s,{hpBasePct:.4,attackBasePct:.4,defenseFlat:2});assert.deepEqual(w,{hpBasePct:.4,attackBasePct:0,defenseFlat:2});assert.equal(growth.get('wall'),undefined);
const timed=relicTimedFor(session,RELIC_ITEM_CONFIG);assert.ok(timed.every(t=>Math.abs(t.interval-38.4)<1e-7));
const support=shipAllySupport([],0),point={x:0,z:0},far={x:999,z:999};
assert.equal(resolveAllyDamage('zuzong',100,[],point,far,support,[],1+s.attackBasePct),21);
assert.equal(resolveAllyDamage('zuzong',100,[],point,point,support,[],1+s.attackBasePct),31);
assert.equal(resolveAllyDamage('kaltsit_drone',100,[],point,far,support),12);
function sentinel(hp=180){const a=Object.create(SentinelAlly.prototype);Object.assign(a,{entity:{position:{x:0,y:0,z:0}},stats:{hp,maxHp:hp,defense:2},_life:'active',dead:false,slotIndex:-1,stationaryBaseY:0,itemId:'zuzong',statBase:null,effects:null,relicHp:0,relicDef:0,relicBaseAttackMultiplier:1,supportFlat:null,supportRefresh:0});return a;}
function cover(hp=400,variant='cover',owner='player'){const a=Object.create(CoverEntity.prototype);Object.assign(a,{entity:{position:{x:0,y:0,z:0}},stats:{hp,maxHp:hp,defense:2},_life:'active',dead:false,owner,variant,heading:0,baseMaxHp:hp,baseDefense:2,relicHp:0,relicDef:0,auraHp:0,auraDef:0});return a;}
const a=sentinel();a.hp=90;a.setRelicGrowth(40,2,1.4);assert.equal(a.maxHp,220);assert.equal(a.hp,110);assert.equal(a.defense,4);assert.equal(a.attackDamage(),21);
a.setRelicGrowth(40,2,1.4);assert.equal(a.maxHp,220);assert.equal(a.hp,110);
a.worldPort={supportAura:()=>({maxHp:10,defense:1})};a.updateSupportAura(.01);assert.equal(a.maxHp,230);assert.equal(a.hp,115);
const ar=a.snapshotMapPlacement();assert.equal(ar.maxHp,180);assert.equal(ar.hp,90);
const ar2=sentinel();ar2.setRelicGrowth(60,3,1.6);ar2.restoreMapPlacement(ar);assert.equal(ar2.maxHp,240);assert.equal(ar2.hp,120);assert.equal(ar2.defense,5);assert.equal(ar2.attackDamage(),24);assert.equal(ar2.snapshotMapPlacement().maxHp,180);
const c=cover();c.hp=200;c.applyAura(100,2,0,0);c.setRelicGrowth(120,2);assert.equal(c.maxHp,620);assert.equal(c.hp,248);assert.equal(c.defense,6);
const cr=c.snapshotMapPlacement();assert.equal(cr.data.baseMaxHp,400);assert.equal(cr.data.relicHpBonus,120);assert.equal(cr.maxHp,620);
const c2=cover();c2.setRelicGrowth(180,3);c2.restoreMapPlacement(cr);assert.equal(c2.maxHp,680);assert.equal(c2.hp,272);c2.applyAura(100,2,0,0);assert.equal(c2.hp,272);assert.equal(c2.defense,7);
const cr2=c2.snapshotMapPlacement();const c3=cover();c3.setRelicGrowth(180,3);c3.restoreMapPlacement(cr2);c3.applyAura(100,2,0,0);assert.equal(c3.maxHp,680);assert.equal(c3.hp,272);
for(const other of [cover(210,'wall'),cover(400,'cover','enemy'),cover(210,'slab')]){const original=other.maxHp;other.setRelicGrowth(120,2);assert.equal(other.maxHp,original);assert.equal(other.defense,2);}
console.log('PASS duplicate relics: fixed attack 15→18→21, fixed HP +20%/extra, support separate; existing damaged deployment and restore preserve HP without stacking; only player cover upgraded; supply interval unchanged.');
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),loader:'ts'},loader:{'.wasm':'empty'},define:{'import.meta.env.DEV':'false'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'error'});
try{await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));}catch(err){console.error(err.name,err.message);process.exitCode=1;}
