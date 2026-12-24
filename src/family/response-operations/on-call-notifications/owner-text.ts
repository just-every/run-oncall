import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {pageStarts} from '../../../paging/page-starts';
import {lateAnswer, relayText, relayWindow, type TextRelay} from '../../../paging/text-relay';
import type {Alert, State} from '../domain';
import {hour, pageBudgets} from './budget';
import {activeOwner} from './eligibility';
import {pageLink} from './email';

export const minute = 60_000;
const allowed = `EXISTS(${activeOwner}) AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)`;
const reached = "(n.status='sent' OR n.detail='Text relay outcome unknown')";

export const alertTitle = (state: State, alert: Alert) =>
  (state.events.find(event => event.id === alert.events[0])?.title ?? 'Alert').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);

/** The notices of this kind the owner got, or may have got, since then. `at`: the sweep that wrote it. */
export const notices = async (db: D1Database, kind: string, since: number) =>
  (await db.prepare(`SELECT CAST(substr(n.id,?) AS INTEGER) AS at,n.created_at AS made,n.status FROM oc_page_deliveries n
    WHERE n.id GLOB ? AND n.created_at>=? AND ${reached} ORDER BY n.created_at`).bind(`sms:${kind}:`.length + 1, `sms:${kind}:*`, since).all<{at: number; made: number; status: string}>()).results;
/** When the owner last got a notice of this kind. */
export const lastNotice = (db: D1Database, kind: string) =>
  db.prepare(`SELECT max(created_at) AS at FROM oc_page_deliveries n WHERE n.id GLOB ? AND ${reached}`).bind(`sms:${kind}:*`).first<number>('at');

/** A notice to the installation owner: that something about paging does not work, never a page. `since`: no notice of this
 * kind has gone out from then on. `gap`: how long after any other of this kind. `still`: what has to hold when the request starts.
 * `newest`: when the last alert it is about came. A notice whose answer comes too late goes three times about the same alerts and then once an hour. */
type Notice = {kind: string; since: number; newest: number; gap?: number; alert: Alert; words: string; still: {sql: string; values: unknown[]}};
/** The text relay knows the owner's confirmed mobile. Nobody else can be told this way. False when no text was started. */
export async function textOwner(db: D1Database, env: Bindings, relay: TextRelay, at: number, {kind, since, newest, gap = 10 * minute, alert, words, still}: Notice): Promise<boolean> {
  const owner = ownerAddress(env) ?? '', id = `sms:${kind}:${at}`, made = Date.now();
  // A text the relay refused is tried again after ten minutes. The row has no alert, so it is never taken for a page.
  const claimed = await db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries(id,status,attempts,next_attempt,created_at,updated_at)
    SELECT ?,'sending',1,?,?,? WHERE ${allowed} AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries n WHERE n.id GLOB ?
      AND (n.created_at>? OR n.status<>'sent' AND n.created_at>? OR n.created_at>=? AND ${reached}))
      AND NOT (SELECT count(*)>=3 AND max(n.created_at)>? FROM oc_page_deliveries n WHERE n.id GLOB ? AND n.created_at>=? AND instr(n.detail,?)=1)`)
    .bind(id, at, made, made, owner, `sms:${kind}:*`, at - gap, at - 10 * minute, since, at - 60 * minute, `sms:${kind}:*`, newest, lateAnswer).run();
  if (!claimed.meta.changes) return false;
  const text = `${words}\n${new URL(pageLink(alert, alert.onCall!).path, env.AUTH_ORIGIN).href}`;
  const bucket = hour(at), starts = pageStarts(env.DB);
  const reserved = await db.prepare(`UPDATE oc_page_deliveries SET reserved_hour=? WHERE id=? AND status='sending'
    AND NOT EXISTS(SELECT 1 FROM oc_page_budget WHERE channel='sms' AND hour=? AND used>=?)`).bind(bucket, id, bucket, pageBudgets.sms).run();
  // An answer, a Stop or a removed owner that is saved before the request starts keeps the text from going out.
  const eligible = async () => !!await db.prepare(`SELECT 1 WHERE ${allowed} AND ${still.sql}
    AND EXISTS(SELECT 1 FROM oc_page_deliveries WHERE id=? AND status='sending' AND revoked=0)`).bind(owner, ...still.values, id).first();
  let started = false;
  const result = reserved.meta.changes ? await relayText(relay, text, async (input, init) => {
    const request = await starts.invoke(eligible, () => true, () => {
      started = true;
      return fetch(input, {...init, signal: AbortSignal.timeout(relayWindow)});
    });
    if (!request) throw Error('The notice no longer holds');
    return request.response;
  }) : null;
  // A text that never left gives its place in the hourly budget back.
  await starts.settlement().prepare(`UPDATE oc_page_deliveries SET status=?,detail=?,to_hint=?,provider_ref=?,updated_at=?,
    reserved_hour=CASE WHEN ? THEN reserved_hour END WHERE id=? AND status='sending'`)
    .bind(!started ? 'skipped' : result!.status === 'sent' ? 'sent' : 'failed', started ? result!.detail : 'Owner not told: the notice no longer holds, or the text budget is spent',
      result?.lastFour ?? null, result?.ref ?? null, Date.now(), Number(started), id).run();
  return started;
}
