import type { Json, ParsedRecord } from '../modules/import-kit/src/types'
import { mailbox } from './rotations'

type SavedRecord = Pick<ParsedRecord, 'kind' | 'sourceId' | 'payload'>
export type SourceActivity = 'active' | 'inactive' | 'ambiguous' | 'unknown'
const payload = (record: SavedRecord) => record.payload as Record<string, Json>
const email = (value: Json) => { try { return mailbox(value) } catch { return undefined } }

/** SCIM ids belong to SCIM, not the REST user namespace. Require a unique
 * canonical address on both sides. Missing provisioning evidence is unknown. */
export function pagerdutyActivity(records: SavedRecord[]) {
 const restCounts = new Map<string, number>(), scim = new Map<string, SavedRecord[]>()
 for (const record of records) {
  const value = payload(record), address = email(record.kind === 'scim_users' ? value.userName : value.email)
  if (!address) continue
  if (record.kind === 'users') restCounts.set(address, (restCounts.get(address) ?? 0) + 1)
  if (record.kind === 'scim_users') scim.set(address, [...(scim.get(address) ?? []), record])
 }
 return (record: SavedRecord): { state: SourceActivity; provisioningId?: string } => {
  const value = payload(record)
  if (record.kind === 'scim_users') return { state: value.active === true ? 'active' : 'inactive', provisioningId: record.sourceId }
  const address = email(value.email), matches = address ? scim.get(address) ?? [] : []
  if (!address || !matches.length) return { state: 'unknown' }
  if (matches.length !== 1 || restCounts.get(address) !== 1) return { state: 'ambiguous' }
  return { state: payload(matches[0]).active === true ? 'active' : 'inactive', provisioningId: matches[0].sourceId }
 }
}
