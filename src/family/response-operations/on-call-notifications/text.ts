import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {relayText, relayWindow, type TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import type {DuePage} from './model';
import {activeOwner, type Claim} from './eligibility';
import {handoff} from './handoff';
import {isUnknown} from '../../../paging/deliveries';
import {pageLink} from './email';
import {notStarted, settle, tryAgain, type Outcome} from './settle';
import {outageOf, outages, stillDown, type Outage} from '../../../orchestration/outage';

export type TextAttempt = Claim & {message: string | null};

const clean = (value: string) => value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
const fit = (value: string, max: number) => value.length <= max ? value : value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';

/** Names everything that is down. Long titles are shortened before any is left to the count at the end. */
function names(titles: string[], budget: number) {
  const start = `${titles.length} down: `, shortest = 16;
  for (let shown = titles.length; ; shown--) {
    const end = shown < titles.length ? `, +${titles.length - shown} more` : '', room = budget - start.length - end.length - 2 * (shown - 1);
    const row = titles.slice(0, shown);
    let longest = Math.max(...row.map(title => title.length));
    while (longest > shortest && row.reduce((sum, title) => sum + Math.min(title.length, longest), 0) > room) longest--;
    if (row.reduce((sum, title) => sum + Math.min(title.length, longest), 0) <= room) return start + row.map(title => fit(title, longest)).join(', ') + end;
    if (shown === 1) return fit(titles[0], budget);
  }
}

function pageMessage(env: Bindings, state: State, {alert, run}: DuePage, outage: Outage | undefined, at: number) {
  const title = state.events.find(event => event.id === alert.events[0])?.title ?? 'Alert';
  const down = outage ? stillDown(outage, alert, at).map(down => clean(down.title) || 'Alert') : [];
  const service = state.services.find(service => service.id === run.policy.service)?.name ?? run.policy.service;
  const link = new URL(pageLink(alert, run).path, env.AUTH_ORIGIN).href;
  const tail = ` · ${run.urgency} urgency\n${link}`;
  const budget = 300 - tail.length - 3;
  if (budget < 2) return null;
  const serviceName = fit(clean(service) || 'Service', Math.min(70, Math.floor(budget / 2))), room = budget - serviceName.length;
  return `${down.length > 1 ? names(down, room) : fit(clean(title) || 'Alert', room)} · ${serviceName}${tail}`;
}

/** One page's text, or the reason there is none. */
export async function textComposer(db: D1Database, env: Bindings, state: State, at: number) {
  const owner = await db.prepare(activeOwner).bind(ownerAddress(env) ?? '').first<string>('member_id'), together = outages(state);
  return (page: DuePage) => {
    // The local SMS contact selects a channel only. A number saved here has no relay authority.
    const isOwner = owner !== null && page.record.member === owner;
    const message = isOwner ? pageMessage(env, state, page, outageOf(together, page.alert), at) : null;
    return {message, refusal: message ? null : isOwner ? 'Alert link does not fit in a text page' : 'Text paging is for the installation owner'};
  };
}

export async function claimTextPages(db: D1Database, env: Bindings, state: State, due: DuePage[], token: string, at: number): Promise<(TextAttempt & {statement: D1PreparedStatement})[]> {
  if (!due.length) return [];
  const compose = await textComposer(db, env, state, at);
  return due.map(page => {
    const {alert, run, record} = page, id = 'sms:' + record.id, {message, refusal} = compose(page);
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {page, id, statement, attempt: 1, message};
  });
}

export async function sendClaimedTextPage(db: D1Database, env: Bindings, relay: TextRelay, claim: TextAttempt): Promise<Outcome> {
  if (!claim.message) return {came: 'stopped'};
  const outcome = await handoff(db, env, 'sms', claim, async () => true, transport => relayText(relay, claim.message!, transport), relayWindow);
  if ('detail' in outcome) return isUnknown(outcome.detail) ? tryAgain(env, claim, outcome.detail, {answered: false}) : notStarted(db, env, 'sms', claim, outcome, async () => true);
  const {status, detail, at, ...taken} = outcome.result;
  if (status === 'later' || status === 'unknown') return tryAgain(env, claim, detail, {answered: status === 'later', at});
  await settle(env, claim, status === 'sent' ? 'sent' : 'failed', detail, taken);
  return {came: status};
}
