import type {Bindings} from '../../../auth.server'
import type {State} from '../domain'
import {consentScope, mailbox} from './business-email'
import {notificationRulesView} from './rules'

// A password or company sign-in stays that person's only way in.
export const linkOnly = 'NOT EXISTS(SELECT 1 FROM credentials WHERE member=?) AND NOT EXISTS(SELECT 1 FROM operator_members WHERE member_id=?)'

/** A responder whose only possible way in is the private link in their own page mail. */
export async function needsPageLink(db: D1Database, state: State, member: string) {
  return state.members.some(m => m.id === member && m.role === 'responder')
    && !!await db.prepare('SELECT 1 WHERE ' + linkOnly).bind(member, member).first()
}

/** The immediate high-urgency email rule whose mailbox this person can confirm. */
export function confirmable(state: State, member: string) {
  const view = notificationRulesView(state, member)
  for (const rule of view.active ? view.rules : []) {
    const address = rule.urgency === 'high' && rule.delayMinutes === 0
      && mailbox(view.contacts.find(contact => contact.id === rule.contact && contact.type === 'email')?.address)
    if (address) return {rule: rule.id, revision: view.revision, address}
  }
}

/** Whether this person could open Oncall when a page reaches them: a password, a company sign-in or a confirmed mailbox. */
export async function canSignIn(db: D1Database, env: Bindings, state: State, member: string) {
  if (!await db.prepare('SELECT 1 WHERE ' + linkOnly).bind(member, member).first()) return true
  if (!state.members.some(m => m.id === member && m.role === 'responder')) return false
  const view = notificationRulesView(state, member)
  const grants = await db.prepare('SELECT rule,scope FROM oc_page_consent WHERE member=? AND revision=? AND accepted IS NOT NULL')
    .bind(member, view.revision).all<{rule: string; scope: string}>()
  for (const grant of grants.results) {
    const contact = view.rules.find(rule => rule.id === grant.rule)?.contact
    const address = mailbox(view.contacts.find(row => row.id === contact)?.address)
    if (address && grant.scope === await consentScope(env, address)) return true
  }
  return false
}
