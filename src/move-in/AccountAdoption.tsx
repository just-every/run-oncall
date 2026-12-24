import type {DirectPolicy} from '../schedule-coordination/direct'
import { useState } from 'react'
import { useWorkspaceContext } from '../app/shell/WorkspaceContext'
import { doorClient } from './door-client'
import type { PersonLinks, PersonPreview } from './pagerduty-people'

type Report = {directPolicies?:DirectPolicy[];alreadyAdopted?:boolean; workspaceFingerprint?:string; source:number; applied?:Record<string,number>;
  people?:PersonPreview[]; peopleLinks?:PersonLinks;
  differences?:{kind:string;id:string;field:string;reason:string}[]}

export function AccountAdoption({planId,fingerprint,refresh}:{planId:string;fingerprint:string;refresh:()=>Promise<void>}) {
  const {s}=useWorkspaceContext()
  const members=s?.members.filter(member=>member.active&&!member.erased&&!member.machine)
  const [report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [links,setLinks]=useState<PersonLinks|undefined>(),[changed,setChanged]=useState(false)
  async function submit(publish:boolean) {
    setBusy(true);setError('')
    try {
      const result=await doorClient('pagerduty')(publish?'account-adopt':'account-preview',{planId,reviewedFingerprint:fingerprint,
        peopleLinks:links,...(publish?{workspaceFingerprint:report?.workspaceFingerprint}:{})})
      setReport(result);setLinks(result.peopleLinks);setChanged(false)
      if(publish) await refresh()
    } catch(e){setError((e as Error).message);if(publish)setChanged(true)}
    finally{setBusy(false)}
  }
  const editLink=(source:string,member:string)=>{
    const next={...links,[source]:member}
    if(!member)delete next[source]
    setLinks(next);setChanged(true)
  }
  return <section className="move-in-account-adoption" aria-label="PagerDuty workspace adoption"><h3>Move into the workspace</h3>
    {report?.alreadyAdopted||report?.alreadyAdopted===false ? <p role="status">Workspace adopted · {report.source} source records reviewed.</p> :
      !report&&<button disabled={busy} onClick={()=>submit(false)}>Preview workspace adoption</button>}
    {error&&<p role="alert">{error}</p>}
    {report?.workspaceFingerprint&&<section className="move-in-adoption-people" aria-label="PagerDuty people">
      <h4>Receiving members</h4>
      {report.people?.map(person=><label className="scheduling-field" key={person.pagerdutyUserId}>
        <span>{person.name} · {person.pagerdutyUserId}</span>
        <select value={links&&Object.hasOwn(links,person.pagerdutyUserId)?links[person.pagerdutyUserId]:''} disabled={busy}
          onChange={event=>editLink(person.pagerdutyUserId,event.target.value)}>
          <option value="">No match · create member</option>
          {members?.map(member=><option key={member.id} value={member.id}>{member.name}</option>)}
        </select>
      </label>)}
    </section>}
    {report?.applied&&<><table><caption>Workspace records</caption><tbody>{Object.entries(report.applied).map(([kind,count])=><tr key={kind}><th scope="row">{kind==='users'?'New members':kind.replaceAll('_',' ')}</th><td>{count}</td></tr>)}</tbody></table>
      {report.workspaceFingerprint&&report.directPolicies?.map(p=><section key={p.id}>
        <h4>Direct escalation · imports paused</h4>
        <p>{p.id} · {p.data.services.join(', ')} · Repeats: {p.data.repeatCount}</p>
        <ol>{p.data.levels.map((l,i)=><li key={i}>{l.targets.map(t=>t.sourceId+' → '+t.member).join(', ')} · {l.delayMinutes} min · {l.sourceStrategy??(l.targets.length>1?'Choose assignment before activation':'Single responder')}</li>)}</ol>
      </section>)}
      <details><summary>Mapping differences ({report.differences?.length})</summary><ul>{report.differences?.map((d,i)=><li key={i}>{d.kind} {d.id} · {d.field} · {d.reason}</li>)}</ul></details></>}
    {report?.workspaceFingerprint&&<><p>Imported notification rules are held until the member turns them on. Check existing rules before adopting. With mail connected, new alerts can email the primary on a live rota even without a policy.</p>
      <p>Adoption makes the listed records available in the workspace. Members receive no invitations. Save a restore point before adopting.</p>
      {changed?<button disabled={busy} onClick={()=>submit(false)}>Review updated links</button>:
        <button disabled={busy} onClick={()=>submit(true)}>Adopt workspace records</button>}</>}
  </section>
}
