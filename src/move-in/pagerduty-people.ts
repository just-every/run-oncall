import { fail, type Member, type State } from '../family/response-operations/domain'
import type { SourceRecord } from '../modules/import-kit/src/types'
import { mailbox } from './rotations'

export type PersonLinks = Record<string, string>
type Person = Pick<Member, 'id' | 'name'>
export type PersonPreview = { pagerdutyUserId: string; name: string; member: Person | null }

const available = (member: Member) => member.active && !member.erased && !member.machine
const exactId = (id: unknown): id is string => typeof id === 'string' && id.length <= 256
  && !!id.trim() && id === id.trim() && !/[\x00-\x1f\x7f]/.test(id)

export async function reviewPeople(db: D1Database, records: SourceRecord[], state: State, input: unknown) {
  const users = records.filter(record => record.kind === 'users')
  const members = new Map(state.members.filter(available).map(({id, name}) => [id, {id, name}]))
  const links: PersonLinks = Object.create(null)
  if (input !== undefined) {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      fail('Supply peopleLinks as a mapping from PagerDuty user IDs to Oncall member IDs')
    const ids = new Set(users.map(user => user.sourceId))
    const linked = new Set<string>()
    for (const [source, member] of Object.entries(input)) {
      if (!exactId(source) || !exactId(member)) fail('Each person link needs an exact PagerDuty user ID and Oncall member ID')
      if (!ids.has(source)) fail('Unknown PagerDuty user '+source+' in peopleLinks')
      if (!members.has(member)) fail('Oncall member '+member+' for PagerDuty user '+source+' is missing or removed')
      if (linked.has(member)) fail('Oncall member '+member+' is linked to more than one PagerDuty user')
      linked.add(member)
      links[source] = member
    }
  } else {
    // A completed identity claim records the exact address that was verified.
    // Operator-auth's consumed link rows identify the operator, whose email can change.
    const verified = await db.prepare(`SELECT l.member_id AS id,lower(o.email) AS email
      FROM oc_owner_claims c JOIN oa_operators o ON o.id=c.operator_id AND o.email=c.email
      JOIN operator_members l ON l.operator_id=o.id
      WHERE c.completed=1 AND o.status='active'`).all<{id:string;email:string}>()
    const byEmail = new Map<string, Set<string>>()
    for (const row of verified.results) {
      if (!members.has(row.id)) continue
      const matches = byEmail.get(row.email) ?? new Set<string>()
      matches.add(row.id)
      byEmail.set(row.email, matches)
    }
    for (const user of users) {
      const matches = byEmail.get(mailbox((user.payload as {email:string}).email))
      if (matches?.size === 1) links[user.sourceId] = [...matches][0]
    }
  }
  const people: PersonPreview[] = users.map(user => ({
    pagerdutyUserId: user.sourceId, name: (user.payload as {name:string}).name,
    member: members.get(links[user.sourceId]) ?? null,
  }))
  return {peopleLinks: links, people}
}
