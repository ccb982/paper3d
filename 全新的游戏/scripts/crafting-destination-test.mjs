import {build} from 'esbuild';
import {Buffer} from 'node:buffer';
const code=String.raw`
import assert from 'node:assert/strict';
import {createNewSession} from './src/core/Session';
import {ItemManager,GRANT_POLICY} from './src/systems/inventory/ItemManager';
import {CraftingManager} from './src/systems/inventory/CraftingManager';
const fresh=(baseAvailable=false)=>{const session=createNewSession(37);const im=new ItemManager(session,{baseAvailable});return {session,im,craft:new CraftingManager(session,im)};};
const fill=(session,layer)=>{for(const row of session.inventories[layer])for(let c=0;c<row.length;c++)row[c]={itemId:'raw_rock',stackSize:1};};
for(const source of Object.keys(GRANT_POLICY))for(const baseAvailable of [true,false]){
 const {session,im}=fresh(baseAvailable);im.removeItem('ship','sugar',99);
 assert.equal(im.grantItem('sugar',1,source).layer,'ship');fill(session,'ship');
 assert.equal(im.grantItem('sugar',1,source).layer,'player');fill(session,'player');
 const result=im.grantItem('sugar',1,source);assert.equal(result.layer,baseAvailable?'base':null);assert.equal(result.ok,baseAvailable);
 fill(session,'base');assert.equal(im.grantItem('sugar',1,source).ok,false);
}
for(const baseAvailable of [true,false]){
 const {session,im,craft}=fresh(baseAvailable);im.removeItem('ship','sugar',99);im.addItem('base','flower',14);
 assert.equal(craft.craft('sugar','player','player'),true);assert.equal(im.countItem('ship','sugar'),1);
 fill(session,'ship');assert.equal(craft.craft('sugar','player','player'),true);assert.equal(im.countItem('player','sugar'),1);
 fill(session,'player');const before=im.countTotal('flower');assert.equal(craft.craft('sugar','player','player'),baseAvailable);
 assert.equal(im.countItem('base','sugar'),baseAvailable?1:0);assert.equal(im.countTotal('flower'),before-(baseAvailable?2:0));
 // Stacking in a full preferred warehouse is allowed before overflow.
 session.inventories.ship[0][0]={itemId:'sugar',stackSize:3};assert.equal(craft.craft('sugar','player','player'),true);assert.equal(im.countItem('ship','sugar'),4);
}
{
 const {session,im,craft}=fresh(true);fill(session,'ship');fill(session,'player');fill(session,'base');session.inventories.base[0][0]={itemId:'flower',stackSize:6};
 const before=im.countTotal('flower');assert.equal(craft.craft('sugar','player','player'),false);assert.equal(im.countTotal('flower'),before);
}
const recipes=fresh().craft.getAvailableRecipes('ship');for(const recipe of recipes){
 const {im,craft}=fresh(true);if(!im.isMaterial(recipe.output.itemId))continue;
 for(const input of recipe.inputs)im.addItem('base',input.itemId,input.count);
 const before=im.countItem('ship',recipe.output.itemId);assert.equal(craft.craft(recipe.id,'player','player'),true,recipe.id);assert.equal(im.countItem('ship',recipe.output.itemId),before+recipe.output.count,recipe.id);
}
{
 const {session,im,craft}=fresh(true);assert.equal(session.ship.techTree.length,0);im.addItem('base','sugar',1);im.addItem('base','berry',2);
 assert.equal(craft.craft('gummy_honey_candy','player','player'),true);assert.equal(im.countItem('player','gummy_honey_candy'),1);
}
console.log('All material grants and recipes: ship -> player -> base only on base; full warehouses reject without loss; consumables unchanged');
`;
const {outputFiles}=await build({stdin:{contents:code,resolveDir:process.cwd(),sourcefile:'crafting-destination-test.ts'},bundle:true,platform:'node',format:'esm',write:false});
await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));
