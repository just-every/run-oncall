import { useState } from 'react'
import { doorClient } from './door-client'

type Report = {alreadyAdopted?:boolean; workspaceFingerprint?:string; source:number; applied?:Record<string,number>;
  differences?:{kind:string;id:string;field:string;reason:string}[]}

export function AccountAdoption({planId,fingerprint,refresh}:{planId:string;fingerprint:string;refresh:()=>Promise<void>}) {
  const [report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [index,setIndex]=useState<{kind:string;id:string}[]|null>(null),[selected,setSelected]=useState(''),[fields,setFields]=useState<{field:string;value:unknown}[]>([])
  async function inspect(key='') {
    setBusy(true);setError('')
    try {
      const result=await doorClient('pagerduty')('account-records',{planId,reviewedFingerprint:fingerprint,...(key?JSON.parse(key):{})})
      setIndex(result.records);setSelected(key);setFields(result.fields??[])
    } catch(e){setError((e as Error).message);setFields([])}
    finally{setBusy(false)}
  }
  async function submit(publish:boolean) {
    setBusy(true);setError('')
    try {
      const result=await doorClient('pagerduty')(publish?'account-adopt':'account-preview',{planId,reviewedFingerprint:fingerprint,
        ...(publish?{workspaceFingerprint:report?.workspaceFingerprint}:{})})
      setReport(result)
      if(publish) await refresh()
    } catch(e){setError((e as Error).message);setReport(null)}
    finally{setBusy(false)}
  }
  return <section aria-label="PagerDuty workspace adoption"><h3>Move into the workspace</h3>
    {report?.alreadyAdopted||report?.alreadyAdopted===false ? <p role="status">Workspace adopted · {report.source} source records reviewed.</p> :
      <button disabled={busy} onClick={()=>submit(false)}>Preview workspace adoption</button>}
    {index?<><label className="scheduling-field">Saved PagerDuty record<select value={selected} disabled={busy} onChange={e=>inspect(e.target.value)}>
      <option value="">Choose a record</option>{index.map(row=><option key={JSON.stringify(row)} value={JSON.stringify(row)}>{row.kind} · {row.id}</option>)}
    </select></label>{fields.length>0&&<table><caption>Source fields</caption><tbody>{fields.map(row=><tr key={row.field}><th scope="row">{row.field}</th><td>{typeof row.value==='string'?row.value:JSON.stringify(row.value)}</td></tr>)}</tbody></table>}</> :
      <button disabled={busy} onClick={()=>inspect()}>Inspect saved source records</button>}
    {error&&<p role="alert">{error}</p>}
    {report?.applied&&<><table><caption>Source records represented in the workspace</caption><tbody>{Object.entries(report.applied).map(([kind,count])=><tr key={kind}><th scope="row">{kind.replaceAll('_',' ')}</th><td>{count}</td></tr>)}</tbody></table>
      <details><summary>Mapping differences ({report.differences?.length})</summary><ul>{report.differences?.map((d,i)=><li key={i}>{d.kind} {d.id} · {d.field} · {d.reason}</li>)}</ul></details></>}
    {report?.workspaceFingerprint&&<><p>Adoption makes the listed records available in the workspace. Members receive no invitations. Save a restore point before adopting.</p>
      <button disabled={busy} onClick={()=>submit(true)}>Adopt workspace records</button></>}
  </section>
}
