import { operatorAuth, ownerClaimConfig, type Bindings } from '../auth.server'
import type { Member } from '../family/response-operations/domain.ts'
import { nativeMember } from '../native-member.ts'
import { sessionCookieDigest, showedPassword } from '../session-token.ts'
import { ownerClaimStatus } from '../owner-claim-status'
import { IMPORT_DOOR_KEY } from '../move-in/door-key'
import type { OwnerSponsorOptions } from '../modules/agent-door/owner-sponsor'
import type { PeopleAdapter, Person } from '../modules/agent-door/types.ts'

export interface ClaimedOncallOwner {
  id: string
  data: string
  operatorId: string
  operatorVersion: number
  email: string
}

/** Ownership comes from the claimed OA identity and its explicit native link. */
const claimedOwnerSql = `SELECT m.id,m.data,o.id AS operatorId,o.version AS operatorVersion,o.email
    FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
    JOIN operator_members l ON l.operator_id=o.id JOIN oc_members m ON m.id=l.member_id
    WHERE b.singleton=1 AND o.role='owner' AND o.status='active'
    AND json_extract(m.data,'$.id')=m.id
    AND json_extract(m.data,'$.active')=1 AND json_extract(m.data,'$.role')='admin'
    AND COALESCE(json_extract(m.data,'$.machine'),0)=0
    AND COALESCE(json_extract(m.data,'$.erased'),0)=0`

export function claimedOncallOwner(env: Bindings): Promise<ClaimedOncallOwner | null> {
  return env.DB.prepare(claimedOwnerSql).first<ClaimedOncallOwner>()
}

/** A signed owner binding on a fresh installation can only narrow read grants.
 * Restored owners with a remapped member ID must use the ordinary team link. */
export function ownerReads(env: Bindings, email: string): OwnerSponsorOptions {
  const sql = claimedOwnerSql + ' AND o.id=m.id AND o.email=? COLLATE NOCASE'
  return {
    status: request => ownerClaimStatus(request, env), doorKey: IMPORT_DOOR_KEY,
    nativeOwner: { sql, params: [email] },
    scopes: ['incidents:read', 'actions:read', 'responders:read', 'services:read'],
    async person(id, guard) {
      const row = await env.DB.prepare(sql + ' AND m.id=? AND EXISTS(' + guard.sql + ')')
        .bind(email, id, ...guard.params).first<ClaimedOncallOwner>()
      return row ? asPerson(id, row.data, row.email) : null
    },
  }
}

const roles = new Set(['admin', 'responder', 'viewer', 'stakeholder'])
/** The Business subject a bearer resolved through. Symbol keys travel with the
 * request's person copies but never into JSON, audit or saved approvals. */
export const businessSubject = Symbol('oncall.business-subject')
const resolvedBy = (person: Person | null, sub: string) => person && Object.assign(person, { [businessSubject]: sub })
function asPerson(id: string, data: string, email: string): Person | null {
  const member = JSON.parse(data) as Member
  if (member.id !== id || member.active !== true || member.erased || member.machine || !roles.has(member.role)) return null
  return { id, name: member.name, email, role: member.role, active: true }
}

/** Agent identity is always an oc_members ID, including the installation owner. */
export function oncallPeople(env: Bindings): PeopleAdapter {
  const rolesById=new Map<string,'owner'|'editor'|null>()
  async function person(id: string): Promise<Person | null> {
    const owner = await claimedOncallOwner(env)
    if (owner?.id === id){rolesById.set(id,'owner');return asPerson(id, owner.data, owner.email)}
    const row = await env.DB.prepare(`SELECT m.data,
      COALESCE((SELECT t.email FROM bs_team t JOIN bs_settings s ON s.singleton=1 AND s.stopped=0
        WHERE t.operator_id=m.id AND t.state='active' AND t.business_id IS NOT NULL
        ORDER BY t.business_id LIMIT 1),'') AS email
      FROM oc_members m WHERE m.id=? AND json_extract(m.data,'$.active')=1
      AND EXISTS(SELECT 1 FROM credentials c WHERE c.member=m.id)
      AND NOT EXISTS(SELECT 1 FROM operator_members l WHERE l.member_id=m.id)`)
      .bind(id).first<{ data: string; email: string }>()
    const current=row?asPerson(id,row.data,row.email):null
    let role:'owner'|'editor'|null=null
    if(current?.role==='admin'){
      // Standalone native administrators already manage the installation's
      // clients and settings. Pairing switches policy roles to applied IDs.
      if(!env.RER_BUSINESS_TRUST&&!env.RER_OWNER_CLAIM_PUBLIC_KEYS)role='owner'
      else if(await env.DB.prepare("SELECT 1 FROM bs_team t JOIN bs_settings s ON s.singleton=1 AND s.stopped=0 WHERE t.operator_id=? AND t.state='active' AND t.business_id IS NOT NULL AND t.business_role='admin'").bind(id).first())role='editor'
    }
    rolesById.set(id,role)
    return current
  }

  async function businessMember(candidate: Person): Promise<{ id: string; role: 'owner' | 'editor' | null } | null> {
    const settings = await env.DB.prepare('SELECT owner_id FROM bs_settings WHERE singleton=1 AND stopped=0')
      .first<{ owner_id: string | null }>()
    if (!settings) return null
    const current = await person(candidate.id)
    if (!current) return null
    const owner = await claimedOncallOwner(env)
    if (owner?.id === current.id) return settings.owner_id ? { id: settings.owner_id, role: 'owner' } : null
    const rows = (await env.DB.prepare(`SELECT business_id,business_role FROM bs_team
      WHERE operator_id=? AND state='active' AND business_id IS NOT NULL`)
      .bind(current.id).all<{ business_id: string; business_role: string | null }>()).results
    if (rows.length !== 1 || rows[0].business_id === settings.owner_id) return null
    return { id: rows[0].business_id, role: rows[0].business_role === 'admin' && current.role === 'admin' ? 'editor' : null }
  }

  // The workspace session this request selects, when it began with a password and not with an operator session.
  async function passwordSession(request: Request): Promise<string | null> {
    const digest = await sessionCookieDigest(env.DB, request)
    return digest ? await env.DB.prepare('SELECT member FROM oc_current_sessions WHERE token=? AND expires>? AND operator_session IS NULL')
      .bind(digest, Date.now()).first<string>('member') : null
  }

  return {
    person,
    // The oc_own_key_member triggers end a member's own keys with the administrator role, so that a role given back
    // revives none. The operator version covers the claimed owner's account.
    async accessVersion(id) {
      const owner = await claimedOncallOwner(env)
      if (owner?.id === id) return `owner:${owner.operatorVersion}`
      const current = await person(id)
      return current && rolesById.get(id) === 'owner' ? 'administrator' : null
    },
    // No mail reaches a person who signs in with a workspace password, so there is no such proof to ask for.
    provenNow: async request => await passwordSession(request) !== null || operatorAuth(env).provenWhereMailReaches!(request),
    // The installation claim and `rer signin` show only that somebody holds the deployment. A copy on this computer
    // cannot be opened from the Business, so it asks for no such proof.
    ...(ownerClaimConfig(env) && env.AUTH_LOCAL !== 'true' ? { async provesPerson(request: Request) {
      const member = await passwordSession(request)
      return member === null ? operatorAuth(env).provesPerson!(request) : showedPassword(env, request, member)
    } } : {}),
    // Fail closed: only a paired Business that is positively running returns false.
    async businessStopped() {
      const state = await env.DB.prepare('SELECT stopped,owner_id FROM bs_settings WHERE singleton=1')
        .first<{ stopped: number; owner_id: string | null }>()
      return !(state?.stopped === 0 && typeof state.owner_id === 'string' && state.owner_id.length > 0)
    },
    // The same rule as businessStopped, checked inside the write that depends on it.
    businessRunningSql: `EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=0
      AND typeof(owner_id)='text' AND length(owner_id)>0)`,
    // A native administrator is not implicitly a Business policy editor.
    businessRole: current => rolesById.get(current.id)??null,
    businessMember,
    async sponsor({ sub }) {
      const settings = await env.DB.prepare('SELECT owner_id FROM bs_settings WHERE singleton=1')
        .first<{ owner_id: string | null }>()
      if (!settings) return null
      if (settings.owner_id === sub) {
        const owner = await claimedOncallOwner(env)
        return owner ? resolvedBy(await person(owner.id), sub) : null
      }
      const row = await env.DB.prepare(`SELECT operator_id FROM bs_team
        WHERE business_id=? AND state<>'conflict' AND operator_id IS NOT NULL`)
        .bind(sub).first<{ operator_id: string }>()
      if (!row) return null
      const current = await person(row.operator_id)
      const unique = await env.DB.prepare("SELECT COUNT(*) AS n FROM bs_team WHERE operator_id=? AND state<>'conflict' AND business_id IS NOT NULL").bind(row.operator_id).first<{ n: number }>()
      return current && unique?.n === 1 ? resolvedBy(current, sub) : null
    },
    async session(request) {
      const digest = await sessionCookieDigest(env.DB, request)
      if (digest) {
        const session = await env.DB.prepare('SELECT member,operator_session FROM oc_current_sessions WHERE token=? AND expires>?')
          .bind(digest, Date.now()).first<{ member: string; operator_session: string | null }>()
        if (!session) return null
        if (session.operator_session) {
          const native = await nativeMember(env, request)
          if (!native || native.digest !== `native:${session.operator_session}` || native.member.id !== session.member) return null
        } else if (await env.DB.prepare('SELECT 1 FROM operator_members WHERE member_id=?').bind(session.member).first()) {
          // An operator-linked member, including the claimed owner, holds agent
          // authority only through the matching native operator session.
          return null
        }
        return person(session.member)
      }
      const native = await nativeMember(env, request)
      if (!native) return null
      const current = await env.DB.prepare(`SELECT member FROM oc_current_sessions
        WHERE token=? AND member=? AND expires>? AND operator_session IS NOT NULL`)
        .bind(native.digest, native.member.id, Date.now()).first<{ member: string }>()
      return current ? person(current.member) : null
    },
  }
}

export const localEligibility = `json_extract(m.data,'$.id')=m.id AND json_extract(m.data,'$.active')=1
  AND COALESCE(json_extract(m.data,'$.erased'),0)=0 AND COALESCE(json_extract(m.data,'$.machine'),0)=0
  AND json_extract(m.data,'$.role') IN ('admin','responder','viewer','stakeholder')
  AND EXISTS(SELECT 1 FROM credentials c WHERE c.member=m.id)
  AND NOT EXISTS(SELECT 1 FROM operator_members l WHERE l.member_id=m.id)
  AND NOT EXISTS(SELECT 1 FROM bs_team t WHERE t.operator_id=m.id)`
export const compatibleBusinessRole = (businessRole: string, nativeRole: string) => businessRole === 'admin'
  ? nativeRole === 'admin' : businessRole === 'member' && ['responder', 'viewer', 'stakeholder'].includes(nativeRole)
