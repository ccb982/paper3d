"""Bake a seamless animated projected fire volume into one shared linear-data RGBA atlas.
This is an offline procedural emission/absorption volume, not a Navier-Stokes simulation.
No GPU solver or per-effect ray marching is needed at runtime. NumPy + Pillow.
RGB store integrated cool, warm and hot emission; alpha stores optical thickness.
"""
from pathlib import Path
import numpy as np
from PIL import Image

WIDTH, HEIGHT, COLS, ROWS, STEPS = 96, 128, 8, 4, 30
FRAMES = COLS * ROWS
rng = np.random.default_rng(291723)
grid = rng.random((16, 16, 16), dtype=np.float32)
x = np.linspace(-.58, .58, WIDTH, dtype=np.float32)[None, None, :]
y = np.linspace(1.15, -.08, HEIGHT, dtype=np.float32)[None, :, None]
z = np.linspace(.58, -.58, STEPS, dtype=np.float32)[:, None, None]
dt = 1.16/STEPS

def smooth(a, b, v):
    t = np.clip((v-a)/(b-a), 0, 1)
    return t*t*(3-2*t)

def noise(a,b,c):
    a,b,c=np.broadcast_arrays(a,b,c)
    i,j,k = np.floor(a).astype(np.int32),np.floor(b).astype(np.int32),np.floor(c).astype(np.int32)
    u,v,w = a-i,b-j,c-k
    u,v,w = u*u*(3-2*u),v*v*(3-2*v),w*w*(3-2*w)
    i,j,k=i%16,j%16,k%16
    ip,jp,kp=(i+1)%16,(j+1)%16,(k+1)%16
    n00=grid[i,j,k]*(1-u)+grid[ip,j,k]*u
    n10=grid[i,jp,k]*(1-u)+grid[ip,jp,k]*u
    n01=grid[i,j,kp]*(1-u)+grid[ip,j,kp]*u
    n11=grid[i,jp,kp]*(1-u)+grid[ip,jp,kp]*u
    return ((n00*(1-v)+n10*v)*(1-w)+(n01*(1-v)+n11*v)*w).astype(np.float32)

def bake(frame):
    t = frame / FRAMES
    phase = 2*np.pi*t
    # Rising periodic turbulence. Coordinates are 3-D, and periodic in advective y.
    rise = y*6.0 - 16*t
    curl = noise(x*3.8+3.2, rise+2.7, z*3.8+4.3)-.5
    curl2 = noise(x*4.1+8.1, rise+5.1, z*4.1+1.7)-.5
    px=x + curl*(.13+.30*np.clip(y,0,1)) + .045*np.sin(7*y+phase)
    pz=z + curl2*(.13+.21*np.clip(y,0,1))
    field=np.full((STEPS,HEIGHT,WIDTH),-1.,dtype=np.float32)
    # Three coherent hot tongues share a foot but curl, lean, and decay independently.
    for cx,cz,height,rad,offset in [(-.105,.01,.89,.215,.2),(.125,-.045,.69,.177,2.2),(.015,.13,1.01,.168,4.0)]:
        H=height+ .07*np.sin(phase+offset)+.045*np.sin(2*phase+1.7*offset)
        h=np.clip(y/H,0,1.15)
        rr=rad*(.63+.65*np.exp(-((h-.22)/.25)**2))*np.maximum(.01,1-h)**.53
        # Covariant plume bend, wider just above the base, narrowing asymmetrically.
        lx=px-cx*(1+.58*h)-.065*np.sin(5.7*h+phase+offset)*h
        lz=pz-cz*(1+.27*h)+.045*np.sin(5.1*h-phase+offset)*h
        distance=np.sqrt(lx*lx+(lz*1.10)**2)
        lobe=1-distance/np.maximum(.012,rr)
        lobe=np.minimum(lobe, (H-y)*7.3)
        field=np.maximum(field,lobe)
    n1=noise(px*10.2+1.3, y*10.5-16*t+6.2,pz*9.3+2.1)
    n2=noise(px*21.6-3.1,y*21.5-32*t+1.8,pz*20.2+4.1)
    n3=noise(px*46.1+8,y*40.5-48*t+2,pz*43.2-3)
    turbulence=.78*(n1-.5)+.44*(n2-.5)+.18*(n3-.5)
    f=field+turbulence*(.60+.75*np.clip(y,0,1))
    base=smooth(-.025,.085,y)*(1-smooth(.93,1.14,y))
    # Sparse hot pockets detach at the top; avoid a uniform filled cone.
    density=smooth(-.13,.38,f)*base*(.16+.84*smooth(.18,.79,n1*.61+n2*.39))
    temp=np.clip(.96-.70*np.clip(y,0,1)+.28*f+.24*(n2-.5),0,1)
    # Hot central gases, warm envelope and thin red edge, depth-integrated front to back.
    cool=(.18+.61*smooth(-.13,.21,f))*(1-.48*temp)
    warm=smooth(.22,.76,temp)*(.35+.65*smooth(.13,.83,n1*.45+n2*.55))
    hot=smooth(.64,1.,temp)*smooth(.15,.73,f)*(.26+.74*smooth(.34,.78,n2+.12*n3))
    absorption=1-np.exp(-density*dt*5.8)
    tau=np.cumprod(1-absorption+1e-7,axis=0)
    before=np.concatenate([np.ones_like(tau[:1]),tau[:-1]],axis=0)
    weights=before*absorption
    rgba=np.stack([(weights*cool).sum(0),(weights*warm).sum(0),(weights*hot).sum(0),1-tau[-1]],axis=-1)
    rgba[:2,:,:]=0;rgba[-2:,:,:]=0;rgba[:,:2,:]=0;rgba[:,-2:,:]=0
    return np.uint8(np.clip(rgba*255+.5,0,255))

if __name__=='__main__':
    atlas=np.zeros((HEIGHT*ROWS,WIDTH*COLS,4),np.uint8)
    for frame in range(FRAMES):
        tile=bake(frame); row,col=divmod(frame,COLS)
        atlas[row*HEIGHT:(row+1)*HEIGHT,col*WIDTH:(col+1)*WIDTH]=tile
    out=Path(__file__).resolve().parents[1]/'src/vfx/assets/volume-fire.png'
    out.parent.mkdir(exist_ok=True)
    Image.fromarray(atlas).save(out,optimize=True)
    print(out,atlas.shape,out.stat().st_size)
