import type {Bindings} from '../../../auth.server'
import {ownerAddress, pagingMailMode, relayAllows} from '../../../mail.server.mjs'
import {normalizeEmail} from '../../../modules/operator-auth/index.mjs'
import {changeHmac} from '../../../changes/credentials'
import {activeOwner} from './eligibility'

export function mailbox(value: unknown) {
  try { return normalizeEmail(value) } catch { return undefined }
}

export {relayAllows, relayAnswer} from '../../../mail.server.mjs'

// On Business mail a replacement sender, installation or mailbox needs a new choice.
// With the company's own mail service the choice proves only who reads the mailbox, so a new key or sender keeps it.
export function consentScope(env: Bindings, address: string) {
  return changeHmac(env.SESSION_SECRET, JSON.stringify(pagingMailMode(env)==='any' ? ['oncall-own-email',env.AUTH_ORIGIN,address]
    : ['oncall-email',env.AUTH_ORIGIN,env.MAIL_RELAY_URL,env.MAIL_API_KEY,ownerAddress(env),address]))
}

export async function businessRecipient(db: D1Database, env: Bindings, member: string, to: string) {
  const address = ownerAddress(env)
  if (!address || mailbox(to) !== to) return null
  const owner = await db.prepare(activeOwner + ' AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE stopped=1)').bind(address).first<string>('member_id')
  if (!owner) return null
  if (owner === member) return address === to ? 'owner' : null
  return address !== to ? 'team' : null
}

/** Whether this person may be asked to confirm this mailbox, and whether their answer counts, on the sender in use.
 * Null means yes. Stop is part of every write that follows. */
export async function choiceRefusal(db: D1Database, env: Bindings, member: string, to: string) {
  const mode = pagingMailMode(env)
  if (mode === 'any') return null
  if (mode !== 'team') return 'no_choice_needed'
  if (await businessRecipient(db, env, member, to) !== 'team') return 'not_a_team_recipient'
  return await relayAllows(env, to) ? null : 'address_not_confirmed_in_business'
}

// Grants belong to a specific native revision. The migration retires them on
// edits and erasure. A new grant cannot authorize a previously scheduled run.
export async function businessRefusal(db: D1Database, env: Bindings, member: string, to: string,
  rule: string, revision: number, started = Date.now()) {
  const kind = await businessRecipient(db, env, member, to)
  if (!kind) return "Email rule must use the owner's verified address"
  if (kind === 'team' && !await db.prepare(`SELECT 1 FROM oc_page_consent
    WHERE member=? AND rule=? AND revision=? AND accepted<=? AND scope=?`).bind(member, rule, revision, started, await consentScope(env,to)).first())
    return 'Recipient has not opted in to this email rule'
  return null
}
