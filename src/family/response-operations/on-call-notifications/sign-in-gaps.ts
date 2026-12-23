import type {Bindings} from '../../../auth.server'
import {pagingMailMode} from '../../../mail.server.mjs'
import type {State} from '../domain'
import {day} from './consent'
import {reach} from './reach'
import {canSignIn, confirmable} from './ways-in'

export type SignInGap = {member: string; name: string
  /** The rule whose mailbox this person can confirm, when a confirmed mailbox would be enough to let them in. */
  confirm: {rule: string; revision: number; asked: boolean} | null}

/** Everybody a page would reach who then has no way to open Oncall and answer. Reads only; it asks no relay. */
export async function signInGaps(db: D1Database, env: Bindings, state: State): Promise<SignInGap[]> {
  const people = state.members.filter(m => m.active && !m.erased && !m.machine && ['admin', 'responder'].includes(m.role))
  const rows = await Promise.all(people.map(async ({id, name, role}): Promise<SignInGap | null> => {
    if (await canSignIn(db, env, state, id) || !(await reach(db, env, state, id, 'high', {ask: false})).ok) return null
    const rule = role === 'responder' && pagingMailMode(env) === 'any' ? confirmable(state, id) : undefined
    if (!rule) return {member: id, name, confirm: null}
    const asked = !!await db.prepare('SELECT 1 FROM oc_page_consent WHERE member=? AND rule=? AND revision=? AND accepted IS NULL AND requested>?')
      .bind(id, rule.rule, rule.revision, Date.now() - day).first()
    return {member: id, name, confirm: {rule: rule.rule, revision: rule.revision, asked}}
  }))
  return rows.filter(row => row !== null)
}
