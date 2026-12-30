import type {BuildKind} from '../../config/coverGeometry';
import {MOBILE_RUNTIME} from '../../platform/RuntimeBudget';

/** 桌面键盘和触屏共用同一组操作。按钮不向战场传递开火或转镜输入。 */
export class BuildingControls {
  private root=document.createElement('div');
  private detail=document.createElement('span');
  private rotate=this.button('R');
  private hover=this.button('V');
  private remove=this.button('X');
  private pressed=new Set<string>();

  constructor(){
    const root=this.root;
    root.id='building-controls';
    root.style.cssText='display:none;position:fixed;left:50%;top:64%;transform:translateX(-50%);width:max-content;max-width:60vw;z-index:32;align-items:center;justify-content:center;gap:5px;flex-wrap:wrap;pointer-events:none;font:600 12px/1.3 "Microsoft YaHei",sans-serif';
    this.detail.style.cssText='background:#101820d9;color:white;padding:6px 10px;border-left:3px solid currentColor;letter-spacing:.5px';
    root.append(this.detail,this.rotate,this.hover,this.remove);
    document.body.append(root);
    window.addEventListener('keydown',this.key);
  }

  private button(key:string){
    const b=document.createElement('button');
    b.id='build-'+key.toLowerCase();
    b.type='button';b.tabIndex=-1;
    b.style.cssText='pointer-events:auto;touch-action:none;cursor:pointer;border:1px solid #ffffff66;background:#18232ded;color:#fff;border-radius:3px;padding:6px 9px;font:inherit;min-height:'+(MOBILE_RUNTIME?35:29)+'px';
    for(const event of ['pointerdown','pointerup','touchstart','touchend','mousedown','mouseup','click','contextmenu']){
      b.addEventListener(event,e=>{e.stopPropagation();if(event==='contextmenu')e.preventDefault();});
    }
    b.addEventListener('click',()=>{this.pressed.add(key);b.blur();});
    return b;
  }
  private key=(e:KeyboardEvent)=>{
    if(this.root.style.display==='none'||e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
    if((e.target as HTMLElement)?.closest?.('input,select,textarea,[contenteditable]'))return;
    const btn=e.code==='KeyR'?this.rotate:e.code==='KeyV'?this.hover:e.code==='KeyX'?this.remove:null;
    if(!btn||btn.hidden)return;
    e.preventDefault();this.pressed.add(e.code.slice(3));
  };
  consume(key:'R'|'V'|'X'){return this.pressed.delete(key);}
  private label(b:HTMLButtonElement,key:string,label:string,active:boolean){
    b.hidden=!label;
    if(!label)return;
    const next=MOBILE_RUNTIME?label:key+'  '+label;
    if(b.textContent!==next)b.textContent=next;
    b.style.background=active?(key==='X'?'#943829':'#166e7b'):'#18232ded';
  }
  update(kind:BuildKind|undefined,text:string,alternate:boolean,floating:boolean,target:string,confirm:boolean,bad:boolean){
    if(!kind&&!target){this.hide();return;}
    this.root.style.display='flex';
    this.detail.hidden=!text;
    if(this.detail.textContent!==text)this.detail.textContent=text;
    this.detail.style.color=bad||confirm?'#ffac8d':'#bafbef';
    this.label(this.rotate,'R',kind==='wall'?(alternate?'转角 · 开':'旋转 / 转角'):kind==='slab'&&!floating?(alternate?'微调 · 开':'沿墙微调'):'',alternate);
    this.label(this.hover,'V',kind==='slab'?(floating?'悬空 · 开':'悬空'):'',floating);
    this.label(this.remove,'X',target?(confirm?'确认拆除':'拆除'+target):'',confirm);
  }
  hide(){this.root.style.display='none';this.pressed.clear();}
  dispose(){this.root.remove();window.removeEventListener('keydown',this.key);}
}
