import {useState} from 'react';
import {failureMessage} from '../app/FailureLine';
import {InlineConfirm} from '../app/autosave/InlineConfirm';
import {OneTimeSecret} from '../integrations/OneTimeSecret';
import {request} from '../useWorkspace';

/** The private address that a monitor outside Oncall asks. Only an administrator sees this panel. */
export function MonitorAddress() {
 const [address,setAddress]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[renewing,setRenewing]=useState(false);
 const open=async(action:'show'|'renew')=>{
  setBusy(true);setError('');setAddress('');
  try {setAddress((await request('/api/readiness/monitor/'+action,{})).address);setRenewing(false);}
  catch(reason) {setError(failureMessage(reason));}
  finally {setBusy(false);}
 };
 return <section className="panel padded readiness-monitor" aria-labelledby="monitor-title">
  <h2 id="monitor-title">Watch Oncall from outside</h2>
  <p>Oncall cannot page anybody when its own pages stand still. Let a monitor that does not page through Oncall request this private address every minute, and alarm unless the answer contains <code>pages-ok</code>. That answer cannot prove anyone can be reached.</p>
  <p>Administrator agents with access to integrations across all services can read this address, including with a Look only key. Stopping a key leaves copies working. Renew the address to end them.</p>
  <div className="intake-actions"><button type="button" disabled={busy} onClick={()=>open('show')}>Show address</button><button type="button" disabled={busy||renewing} onClick={()=>setRenewing(true)}>Renew address</button></div>
  {renewing&&<InlineConfirm action="Renew address now" keep="Keep the address" busy={busy} onCancel={()=>setRenewing(false)} onConfirm={()=>open('renew')}>Renew this address? The old one stops answering at once, so your monitor alarms until it has the new one.</InlineConfirm>}
  {error&&<p role="alert">{error}</p>}
  {address&&<OneTimeSecret readable label="Address for your monitor" value={address} onDone={()=>setAddress('')}/>}
  <p><a href="/docs/paging#watch-oncall-from-outside">What each answer means</a></p>
 </section>;
}
