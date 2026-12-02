import { useState } from 'react'
import type { pagerdutyAccount } from './pagerduty-saved-account'
import type { SourceActivity } from './pagerduty-activity'
import { doorClient, DoorRefusal } from './door-client'
import { reviewKind } from './review-copy'

type Account = ReturnType<typeof pagerdutyAccount>
type RecordDetail = NonNullable<ReturnType<Account['detail']>>
type Summary = { planId: string | null; counts: Account['counts']; records: Account['records'] }
const activityLabel: Record<SourceActivity, string> = { active: 'Active in PagerDuty', inactive: 'Inactive in PagerDuty', ambiguous: 'Activity match ambiguous', unknown: 'Activity unavailable' }
const listNames: Record<string, string> = { scim_users: 'SCIM users', team_members: 'Team members', log_entries: 'Timeline entries', incident_subscribers: 'Incident subscribers', status_update_notification_rules: 'Status update notification rules', subscribers: 'Business service subscribers' }
const kindLabel = (kind: string) => listNames[kind] ?? reviewKind(kind)
const request = doorClient('pagerduty')

function SavedFields({ value }: { value: unknown }) {
 return <pre className="move-in-saved-fields">{JSON.stringify(value, null, 2)}</pre>
}

export function PagerDutyAccount() {
 const [view, setView] = useState<Summary | null>(null)
 const [detail, setDetail] = useState<RecordDetail | null>(null)
 const [kind, setKind] = useState('')
 const [id, setId] = useState('')
 const [error, setError] = useState('')
 const [busy, setBusy] = useState(false)
 const load = async (selection?: { planId: string; kind: string; id: string }) => {
  setError('');setBusy(true);setDetail(null)
  try {
   if (selection) {
    const result = await request('account', selection)
    setDetail(result.detail)
   } else {
    setView(null)
    const result = await request('account', {}) as Summary
    const initialKind = result.counts?.users ? 'users' : Object.keys(result.counts ?? {})[0] ?? ''
    setView(result);setKind(initialKind);setId('')
   }
  } catch (failure) {
   const code = failure instanceof DoorRefusal ? failure.code : ''
   if (code === 'snapshot_withdrawn' || code === 'import_account_changed') setView(null)
   setError(code === 'snapshot_withdrawn' ? 'An erasure withdrew this saved account.' :
    code === 'import_account_changed' ? 'The saved account changed. Load the current account.' : 'Could not read the saved account.')
  } finally { setBusy(false) }
 }
 const records = view?.records?.filter(record => record.kind === kind) ?? []
 const selected = id || records[0]?.id || ''
 return <section className="scheduling-panel move-in-data" aria-label="Saved PagerDuty account">
  <h2>Saved PagerDuty account</h2>
  <p>Browse the imported account, including saved settings and incident history. Source activity and subscriptions are shown as recorded in PagerDuty.</p>
  <button type="button" disabled={busy} onClick={() => { void load() }}>Load saved account</button>
  {busy && <p role="status">Reading saved account…</p>}
  {error && <p role="alert">{error}</p>}
  {view && !view.planId && <p>No completed PagerDuty import is available.</p>}
  {view?.planId && <>
   <p>{view.records.length} saved source records</p>
   <form onSubmit={event => { event.preventDefault(); if (view.planId && selected) void load({ planId: view.planId, kind, id: selected }) }}>
    <label className="scheduling-field">Record type<select value={kind} disabled={busy} onChange={event => { setKind(event.target.value);setId('');setDetail(null) }}>
     {Object.entries(view.counts).map(([name, count]) => <option key={name} value={name}>{kindLabel(name)} ({count})</option>)}
    </select></label>
    <label className="scheduling-field">Source record<select value={selected} disabled={busy} onChange={event => { setId(event.target.value);setDetail(null) }}>
     {records.map(record => <option key={record.id} value={record.id}>{record.name === record.id ? record.id : `${record.name} (${record.id})`}</option>)}
    </select></label>
    <button type="submit" disabled={busy || !selected}>Show record</button>
   </form>
  </>}
  {detail && <article aria-label="Saved PagerDuty record">
   <h3>{detail.name}</h3>
   {detail.activity && <p>{activityLabel[detail.activity.state]}</p>}
   {detail.parent && <p>{kindLabel(detail.parent.kind)} {detail.parent.name}</p>}
   {!!detail.subscriptions?.length && <><h4>Saved subscriptions</h4><ul>{detail.subscriptions.map(subscription =>
    <li key={`${subscription.kind}:${subscription.id}`}>{subscription.name} · {subscription.state}</li>)}</ul></>}
   <SavedFields value={detail.source}/>
   {!!detail.conversionNotes.length && <details><summary>Conversion notes</summary><ul>{detail.conversionNotes.map((note, index) => <li key={index}>{note}</li>)}</ul></details>}
   {detail.related.map(record => <details key={`${record.kind}:${record.id}`}>
    <summary>{kindLabel(record.kind)} · {record.name}</summary><SavedFields value={record.source}/>
   </details>)}
  </article>}
 </section>
}
