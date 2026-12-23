import type {Bindings} from '../../../auth.server';
import {pageStarts} from '../../../paging/page-starts';
import {budgetRefusal, type PageChannel} from './budget';
import {eligible, type Claim} from './eligibility';
import type {Refusal} from './handoff';

/** What came of one try. `silent`: the page may not have left and waits until the time given. `refused`: the mail service
 * or the text relay answered, and will not take it. `stopped`: it ended here first. `busy`: another sweep has it. */
export type Outcome = {came: 'sent' | 'refused' | 'stopped' | 'busy'} | {came: 'silent'; until: number};

const soon = 20_000;
const write = (env: Bindings, {id, attempt}: Claim, change: string, ...values: (string | number | null)[]) => pageStarts(env.DB).settlement()
  .prepare(`UPDATE oc_page_deliveries SET ${change},updated_at=? WHERE id=? AND status='sending' AND attempts=?`).bind(...values, Date.now(), id, attempt).run();

/** The end of a page. The time of the sweep stays in next_attempt: it says when this page told somebody. */
export const settle = (env: Bindings, claim: Claim, status: 'sent' | 'failed' | 'skipped', detail: string | null, {ref, lastFour}: {ref?: string | null; lastFour?: string} = {}) =>
  write(env, claim, 'status=?,provider_ref=?,to_hint=?,detail=?', status, ref ?? null, lastFour ?? null, detail);

/** Tried again at the time a service gave, or the next minute after an error answer. Without any answer the message may
 * have left, so the waits grow to five minutes: a second copy is a smaller harm than nobody hearing, but not one every minute. */
export async function tryAgain(env: Bindings, claim: Claim, detail: string, {answered, at}: {answered: boolean; at?: number}): Promise<Outcome> {
  const until = at ?? Date.now() + (answered ? soon : [soon, 80_000][claim.attempt - 1] ?? 260_000);
  await write(env, claim, "status=CASE WHEN revoked=1 THEN 'failed' ELSE 'retry' END,detail=?,next_attempt=?", detail, until);
  return {came: 'silent', until};
}

/** Nothing was handed over, so asking again cannot send this page twice, and the try does not count.
 * An acknowledgment meanwhile has marked the row revoked: it is not owed. */
export async function notHanded(env: Bindings, claim: Claim, detail: string): Promise<Outcome> {
  const until = Date.now() + soon;
  await write(env, claim, `status=CASE WHEN revoked=0 THEN 'retry' WHEN attempts=1 THEN 'skipped' ELSE 'failed' END,
    attempts=attempts-1,detail=CASE WHEN attempts=1 THEN ? ELSE detail END,next_attempt=?`, detail, until);
  return {came: 'silent', until};
}

/** A page that was stopped before it was handed over. One that only ran out of local time, or of the messages this hour
 * allows, is still owed and goes out later. Any other stop is final. */
export async function notStarted(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim, {status, detail}: Refusal, recipient: () => Promise<boolean>): Promise<Outcome> {
  if (detail === budgetRefusal(channel)) return notHanded(env, claim, detail);
  if (await eligible(db, env, channel, {...claim, waiting: true}) && await recipient())
    return notHanded(env, claim, `Oncall could not start this ${channel === 'sms' ? 'text' : 'mail'} in time. Tried again while this alert waits for someone`);
  await settle(env, claim, status, detail);
  return {came: 'stopped'};
}
