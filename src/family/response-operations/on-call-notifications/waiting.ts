import type {Bindings} from '../../../auth.server';
import {liveQuiet} from '../../../quiet/model';
import {isUnknown, unknown, unknownOutcome} from '../../../paging/deliveries';
import {pageStarts} from '../../../paging/page-starts';
import type {TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import type {PageChannel} from './budget';
import {eligibility, inWindow, type Claim} from './eligibility';
import {emailComposer, sendClaimedEmailPage, type Mail} from './email';
import {firstHourOver, textedSince, type Outcome} from './settle';
import {sendClaimedTextPage, textComposer} from './text';
import {told} from './together';
import type {Attempt} from './dispatch';

/** A page nobody answered in a day is no longer news, and the longest a provider here remembers its delivery ID. */
const owedFor = 86_400_000;
const noLonger = 'Stopped before sending: alert, escalation, recipient or rule no longer eligible';

/** What can send now. A page that waits for a channel that is not set up is left as it is. */
export type Senders = {mail: Mail | null; relay: TextRelay | null};
const sendable = 'EXISTS(SELECT 1 FROM json_each(?) WHERE d.id GLOB value)';
const patterns = ({mail, relay}: Senders) => JSON.stringify([...(mail ? ['email:*'] : []), ...(relay ? ['sms:*'] : [])]);
const channelOf = (id: string): PageChannel => id.startsWith('sms:') ? 'sms' : 'email';

type Row = {id: string; alert: string; member: string; status: 'retry' | 'sending'; tries: number; next: number; made: number; detail: string | null; since: number | null};
/** Every page that did not go out, or may not have, whatever the reason: one state, one clock and one count of tries for
 * mails and texts. All are read, due or not, so that what waits for one person goes out as one page. Those of another
 * sweep that is still sending are named too, so that this one does not send beside it. Mails come before texts. */
export async function waitingPages(db: D1Database, senders: Senders) {
  return (await db.prepare(`SELECT id,alert,member,status,attempts AS tries,next_attempt AS next,created_at AS made,detail,${textedSince} AS since FROM oc_page_deliveries d
    WHERE status IN ('retry','sending') AND alert IS NOT NULL AND ${sendable} ORDER BY id GLOB 'sms:*',next_attempt,created_at,id`).bind(patterns(senders)).all<Row>()).results;
}

/** Pages of running escalations that ended without being sent in the last minutes, by mail or text, where nobody else in the step can have
 * been told. A page that waits to be tried again, whatever its channel, may still tell somebody. */
export async function untoldPages(db: D1Database, at: number) {
  return (await db.prepare(`SELECT d.alert,substr(d.id,instr(d.id,':')+1) AS record FROM oc_page_deliveries d
    WHERE d.status IN ('failed','skipped') AND d.next_attempt>=? AND EXISTS(SELECT 1 FROM oc_on_call_due q WHERE q.alert=d.alert)
    AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries WHERE alert=d.alert AND step=d.step
      AND (status IN ('sending','sent','retry') OR ${unknownOutcome} OR detail IN (SELECT value FROM json_each(?))))`)
    .bind(at - 600_000, JSON.stringify(told)).all<{alert: string; record: string}>()).results;
}

/** Ends waiting pages. Final only if nothing was written since this sweep read the workspace; otherwise the next one decides. */
const end = (db: D1Database, ids: string[], detail: string, state: State, at: number) => db.prepare(`UPDATE oc_page_deliveries
  SET status=CASE WHEN attempts=0 THEN 'skipped' ELSE 'failed' END,
    detail=CASE WHEN attempts=0 THEN ?1 ELSE coalesce(detail || '. ','') || ?1 END,updated_at=?2
  WHERE id IN (SELECT value FROM json_each(?3)) AND status='retry' AND next_attempt<=?4 AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?5)`)
  .bind(detail, Date.now(), JSON.stringify(ids), at, state.revision).run();

type Send = Attempt['send'];
/** Each channel writes a waiting page again as it writes a new one: the reason there is none, or how to send it. */
async function writers(db: D1Database, env: Bindings, {mail, relay}: Senders, state: State, at: number) {
  const emails = mail && await emailComposer(db, env, mail, state, at), texts = relay && await textComposer(db, env, state, at);
  return async (channel: PageChannel, claim: Claim, made: number): Promise<{refusal: string | null; write: () => Promise<Send>}> => {
    if (channel === 'sms') {
      const {refusal, message} = texts!(claim.page);
      return {refusal, write: async () => () => sendClaimedTextPage(db, env, relay!, {...claim, message})};
    }
    const {refusal, messages} = await emails!(claim.page, made, claim.attempt);
    return {refusal, write: async () => {
      const written = await messages();
      return tell => sendClaimedEmailPage(db, env, mail!, {...claim, ...written}, tell);
    }};
  };
}

/** A text costs money and wakes people, and the relay cannot tell a copy from a new one. One that may have arrived is
 * sent again only while no other message about its alert is known to have reached the same person. */
const reachedAnyway = async (db: D1Database, {id, alert, member, detail}: Row) => channelOf(id) === 'sms' && isUnknown(detail)
  && !!await db.prepare("SELECT 1 FROM oc_page_deliveries WHERE alert=? AND member=? AND (status='sent' OR detail IN (SELECT value FROM json_each(?))) LIMIT 1")
    .bind(alert, member, JSON.stringify(told)).first();

/** Waiting pages as attempts of this sweep. */
export async function resumePages(db: D1Database, env: Bindings, senders: Senders, state: State, rows: Row[], at: number): Promise<Attempt[]> {
  if (!rows.length) return [];
  const compose = await writers(db, env, senders, state, at), alerts = new Map(state.alerts.map(alert => [alert.id, alert]));
  const gone: string[] = [];
  const attempts = rows.flatMap((row): Attempt[] => {
    const {id, status, tries, next, made} = row, channel = channelOf(id);
    const alert = alerts.get(row.alert), run = alert?.onCall, record = run?.records.find(record => channel + ':' + record.id === id);
    if (!alert || !run || !record) {
      if (status === 'retry' && next <= at) gone.push(id);
      return [];
    }
    const page = {alert, run, record}, claim = {id, page, attempt: tries + 1, waiting: true};
    return [{id, page, waiting: {next, tries, busy: status === 'sending', gentle: channel === 'sms' && (!tries || isUnknown(row.detail)) && firstHourOver(row.since, next)}, send: async (tell): Promise<Outcome> => {
      // A hold ends the wait: its own end pages again when nobody has answered by then.
      const quiet = liveQuiet(state, alert, at), {refusal, write} = await compose(channel, claim, tries ? made : at);
      const ended = quiet?.mode === 'hold' ? `Stopped before sending: pages held until ${quiet.until}`
        : refusal ?? (made <= at - owedFor ? 'Stopped before sending: nobody answered for a day'
        : await reachedAnyway(db, row) ? 'Not sent again: another message about this alert reached the same person' : null);
      if (!ended) {
        const guard = eligibility(env, channel, claim), now = Date.now();
        const statement = db.prepare(`UPDATE oc_page_deliveries AS d SET status='sending',attempts=?,reserved_hour=NULL,next_attempt=?,updated_at=?
          WHERE id=? AND status='retry' AND attempts=? AND next_attempt<=? AND ? AND EXISTS (${guard.sql})`)
          .bind(claim.attempt, at, now, id, tries, at, Number(inWindow(claim, now)), ...guard.values);
        const send = await write();
        if ((await statement.run()).meta.changes === 1) return send(tell);
      }
      return {came: (await end(db, [id], ended ?? noLonger, state, at)).meta.changes === 1 ? 'stopped' : 'busy'};
    }}];
  });
  if (gone.length) await end(db, gone, noLonger, state, at);
  return attempts;
}

const split = (attempts: Attempt[]) => [attempts.filter(row => !row.waiting), attempts.filter(row => row.waiting)].map(rows => JSON.stringify(rows.map(row => row.id)));

/** One page of a person and their outage did not go out. The others wait on its clock. None of these was handed over now. */
export async function holdPages(env: Bindings, attempts: Attempt[], until: number) {
  if (!attempts.length) return;
  const [fresh, waiting] = split(attempts);
  await pageStarts(env.DB).settlement().prepare(`UPDATE oc_page_deliveries SET next_attempt=?1,updated_at=?2,
      status=CASE WHEN status='sending' AND revoked=1 THEN 'skipped' ELSE 'retry' END,
      detail=CASE WHEN status='sending' THEN 'Waits with another page for the same person, which has not gone out yet' ELSE detail END,
      attempts=CASE WHEN status='sending' THEN 0 ELSE attempts END
    WHERE status='sending' AND id IN (SELECT value FROM json_each(?3)) OR status='retry' AND next_attempt<?1 AND id IN (SELECT value FROM json_each(?4))`)
    .bind(until, Date.now(), fresh, waiting).run();
}

/** Ends pages that waited, or were claimed in this sweep, because another message told the person. */
export async function skipPages(db: D1Database, attempts: Attempt[], detail: string) {
  if (!attempts.length) return;
  const [fresh, waiting] = split(attempts);
  await db.prepare(`UPDATE oc_page_deliveries SET attempts=CASE WHEN status='sending' THEN 0 ELSE attempts END,status='skipped',detail=?,updated_at=?
    WHERE status='sending' AND id IN (SELECT value FROM json_each(?)) OR status='retry' AND id IN (SELECT value FROM json_each(?))`)
    .bind(detail, Date.now(), fresh, waiting).run();
}

export async function closeInterruptedPages(db: D1Database, senders: Senders, at: number) {
  const interrupted = `d.status='sending' AND d.updated_at<? AND ${sendable}`, values = [at - 300_000, patterns(senders)];
  // Avoid writing an audit transaction when no interrupted attempt exists.
  if (!await db.prepare(`SELECT 1 FROM oc_page_deliveries d WHERE ${interrupted} LIMIT 1`).bind(...values).first()) return;
  // A page takes its place in the hourly budget just before it is handed over. Without one it was never sent, and the try
  // does not count. With one, whether the message left is unknown. Either way it is owed again unless its alert was
  // answered. A notice to the owner belongs to no alert and is not owed.
  await db.prepare(`UPDATE oc_page_deliveries AS d SET status=CASE WHEN revoked=1 OR alert IS NULL THEN 'failed' ELSE 'retry' END,next_attempt=?,updated_at=?,
    attempts=CASE WHEN reserved_hour IS NULL THEN attempts-1 ELSE attempts END,
    detail=CASE WHEN reserved_hour IS NULL AND attempts=1 THEN 'Interrupted before it was sent' WHEN id GLOB 'sms:*' THEN ? ELSE ? END
    WHERE ${interrupted}`).bind(at, at, unknown.sms, unknown.email, ...values).run();
}
