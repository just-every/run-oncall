import {useEffect, useState} from 'react'
import {InlineConfirm} from '../app/autosave/InlineConfirm'
import {failureMessage} from '../app/FailureLine'
import {request} from '../useWorkspace'

type Preview = {at: string; examples: {name: string; alerts: string[]}[]}

/** Mounted afresh for each proposed mapping. A reply for an earlier choice cannot enable confirmation. */
export function AdoptionPreview({proposal,busy,cancel,confirm}:{
 proposal:object;busy:boolean;cancel:()=>void;confirm:()=>void
}) {
 const [preview,setPreview]=useState<Preview>(),[error,setError]=useState('')
 const input=JSON.stringify(proposal)
 useEffect(()=>{
  let current=true
  request('/api/move-in/adopt',{...JSON.parse(input),preview:true}).then(
   value=>{if(current)setPreview(value)},
   reason=>{if(current)setError(failureMessage(reason))})
  return ()=>{current=false}
 },[input])
 if(error)return <p role="alert">{error}</p>
 if(!preview)return <p role="status">Checking who could be paged…</p>
 return <section aria-label="Paging after adoption">
  <h3>Who could be paged</h3>
  <p>With mail connected, even without a policy, a new alert can email the primary on duty at the times in their matching rules. Texts go only to the installation owner.</p>
  <p>Examples for {new Date(preview.at).toLocaleString()} on this device. The sender runs every minute. A change of shift, routing or a quiet time can change the result. Delivery hasn’t been tested.</p>
  {preview.examples.map(({name,alerts},index)=><div key={index}><strong>{name}</strong><ul>{alerts.map(message=><li key={message}>{message}</li>)}</ul></div>)}
  <InlineConfirm action="Confirm live schedule" keep="Keep paused" busy={busy} onCancel={cancel} onConfirm={confirm}>
   Make this schedule live now? Confirming sends no page. New alerts can page immediately. You can no longer undo this import.
  </InlineConfirm>
 </section>
}
