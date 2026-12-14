import {request} from '../useWorkspace';
import {failureMessage} from '../app/FailureLine';
import {InlineConfirm} from '../app/autosave/InlineConfirm';
import {OneTimeSecret} from './OneTimeSecret';
import {privateKey} from './catalog';
import { useEffect, useState } from 'react';
import { SourceTest } from './SourceTest';
import { integrationKinds, shortTime, type IntegrationProps, type SourceRecord } from './catalog';
import './integrations.css';
import {GrafanaSigning} from '../monitoring/GrafanaSigning';
import { ChangeSourceTest } from '../changes/ChangeSourceTest';
import { AllowanceForm } from '../intake-rate/AllowanceForm';
import { allowanceKey, refusalText, throttleNotices } from './key-refusals';

import {isWebhook} from '../monitoring/types';
import {ClientSecret, WebhookSetup} from '../integrations/WebhookSetup';
const guide = ['/docs/monitoring-providers', 'Provider setup'] as const;
const references = { cloudflare: guide, pingdom: guide, sentry: guide, email: ['/docs/compatible-intake#integration-email', 'Set up email routing'], events: ['/docs/incidents#send-an-alert-event', 'Events API reference'], changes: ['/docs/changes', 'Change events reference'], pagerduty: ['/docs/compatible-intake', 'Provider setup'], opsgenie: ['/docs/compatible-intake', 'Provider setup'], splunk: ['/docs/compatible-intake', 'Provider setup'], alertmanager: ['/docs/monitoring-providers', 'Provider setup'], grafana: ['/docs/monitoring-providers', 'Provider setup'], datadog: ['/docs/monitoring-providers', 'Provider setup'] } as const;

export function SourcePage({ source, state, admin, busy, run, children }: IntegrationProps & { source?: SourceRecord; children?: React.ReactNode }) {
  const [clientSecret, setSecret] = useState('');
  const [confirm, setConfirm] = useState<'rotate'|'revoke'>(),[revealed,setRevealed]=useState(''),[revealError,setRevealError]=useState(''),[reading,setReading]=useState(false);
  useEffect(()=>{setRevealed('');setSecret('');setRevealError('');},[source?.id,source?.active,admin]);
  if (!source) return <section className="panel padded integrations"><a className="integration-link" href="/settings/integrations">‹ Integrations</a><h2>Source not found</h2><p>Choose an integration from the list.</p></section>;
  const id = source.id.slice(source.id.indexOf(':') + 1), service = state.services.find(s => s.id === source.service);
  const intake = (state.intakeReceipts ?? []).filter(r => r.source === id).slice().reverse();
  const events = state.events.filter(e => e.source === id || e.source === 'intake:' + id).slice().reverse();
  const changes = (state.changes ?? []).filter(c => c.source === id).slice().reverse();
  const rejections = state.audit.filter(a => a.kind === 'intake-rejected' && a.text.includes(' for integration ' + id + ';'));
  const allowanceId = allowanceKey(source), refused = throttleNotices(state, allowanceId);
  const emailRejected=source.kind==='email'?(state.emailReceipts??[]).filter(r=>r.address===id&&r.outcome==='refused'):[];
  const [reference, referenceName] = references[source.kind];
  const existing = source.id.startsWith('intake:') ? state.intakeSources?.find(s => s.id === id) : source.id.startsWith('change:') ? state.changeSources?.find(s => s.id === id) : undefined;
  return <section className="panel padded integrations" aria-label="Integration source">
    <a className="integration-link" href="/settings/integrations">‹ Integrations</a><h2>{source.name}</h2><p>{integrationKinds[source.kind]}{service ? ' · ' + service.name : ''}{!source.active&&source.statusKnown!==false ? ' · Inactive' : ''}</p>
    {children}
    {admin&&source.kind==='grafana'&&<GrafanaSigning sources={state.intakeSources!.filter(s=>s.id===id)} busy={busy} run={run} revision={state.revision}/>}
    {source.kind === 'changes' && <ChangeSourceTest source={state.changeSources!.find(s => s.id === id)!} busy={busy} run={run} />}
    {source.statusKnown===false&&<p>An administrator can view this source’s settings.</p>}
    {isWebhook(source.kind) ? <WebhookSetup provider={source.kind} id={id} active={source.active}/> : service && source.statusKnown!==false && <SourceTest source={source} service={service} busy={busy} run={run} events={source.kind === 'events' || source.kind === 'pagerduty' ? events : []} />}
    {source.kind !== 'email' && <><h3>Receipts</h3><ol className="integration-receipts">{(source.kind === 'changes' ? changes : source.kind === 'events' ? events : intake).map((r: any) => <li key={r.id}><strong>{r.title ?? r.summary ?? 'Received event'}</strong><p>{r.outcome ?? r.intent ?? 'Accepted'} · {shortTime(r.acceptedAt ?? r.timestamp ?? r.observedAt)}</p>{r.incomplete && <p>Incomplete intake · {r.incomplete.bytes.toLocaleString()} bytes · {r.incomplete.dropped ?? 'Some'} alerts unread</p>}</li>)}</ol>{!(source.kind === 'changes' ? changes : source.kind === 'events' ? events : intake).length && <p>No accepted requests yet.</p>}</>}
    {allowanceId && source.statusKnown !== false && <AllowanceForm state={state} id={allowanceId} admin={admin} busy={busy} run={run} open={refused.length > 0} />}
    <details><summary>Rejected requests ({rejections.length+refused.length+emailRejected.length})</summary>{rejections.length ? <ul>{rejections.map(r => <li key={r.id}>Request refused · {shortTime(r.at)}</li>)}</ul> : !refused.length&&!emailRejected.length&&<p>No rejected requests retained for this source.</p>}{refused.length>0&&<ul aria-label="Allowance refusals">{refused.map(r=><li key={r.id}>Request refused · {shortTime(r.at)} · {refusalText(r.text)} {admin?<a href="#key-allowance">Raise this key’s allowance</a>:'An administrator can raise this key’s allowance.'}</li>)}</ul>}{emailRejected.length>0&&<ul>{emailRejected.map(r=><li key={r.id}>Message refused · {shortTime(r.at)}</li>)}</ul>}</details>
    {admin&&source.kind!=='email'&&source.kind!=='sentry'&&<><button type="button" disabled={busy||reading||!source.active} onClick={async()=>{setReading(true);setRevealError('');setRevealed('');try{const result=await request('/api/integrations/'+(source.kind==='events'?'native':source.kind==='changes'?'change':'intake')+'/'+encodeURIComponent(id)+'/reveal',{});setRevealed(result.key);}catch(error){setRevealError(failureMessage(error));}finally{setReading(false);}}}>Show key</button>{revealError&&<p role="alert">{revealError}</p>}</>}
    {admin&&source.kind!=='email'&&<details><summary>Source actions</summary><button type="button" disabled={busy||source.kind==='events'&&!source.active} onClick={()=>setConfirm('rotate')}>Rotate key</button><button type="button" disabled={busy||!source.active} onClick={()=>setConfirm('revoke')}>Revoke key</button>
     {confirm==='rotate' && source.kind==='sentry' && <ClientSecret value={clientSecret} change={setSecret} />}
     {confirm&&<InlineConfirm action={confirm==='rotate'?'Rotate key now':'Revoke key now'} keep="Cancel" busy={busy} onCancel={()=>{setSecret('');setConfirm(undefined);}} onConfirm={async()=>{
      let key=source.kind==='sentry'?clientSecret:privateKey(source.kind==='changes'&&existing&&'provider' in existing&&existing.provider==='pagerduty'?16:32);
      if(source.kind==='changes'&&existing&&'provider' in existing&&existing.provider==='gitlab')key='whsec_'+btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
      const path=confirm==='rotate'?source.kind==='events'?'/api/sources':source.kind==='changes'?'/api/changes/sources':'/api/intake/sources':source.kind==='events'?'/api/sources/'+encodeURIComponent(id)+'/revoke':source.kind==='changes'?'/api/changes/sources/'+encodeURIComponent(id)+'/revoke':'/api/intake/sources/'+encodeURIComponent(id)+'/revoke';
      const data=confirm==='rotate'?source.kind==='events'?{id,key,mode:source.native?.authentication,scopes:source.native?.scopes}:{...existing,key,revision:existing?.revision}:existing?{revision:existing.revision}:{};
      if(await run(path,data,confirm==='rotate'?'Source key rotated':'Source revoked')){setSecret('');if(confirm==='rotate'&&source.kind!=='sentry')setRevealed(key);setConfirm(undefined);}
     }}>Stop the old key from sending new events? Accepted records stay.</InlineConfirm>}
    </details>}{admin&&revealed&&<OneTimeSecret value={revealed} readable onDone={()=>setRevealed('')}/>}

    <a className="integration-link" href={reference}>{referenceName}</a>
  </section>;
}
