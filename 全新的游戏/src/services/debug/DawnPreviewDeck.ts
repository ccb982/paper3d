import * as THREE from 'three';

/** A static, single-draw test surface. The gaps make the scale of the expanding
 * front visible and the lit plates show the opacity of the dark thorns. */
export function createDawnPreviewDeck(){
  const positions:number[]=[],colors:number[]=[];
  const tint=new THREE.Color();
  const plate=(x:number,y:number,z:number,w:number,h:number,color:number,gain:number)=>{
    tint.setHex(color);
    for(const [u,v] of [[0,0],[1,0],[0,1],[1,0],[1,1],[0,1]]){
      const px=x+u*w,py=y+v*h;
      // Receding rows, lit from the upper right. All plates sit behind the effect.
      const light=gain*(.64+.26*v+.10*u)*Math.max(.13,1-.088*(px-.28)**2-.22*(py-.06)**2);
      positions.push(px*(1-.093*py),py*.835,z-2.2-py*.46);
      colors.push(tint.r*light,tint.g*light,tint.b*light);
    }
  };
  plate(-6,-2,-.12,12,4,0x423733,1);
  const step=.448;
  for(let j=-4;j<=4;j++)for(let i=-12;i<=12;i++){
    const x=(i-.5)*step,y=(j-.5)*step;
    const trim=Math.abs(j)===3||Math.abs(i)===5;
    const gain=.91+.12*Math.sin(31*i-17*j);
    const base=trim?0x695d57:0xc09b76;
    plate(x,y,0,step-.006,step-.011,0x312b2b,1);
    plate(x+.005,y+.022,.01,step-.016,step-.041,trim?0x827566:0xdfc19d,gain);
    plate(x+.009,y+.022,.02,step-.022,step-.048,base,gain);
    plate(x+.012,y+.022,.03,.012,step-.048,0x4d4139,.64);
    if(trim){
      plate(x+.035,y+.06,.04,.102,.012,0xf7a647,1);
      plate(x+.15,y+.06,.04,.028,.012,0xf7a647,1);
    }else{
      plate(x+.039,y+.038,.04,.016,.011,0x443631,.77);
      plate(x+step-.042,y+.038,.04,.016,.011,0x443631,.77);
    }
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  return new THREE.Mesh(geometry,new THREE.MeshBasicMaterial({vertexColors:true,toneMapped:false}));
}
