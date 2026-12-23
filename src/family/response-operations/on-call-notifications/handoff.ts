import type {Bindings} from '../../../auth.server';
import {pageStarts} from '../../../paging/page-starts';
import {budgetRefusal, hour, releaseUnused, reservePage, type PageChannel} from './budget';
import {authorityEnded, pageAuthority} from '../../../manual-pages/page-authority';
import {eligible, inWindow, type Claim} from './eligibility';

type Refusal = {status: 'skipped' | 'failed'; detail: string};

/** Local time a page may spend waiting for its channel turn and its own checks.
 * It is separate from the provider's window, which starts only at invocation. */
export const localWait = 30_000;

/** The mail adapter can defer fetch or finish locally. Take one turn at
 * actual transport entry and relinquish it before awaiting any response.
 * `providerWindow` bounds the provider request from invocation, never the queue. */
export async function handoff<T>(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim,
  recipient: () => Promise<boolean>, send: (transport: typeof fetch) => Promise<T>,
  providerWindow?: number): Promise<{result: T} | Refusal> {
  const owner = pageStarts(env.DB);
  const current = async () => await eligible(db, env, channel, claim) && await recipient();
  const stopped: Refusal = {status: channel === 'email' ? 'skipped' : 'failed',
    detail: 'Stopped before sending: alert, escalation, recipient or rule no longer eligible'};
  const waited: Refusal = {status: 'failed', detail: 'Stopped before sending: local checks did not finish in time'};
  let active = true, invoked = false, entered = false, expired = false;
  // An agent's page says when its authority, not the alert, is what ended.
  const authority = pageAuthority(claim.page.alert);
  const ended = async (): Promise<Refusal> => authority && !await db.prepare('SELECT 1 WHERE ' + authority.sql).bind(...authority.values).first()
    ? {...stopped, detail: authorityEnded} : stopped;
  let refusal: Refusal = {status: 'failed', detail: 'Stopped before sending: transport unavailable'};
  let opening: Promise<{response: Promise<Response>} | null> | undefined;
  const transport: typeof fetch = async (input, init) => {
    if (!active || opening) throw Error('Page request closed');
    const ready = () => active && !expired && !init?.signal?.aborted && inWindow(claim, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>(resolve => {timer = setTimeout(() => {expired = true; resolve();}, localWait);});
    opening = owner.turn(channel, async () => {
      entered = true;
      let attempted = false;
      try {
        if (!ready() || !await current()) {refusal = await ended(); return null;}
        while (ready()) {
          const bucket = hour(Date.now());
          attempted = true;
          if (!await reservePage(db, env, channel, claim, bucket)) {
            refusal = await current() ? {status: 'skipped', detail: budgetRefusal(channel)} : await ended();
            return null;
          }
          const sameHour = () => ready() && hour(Date.now()) === bucket;
          const started = await owner.invoke(current, sameHour, () => {
            invoked = true;
            clearTimeout(timer);
            const window = providerWindow === undefined ? undefined : AbortSignal.timeout(providerWindow);
            const signal = window && init?.signal ? AbortSignal.any([init.signal, window]) : window ?? init?.signal;
            return fetch(input, {...init, signal});
          });
          if (started) return started;
          if (sameHour()) break;
        }
        refusal = await ended();
        return null;
      } finally {
        if (attempted && !invoked) await releaseUnused(owner.settlement(), channel, claim);
      }
    });
    opening.catch(() => {});
    try {
      // A turn that has not opened by the limit is abandoned here; once it opens it
      // sees the expiry and returns. An open turn is awaited so its release completes.
      const started = await Promise.race([opening, late.then(() => entered ? opening : null)]);
      if (!started) throw Error('Page request stopped');
      return started.response;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const result = await send(transport);
    return invoked ? {result} : expired ? waited : refusal;
  } catch {
    return invoked ? {status: 'failed', detail: channel === 'email' ? 'Mail provider outcome unknown' : 'Text relay outcome unknown'}
      : expired ? waited : refusal;
  } finally {
    active = false;
    // The sender may time out first. A preflight failure must not strand siblings.
    if (entered) await opening?.catch(() => {console.warn('Page start or reservation failed');});
  }
}
