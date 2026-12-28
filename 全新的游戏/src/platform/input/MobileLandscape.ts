/** Browser-owned orientation lock. A user gesture is required by most browsers;
 * unsupported/denied APIs fall back to an explicit rotate-device gate. */
export interface MobileLandscapeGate { readonly blocked:boolean }
export function installMobileLandscape(enabled:boolean):MobileLandscapeGate{
  if(!enabled)return {blocked:false};
  let blocked=false,pending=false;
  const overlay=document.createElement('div');overlay.className='mobile-landscape-gate';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label','横屏游戏');overlay.setAttribute('aria-modal','true');
  const card=document.createElement('section');card.className='mobile-landscape-card';
  card.innerHTML='<div class="ml-kicker">RHODES ISLAND / MOBILE</div><svg viewBox="0 0 100 80" aria-hidden="true"><rect x="31" y="8" width="36" height="62" rx="5" fill="none" stroke="currentColor" stroke-width="3" transform="rotate(-67 49 39)"/><path d="M69 8 Q86 14 86 29 M86 29 l-8 -6 M86 29 l6 -8" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg><h1>请横屏游戏</h1><p>旋转手机，展开完整战场视野。</p>';
  const start=document.createElement('button');start.type='button';start.textContent='横屏全屏进入';start.className='ml-start';
  const status=document.createElement('small');status.setAttribute('aria-live','polite');status.textContent='如果无法自动横屏，请打开系统自动旋转。';
  card.append(start,status);overlay.append(card);document.body.append(overlay);
  const full=document.createElement('button');full.type='button';full.textContent='全屏';full.className='mobile-fullscreen-toggle';full.setAttribute('aria-label','全屏横屏');document.body.append(full);
  const doc=document as Document & {webkitFullscreenElement?:Element};
  const el=document.documentElement as HTMLElement & {webkitRequestFullscreen?:()=>void|Promise<void>};
  const orientation=screen.orientation as (ScreenOrientation & {lock?:(value:'landscape')=>Promise<void>})|undefined;
  const isFull=()=>Boolean(doc.fullscreenElement||doc.webkitFullscreenElement);
  const sync=()=>{
    const next=innerHeight>=innerWidth;
    if(next!==blocked){blocked=next;document.dispatchEvent(new Event('game-orientation-change'));}
    overlay.hidden=!blocked;full.hidden=blocked||isFull()||document.visibilityState==='hidden';
    document.documentElement.classList.toggle('portrait-blocked',blocked);
  };
  const enter=async()=>{
    if(pending)return;pending=true;start.disabled=true;full.disabled=true;status.textContent='正在尝试全屏横屏…';
    try{
      if(!isFull()){
        if(el.requestFullscreen)await el.requestFullscreen({navigationUI:'hide'});
        else if(el.webkitRequestFullscreen)await el.webkitRequestFullscreen();
      }
      if(orientation?.lock)await orientation.lock('landscape');
      else status.textContent='浏览器不支持锁定方向，请关闭竖屏锁并旋转手机。';
    }catch{status.textContent='自动锁定被浏览器限制，请关闭竖屏锁并旋转手机。';}
    finally{pending=false;start.disabled=false;full.disabled=false;sync();}
  };
  start.addEventListener('click',()=>void enter());full.addEventListener('click',()=>void enter());
  window.addEventListener('resize',sync);window.addEventListener('orientationchange',sync);
  orientation?.addEventListener('change',sync);document.addEventListener('fullscreenchange',sync);document.addEventListener('webkitfullscreenchange',sync);document.addEventListener('visibilitychange',sync);
  sync();return {get blocked(){return blocked;}};
}
