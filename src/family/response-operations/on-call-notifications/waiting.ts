import type {Bindings} from '../../../auth.server';
import {liveQuiet} from '../../../quiet/model';
import {unknownOutcome} from '../../../paging/deliveries';
import {pageStarts} from '../../../paging/page-starts';
import type {State} from '../domain';
import {eligibility, inWindow} from './eligibility';
import {emailComposer, notAllowed, refused, sendClaimedEmailPage, unknown, type Mail, type Outcome} from './email';
import {told} from './together';
import type {Attempt} from './dispatch';

/** A page nobody answered in a day is no longer news, and the longest a provider here remembers its delivery ID. */
const owedFor = 86_400_000;
const noLonger = 'Stopped before sending: alert, escalation, recipient or rule no longer eligible';

type Row = {id: string; alert: string; status: 'retry' | 'sending'; tries: number; next: number; made: number};
/** Every email page that did not go out, or may not have, whatever the reason: one state, one clock and one count of
 * tries. All are read, due or not, so that what waits for one person goes out as one page. Those of another sweep that
 * is still sending are named too, so that this one does not send beside it. */
export async function waitingEmailPages(db: D1Database) {
  return (await db.prepare(`SELECT id,alert,status,attempts AS tries,next_attempt AS next,created_at AS made FROM oc_page_deliveries
    WHERE id GLOB 'email:*' AND status IN ('retry','sending') ORDER BY next_attempt,created_at,id`).all<Row>()).results;
}

/** Pages of running escalations that the mail service refused in the last minutes, where nobody else in the step can have been told. */
export async function refusedEmailPages(db: D1Database, at: number) {
  return (await db.prepare(`SELECT d.alert,substr(d.id,7) AS record FROM oc_page_deliveries d
    WHERE d.id GLOB 'email:*' AND d.status IN ('failed','skipped') AND d.next_attempt>=? AND (d.detail GLOB ? OR d.detail=?)
    AND EXISTS(SELECT 1 FROM oc_on_call_due q WHERE q.alert=d.alert)
    AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries WHERE alert=d.alert AND step=d.step
      AND (status IN ('sending','sent','retry') OR ${unknownOutcome} OR detail IN (SELECT value FROM json_each(?))))`)
    .bind(at - 600_000, refused + '*', notAllowed, JSON.stringify(told)).all<{alert: string; record: string}>()).results;
}

/** Ends waiting pages. Final only if nothing was written since this sweep read the workspace; otherwise the next one decides. */
const end = (db: D1Database, ids: string[], detail: string, state: State, at: number) => db.prepare(`UPDATE oc_page_deliveries
  SET status=CASE WHEN attempts=0 THEN 'skipped' ELSE 'failed' END,
    detail=CASE WHEN attempts=0 THEN ?1 ELSE coalesce(detail || '. ','') || ?1 END,updated_at=?2
  WHERE id IN (SELECT value FROM json_each(?3)) AND status='retry' AND next_attempt<=?4 AND EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?5)`)
  .bind(detail, Date.now(), JSON.stringify(ids), at, state.revision).run();

/** Waiting pages as attempts of this sweep. */
export async function resumeEmailPages(db: D1Database, env: Bindings, mail: Mail, state: State, rows: Row[], at: number): Promise<Attempt[]> {
  if (!rows.length) return [];
  const compose = await emailComposer(db, env, mail, state, at), alerts = new Map(state.alerts.map(alert => [alert.id, alert]));
  const gone: string[] = [];
  const attempts = rows.flatMap(({id, alert: alertId, status, tries, next, made}): Attempt[] => {
    const alert = alerts.get(alertId), run = alert?.onCall, record = run?.records.find(record => 'email:' + record.id === id);
    if (!alert || !run || !record) {
      if (status === 'retry' && next <= at) gone.push(id);
      return [];
    }
    const page = {alert, run, record};
    return [{id, page, waiting: {next, tries, busy: status === 'sending'}, send: async (tell): Promise<Outcome> => {
      // A hold ends the wait: its own end pages again when nobody has answered by then.
      const quiet = liveQuiet(state, alert, at), {refusal, messages} = await compose(page, tries ? made : at, tries + 1);
      const ended = quiet?.mode === 'hold' ? `Stopped before sending: pages held until ${quiet.until}`
        : refusal ?? (made <= at - owedFor ? 'Stopped before sending: nobody answered for a day' : null);
      if (!ended) {
        const claim = {id, page, attempt: tries + 1, waiting: true}, guard = eligibility(env, 'email', claim), now = Date.now();
        const statement = db.prepare(`UPDATE oc_page_deliveries AS d SET status='sending',attempts=?,reserved_hour=NULL,next_attempt=?,updated_at=?
          WHERE id=? AND status='retry' AND attempts=? AND next_attempt<=? AND ? AND EXISTS (${guard.sql})`)
          .bind(claim.attempt, at, now, id, tries, at, Number(inWindow(claim, now)), ...guard.values);
        const mails = await messages();
        if ((await statement.run()).meta.changes === 1) return sendClaimedEmailPage(db, env, mail, {...claim, ...mails, statement}, tell);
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
      detail=CASE WHEN status='sending' THEN 'Waits with another page for the same person, which the mail service has not taken yet' ELSE detail END,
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

export async function closeInterruptedEmailPages(db: D1Database, at: number) {
  // Avoid writing an audit transaction when no interrupted attempt exists.
  if (!await db.prepare("SELECT 1 FROM oc_page_deliveries WHERE status='sending' AND id GLOB 'email:*' AND updated_at<? LIMIT 1").bind(at - 300_000).first()) return;
  // A page takes its place in the hourly budget just before it is handed over. Without one it was never sent, and the try
  // does not count. With one, whether the mail left is unknown. Either way it is owed again unless its alert was answered.
  await db.prepare(`UPDATE oc_page_deliveries SET status=CASE WHEN revoked=1 THEN 'failed' ELSE 'retry' END,next_attempt=?1,updated_at=?1,
    attempts=CASE WHEN reserved_hour IS NULL THEN attempts-1 ELSE attempts END,
    detail=CASE WHEN reserved_hour IS NULL AND attempts=1 THEN 'Interrupted before it was sent' ELSE ?2 END
    WHERE status='sending' AND id GLOB 'email:*' AND updated_at<?3`).bind(at, unknown, at - 300_000).run();
}
