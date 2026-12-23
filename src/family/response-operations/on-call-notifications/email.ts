import {unknownOutcome} from '../../../paging/deliveries';
import {pageStarts} from '../../../paging/page-starts';
import type {Bindings} from '../../../auth.server';
import {ownerAddress, pagingMail} from '../../../mail.server.mjs';
import {businessRefusal, mailbox as mailable, relayAnswer} from './business-email';
import type {MailMessage} from '../../../modules/operator-auth/index.mjs';
import {escapeHtml} from '../../../modules/operator-auth/http.mjs';
import type {Alert, State} from '../domain';
import type {DuePage, OnCallRun} from './model';
import {isPageAlert} from '../../../manual-pages/page-alert';
import {memberNotificationRules, notificationRulesRecord} from './rules';
import {heldByWindow, openingEvent} from '../imported-window';
import {handoff} from './handoff';
import {pageSignInLink} from './page-sign-in';
import {budgetRefusal} from './budget';
import {eligibility, eligible, inWindow, type Claim} from './eligibility';

type Mail = NonNullable<ReturnType<typeof pagingMail>>;
type Attempt = Claim & {statement: D1PreparedStatement; message: MailMessage | null};
/** What a try says about the mail service itself. `stopped` says nothing: the page ended here first. */
type Heard = 'answered' | 'silent' | 'stopped';

// Owner-only non-relay providers require local proof.
export async function verifiedOwner(db: D1Database, env: Bindings) {
  const address = ownerAddress(env);
  if (!address) return null;
  const owner = await db.prepare(`SELECT l.member_id AS member, (
    EXISTS (SELECT 1 FROM oa_sessions s JOIN oa_tokens t ON t.id=s.source_token_id
      WHERE s.operator_id=o.id AND s.kind='native' AND t.operator_id=o.id AND t.operator_version=o.version
      AND t.kind='magic' AND t.consumed_at IS NOT NULL AND t.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM oc_owner_claims c JOIN oa_sessions s ON s.id=c.session_id
      WHERE c.completed=1 AND c.operator_id=o.id AND c.email=o.email AND s.kind='oidc')
    ) AS verified
    FROM oa_operators o JOIN operator_members l ON l.operator_id=o.id
    WHERE o.email=? AND o.role='owner' AND o.status='active'`).bind(address).first<{member: string; verified: number}>();
  return owner && {...owner, address};
}

// One page's mail from the saved rule and address, or the reason there is none.
async function emailComposer(db: D1Database, env: Bindings, mail: Mail, state: State, at: number) {
  const owner = mail.mode === 'owner' ? await verifiedOwner(db, env) : null;
  const members = new Map(state.members.map(member => [member.id, member]));
  const services = new Map(state.services.map(service => [service.id, service.name]));
  const events = new Map(state.events.map(event => [event.id, event]));
  // A page sent again says what it said when it was `made`, so a provider can tell a true double.
  // Only its private sign-in link is new with each `attempt`.
  return async (page: DuePage, made: number, attempt: number) => {
    const {alert, run, record} = page;
    const id = 'email:' + record.id;
    const member = members.get(record.member!);
    const address = mailable(record.contact?.address);
    const refusal = mail.mode === 'owner' && owner?.member !== member?.id
      ? 'owner-only mail'
      : !member?.active || member.erased ? 'Recipient is no longer active'
      : member.machine || !['responder','admin'].includes(member.role) ? 'Recipient is no longer a responder'
      : !currentRule(state, page, address) ? 'Notification rule or address changed since this page was queued'
      : mail.mode === 'owner' && (!owner?.verified || owner.address !== address) ? "Email rule must use the owner's verified address"
      : !address ? 'Email rule has an invalid address'
      : mail.mode === 'team' ? await businessRefusal(db, env, member.id, address, record.rule!.id,
          notificationRulesRecord(state, member.id)!.revision, Date.parse(run.startedAt)) : null;
    const opens = pageLink(alert, run);
    const signIn = refusal || mail.mode !== 'team' ? null
      : await pageSignInLink(db, env, {delivery: id, attempt, member: member!.id, role: member!.role, rule: record.rule!.id, address: address!, open: opens.path}, at);
    const message = refusal ? null : pageMessage(env, id, address!, events.get(alert.events[0])!.title, services.get(run.policy.service) ?? run.policy.service, run.urgency, opens, signIn,
      heldByWindow(openingEvent(state, alert)) ? 'It began during maintenance, which is over now. No all-clear has arrived since.' : null,
      alert.events.map(event => events.get(event)).find(event => event?.evidence && Date.parse(event.acceptedAt) <= made)?.evidence);
    return {id, refusal, message};
  };
}

export async function claimEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State, due: DuePage[], token: string, at: number): Promise<Attempt[]> {
  if (!due.length) return [];
  const compose = await emailComposer(db, env, mail, state, at);
  return Promise.all(due.map(async (page): Promise<Attempt> => {
    const {alert, run, record} = page, {id, refusal, message} = await compose(page, at, 1);
    // A run advance and its mail claim share the workspace revision fence.
    // Overlapping jobs and acknowledgment therefore cannot claim the same rule twice.
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {attempt: 1, id, statement, message, page};
  }));
}

// The page's rule and its email contact are still saved, unchanged, for this member.
function currentRule(state: State, {record}: DuePage, address: string | undefined) {
  if (!record.member || !record.rule || !record.contact) return false;
  const {contacts, rules} = memberNotificationRules(state, record.member);
  const rule = rules.find(rule => rule.id === record.rule!.id);
  const contact = contacts.find(contact => contact.id === record.contact!.id);
  return !!rule && !!contact && rule.contact === contact.id && rule.urgency === record.rule.urgency && rule.delayMinutes === record.rule.delayMinutes
    && contact.type === 'email' && mailable(contact.address) === address;
}

// Immediately before provider handoff: the recipient is still an active
// responder whose saved rule still mails this exact address.
async function stillEligible(db: D1Database, env: Bindings, mail: Mail, {page: {record, run}, message}: Attempt) {
  if (mail.mode === 'owner') {
    const owner = await verifiedOwner(db, env);
    if (!owner?.verified || owner.member !== record.member || owner.address !== message?.to[0]) return false;
  }
  const row = await db.prepare(`SELECT json_extract(c.value,'$.address') AS address, json_extract(n.data,'$.revision') AS revision
    FROM oc_members m JOIN oc_schedule_records n ON json_extract(n.data,'$.kind')='notification-rules' AND json_extract(n.data,'$.member')=m.id,
      json_each(n.data,'$.data.rules') r, json_each(n.data,'$.data.contacts') c
    WHERE m.id=? AND json_extract(m.data,'$.active')=1 AND COALESCE(json_extract(m.data,'$.erased'),0)=0
    AND json_extract(m.data,'$.role') IN ('admin','responder') AND COALESCE(json_extract(m.data,'$.machine'),0)=0 AND json_extract(n.data,'$.active')=1
    AND COALESCE(json_extract(r.value,'$.enabled'),1)=1
    AND json_extract(r.value,'$.delayMinutes')=? AND json_extract(r.value,'$.id')=? AND json_extract(r.value,'$.urgency')=? AND json_extract(r.value,'$.contact')=?
    AND json_extract(c.value,'$.id')=? AND json_extract(c.value,'$.type')='email'`)
    .bind(record.member, record.rule?.delayMinutes ?? -1, record.rule?.id ?? '', record.rule?.urgency ?? '', record.contact?.id ?? '', record.contact?.id ?? '')
    .first<{address: string; revision: number}>();
  if (!row || !message || mailable(row.address) !== message.to[0]) return false;
  return mail.mode !== 'team' || !await businessRefusal(db, env, record.member!, message.to[0], record.rule!.id,
    row.revision, Date.parse(run.startedAt));
}

/** A requested page is answered on its incident; every other page on its alert. */
export const pageLink = (alert: Alert, run: OnCallRun) => isPageAlert(alert)
  ? {label: 'Open incident', path: '/incidents/' + encodeURIComponent(run.incident ?? alert.key)}
  : {label: 'Open alert', path: '/alerts/' + encodeURIComponent(alert.id)};

function pageMessage(env: Bindings, id: string, to: string, title: string, service: string, urgency: string, opens: ReturnType<typeof pageLink>, signIn: string | null, since: string | null, evidence?: string): MailMessage {
  const link = new URL(opens.path, env.AUTH_ORIGIN).href;
  const enter = 'Sign in and open', note = 'This private link signs you in once within 12 hours. Do not forward it.', answer = 'Open it and press Acknowledge to stop further pages.';
  const heading = title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  const text = `${heading}\nService: ${service}\nUrgency: ${urgency}\n${since ? since + '\n' : ''}\n${signIn ? `${enter}: ${signIn}\n${note}\n\n` : ''}${answer}\n${opens.label}: ${link}${evidence ? `\nEvidence: ${evidence}` : ''}`;
  return {
    deliveryId: id, from: env.MAIL_FROM!, to: [to],
    subject: 'Oncall page: ' + heading.slice(0, 180), text,
    html: `<p>${escapeHtml(heading)}</p><p>Service: ${escapeHtml(service)}<br>Urgency: ${escapeHtml(urgency)}</p>${since ? `<p>${since}</p>` : ''}${signIn ? `<p><a href="${escapeHtml(signIn)}">${enter}</a></p><p>${note}</p>` : ''}<p>${answer}</p><p><a href="${escapeHtml(link)}">${opens.label}</a></p>${evidence ? `<p>Evidence: <a href="${escapeHtml(evidence)}">${escapeHtml(evidence)}</a></p>` : ''}`,
    headers: {},
  };
}

export async function sendClaimedEmailPage(db: D1Database, env: Bindings, mail: Mail, attempt: Attempt): Promise<Heard> {
  const {id, message} = attempt;
  if (!message) return 'stopped';
  // The relay check is read-only. Handoff rechecks local authority after
  // the network wait and fences concurrent writes right up to invocation.
  const answer = mail.mode !== 'team' || await relayAnswer(env, message.to[0]);
  if (answer === null) {
    await notHanded(env, attempt, unanswered);
    return 'silent';
  }
  if (!answer) {
    await pageStarts(env.DB).settlement().prepare("UPDATE oc_page_deliveries SET status='skipped',attempts=attempts-1,detail=?,updated_at=? WHERE id=? AND status='sending' AND attempts=?")
      .bind(notAllowed, Date.now(), id, attempt.attempt).run();
    return 'answered';
  }
  // Which HTTP answer came back tells a service in trouble from one that may have taken the mail.
  let asked = false, http = 0;
  const outcome = await handoff(db, env, 'email', attempt, () => stillEligible(db, env, mail, attempt),
    transport => pagingMail(env, async (input: RequestInfo | URL, init?: RequestInit) => {
      asked = true;
      const response = await transport(input, init);
      http = response.status;
      return response;
    })!.sender.send(message));
  const settle = (status: string, detail: string | null, ref: string | null = null) => pageStarts(env.DB).settlement()
    .prepare("UPDATE oc_page_deliveries SET status=?,provider_ref=?,detail=?,next_attempt=?,updated_at=? WHERE id=? AND status='sending' AND attempts=?")
    .bind(status, ref, detail, Date.now(), Date.now(), id, attempt.attempt).run();
  if ('detail' in outcome && outcome.detail !== unknown) {
    // Not handed over. A page that only ran out of local time, or of the share of
    // the hour that waiting pages may use, is still owed. Any other stop is final.
    const spent = outcome.detail === budgetRefusal('email');
    if (asked && (spent ? attempt.waiting : await eligible(db, env, 'email', {...attempt, waiting: true}) && await stillEligible(db, env, mail, attempt))) {
      await notHanded(env, attempt, spent ? outcome.detail : 'Oncall could not start this mail in time. Tried again while this alert waits for someone');
      return 'silent';
    }
    await settle(outcome.status, outcome.detail);
    return 'stopped';
  }
  const result = 'result' in outcome ? outcome.result : null;
  // A Business 202 without the required receipt cannot establish either acceptance or refusal.
  if (result?.status === 'accepted' && (mail.mode !== 'team' || result.providerMessageId)) {
    await settle('sent', null, result.providerMessageId);
    return 'answered';
  }
  if (result?.status === 'rejected') {
    await settle('failed', result.code === 'idempotency_conflict' ? unknown + ': the mail service already holds an earlier copy of this page'
      : `${refused} (HTTP ${http}): the address, the sender or the mail key was not accepted`);
    return 'answered';
  }
  // An error answer is asked again the next minute. Without one the mail may have left, so the waits grow
  // to five minutes: a second copy is a smaller harm than nobody hearing, but not one every minute.
  const error = http >= 400, wait = error ? 20_000 : [20_000, 80_000][attempt.attempt - 1] ?? 260_000, now = Date.now();
  await pageStarts(env.DB).settlement().prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN revoked=1 THEN 'failed' ELSE 'retry' END,
    detail=?,next_attempt=?,updated_at=? WHERE id=? AND status='sending' AND attempts=?`)
    .bind(result?.status === 'rate_limited' ? 'The mail service takes no more mail for now (HTTP 429)' : error ? `${unknown} (HTTP ${http})` : unknown,
      now + wait, now, id, attempt.attempt).run();
  return 'silent';
}

// Nothing was handed over, so asking again cannot send this page twice, and the try does not count.
// An acknowledgment meanwhile has marked the row revoked: it is not owed.
async function notHanded(env: Bindings, {id, attempt}: Attempt, detail: string) {
  const now = Date.now();
  await pageStarts(env.DB).settlement().prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN revoked=0 THEN 'retry' WHEN attempts=1 THEN 'skipped' ELSE 'failed' END,
    attempts=attempts-1,detail=CASE WHEN attempts=1 THEN ? ELSE detail END,next_attempt=?,updated_at=? WHERE id=? AND status='sending' AND attempts=?`)
    .bind(detail, now + 20_000, now, id, attempt).run();
}

const unanswered = 'The mail service did not answer. Asked again each minute while this alert waits for someone';
const unknown = 'Mail provider outcome unknown';
const refused = 'Refused by the mail service';
const notAllowed = 'Business email permission unavailable';
/** A page nobody answered in a day is no longer news, and the longest a provider here remembers its delivery ID. */
const owedFor = 86_400_000;

type Waiting = {id: string; alert: string; attempts: number; made: number};
/** Email pages that did not go out, or may not have, and are due another try. */
export async function dueEmailChecks(db: D1Database, at: number) {
  return (await db.prepare(`SELECT id,alert,attempts,created_at AS made FROM oc_page_deliveries WHERE id GLOB 'email:*' AND status='retry'
    AND next_attempt<=? ORDER BY next_attempt,id LIMIT 50`).bind(at).all<Waiting>()).results;
}

/** Pages of running escalations that the mail service refused in the last minutes, where nobody else in the step can have been told. */
export async function refusedEmailPages(db: D1Database, at: number) {
  return (await db.prepare(`SELECT d.alert,substr(d.id,7) AS record FROM oc_page_deliveries d
    WHERE d.id GLOB 'email:*' AND d.status IN ('failed','skipped') AND d.next_attempt>=? AND (d.detail GLOB ? OR d.detail=?)
    AND EXISTS(SELECT 1 FROM oc_on_call_due q WHERE q.alert=d.alert)
    AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries WHERE alert=d.alert AND step=d.step AND (status IN ('sending','sent','retry') OR ${unknownOutcome}))`)
    .bind(at - 600_000, refused + '*', notAllowed).all<{alert: string; record: string}>()).results;
}

// Whoever waits through a second page of the same alert gets that one, not both at once.
async function replaced(db: D1Database, {run, record}: DuePage) {
  const place = run.records.indexOf(record);
  const later = run.records.filter((row, index) => row.state === 'recorded' && row.member === record.member && row.contact?.id === record.contact?.id
    && (row.dueAt > record.dueAt || row.dueAt === record.dueAt && index > place)).map(row => 'email:' + row.id);
  return later.length > 0 && !!await db.prepare(`SELECT 1 FROM oc_page_deliveries WHERE id IN (SELECT value FROM json_each(?))
    AND status IN ('sending','sent','retry') LIMIT 1`).bind(JSON.stringify(later)).first();
}

export async function recheckEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State,
  pending: Awaited<ReturnType<typeof dueEmailChecks>>, at: number, isolated: (work: () => Promise<void>) => Promise<void>) {
  if (!pending.length) return;
  const compose = await emailComposer(db, env, mail, state, at);
  const again = async ({id, alert: alertId, attempts, made}: Waiting): Promise<Heard> => {
    const alert = state.alerts.find(alert => alert.id === alertId), run = alert?.onCall;
    const record = run?.records.find(record => 'email:' + record.id === id);
    const page = alert && run && record ? {alert, run, record} : null;
    const {refusal, message} = page ? await compose(page, made, attempts + 1) : {refusal: null, message: null};
    const now = Date.now();
    const ended = refusal ?? (made <= at - owedFor ? 'Stopped before sending: nobody answered for a day'
      : page && await replaced(db, page) ? 'Replaced by a later page to the same address' : null);
    if (page && message && !ended) {
      const claim = {id, page, attempt: attempts + 1, waiting: true}, guard = eligibility(env, 'email', claim);
      const statement = db.prepare(`UPDATE oc_page_deliveries AS d SET status='sending',attempts=?,reserved_hour=NULL,updated_at=?
        WHERE id=? AND status='retry' AND attempts=? AND ? AND EXISTS (${guard.sql})`)
        .bind(claim.attempt, now, id, attempts, Number(inWindow(claim, now)), ...guard.values);
      if ((await statement.run()).meta.changes === 1) return sendClaimedEmailPage(db, env, mail, {...claim, statement, message});
    }
    // Final only if nothing was written since this sweep read the workspace. Otherwise the next one decides.
    await db.prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN attempts=0 THEN 'skipped' ELSE 'failed' END,
      detail=CASE WHEN attempts=0 THEN ?1 ELSE coalesce(detail || '. ','') || ?1 END,updated_at=?2
      WHERE id=?3 AND status='retry' AND attempts=?4 AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?5)`)
      .bind(ended ?? 'Stopped before sending: alert, escalation, recipient or rule no longer eligible', now, id, attempts, state.revision).run();
    return 'stopped';
  };
  // One page asks whether the service is back. Until it answers the others wait, so an outage is not met
  // with every page each minute. The longest waiting goes first, so no single address holds up the rest.
  for (let next = 0; next < pending.length; next++) {
    let heard: Heard = 'stopped';
    await isolated(async () => {heard = await again(pending[next]);});
    if ((heard as Heard) === 'silent') return;
    if ((heard as Heard) === 'answered') return void await Promise.all(pending.slice(next + 1).map(row => isolated(async () => {await again(row);})));
  }
}

export async function closeInterruptedEmailPages(db: D1Database, at: number) {
  // Avoid writing an audit transaction when no interrupted attempt exists.
  if (!await db.prepare("SELECT 1 FROM oc_page_deliveries WHERE status='sending' AND id LIKE 'email:%' AND updated_at<? LIMIT 1").bind(at - 300_000).first()) return;
  // Whether the mail left is unknown, so the page is owed again unless its alert was answered.
  await db.prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN revoked=1 THEN 'failed' ELSE 'retry' END,detail=?,next_attempt=?,updated_at=?
    WHERE status='sending' AND id LIKE 'email:%' AND updated_at<?`).bind(unknown, at, at, at - 300_000).run();
}
