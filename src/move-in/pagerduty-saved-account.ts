import type { ImportPlan, Json, SourceRecord } from '../modules/import-kit/src/types'
import { pagerdutyActivity } from './pagerduty-activity'

type SavedRecord = Pick<SourceRecord, 'kind' | 'sourceId' | 'payload' | 'location'>
type Parent = { kind: string; id: string }
type Subscription = { kind: string; id: string; name: string; state: 'subscribed' | 'not listed' | 'unknown' }

const object = (value: Json): Record<string, Json> => value && typeof value === 'object' && !Array.isArray(value) ? value : {}
const payload = (record: SavedRecord) => object(record.payload)
const parent = (record: SavedRecord) => payload(record)._pdParent as Parent | undefined
const key = (kind: string, id: string) => JSON.stringify([kind, id])
const recordKey = (record: SavedRecord) => key(record.kind, record.sourceId)

// Review and receiver preparation must agree on the same explicit parent,
// including when a nested integration also carries a service reference.
export function integrationService(record: SavedRecord, records: SavedRecord[]) {
 const data = payload(record)
 const parents = [data._service, data.service].filter(p => p !== undefined).map(p => object(p).id)
 const id = parents[0]
 if (typeof id !== 'string' || !id || parents.some(parent => parent !== id)) return null
 return records.filter(r => r.kind === 'services' && r.sourceId === id).length === 1 ? id : null
}

const subscriptionKinds = { incidents: 'incident_subscribers', business_services: 'subscribers' } as const
function name(record: SavedRecord) {
 const value = payload(record)
 return [value.name, value.title, value.displayName, value.summary, value.label, value.description].find(value => typeof value === 'string' && value.trim()) as string | undefined ?? record.sourceId
}

function original(record: SavedRecord) {
 const value = payload(record), fields = value._pdFields, pointer = record.location.pointer ?? ''
 return Object.fromEntries(Object.entries(value).filter(([field]) => {
  if (field.startsWith('_pd')) return false
  if (!['_parent', '_service'].includes(field) || !Array.isArray(fields)) return true
  return fields.some(leaf => typeof leaf === 'string' && (leaf === `${pointer}/${field}` || leaf.startsWith(`${pointer}/${field}/`)))
 }))
}

/** The completed file's account records. Keep timing, source IDs, and raw
 * values accessible without translating refused settings into live effects. */
export function pagerdutyAccount(plan: ImportPlan) {
 const entries = plan.entries.filter(entry => !entry.erased)
 const records = entries.map(entry => entry.source), activity = pagerdutyActivity(records)
 const children = new Map<string, SavedRecord[]>(), byKey = new Map(records.map(record => [recordKey(record), record]))
 const decisions = new Map(entries.map(entry => [recordKey(entry.source), entry]))
 const counts: Record<string, number> = Object.create(null)
 for (const record of records) {
  counts[record.kind] = (counts[record.kind] ?? 0) + 1
  const owner = parent(record)
  if (owner) {
   const ownerKey = key(owner.kind, owner.id)
   children.set(ownerKey, [...(children.get(ownerKey) ?? []), record])
  }
 }
 const summary = (record: SavedRecord) => ({
  kind: record.kind, id: record.sourceId, name: name(record),
  ...(['users', 'scim_users'].includes(record.kind) ? { activity: activity(record) } : {}),
 })
 function subscriptions(person: SavedRecord): Subscription[] {
  return records.flatMap(record => {
   if (record.kind !== 'incidents' && record.kind !== 'business_services') return []
   const scope = subscriptionKinds[record.kind], rows = (children.get(recordKey(record)) ?? []).filter(child => child.kind === scope)
   const listed = rows.some(row => payload(row).subscriber_type === 'user' && payload(row).subscriber_id === person.sourceId)
   const complete = payload(record)._pdSubscriberLists
   if (!listed && !rows.length && !Array.isArray(complete)) return []
   return [{ kind: record.kind, id: record.sourceId, name: name(record),
    state: listed ? 'subscribed' : Array.isArray(complete) && complete.includes(scope) ? 'not listed' : 'unknown' }]
  })
 }
 return {
  counts, records: records.map(summary),
  detail(kind: string, id: string) {
   const record = byKey.get(key(kind, id))
   if (!record) return null
   const related = children.get(recordKey(record)) ?? []
   const timeline = related.filter(row => row.kind === 'log_entries').sort((a, b) =>
    Date.parse(String(payload(a).created_at)) - Date.parse(String(payload(b).created_at)))
   const owner = parent(record)
   const parentRecord = owner && byKey.get(key(owner.kind, owner.id))
   const decision = decisions.get(recordKey(record))!
   const notes = decision.unmapped.filter(note => !note.field?.startsWith('/') && note.field !== 'related-users')
   return { ...summary(record), source: original(record), ...(parentRecord ? { parent: summary(parentRecord) } : {}),
    related: [...related.filter(row => row.kind !== 'log_entries'), ...timeline].map(row => ({ ...summary(row), source: original(row) })),
    conversionNotes: [...(decision.rejection ? [decision.rejection] : []), ...notes.map(note => note.reason)],
    ...(record.kind === 'users' ? { subscriptions: subscriptions(record) } : {}),
   }
  },
 }
}
