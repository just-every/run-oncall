import type {createApi} from '../../../api-boundary'
import type {Bindings} from '../../../auth.server'
import {body} from '../../../api-member'
import {auditIdentity} from '../../../audit-store'
import {changeHash, changeHmac, equalSignature} from '../../../changes/credentials'
import {retiredLegacyCookies, sessionCookieLine} from '../../../session-cookie'
import {loadWorkspace} from '../../../workspace-store'
import {fail} from '../domain'
import {businessRefusal, consentScope, relayAllows} from './business-email'
import {choiceTarget} from './consent'
import {signInPage} from './page-sign-in-page'
import {notificationRulesRecord} from './rules'
import {linkOnly} from './ways-in'
import {pagingMailMode} from '../../../mail.server.mjs'

const path = '/api/paging/sign-in', lifetime = 43200000
// `attempt` says which mail of the page holds the link. Links from before pages were sent again have none.
type Pass = {delivery: string; attempt?: number; member: string; rule: string; scope: string; until: number; open: string}
const invalid = () => fail('This sign-in link was used, has expired or no longer applies. Use the link in your newest page', 401)

const encode = (value: string) => btoa(String.fromCharCode(...new TextEncoder().encode(value))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const decode = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)))
const sign = (env: Bindings, payload: string) => changeHmac(env.SESSION_SECRET, 'oncall-page-sign-in-v1:' + env.AUTH_ORIGIN + ':' + payload)

/** The page mail's private link for a responder who has no other way to sign in. It names the mailbox they confirmed.
 * Null keeps the ordinary link: administrators, viewers, anyone with a password or a company sign-in, and a mailbox nobody confirmed. */
export async function pageSignInLink(db: D1Database, env: Bindings, page: {delivery: string; attempt: number; member: string; role: string; rule: string; revision: number; address: string; open: string}, at: number) {
  const scope = await consentScope(env, page.address)
  if (page.role !== 'responder' || !await db.prepare(`SELECT 1 FROM oc_page_consent WHERE member=? AND rule=? AND revision=? AND scope=? AND accepted IS NOT NULL AND ${linkOnly}`)
    .bind(page.member, page.rule, page.revision, scope, page.member, page.member).first()) return null
  const pass: Pass = {delivery: page.delivery, attempt: page.attempt, member: page.member, rule: page.rule, scope, until: at + lifetime, open: page.open}
  const payload = encode(JSON.stringify(pass)), link = new URL(path, env.AUTH_ORIGIN)
  link.hash = payload + '.' + await sign(env, payload)
  return link.href
}

async function opened(env: Bindings, token: unknown): Promise<Pass> {
  const [payload, signature, extra] = typeof token === 'string' ? token.split('.') : []
  if (!payload || !signature || extra !== undefined || !equalSignature(signature, await sign(env, payload))) return invalid()
  const pass = JSON.parse(decode(payload)) as Pass
  return pass.until > Date.now() ? pass : invalid()
}

/** Installed before the member guard. Reading the page changes nothing, so a mail scanner cannot use the link. */
export function installPageSignIn(api: ReturnType<typeof createApi>) {
  api.get(path, signInPage)
  api.post(path, async c => {
    const {token} = await body(c, 4096), env = c.env, db = env.DB
    const pass = await opened(env, token), state = await loadWorkspace(db), now = Date.now()
    const revision = notificationRulesRecord(state, pass.member)?.revision
    if (!revision) return invalid()
    const {person, address} = choiceTarget(state, pass.member, pass.rule, revision, true)
    // The same consent, Stop and mailbox checks that let the page be sent, made again now.
    // The company's own mail service has no relay to ask: the confirmed mailbox below is the whole check.
    if (person.role !== 'responder' || pass.scope !== await consentScope(env, address)
      || pagingMailMode(env) !== 'any' && (await businessRefusal(db, env, person.id, address, pass.rule, revision) || !await relayAllows(env, address))) return invalid()
    const authority = `EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?) AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE stopped=1)
      AND EXISTS(SELECT 1 FROM oc_page_consent WHERE member=? AND rule=? AND revision=? AND accepted IS NOT NULL AND scope=?) AND ${linkOnly}`
    const held = [state.revision, person.id, pass.rule, revision, pass.scope, person.id, person.id]
    auditIdentity(db, {actor: {kind: 'member', id: person.id}, subject: {kind: 'member', id: person.id}})
    // One link opens one session. The row leaves with the other sign-in counters once the link has expired anyway.
    // A page sent again brings a new link. It works although an earlier one was used, and ends the earlier ones.
    const used = await db.prepare(`INSERT INTO oc_login_budget(key,attempts,reset) SELECT ?,?,? WHERE ${authority}
      ON CONFLICT(key) DO UPDATE SET attempts=excluded.attempts,reset=excluded.reset WHERE attempts<excluded.attempts`)
      .bind('page-link:' + await changeHash(pass.delivery), pass.attempt ?? 1, pass.until, ...held).run()
    if (used.meta.changes !== 1) return invalid()
    const session = crypto.randomUUID() + crypto.randomUUID()
    const inserted = await db.prepare(`INSERT INTO sessions(token,member,expires) SELECT ?,?,? WHERE ${authority}`)
      .bind(await changeHash(session), person.id, now + lifetime, ...held).run()
    if (inserted.meta.changes !== 1) return invalid()
    for (const line of retiredLegacyCookies(c.req.raw)) c.header('Set-Cookie', line, {append: true})
    c.header('Set-Cookie', sessionCookieLine(c.req.raw, session, lifetime / 1000), {append: true})
    return c.json({member: {id: person.id, name: person.name, role: person.role}, open: pass.open})
  })
}
