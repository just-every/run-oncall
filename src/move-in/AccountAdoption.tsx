import { useState } from 'react'
import { doorClient } from './door-client'

type Report = {alreadyAdopted?:boolean; workspaceFingerprint?:string; source:number; applied?:Record<string,number>;
  differences?:{kind:string;id:string;field:string;reason:string}[]}

export function AccountAdoption({planId,fingerprint,refresh}:{planId:string;fingerprint:string;refresh:()=>Promise<void>}) {
  const [report,setReport]=useState<Report|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('')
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
    {error&&<p role="alert">{error}</p>}
    {report?.applied&&<><table><caption>Source records represented in the workspace</caption><tbody>{Object.entries(report.applied).map(([kind,count])=><tr key={kind}><th scope="row">{kind.replaceAll('_',' ')}</th><td>{count}</td></tr>)}</tbody></table>
      <details><summary>Mapping differences ({report.differences?.length})</summary><ul>{report.differences?.map((d,i)=><li key={i}>{d.kind} {d.id} · {d.field} · {d.reason}</li>)}</ul></details></>}
    {report?.workspaceFingerprint&&<><p>Adoption makes the listed records available in the workspace. Members receive no invitations. Save a restore point before adopting.</p>
      <button disabled={busy} onClick={()=>submit(true)}>Adopt workspace records</button></>}
  </section>
}
