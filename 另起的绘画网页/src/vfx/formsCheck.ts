// Read-only contact sheet. All cards use one workbench renderer and the same budget as playback.
import { openSharedProject } from './sharedStore'
import { PreviewRenderer } from './preview/PreviewRenderer'
import { duration, resolve, track, type Group, type Project } from './presets'
import { isForm } from './runtime/forms'
import { planBudget } from './budget'

const main=document.querySelector('main')!, nav=document.querySelector('nav')!
const status=document.querySelector<HTMLElement>('#status')!, slider=document.querySelector('input')!
const tier=document.querySelector<HTMLButtonElement>('#tier')!, background=document.querySelector<HTMLButtonElement>('#backdrop')!
const grain=document.querySelector<HTMLButtonElement>('#grain')!
function start(project:Project){
  const surface=document.createElement('canvas'),renderer=new PreviewRenderer(surface,{alwaysCloud:false})
  renderer.resize(256,224)
  const single=project.units.filter(u=>isForm(u.kind)).map(u=>({id:u.id,name:u.name,tracks:[track(u.id,0,1,{id:'demo-'+u.id})]}))
  const field=project.groups.filter(g=>g.id.startsWith('field-'))
  const sets:[string,Group[]][]=[
    ['新单体',single],['弹药',field.filter(g=>/^field-(fire|hit)-/.test(g.id))],
    ['道具与部署',field.filter(g=>!/^field-(fire|hit)-/.test(g.id)&&!g.name.includes('收集'))],
    ['采集',field.filter(g=>g.name.includes('收集'))],['其他组合',project.groups.filter(g=>!field.includes(g))],
  ]
  let index=0,lite=false,showGrain=true,raf=0
  const resources={textureBytes:()=>null,stencilCost:()=>null}
  function draw(){
    cancelAnimationFrame(raf)
    main.replaceChildren()
    const fraction=Number(slider.value)*.01
    document.querySelector('output')!.textContent=slider.value+'%'
    const groups=sets[index][1],warnings=new Set<string>()
    for(const g of groups){
      const rows=g.tracks.map(t=>resolve(project,t)).filter(r=>!r.muted)
      if(!showGrain)for(const r of rows)if(r.look.fractal)r.look.fractal=0
      const plan=planBudget(rows,lite,resources)
      if(plan.skipped.length)warnings.add(g.name+' · '+plan.skipped.map(item=>item.reason).join(' / '))
      const card=document.createElement('button'),canvas=document.createElement('canvas')
      canvas.width=256;canvas.height=224
      const ctx=canvas.getContext('2d')!,footer=document.createElement('footer'),time=document.createElement('small')
      const length=duration(g)
      footer.append(g.name,time)
      card.append(canvas,footer);main.append(card)
      card.title='播放 · '+rows.map(r=>project.units.find(u=>u.id===r.unit)?.name).join(' / ')
      const zoom=g.id==='field-cover' ? .68 : index===4 ? .88 : index===3 ? 1.36 : 1
      const setup=()=>renderer.configure(plan,zoom,false)
      function paint(t:number,dt=0){
        const stats=renderer.render(t,dt)
        if(stats.warning)warnings.add(stats.warning)
        ctx.clearRect(0,0,256,224);ctx.drawImage(surface,0,0,256,224)
        time.textContent=Math.round(t*1000)+' ms'
      }
      setup();paint(fraction*length)
      card.onclick=()=>{
        cancelAnimationFrame(raf);setup()
        const begin=performance.now();let last=begin
        function play(now:number){
          const t=Math.max(0,(now-begin)/1000)
          if(t>=length){draw();return}
          paint(t,Math.max(0,(now-last)*.001));last=now;raf=requestAnimationFrame(play)
        }
        raf=requestAnimationFrame(play)
      }
    }
    status.textContent=warnings.size?[...warnings].join('\n'):'共 '+groups.length+' 项 · 点击画面播放单项，拖动进度条对照同一阶段。'
  }
  sets.forEach(([label],i)=>{
    const b=document.createElement('button')
    b.textContent=label;b.setAttribute('aria-pressed',String(i===index))
    b.onclick=()=>{index=i;for(const item of nav.children)item.setAttribute('aria-pressed',String(item===b));draw()}
    nav.append(b)
  })
  tier.onclick=()=>{lite=!lite;tier.setAttribute('aria-pressed',String(lite));draw()}
  grain.onclick=()=>{showGrain=!showGrain;grain.setAttribute('aria-pressed',String(showGrain));draw()}
  background.onclick=()=>{
    const light=background.getAttribute('aria-pressed')!=='true'
    background.setAttribute('aria-pressed',String(light))
    document.body.style.setProperty('--stage',light?'#e5e3dc':'#131f30')
  }
  slider.oninput=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(draw)}
  draw()
}
openSharedProject().then(({project,error})=>{
  if(!project)throw Error(error||'请从编辑器开发服务器打开共享工程')
  start(project)
}).catch(e=>{status.textContent=String(e)})
