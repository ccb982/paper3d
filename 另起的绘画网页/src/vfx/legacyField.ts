import { fnv1a32 } from '../assetBundle/zipStore.ts'
import type { Project, Look } from './presets.ts'

// ABI 2 catalog, fnv1a32(JSON.stringify(unit)) without its editor folder.
// Compare the full record including name and look. Never collapse a hand-edited unit
// or a newly created preset just because its kind, ID prefix or colour matches.
const original = new Set(`
c2879903 ad2a22a2 0016c37e 270dec59 472e5db0 feed70dd 8d694081 25a68a7b
3719db11 10bc84ca bea5ab27 5a9afb25 4265013f 8640a973 56af4af7 b57e874c
b3606c77 8fe10038 2aced5b5 9412d05e b05ebe1f a89bf242 f451468b 213d36da
cd48b04f 531258a4 56dd8464 9511f388 bbf061f5 e7e6b9ee a0059c2c 2facceaf
e4777c11 1ef36553 3f7052a6 427a1c6d 01296378 3fb87715 b0fd152f 90e8ea4d
df74071b ce2c8133 5afb5a7b bd06927c 7fcd6ab3 32753a41
`.trim().split(/\s+/))
const folders=new Set(['field-folder-gun','field-folder-supply','field-folder-build','field-folder-gather'])

export function foldFieldVariants(p:Project):Project {
  if(!p.units.some(u=>u.id.startsWith('field-')))return p
  const bases=new Map(p.units.filter(u=>u.id===u.kind).map(u=>[u.id,u]))
  const replacements=new Map<string,{unit:string;overrides:Partial<Look>}>()
  const encoder=new TextEncoder()
  for(const {group,...u} of p.units){
    if(!u.id.startsWith('field-')||(group&&!folders.has(group)))continue
    const base=bases.get(u.kind)
    if(!base||!original.has(fnv1a32(encoder.encode(JSON.stringify(u)))))continue
    // A modified base may now supply extra properties that cannot be unset on a track.
    if(Object.keys(base.look).some(k=>!(k in u.look)))continue
    const overrides=Object.fromEntries(Object.entries(u.look).filter(([k,v])=>base.look[k as keyof Look]!==v))
    replacements.set(u.id,{unit:base.id,overrides})
  }
  if(!replacements.size)return p
  const units=p.units.filter(u=>!replacements.has(u.id))
  const groups=p.groups.map(g=>({...g,tracks:g.tracks.map(t=>{
    const replacement=replacements.get(t.unit)
    return replacement?{...t,unit:replacement.unit,overrides:{...replacement.overrides,...t.overrides}}:t
  })}))
  const used=new Set([...units.map(u=>u.group),...(p.unitGroups??[]).map(f=>f.parent)])
  const unitGroups=p.unitGroups?.filter(g=>!folders.has(g.id)||used.has(g.id))
  return {...p,units,groups,...(unitGroups?{unitGroups}:{})}
}
