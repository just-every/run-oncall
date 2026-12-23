import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {pageStarts} from '../../../paging/page-starts';
import {relayText, relayWindow, type TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import {hour, pageBudgets} from './budget';
import {activeOwner} from './eligibility';
import {pageLink} from './email';

const minute = 60_000;
// Pages that mail has not taken: held for more than one sweep, or refused just now while nobody has answered.
const unsent = `SELECT d.alert,d.created_at AS at FROM oc_page_deliveries d WHERE d.id GLOB 'email:*' AND d.revoked=0 AND (
    d.status='retry' AND d.attempts=0 AND d.created_at<=?
    OR d.status='failed' AND d.detail IN ('Mail provider could not accept this page','Mail provider outcome unknown') AND d.updated_at>=?
      AND EXISTS(SELECT 1 FROM oc_alerts a WHERE a.id=d.alert AND json_extract(a.data,'$.onCall.state')='running'))
  ORDER BY d.created_at,d.rowid`;
const allowed = `EXISTS(${activeOwner}) AND NOT EXISTS(SELECT 1 FROM bs_settings WHERE singleton=1 AND stopped=1)`;

/** Texts the installation owner that mail is not working, once for each time it stops and at most once an hour.
 * The text relay knows the owner's confirmed mobile. Nobody else can be told this way. */
export async function tellOwnerMailIsSilent(db: D1Database, env: Bindings, relay: TextRelay, state: State, at: number) {
  const since = [at - minute, at] as const;
  const pages = (await db.prepare(unsent).bind(...since).all<{alert: string; at: number}>()).results;
  const alert = state.alerts.find(alert => alert.id === pages[0]?.alert);
  if (!alert?.onCall) return;
  const owner = ownerAddress(env) ?? '', id = 'sms:mail-silent:' + at;
  // A text the relay refused is tried again after ten minutes. The row has no alert, so it is never taken for a page.
  const claimed = await db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries(id,status,attempts,next_attempt,created_at,updated_at)
    SELECT ?,'sending',1,?,?,? WHERE ${allowed} AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries n WHERE n.id GLOB 'sms:mail-silent:*'
      AND (n.created_at>? OR n.created_at>=? AND (n.status='sent' OR n.detail='Text relay outcome unknown')))`)
    .bind(id, at, at, at, owner, at - 10 * minute, Math.min(pages[0].at, at - 60 * minute)).run();
  if (!claimed.meta.changes) return;
  const title = (state.events.find(event => event.id === alert.events[0])?.title ?? 'Alert').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80);
  const text = `Mail is not working: ${pages.length === 1 ? '1 page was' : pages.length + ' pages were'} not sent. First: ${title}\n${new URL(pageLink(alert, alert.onCall).path, env.AUTH_ORIGIN).href}`;
  const bucket = hour(at), starts = pageStarts(env.DB);
  const reserved = await db.prepare(`UPDATE oc_page_deliveries SET reserved_hour=? WHERE id=? AND status='sending'
    AND NOT EXISTS(SELECT 1 FROM oc_page_budget WHERE channel='sms' AND hour=? AND used>=?)`).bind(bucket, id, bucket, pageBudgets.sms).run();
  // An answer, a Stop or a removed owner that is saved before the request starts keeps the text from going out.
  const eligible = async () => !!await db.prepare(`SELECT 1 WHERE ${allowed} AND EXISTS(${unsent})
    AND EXISTS(SELECT 1 FROM oc_page_deliveries WHERE id=? AND status='sending' AND revoked=0)`).bind(owner, ...since, id).first();
  let started = false;
  const result = reserved.meta.changes ? await relayText(relay, text, 2, async (input, init) => {
    const request = await starts.invoke(eligible, () => true, () => {
      started = true;
      return fetch(input, {...init, signal: AbortSignal.timeout(relayWindow)});
    });
    if (!request) throw Error('No page waits any more');
    return request.response;
  }) : null;
  // A text that never left gives its place in the hourly budget back.
  await starts.settlement().prepare(`UPDATE oc_page_deliveries SET status=?,detail=?,to_hint=?,provider_ref=?,updated_at=?,
    reserved_hour=CASE WHEN ? THEN reserved_hour END WHERE id=? AND status='sending'`)
    .bind(started ? result!.status : 'skipped', started ? result!.detail : 'Owner not told: no page waits any more, or the text budget is spent',
      result?.lastFour ?? null, result?.ref ?? null, Date.now(), Number(started), id).run();
}
