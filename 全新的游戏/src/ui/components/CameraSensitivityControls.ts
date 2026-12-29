import { MOBILE_RUNTIME } from '../../platform/RuntimeBudget';
import { getLookSensitivityPercent, setLookSensitivityPercent, LOOK_SENSITIVITY_DEFAULT, LOOK_SENSITIVITY_MIN, LOOK_SENSITIVITY_MAX, type LookDevice } from '../../platform/input/CameraPreferences';

let nextId=0;
/** One shared widget for base settings and the in-sortie camera panel. */
export function createCameraSensitivityControls():{root:HTMLDivElement;refresh:()=>void}{
  const uid=++nextId;
  const root=document.createElement('div');root.className='camera-sensitivity-controls';
  root.style.cssText='display:flex;flex-direction:column;gap:8px;padding:10px;box-sizing:border-box;min-width:0;color:#313131;font:13px "Microsoft YaHei",sans-serif;';
  const hint=document.createElement('div');hint.textContent='镜头旋转灵敏度 · 100% 为原速度，不影响缩放或移动。';hint.style.cssText='font-size:12px;line-height:1.4;color:#616166;';root.append(hint);
  const rows:{device:LookDevice;slider:HTMLInputElement;value:HTMLOutputElement}[]=[];
  const order:LookDevice[]=MOBILE_RUNTIME?['touch','mouse']:['mouse','touch'];
  for(const device of order){
    const row=document.createElement('div');row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 8px;align-items:center;padding:8px 0;border-top:1px solid #dfdfdf';
    const label=document.createElement('label');label.textContent=device==='touch'?'触屏转视角':'鼠标转视角';label.style.fontWeight='bold';
    const value=document.createElement('output');value.style.cssText='font:700 13px Consolas,monospace;text-align:right;min-width:46px;';
    const slider=document.createElement('input');slider.type='range';slider.min=String(LOOK_SENSITIVITY_MIN);slider.max=String(LOOK_SENSITIVITY_MAX);slider.step='1';slider.dataset.lookDevice=device;slider.setAttribute('aria-label',label.textContent);
    slider.style.cssText='width:100%;min-width:0;height:30px;margin:0;accent-color:#303030;touch-action:none;cursor:pointer;';
    label.htmlFor='look-sensitivity-'+uid+'-'+device;slider.id=label.htmlFor;
    const reset=document.createElement('button');reset.type='button';reset.textContent='默认';reset.style.cssText='min-height:30px;padding:4px 8px;font:600 11px "Microsoft YaHei",sans-serif;background:#fff;color:#313131;border:1px solid #bcbcbc;border-radius:4px;touch-action:manipulation;cursor:pointer;';
    const sync=()=>{slider.value=String(getLookSensitivityPercent(device));value.textContent=slider.value+'%';};
    slider.addEventListener('input',()=>{setLookSensitivityPercent(device,Number(slider.value));sync();});
    reset.addEventListener('click',()=>{setLookSensitivityPercent(device,LOOK_SENSITIVITY_DEFAULT);sync();});
    row.append(label,value,slider,reset);root.append(row);rows.push({device,slider,value});sync();
  }
  return {root,refresh:()=>{for(const row of rows){row.slider.value=String(getLookSensitivityPercent(row.device));row.value.textContent=row.slider.value+'%';}}};
}
