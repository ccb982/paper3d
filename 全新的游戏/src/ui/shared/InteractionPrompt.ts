import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';

/** Keep the authored prompt style and keyboard behavior on desktop.
 * On touch, the actual displayed prompt is the button; no second action path. */
export function createInteractionPrompt(onActivate:()=>void):HTMLDivElement|HTMLButtonElement {
  if(!MOBILE_RUNTIME)return document.createElement('div');
  const button=document.createElement('button');
  button.type='button';
  button.dataset.touchPrompt='true';
  button.addEventListener('click',e=>{
    if(!button.isConnected||button.style.display==='none'||button.disabled)return;
    e.stopPropagation();onActivate();
  });
  return button;
}
