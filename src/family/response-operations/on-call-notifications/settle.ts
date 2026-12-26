import type {Bindings} from '../../../auth.server';
import {pageStarts} from '../../../paging/page-starts';
import {budgetRefusal, type PageChannel} from './budget';
import {eligible, type Claim} from './eligibility';
import type {Refusal} from './handoff';

/** What came of one try. `silent`: the page may not have left and waits until the time given. `refused`: the mail service
 * or the text relay answered, and will not take it. `stopped`: it ended here first. `busy`: another sweep has it.
 * `others`: how long the person's other pages wait for this one, when that is shorter. */
export type Outcome = {came: 'sent' | 'refused' | 'stopped' | 'busy'} | {came: 'silent'; until: number; others?: number};

const soon = 20_000, hour = 3_600_000;
/** After an hour of texts whose answers were lost, a copy goes out every half hour. Ahead of it, because sweeps do not start on the exact second. */
const gentle = 30 * 60_000 - 40_000;
/** When the person of page `d` got the first text about its alert. A new alert, a new person and an escalation that starts again begin anew. */
export const textedSince = `(SELECT min(p.created_at) FROM oc_page_deliveries p WHERE p.id GLOB 'sms:*' AND p.alert=d.alert AND p.member=d.member
  AND p.created_at>=(SELECT unixepoch(json_extract(a.data,'$.onCall.startedAt'))*1000 FROM oc_alerts a WHERE a.id=d.alert))`;
/** Whether a text that is due then belongs to the slower pace. */
export const firstHourOver = (since: number | null, at: number) => since !== null && at >= since + hour;
const write = (env: Bindings, {id, attempt}: Claim, change: string, ...values: (string | number | null)[]) => pageStarts(env.DB).settlement()
  .prepare(`UPDATE oc_page_deliveries SET ${change},updated_at=? WHERE id=? AND status='sending' AND attempts=?`).bind(...values, Date.now(), id, attempt).run();

/** The end of a page. The time of the sweep stays in next_attempt: it says when this page told somebody. */
export const settle = (env: Bindings, claim: Claim, status: 'sent' | 'failed' | 'skipped', detail: string | null, {ref, lastFour}: {ref?: string | null; lastFour?: string} = {}) =>
  write(env, claim, 'status=?,provider_ref=?,to_hint=?,detail=?', status, ref ?? null, lastFour ?? null, detail);

/** Tried again at the time a service gave, or the next minute after an error answer. Without any answer the message may
 * have left, so the waits grow to five minutes: a second copy is a smaller harm than nobody hearing, but not one every minute.
 * A text wakes people and costs money, so after its first hour they grow to thirty. */
export async function tryAgain(env: Bindings, claim: Claim, detail: string, {answered, at}: {answered: boolean; at?: number}): Promise<Outcome> {
  const now = Date.now();
  let until = at ?? now + (answered ? soon : [soon, 80_000][claim.attempt - 1] ?? 260_000);
  // An alert that is still in its own first hour keeps the pace of that hour.
  const others = until;
  if (!answered && claim.id.startsWith('sms:')
    && firstHourOver(await env.DB.prepare(`SELECT ${textedSince} AS since FROM oc_page_deliveries d WHERE d.id=?`).bind(claim.id).first<number>('since'), until)) until = now + gentle;
  await write(env, claim, "status=CASE WHEN revoked=1 THEN 'failed' ELSE 'retry' END,detail=?,next_attempt=?", detail, until);
  return {came: 'silent', until, others};
}

/** Nothing was handed over, so asking again cannot send this page twice, and the try does not count.
 * An acknowledgment meanwhile has marked the row revoked: it is not owed. */
export async function notHanded(env: Bindings, claim: Claim, detail: string): Promise<Outcome> {
  const until = Date.now() + soon;
  await write(env, claim, `status=CASE WHEN revoked=0 THEN 'retry' WHEN attempts=1 THEN 'skipped' ELSE 'failed' END,
    attempts=attempts-1,detail=CASE WHEN attempts=1 THEN ? ELSE detail END,next_attempt=?`, detail, until);
  return {came: 'silent', until};
}

// A claim counts provisionally while sending. If the alert stopped during a retry, keep the
// previous provider outcome (possibly unknown), just as revocation between sweeps does.
export const stopBeforeHandoff = (env: Bindings, claim: Claim, {status, detail}: Refusal) =>
  write(env, claim, `attempts=attempts-1,
    status=CASE WHEN revoked=1 AND attempts>1 THEN 'failed' ELSE ? END,
    detail=CASE WHEN revoked=1 AND attempts>1 THEN coalesce(detail || '. ','') ELSE '' END || ?`, status, detail);

/** A page that was stopped before it was handed over. One that only ran out of local time, or of the messages this hour
 * allows, is still owed and goes out later. Any other stop is final. */
export async function notStarted(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim, {status, detail}: Refusal, recipient: () => Promise<boolean>): Promise<Outcome> {
  if (detail === budgetRefusal(channel)) return notHanded(env, claim, detail);
  if (await eligible(db, env, channel, {...claim, waiting: true}) && await recipient())
    return notHanded(env, claim, `Oncall could not start this ${channel === 'sms' ? 'text' : 'mail'} in time. Tried again while this alert waits for someone`);
  await stopBeforeHandoff(env, claim, {status, detail});
  return {came: 'stopped'};
}
