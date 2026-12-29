/** 形态编号也是编辑器和游戏之间的协议。道具、弹种和配色只存在于组合轨道。 */
export const FORM_ID = {
  arc:12, 'shock-jet':13, frost:14, splash:15, helix:16, 'hex-shell':17, fault:18,
  chips:19, petals:20, bubbles:21,
} as const
export type Form = keyof typeof FORM_ID
export const forms = Object.keys(FORM_ID) as Form[]
export const isForm = (kind:string):kind is Form => Object.prototype.hasOwnProperty.call(FORM_ID,kind)
export const isParticle = (kind:string) =>
  kind==='spark'||kind==='smoke'||kind==='chips'||kind==='petals'||kind==='bubbles'

// 与 formsGlsl 中各自的最大绘制矩形一致。位移、旋转不增加屏幕覆盖面积。
export function formArea(kind:Form, shape:number, width:number, count:number) {
  switch(kind) {
    case 'arc': return 4*.66*.64
    case 'shock-jet': return 4*.56*.64
    case 'frost': case 'hex-shell': return 4
    case 'splash': return 4*.8
    case 'helix': return 4*.78*.89
    case 'fault': return 4*(.28+.4*shape)
    case 'chips': return 4*count*(.055+.107*width)**2
    case 'petals': return 4*count*(.073+.12*width)**2
    case 'bubbles': return 4*count*(.054+.122*width)**2
  }
}
