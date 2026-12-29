import * as THREE from 'three';

/** High-DPI 2D layer for the existing FTX button meshes, not another WebGL context.
 * Only the occupied UI rectangle is allocated; repaint only on texture/opacity/size changes. */
export class MobileButtonCanvas {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d');
  private stamp = '';
  constructor() {
    this.canvas.dataset.ftxButtonLayer = 'true';
    this.canvas.style.cssText = 'position:fixed;z-index:1;pointer-events:none;display:none;';
    document.body.appendChild(this.canvas);
  }
  hide(): void { this.canvas.style.display = 'none'; }
  render(host:HTMLCanvasElement, meshes:readonly THREE.Mesh[], camera:THREE.OrthographicCamera,onAspect?:(aspect:number)=>void): boolean {
    const ctx=this.ctx;
    if(!ctx || !meshes.length)return false;
    const rect=host.getBoundingClientRect();
    if(rect.width<=0||rect.height<=0)return false;
    // Reflow dynamic text before reading texture versions for the 2D composite.
    onAspect?.(rect.width/rect.height);
    // The source meshes share the same orthographic screen coordinates as the hit test.
    const aspect=camera.right-camera.left;
    const px=(x:number)=>x/aspect*rect.width;
    const py=(y:number)=>(1-y)*rect.height;
    let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
    for(const mesh of meshes){const p=mesh.geometry.getAttribute('position');for(let i=0;i<p.count;i++){
      const x=px(p.getX(i)),y=py(p.getY(i));l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
    }}
    l=Math.max(0,Math.floor(l)-2);t=Math.max(0,Math.floor(t)-2);
    r=Math.min(rect.width,Math.ceil(r)+2);b=Math.min(rect.height,Math.ceil(b)+2);
    const w=r-l,h=b-t,dpr=Math.min(window.devicePixelRatio||1,3);
    const iw=Math.max(1,Math.ceil(w*dpr)),ih=Math.max(1,Math.ceil(h*dpr));
    const ordered=[...meshes].sort((a,b)=>a.position.z-b.position.z);
    const stamp=[iw,ih,w,h,l,t,rect.left,rect.top,...ordered.map(mesh=>{
      const mat=mesh.material as THREE.MeshBasicMaterial;
      return `${mat.opacity}/${mat.map?.version??0}/${mat.visible}`;
    })].join('|');
    this.canvas.style.display='block';
    if(stamp===this.stamp)return true;
    this.stamp=stamp;
    Object.assign(this.canvas.style,{left:`${rect.left+l}px`,top:`${rect.top+t}px`,width:`${w}px`,height:`${h}px`});
    if(this.canvas.width!==iw)this.canvas.width=iw;if(this.canvas.height!==ih)this.canvas.height=ih;
    ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,iw,ih);
    ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
    const dx=(x:number)=>(px(x)-l)*iw/w,dy=(y:number)=>(py(y)-t)*ih/h;
    for(const mesh of ordered){
      const mat=mesh.material as THREE.MeshBasicMaterial;if(!mat.visible||mat.opacity<=0)continue;
      const p=mesh.geometry.getAttribute('position'), uv=mesh.geometry.getAttribute('uv');
      const map=mat.map,image=map?.image as HTMLCanvasElement|undefined;
      ctx.globalAlpha=mat.opacity;
      for(let i=0;i+2<p.count;i+=3){
        const x=[0,1,2].map(j=>dx(p.getX(i+j))),y=[0,1,2].map(j=>dy(p.getY(i+j)));
        ctx.save();ctx.beginPath();ctx.moveTo(x[0],y[0]);ctx.lineTo(x[1],y[1]);ctx.lineTo(x[2],y[2]);ctx.closePath();
        if(image&&uv&&map){
          const u=[0,1,2].map(j=>uv.getX(i+j)*image.width);
          const v=[0,1,2].map(j=>(map.flipY?1-uv.getY(i+j):uv.getY(i+j))*image.height);
          const a=u[1]-u[0],bb=u[2]-u[0],c=v[1]-v[0],d=v[2]-v[0],det=a*d-bb*c;
          if(Math.abs(det)>1e-8){
            const A=((x[1]-x[0])*d-(x[2]-x[0])*c)/det,B=((y[1]-y[0])*d-(y[2]-y[0])*c)/det;
            const C=((x[2]-x[0])*a-(x[1]-x[0])*bb)/det,D=((y[2]-y[0])*a-(y[1]-y[0])*bb)/det;
            ctx.clip();ctx.setTransform(A,B,C,D,x[0]-A*u[0]-C*v[0],y[0]-B*u[0]-D*v[0]);
            ctx.drawImage(image,0,0);
          }
        }else {ctx.fillStyle=`#${mat.color.getHexString()}`;ctx.fill();}
        ctx.restore();
      }
    }
    ctx.globalAlpha=1;
    return true;
  }
  dispose():void{this.canvas.remove();this.canvas.width=this.canvas.height=1;this.ctx=null;}
}
