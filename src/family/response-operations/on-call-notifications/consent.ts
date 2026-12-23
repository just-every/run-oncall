import {escapeHtml} from '../../../modules/operator-auth/http.mjs'
import type {createApi} from '../../../api-boundary'
import type {Bindings} from '../../../auth.server'
import {authorizedState, body, sessionGuard} from '../../../api-member'
import {auditIdentity} from '../../../audit-store'
import {changeHash} from '../../../changes/credentials'
import {pagingMail} from '../../../mail.server.mjs'
import {loadWorkspace} from '../../../workspace-store'
import {saveWorkspace, type WriteGuard} from '../../../workspace-write'
import {fail, type State} from '../domain'
import {businessRecipient, consentScope, mailbox, relayAllows} from './business-email'
import {notificationRulesView, writeNotificationRules} from './rules'
import {consentPage} from './consent-page'

const path = '/api/paging/email-choice'
export const day = 86400000
type Choice = {scope:string; member:string; rule:string; revision:number; requested:number; accepted:number|null}
const invalid = () => fail('This email choice is unavailable', 409)

export function choiceTarget(state:State, member:string, rule:string, revision:number) {
  const person = state.members.find(m=>m.id===member && m.active && !m.erased && !m.machine && ['admin','responder'].includes(m.role))
  const view = notificationRulesView(state, member)
  const item = view.rules.find(r=>r.id===rule && r.urgency==='high' && r.delayMinutes===0)
  const address = mailbox(view.contacts.find(c=>c.id===item?.contact && c.type==='email')?.address)
  if (!person || !item || !address || !view.active || view.revision!==revision) return invalid()
  return {person, view, item, address}
}

/** Member guard is installed before this route. Only an administrator or the
 * member may request a message. Neither receives its capability in the API. */
export function installConsentRequest(api: ReturnType<typeof createApi>) {
  api.post('/api/members/:id/request-email-choice', async c=>{
    const member = c.req.param('id'), env = c.env, db = env.DB
    const state = await authorizedState(c, c.get('actor').id!==member)
    const {rule, revision} = await body(c)
    const {address} = choiceTarget(state, member, rule, revision)
    if (await sendEmailChoice(env,state,{member,rule,revision,address},sessionGuard(c))) return invalid()
    return c.json({requested:true},202)
  })
}

/** Mail one private opt-in link. Returns why nothing was sent, or null once the relay accepted it.
 * An administrator may ask again after a minute; an agent waits until the last link has expired. */
export async function sendEmailChoice(env: Bindings, state: State, choice: {member:string; rule:string; revision:number; address:string},
  guard: WriteGuard, wait = 60000) {
  const {member,rule,revision,address} = choice, db = env.DB, mail = pagingMail(env)
  if (mail?.mode!=='team') return 'no_choice_needed'
  if (await businessRecipient(db,env,member,address)!=='team') return 'not_a_team_recipient'
  if (!await relayAllows(env,address)) return 'address_not_confirmed_in_business'
  const token = crypto.randomUUID(), digest = await changeHash(token), now = Date.now()
  const scope = await consentScope(env,address)
  const stored = await db.prepare(`INSERT INTO oc_page_consent(member,rule,digest,scope,revision,requested)
    SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?)
      AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE stopped=1) AND ${guard.sql}
    ON CONFLICT(member,rule) DO UPDATE SET accepted=NULL,digest=excluded.digest,scope=excluded.scope,requested=excluded.requested
    WHERE (accepted IS NULL OR scope<>excluded.scope) AND requested<=?`)
    .bind(member,rule,digest,scope,revision,now,state.revision,...guard.values,now-wait).run()
  if (stored.meta.changes!==1) {
    const held = await db.prepare('SELECT accepted FROM oc_page_consent WHERE member=? AND rule=?').bind(member,rule).first<{accepted:number|null}>()
    return !held ? 'revision_conflict' : held.accepted===null ? 'already_asked' : 'already_on'
  }
  const link = new URL(path,env.AUTH_ORIGIN)
  link.hash = token
  const result = await mail.sender.send({
    from:env.MAIL_FROM!, to:[address], deliveryId:crypto.randomUUID(), headers:{},
    subject:'Choose whether to receive high-urgency Oncall pages',
    html:'<p>Review immediate high-urgency email paging for '+escapeHtml(link.host)+'. You have 24 hours to opt in. Pages come from the address that sent this email: let it make a sound on your phone at night. Keep this private link to stop pages later. It cannot sign you in.</p><a href="'+escapeHtml(link.href)+'">Choose email paging</a>',
    text:'Review immediate high-urgency email paging for '+link.host+'. You have 24 hours to opt in. Pages come from the address that sent this email: let it make a sound on your phone at night. Keep this private link to stop pages later. It cannot sign you in.\n\n'+link.href,
  })
  return result.status==='accepted' && result.providerMessageId ? null : 'mail_outcome_unknown'
}

const choiceText = ' · Recipient turned immediate high-urgency email '
/** The person's own latest answer was to stop. */
export const optedOut = (state: State, member: string) =>
  state.audit.filter(row=>row.actor===member && row.text.includes(choiceText)).at(-1)?.text.endsWith(choiceText+'off') ?? false

// No workspace session. Only the holder can activate this revision once. After
// activation the same link can only stop it, including while the relay is down.
export function installMailboxChoice(api: ReturnType<typeof createApi>) {
  api.get(path, consentPage)
  api.post(path, async c=>{
    const {token,choice} = await body(c,1024), env=c.env, db=env.DB
    if (typeof token!=='string' || !['on','off'].includes(choice)) return invalid()
    const digest = await changeHash(token), enabled = choice==='on'
    const grant = await db.prepare('SELECT * FROM oc_page_consent WHERE digest=?').bind(digest).first<Choice>()
    if (!grant || (enabled && (grant.accepted!==null || grant.requested+day<=Date.now()))) return invalid()
    const state = await loadWorkspace(db)
    const {person,view,item,address} = choiceTarget(state, grant.member, grant.rule, grant.revision)
    if (enabled && (grant.scope!==await consentScope(env,address) || await businessRecipient(db,env,person.id,address)!=='team' || !await relayAllows(env,address))) return invalid()
    const now=Date.now()
    item.enabled=enabled
    const updated = writeNotificationRules(state,person,person.id,{revision:view.revision,contacts:view.contacts,rules:view.rules},new Date(now).toISOString())
    state.audit.at(-1)!.text+=choiceText+choice
    auditIdentity(db,{actor:{kind:'member',id:person.id},subject:{kind:'member',id:person.id}})
    // The rule write retires the link in the same transaction. Only an accepted
    // choice gets a replacement grant, bound to the resulting revision.
    await saveWorkspace(db,state,state.revision,{
      sql:'EXISTS(SELECT 1 FROM oc_page_consent WHERE digest=? AND revision=? AND (?=0 OR (accepted IS NULL AND requested>? AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE stopped=1))))',
      values:[digest,grant.revision,Number(enabled),now-day],
    },write=>enabled?[db.prepare(`INSERT INTO oc_page_consent(member,rule,digest,scope,revision,requested,accepted)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(person.id,item.id,digest,grant.scope,updated.revision,grant.requested,now,write)]:[],!enabled)
    return c.json({enabled})
  })
}
