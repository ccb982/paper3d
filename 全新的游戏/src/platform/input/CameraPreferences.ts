/** Device-local preferences, independent of save games. No localStorage reads
 * in the camera hot path; storage restrictions only disable persistence. */
export type LookDevice = 'touch'|'mouse';
export const LOOK_SENSITIVITY_MIN = 10;
export const LOOK_SENSITIVITY_MAX = 400;
export const LOOK_SENSITIVITY_DEFAULT = 100;
const KEY = 'arknights_rogue_camera_sensitivity_v1';
const values:Record<LookDevice,number>={touch:100,mouse:100};
function valid(v:unknown):number{
  return typeof v==='number'&&Number.isFinite(v)
    ? Math.max(LOOK_SENSITIVITY_MIN,Math.min(LOOK_SENSITIVITY_MAX,Math.round(v)))
    : LOOK_SENSITIVITY_DEFAULT;
}
try{
  const saved=JSON.parse(localStorage.getItem(KEY)??'{}')??{};
  values.touch=valid(saved.touch);values.mouse=valid(saved.mouse);
}catch{/* first run or private browsing */}
export function getLookSensitivityPercent(device:LookDevice):number{return values[device];}
export function getLookSensitivityMultiplier(device:LookDevice):number{return values[device]/100;}
export function setLookSensitivityPercent(device:LookDevice,percent:number):void{
  const value=valid(percent);if(value===values[device])return;
  values[device]=value;
  try{localStorage.setItem(KEY,JSON.stringify(values));}catch{/* keep current session value */}
}
