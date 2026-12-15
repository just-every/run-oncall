import {useState} from 'react'
import type {DirectPolicy} from '../schedule-coordination/direct'
import {InlineConfirm} from '../app/autosave/InlineConfirm'

type Choice={id:string;name:string}
export function DirectEscalation({policy,services,members,save,busy}:{policy:DirectPolicy;services:Choice[];members:Choice[];save:(input:unknown)=>void;busy:boolean}){
  const {id,active,revision,data:{levels,repeatCount}}=policy
  const [choices,setChoices]=useState<string[]>(()=>levels.map(l=>l.strategy??(l.targets.length===1?'assign_to_everyone':'')))
  const [confirm,setConfirm]=useState(false)
  const missing=levels.some(l=>l.targets.some(t=>!members.some(m=>m.id===t.member)))
  const change=()=>save({action:'direct-escalation',id,revision,active:!active,strategies:active?[]:choices})
  return <section className="scheduling-panel" aria-label={'Direct escalation '+id}>
    <h3>Direct escalation · {active?'Enabled':'Paused'}</h3>
    <p>{id} · {repeatCount===0?'No repeats':repeatCount===1?'Repeat once':'Repeat '+repeatCount+' times'}</p>
    <p>{policy.data.services.map(s=>services.find(row=>row.id===s)?.name??s).join(' · ')}</p>
    {policy.data.texting!==undefined&&<p>{policy.data.texting?'Texting allowed by policy. Member rules and sender limits apply.':'Texting off for this policy.'}</p>}
    <ol>{levels.map((level,i)=><li key={i}>
      <strong>{level.targets.map(t=>members.find(m=>m.id===t.member)?.name??'Unavailable').join(', ')}</strong> · wait {level.delayMinutes} min
      {level.targets.length>1&&(!active&&!level.sourceStrategy?
        <label className="scheduling-field">Assignment for level {i+1} (missing from export)
          <select disabled={busy||confirm} value={choices[i]} onChange={e=>setChoices(choices.map((v,j)=>j===i?e.target.value:v))}>
            <option value="">Choose assignment</option><option value="assign_to_everyone">Notify everyone</option><option value="round_robin">Round robin</option>
          </select>
        </label>:level.strategy==='round_robin'?' · Round robin':' · Notify everyone')}
      {choices[i]==='round_robin'&&<p>Next in Oncall: {members.find(m=>m.id===level.targets[level.cursor].member)?.name??'Unavailable'}</p>}
    </li>)}</ol>
    {missing&&<p role="alert">Review unavailable responders before enabling this policy.</p>}
    {active?<button disabled={busy} onClick={change}>Pause direct escalation</button>:confirm?
      <InlineConfirm busy={busy} action="Enable direct escalation" keep="Keep paused" onCancel={()=>setConfirm(false)} onConfirm={change}>
        New alerts on these services can notify the listed responders using their enabled rules and configured channels. Imported rules stay held.
      </InlineConfirm>:<button disabled={busy||missing||choices.includes('')} onClick={()=>setConfirm(true)}>Review activation</button>}
  </section>
}
