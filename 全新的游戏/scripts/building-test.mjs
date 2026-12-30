import {build} from 'esbuild';
const source=String.raw`
import assert from 'node:assert/strict';
import {queryBuilding,overlaps,pickBuilding} from './src/modes/world/BuildingPlacement';
import {COVER_W as w,COVER_H as h,COVER_T as d,SLAB_H as t} from './src/config/coverGeometry';
import {quotaCost} from './src/core/Production';
import recipes from './src/config/craftRecipes.json';
const recipe=id=>recipes.recipes.find(x=>x.id===id);
assert.deepEqual(recipe('floor_slab').inputs,recipe('tumu_laojie').inputs);
assert.equal(quotaCost('floor_slab'),quotaCost('tumu_laojie'));
const base={x:-42,y:0,z:67};
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-5,x+' != '+y);
for(let turn=0;turn<32;turn++){
 const a=turn*Math.PI/16,s=Math.sin(a),c=Math.cos(a);
 const point=(u,y,v)=>({x:base.x+u*c+v*s,y,z:base.z+v*c-u*s});
 const local=p=>({u:(p.x-base.x)*c-(p.z-base.z)*s,v:(p.z-base.z)*c+(p.x-base.x)*s});
 const wall={position:base,heading:a,variant:'wall',owner:'player'};
 const player=point(0,0,7);
 const ray=(x,y,z)=>({origin:point(x,y,z),dir:{x:-s,y:0,z:-c}});
 const query=(kind,parts,ray,alternate=false,floating=false)=>queryBuilding({
   kind,parts,player,ray,terrain:()=>0,surface:()=>0,alternate,floating,
 });
 const build=(...args)=>{
   const {pose,error}=query(...args).plan;assert.equal(error,undefined);
   assert.ok(!args[1].some(p=>overlaps(pose,p)));
   return pose;
 };
 const down=(u,v)=>({origin:point(u,8,v),dir:{x:0,y:-1,z:0}});
 const up=(u,v)=>({origin:point(u,1,v),dir:{x:0,y:1,z:0}});
 for(const k of [1,-1]){
   const aim=ray(k*1.95,2,6);
   const next=build('wall',[wall],aim);
   near(local(next.position).u,k*w);near(local(next.position).v,0);
   assert.ok(query('wall',[wall,next],aim).plan.error);
   const corner=build('wall',[wall],aim,true);
   near(local(corner.position).u,k*(w+d)/2);
   near(local(corner.position).v,(w-d)/2);
   near(Math.abs(corner.heading-wall.heading),Math.PI/2);
   const closeToEdge=build('wall',[wall],down(k*2.25,0));
   near(local(closeToEdge.position).u,k*w);
 }
 const stack=build('wall',[wall],down(0,0));near(stack.position.y,h);
 const panel=build('slab',[wall],ray(.3,2.372,7));
 near(local(panel.position).v,(w+d)/2);near(local(panel.position).u,0);
 near(panel.position.y,2.372-t/2);
 const arbitrary=build('slab',[wall],ray(-1.3,3.859,7),true);
 near(local(arbitrary.position).u,-1.3);near(arbitrary.position.y,3.859-t/2);
 const flush=build('slab',[wall],ray(-.1,h-.06,7));
 near(flush.position.y,h-t);
 const plate={position:point(0,3,0),heading:a,variant:'slab',owner:'player'};
 for(const [u,v] of [[1,0],[0,1],[-1,0],[0,-1]]){
   const hit=down(u*1.88,v*1.88);
   const more=build('slab',[plate],hit);
   near(local(more.position).u,u*w);near(local(more.position).v,v*w);near(more.position.y,3);
   const underside=build('slab',[plate],up(u*1.88,v*1.88));
   near(underside.position.x,more.position.x);near(underside.position.z,more.position.z);
   const edge=build('wall',[plate],hit);
   near(local(edge.position).u,u*(w+d)/2);near(local(edge.position).v,v*(w+d)/2);
 }
 const air=build('slab',[],ray(0,3.36,8),false,true);near(air.position.y,3.36);
 const ground=build('slab',[],down(0,0));near(ground.position.y,0);
 const lid=queryBuilding({ray:down(0,0),player,kind:'slab',parts:[],terrain:()=>0,
   surface:(x,z,y)=>y>=.8875-.6 ? .8875 : 0});
 near(lid.plan.pose.position.y,.8875);
 const other={...wall,position:point(0,0,3)};
 assert.equal(pickBuilding(ray(0,2,7),[wall,other],30).part,other);
 assert.equal(query(undefined,[wall,{...other,owner:'enemy'}],ray(0,2,7)).hit,undefined);
 const blocked=queryBuilding({ray:ray(0,2,7),parts:[wall],terrain:()=>3,surface:()=>3,player});
 assert.equal(blocked.hit,undefined);
}
console.log('PASS 32 orientations, tight corners, wall height and offset, roofs and floors, obstructions, recipe and quota');
`;
const result=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:'ts'},platform:'node',bundle:true,format:'esm',write:false});
try{await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));}
catch(e){console.error((e.stack??String(e)).replace(/data:text\/javascript;base64,[A-Za-z0-9+/=]+/g,'building-test').slice(0,1600));process.exitCode=1;}
