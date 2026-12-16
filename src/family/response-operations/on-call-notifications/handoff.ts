import type {Bindings} from '../../../auth.server';
import {pageStarts} from '../../../paging/page-starts';
import {budgetRefusal, hour, releaseUnused, reservePage, type PageChannel} from './budget';
import {eligible, inWindow, type Claim} from './eligibility';

type Refusal = {status: 'skipped' | 'failed'; detail: string};

/** The mail adapter can defer fetch or finish locally. Take one turn at
 * actual transport entry and relinquish it before awaiting any response. */
export async function handoff<T>(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim,
  recipient: () => Promise<boolean>, send: (transport: typeof fetch) => Promise<T>): Promise<{result: T} | Refusal> {
  const owner = pageStarts(env.DB);
  const current = async () => await eligible(db, env, channel, claim) && await recipient();
  const stopped: Refusal = {status: channel === 'email' ? 'skipped' : 'failed',
    detail: 'Stopped before sending: alert, escalation, recipient or rule no longer eligible'};
  let active = true, invoked = false;
  let refusal: Refusal = {status: 'failed', detail: 'Stopped before sending: transport unavailable'};
  let opening: Promise<{response: Promise<Response>} | null> | undefined;
  const transport: typeof fetch = async (input, init) => {
    if (!active || opening) throw Error('Page request closed');
    const ready = () => active && !init?.signal?.aborted && inWindow(claim, Date.now());
    opening = owner.turn(channel, async () => {
      let attempted = false;
      try {
        if (!ready() || !await current()) {refusal = stopped; return null;}
        while (ready()) {
          const bucket = hour(Date.now());
          attempted = true;
          if (!await reservePage(db, env, channel, claim, bucket)) {
            refusal = await current() ? {status: 'skipped', detail: budgetRefusal(channel)} : stopped;
            return null;
          }
          const sameHour = () => ready() && hour(Date.now()) === bucket;
          const started = await owner.invoke(current, sameHour, () => {
            invoked = true;
            return fetch(input, init);
          });
          if (started) return started;
          if (sameHour()) break;
        }
        refusal = stopped;
        return null;
      } finally {
        if (attempted && !invoked) await releaseUnused(owner.settlement(), claim);
      }
    });
    const started = await opening;
    if (!started) throw Error('Page request stopped');
    return started.response;
  };
  try {
    const result = await send(transport);
    return invoked ? {result} : refusal;
  } catch {
    return invoked ? {status: 'failed', detail: channel === 'email' ? 'Mail provider outcome unknown' : 'Text relay outcome unknown'} : refusal;
  } finally {
    active = false;
    // The sender may time out first. A preflight failure must not strand siblings.
    await opening?.catch(() => {console.warn('Page start or reservation failed');});
  }
}
