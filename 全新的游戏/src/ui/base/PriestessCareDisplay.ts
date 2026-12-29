import type * as THREE from 'three';

type Point={x:number;y:number};
type Corners={tl:Point;tr:Point;bl:Point;br:Point};
// Exported annotation region 1, normalized through region 0 (reference screenshot).
// Y is measured from the screen bottom, like MainButtons.
const REGION:readonly Point[] = [{"x":0.8025713,"y":0.6429826},{"x":0.7622907,"y":0.6390869},{"x":0.7606922,"y":0.611334},{"x":0.8753502,"y":0.6132092},{"x":0.8753502,"y":0.6759147},{"x":0.8689009,"y":0.6809717},{"x":0.8087505,"y":0.6782686},{"x":0.8081696,"y":0.6495659},{"x":0.8025713,"y":0.6429826}];
const FONT_FAMILY='"Microsoft YaHei","PingFang SC",sans-serif';
type Row={x:number;y:number;text:string};
type Page={font:number;rows:Row[]};

/** Text is painted into the existing terminal button canvas, never a separate mesh. */
export class PriestessCareDisplay {
  private readonly ctx:CanvasRenderingContext2D;
  private readonly w=768;
  private h:number;
  private aspect:number;
  private readonly polygon:Point[];
  private readonly bounds:{left:number;right:number;top:number;bottom:number};
  private readonly original:ImageData;
  private readonly patch:{x:number;y:number};
  private messages:readonly string[]=[];
  private queue:string[]=[];
  private current='';
  private pages:Page[]=[];
  private pageIndex=0;
  private elapsed=0;
  private hold=0;
  private disposed=false;
  constructor(private readonly texture:THREE.CanvasTexture,corners:Corners,aspect:number){
    const canvas=texture.image as HTMLCanvasElement;
    this.ctx=canvas.getContext('2d')!;
    const buttonWidth=corners.tr.x-corners.tl.x;
    const meanHeight=((corners.bl.y-corners.tl.y)+(corners.br.y-corners.tr.y))*.5;
    this.aspect=Math.max(.1,aspect);
    this.h=this.w*meanHeight/(buttonWidth*this.aspect);
    // Exact inverse of the two triangles and UVs already used by the button.
    this.polygon=REGION.map(p=>{
      const u=(p.x-corners.tl.x)/buttonWidth;
      const diagonal=corners.bl.y+(corners.tr.y-corners.bl.y)*u;
      const top=corners.bl.y+(corners.br.y-corners.bl.y)*u;
      const bottom=corners.tl.y+(corners.tr.y-corners.tl.y)*u;
      const v=p.y>=diagonal ? 1+(p.y-top)/(corners.br.y-corners.tr.y)
        : (p.y-bottom)/(corners.bl.y-corners.tl.y);
      return {x:u*this.w,y:(1-v)*this.h};
    });
    this.bounds={left:Math.min(...this.polygon.map(p=>p.x)),right:Math.max(...this.polygon.map(p=>p.x)),
      top:Math.min(...this.polygon.map(p=>p.y)),bottom:Math.max(...this.polygon.map(p=>p.y))};
    const sx=canvas.width/this.w,sy=canvas.height/this.h;
    const x=Math.max(0,Math.floor(this.bounds.left*sx)-2),y=Math.max(0,Math.floor(this.bounds.top*sy)-2);
    const r=Math.min(canvas.width,Math.ceil(this.bounds.right*sx)+2),b=Math.min(canvas.height,Math.ceil(this.bounds.bottom*sy)+2);
    this.patch={x,y};this.original=this.ctx.getImageData(x,y,r-x,b-y);
  }
  /** The original texture patch is UV-invariant. Reflow only when the actual
   * screen aspect changes (e.g. portrait boot → landscape fullscreen). */
  setViewportAspect(aspect:number):void{
    if(this.disposed||!Number.isFinite(aspect)||aspect<=0||Math.abs(aspect/this.aspect-1)<.001)return;
    const scale=this.aspect/aspect;
    this.aspect=aspect;this.h*=scale;
    for(const p of this.polygon)p.y*=scale;
    this.bounds.top*=scale;this.bounds.bottom*=scale;
    if(this.current){
      const elapsed=this.elapsed;
      this.pages=this.layout(this.current);this.pageIndex=0;
      this.paint();this.elapsed=Math.min(elapsed,this.hold);
    }
  }
  setMessages(messages:readonly string[]){
    if(this.disposed)return;
    const next=[...new Set(messages.filter(Boolean))];
    if(next.length===this.messages.length&&next.every((v,i)=>v===this.messages[i]))return;
    this.messages=next;this.queue=[];
    if(!next.length){this.current='';this.pages=[];this.restore();return;}
    if(!next.includes(this.current))this.advance();
  }
  private restore(){
    this.ctx.putImageData(this.original,this.patch.x,this.patch.y);
    this.texture.needsUpdate=true;
  }
  private nextLine(){
    if(!this.queue.length){
      this.queue=[...this.messages];
      for(let i=this.queue.length-1;i>0;i--){
        const j=Math.floor(Math.random()*(i+1));
        [this.queue[i],this.queue[j]]=[this.queue[j],this.queue[i]];
      }
      if(this.queue.length>1&&this.queue[0]===this.current)
        [this.queue[0],this.queue[1]]=[this.queue[1],this.queue[0]];
    }
    return this.queue.shift()??'';
  }
  private advance(){
    this.current=this.nextLine();this.pageIndex=0;
    this.pages=this.layout(this.current);
    this.paint();
  }
  update(dt:number,active:boolean){
    if(this.disposed||!active||!this.messages.length||!Number.isFinite(dt)||dt<=0)return;
    this.elapsed+=dt;
    if(this.elapsed<this.hold)return;
    if(this.pageIndex+1<this.pages.length){this.pageIndex++;this.paint();}
    else if(this.messages.length>1||this.pages.length>1)this.advance();
  }
  private interval(y:number):[number,number]|null{
    const xs:number[]=[];
    for(let i=0;i<this.polygon.length;i++){
      const a=this.polygon[i],b=this.polygon[(i+1)%this.polygon.length];
      if((a.y<=y&&b.y>y)||(b.y<=y&&a.y>y))xs.push(a.x+(y-a.y)*(b.x-a.x)/(b.y-a.y));
    }
    xs.sort((a,b)=>a-b);
    let widest:[number,number]|null=null;
    for(let i=0;i+1<xs.length;i+=2)if(!widest||xs[i+1]-xs[i]>widest[1]-widest[0])widest=[xs[i],xs[i+1]];
    return widest;
  }
  private layout(text:string):Page[]{
    const chars=Array.from(text),ctx=this.ctx;
    // Search the exact polygon for one or two unobstructed baselines at the
    // largest font. Both rows must fit simultaneously, not paginate.
    const pad=2;
    // Center of the existing CURRENT badge in the action-button texture.
    const badgeCenterY=this.h*.648;
    for(let font=25;font>=9;font--){
      ctx.font='700 '+font+'px '+FONT_FAMILY;
      const spans:{x:number;y:number;width:number}[]=[];
      for(let y=this.bounds.top+pad;y+font<=this.bounds.bottom-pad;y+=.75){
        const a=[this.interval(y+.4),this.interval(y+font*.5),this.interval(y+font-.4)];
        if(a.some(v=>!v))continue;
        const left=Math.max(...a.map(v=>v![0]))+pad;
        const right=Math.min(...a.map(v=>v![1]))-pad;
        if(right>left)spans.push({x:left,y,width:right-left});
      }
      let best:{score:number;rows:Row[]}|null=null;
      for(const row of spans){
        const width=ctx.measureText(text).width;
        if(width<=row.width){
          const score=Math.abs(row.y+font*.55-badgeCenterY)*10+(row.width-width)*.15;
          if(!best||score<best.score)best={score,rows:[{x:row.x,y:row.y,text}]};
        }
      }
      if(best)return [{font,rows:best.rows}];
      for(let cut=1;cut<chars.length;cut++){
        const first=chars.slice(0,cut).join(''),second=chars.slice(cut).join('');
        // Do not start a line with closing punctuation.
        if(/^[\u3001\u3002\uff0c\uff01\uff1f\uff1a\uff1b]/.test(second))continue;
        const w1=ctx.measureText(first).width,w2=ctx.measureText(second).width;
        for(const a of spans){
          if(w1>a.width)continue;
          for(const b of spans){
            // Anchor the upper row to the CURRENT badge; use the bottom of
            // the marked area for the second row instead of packing them tight.
            if(b.y-a.y<font*1.16||w2>b.width)continue;
            const upperError=Math.abs(a.y+font*.55-badgeCenterY);
            const lowerError=Math.abs(b.y+font-(this.bounds.bottom-pad));
            const score=upperError*16+lowerError*10+(a.width-w1+b.width-w2)*.12+Math.abs(w1/a.width-w2/b.width)*3;
            if(!best||score<best.score)best={score,rows:[{x:a.x,y:a.y,text:first},{x:b.x,y:b.y,text:second}]};
          }
        }
      }
      if(best)return [{font,rows:best.rows}];
    }
    return [];
  }
  private paint(){
    this.restore();this.elapsed=0;
    const page=this.pages[this.pageIndex];
    if(!page){this.hold=6;return;}
    const ctx=this.ctx,canvas=ctx.canvas;
    ctx.save();ctx.setTransform(canvas.width/this.w,0,0,canvas.height/this.h,0,0);
    ctx.beginPath();this.polygon.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));
    ctx.closePath();ctx.clip();
    ctx.font='700 '+page.font+'px '+FONT_FAMILY;
    ctx.textAlign='left';ctx.textBaseline='top';ctx.fillStyle='#14181c';
    // Subtle synthetic weight; keep measured advances and line positions unchanged.
    ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=.75;ctx.lineJoin='round';
    for(const row of page.rows){ctx.strokeText(row.text,row.x,row.y);ctx.fillText(row.text,row.x,row.y);}
    ctx.restore();this.texture.needsUpdate=true;
    this.hold=Math.max(4.5,Math.min(8,page.rows.reduce((n,r)=>n+r.text.length,0)*.17+1));
  }
  dispose(){this.disposed=true;this.messages=[];this.queue=[];this.pages=[];}
}
