/** Long press then drag on touch. The original dragstart/drop handlers stay the
 * only authority for item swaps, equip/unequip and quick-slot validation. */
export function wireTouchInventoryDrag(root:HTMLElement):void {
  const targetSelector='.ui-slot,.ak-inv-pool-cell,.ak-inventory-grid';
  let source:HTMLElement|null=null, timer:number|undefined, id:number|null=null, data:DataTransfer|null=null, ghost:HTMLElement|null=null;
  let x=0,y=0,active=false;
  const reset=()=>{window.clearTimeout(timer);timer=undefined;source?.classList.remove('touch-drag-source');ghost?.remove();ghost=null;source=null;id=null;data=null;active=false;};
  root.addEventListener('touchstart',e=>{
    if(e.touches.length!==1){reset();return;}
    const el=(e.target as HTMLElement|null)?.closest<HTMLElement>('[draggable=true]');
    if(!el||!root.contains(el)||!el.matches('.ui-slot,.ak-inv-pool-cell'))return;
    reset();source=el;const t=e.changedTouches[0];id=t.identifier;x=t.clientX;y=t.clientY;
    timer=window.setTimeout(()=>{
      if(!source?.isConnected)return reset();
      try{data=new DataTransfer();source.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:data}));}catch{reset();return;}
      if(!data.types.length){reset();return;}
      active=true;source.classList.add('touch-drag-source');
      ghost=source.cloneNode(true) as HTMLElement;ghost.classList.add('touch-drag-ghost');ghost.style.cssText+=`;position:fixed!important;width:55px!important;height:55px!important;left:${x-27}px;top:${y-27}px;pointer-events:none!important;z-index:99999!important;opacity:.8;`;document.body.append(ghost);
    },280);
  },{passive:true});
  root.addEventListener('touchmove',e=>{
    if(id===null)return;const t=Array.from(e.changedTouches).find(t=>t.identifier===id);if(!t)return;
    if(!active){if(Math.hypot(t.clientX-x,t.clientY-y)>10)reset();return;}
    e.preventDefault();if(ghost){ghost.style.left=t.clientX-27+'px';ghost.style.top=t.clientY-27+'px';}
  },{passive:false});
  root.addEventListener('touchend',e=>{
    if(id===null)return;const t=Array.from(e.changedTouches).find(t=>t.identifier===id);if(!t)return;
    if(active&&data){e.preventDefault();const dest=document.elementFromPoint(t.clientX,t.clientY)?.closest<HTMLElement>(targetSelector);if(dest&&dest!==source&&root.contains(dest))dest.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));}
    reset();
  },{passive:false});
  root.addEventListener('touchcancel',reset);
  // Native context menu must not steal a long-press drag.
  root.addEventListener('contextmenu',e=>{if(active){e.preventDefault();e.stopPropagation();}},true);
}
