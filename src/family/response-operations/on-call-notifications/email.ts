import {pageStarts} from '../../../paging/page-starts';
import type {Bindings} from '../../../auth.server';
import {ownerAddress, pagingMail} from '../../../mail.server.mjs';
import {businessRefusal, mailbox as mailable, relayAnswer} from './business-email';
import type {MailMessage} from '../../../modules/operator-auth/index.mjs';
import {escapeHtml} from '../../../modules/operator-auth/http.mjs';
import type {Alert, State} from '../domain';
import {telling, type DuePage, type OnCallRun} from './model';
import {toldDetail} from './together';
import {worse} from '../../../orchestration/level';
import {outageOf, outages, stillDown, type Outage} from '../../../orchestration/outage';
import {isPageAlert} from '../../../manual-pages/page-alert';
import {memberNotificationRules, notificationRulesRecord} from './rules';
import {heldByWindow, openingEvent} from '../imported-window';
import {handoff} from './handoff';
import {pageSignInLink} from './page-sign-in';
import {eligibility} from './eligibility';
import {liveQuiet} from '../../../quiet/model';

type Mail = NonNullable<ReturnType<typeof pagingMail>>;
/** `update` replaces the page when this person already has one for the same outage. */
type Attempt = {attempt: 1; id: string; statement: D1PreparedStatement; message: MailMessage | null; update: MailMessage | null; page: DuePage};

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
  const together = outages(state);
  return async (page: DuePage) => {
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
      : await pageSignInLink(db, env, {delivery: id, member: member!.id, role: member!.role, rule: record.rule!.id, address: address!, open: opens.path}, at);
    const outage = outageOf(together, alert), down = outage ? stillDown(outage, alert, at) : [];
    const compose = (update: boolean) => pageMessage(env, id, address!, events.get(alert.events[0])!.title, services.get(run.policy.service) ?? run.policy.service, run.urgency,
      run.startedAt.slice(0, 16).replace('T', ' ') + ' UTC', opens, signIn,
      heldByWindow(openingEvent(state, alert)) ? 'It began during maintenance, which is over now. No all-clear has arrived since.' : null,
      alert.events.map(event => events.get(event)?.evidence).find(Boolean), down, at, update ? telling(run) ? 'answered' : 'paged' : null);
    return {id, refusal, message: refusal ? null : compose(false), update: refusal || !outage || outage.length < 2 ? null : compose(true)};
  };
}

export async function claimEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State, due: DuePage[], token: string, at: number): Promise<Attempt[]> {
  if (!due.length) return [];
  const compose = await emailComposer(db, env, mail, state, at);
  return Promise.all(due.map(async (page): Promise<Attempt> => {
    const {alert, run, record} = page, {id, refusal, message, update} = await compose(page);
    // A run advance and its mail claim share the workspace revision fence.
    // Overlapping jobs and acknowledgment therefore cannot claim the same rule twice.
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {attempt: 1, id, statement, message, update, page};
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

const oneLine = (title: string) => title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
const listed = 50;
/** Everything that is down in this outage, and what one answer does. Nothing for an alert that is down alone. */
function outageLines(down: Outage, now: number, update: 'paged' | 'answered' | null) {
  if (down.length < 2) return update === 'paged' ? {lead: 'This belongs to the outage you were already paged for. It is not a new page.', names: [], close: ''} : null;
  const [own, ...others] = down;
  return {
    lead: update === 'answered' ? 'This joined the outage you answered. Nobody is paged for it.' : update === 'paged' ? 'This joined the outage you were already paged for. It is not a new page.' : '',
    names: down.slice(0, listed).map(row => `${oneLine(row.title)} (${row.levelAt(now).severity})`).concat(down.length > listed ? [`and ${down.length - listed} more`] : []),
    close: update === 'answered' || others.some(row => worse(row.levelAt(now), own.levelAt(now))) ? '' : 'Answer this alert and you have answered them all.',
  };
}

function pageMessage(env: Bindings, id: string, to: string, title: string, service: string, urgency: string, began: string, opens: ReturnType<typeof pageLink>, signIn: string | null, since: string | null, evidence: string | undefined, down: Outage, now: number, update: 'paged' | 'answered' | null): MailMessage {
  const link = new URL(opens.path, env.AUTH_ORIGIN).href;
  const enter = 'Sign in and open', note = 'This private link signs you in once within 12 hours. Do not forward it.', answer = update === 'answered' ? '' : 'Open it and press Acknowledge to stop further pages.';
  const heading = oneLine(title), more = down.length - 1, outage = outageLines(down, now, update);
  const lines = outage && [outage.lead, ...(outage.names.length ? [`Down together (${down.length}):`, ...outage.names.map(name => '- ' + name)] : []), outage.close].filter(Boolean);
  const text = `${heading}\nService: ${service}\nUrgency: ${urgency}\nPaging began: ${began}\n${since ? since + '\n' : ''}\n${lines ? lines.join('\n') + '\n\n' : ''}${signIn ? `${enter}: ${signIn}\n${note}\n\n` : ''}${answer && answer + '\n'}${opens.label}: ${link}${evidence ? `\nEvidence: ${evidence}` : ''}`;
  const block = outage ? `${outage.lead && `<p>${outage.lead}</p>`}${outage.names.length ? `<p>Down together (${down.length}):</p><ul>${outage.names.map(name => `<li>${escapeHtml(name)}</li>`).join('')}</ul>` : ''}${outage.close && `<p>${outage.close}</p>`}` : '';
  return {
    deliveryId: id, from: env.MAIL_FROM!, to: [to],
    subject: (update ? 'Oncall update: ' : 'Oncall page: ') + heading.slice(0, more > 0 ? 160 : 180) + (more > 0 ? ` and ${more} more` : ''), text,
    html: `<p>${escapeHtml(heading)}</p><p>Service: ${escapeHtml(service)}<br>Urgency: ${escapeHtml(urgency)}<br>Paging began: ${began}</p>${since ? `<p>${since}</p>` : ''}${block}${signIn ? `<p><a href="${escapeHtml(signIn)}">${enter}</a></p><p>${note}</p>` : ''}${answer && `<p>${answer}</p>`}<p><a href="${escapeHtml(link)}">${opens.label}</a></p>${evidence ? `<p>Evidence: <a href="${escapeHtml(evidence)}">${escapeHtml(evidence)}</a></p>` : ''}`,
    headers: {},
  };
}

export async function sendClaimedEmailPage(db: D1Database, env: Bindings, mail: Mail, attempt: Attempt, tell: boolean) {
  const {id} = attempt, message = tell ? attempt.update : attempt.message;
  if (!message) return;
  // The relay check is read-only. Handoff rechecks local authority after
  // the network wait and fences concurrent writes right up to invocation.
  const answer = mail.mode !== 'team' || await relayAnswer(env, message.to[0]);
  if (answer === null) {
    // Nothing was handed over, so asking again cannot send this page twice.
    // An acknowledgment meanwhile has marked the row revoked: it is not owed.
    const now = Date.now();
    await pageStarts(env.DB).settlement().prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN revoked=1 THEN 'skipped' ELSE 'retry' END,
      attempts=0,detail=?,next_attempt=?,updated_at=? WHERE id=? AND status='sending'`)
      .bind(unanswered, now + 30_000, now, id).run();
    return;
  }
  if (!answer) {
    await pageStarts(env.DB).settlement().prepare("UPDATE oc_page_deliveries SET status='skipped',attempts=0,detail=?,updated_at=? WHERE id=? AND status='sending'")
      .bind('Business email permission unavailable', Date.now(), id).run();
    return;
  }
  const outcome = await handoff(db, env, 'email', attempt, () => stillEligible(db, env, mail, attempt),
    transport => pagingMail(env, transport)!.sender.send(message));
  const result = 'result' in outcome ? outcome.result : null;
  const accepted = result?.status === 'accepted' && (mail.mode !== 'team' || !!result.providerMessageId);
  // A Business 202 without the required receipt cannot establish either acceptance or refusal.
  const detail = 'detail' in outcome ? outcome.detail : result?.status === 'uncertain' || (result?.status === 'accepted' && !accepted)
    ? 'Mail provider outcome unknown' : 'Mail provider could not accept this page';
  await pageStarts(env.DB).settlement().prepare("UPDATE oc_page_deliveries SET status=?,provider_ref=?,detail=?,updated_at=? WHERE id=? AND status='sending' AND attempts=1")
    .bind('status' in outcome ? outcome.status : accepted ? 'sent' : 'failed', accepted ? result.providerMessageId : null,
      !accepted ? detail : tell ? toldDetail : null, Date.now(), id).run();
}

const unanswered = 'The mail service did not answer. Asked again each minute while this alert waits for someone';

/** Pages held back because the relay gave no answer about the address. None was handed over. */
export async function dueEmailChecks(db: D1Database, at: number) {
  return (await db.prepare(`SELECT id,alert FROM oc_page_deliveries WHERE id GLOB 'email:*' AND status='retry'
    AND attempts=0 AND next_attempt<=? ORDER BY next_attempt,id LIMIT 50`).bind(at).all<{id: string; alert: string}>()).results;
}

export async function recheckEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State,
  pending: Awaited<ReturnType<typeof dueEmailChecks>>, at: number, isolated: (work: () => Promise<void>) => Promise<void>) {
  if (!pending.length) return;
  const compose = await emailComposer(db, env, mail, state, at);
  await Promise.all(pending.map(({id, alert: alertId}) => isolated(async () => {
    const alert = state.alerts.find(alert => alert.id === alertId), run = alert?.onCall;
    const record = run?.records.find(record => 'email:' + record.id === id);
    const page = alert && run && record ? {alert, run, record} : null;
    // A hold ends the wait: its own end pages again when nobody has answered by then.
    const quiet = alert && liveQuiet(state, alert, at);
    const {refusal, message, update} = quiet?.mode === 'hold' ? {refusal: `Stopped before sending: pages held until ${quiet.until}`, message: null, update: null}
      : page ? await compose(page) : {refusal: null, message: null, update: null};
    const now = Date.now();
    if (page && message) {
      const guard = eligibility(env, 'email', {id, page, attempt: 1});
      const statement = db.prepare(`UPDATE oc_page_deliveries AS d SET status='sending',attempts=1,detail=NULL,updated_at=?
        WHERE id=? AND status='retry' AND attempts=0 AND next_attempt<=? AND EXISTS (${guard.sql})`).bind(now, id, at, ...guard.values);
      if ((await statement.run()).meta.changes === 1) return sendClaimedEmailPage(db, env, mail, {attempt: 1, id, statement, message, update, page}, false);
    }
    // Another pass may have asked meanwhile and put the page back to wait: its next time has moved, and it stays owed.
    await db.prepare("UPDATE oc_page_deliveries SET status='skipped',detail=?,updated_at=? WHERE id=? AND status='retry' AND attempts=0 AND next_attempt<=?")
      .bind(refusal ?? 'Stopped before sending: alert, escalation, recipient or rule no longer eligible', now, id, at).run();
  })));
}

export async function closeInterruptedEmailPages(db: D1Database, at: number) {
  // Avoid writing an audit transaction when no interrupted attempt exists.
  if (!await db.prepare("SELECT 1 FROM oc_page_deliveries WHERE status='sending' AND id LIKE 'email:%' AND updated_at<? LIMIT 1").bind(at - 300_000).first()) return;
  await db.prepare("UPDATE oc_page_deliveries SET status='failed',detail='Mail provider outcome unknown',updated_at=? WHERE status='sending' AND id LIKE 'email:%' AND updated_at<?")
    .bind(at, at - 300_000).run();
}
