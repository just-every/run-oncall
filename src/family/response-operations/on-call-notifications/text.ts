import {pageStarts} from '../../../paging/page-starts';
import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {relayText, relayWindow, type TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import type {DuePage} from './model';
import {activeOwner, eligibility, inWindow, type Claim} from './eligibility';
import {handoff} from './handoff';
import {pageLink} from './email';
import {choose, sentFor, togetherDetail} from './together';
import {outageOf, outages, stillDown, type Outage} from '../../../orchestration/outage';

type TextAttempt = Claim & {statement: D1PreparedStatement; message: string | null};
const textId = (page: DuePage) => 'sms:' + page.record.id;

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

export async function claimTextPages(db: D1Database, env: Bindings, state: State, due: DuePage[], token: string, at: number): Promise<TextAttempt[]> {
  if (!due.length) return [];
  const owner = await db.prepare(activeOwner).bind(ownerAddress(env) ?? '').first<string>('member_id'), together = outages(state);
  return due.map(page => {
    const {alert, run, record} = page, id = textId(page);
    // The local SMS contact selects a channel only. A number saved here has no relay authority.
    const isOwner = owner !== null && record.member === owner;
    const message = isOwner ? pageMessage(env, state, page, outageOf(together, alert), at) : null;
    const refusal = message ? null : isOwner ? 'Alert link does not fit in a text page' : 'Text paging is for the installation owner';
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {page, id, statement, attempt: 1, message};
  });
}

export async function sendClaimedTextPage(db: D1Database, env: Bindings, relay: TextRelay, claim: TextAttempt) {
  if (!claim.message) return;
  const outcome = await handoff(db, env, 'sms', claim, async () => true,
    transport => relayText(relay, claim.message!, claim.attempt, transport), relayWindow);
  db = pageStarts(env.DB).settlement();
  const result = 'result' in outcome ? outcome.result : outcome;
  const now = Date.now();
  if (result.status === 'retry' && result.retryAt !== undefined) {
    const retry = {...claim, attempt: 2 as const}, guard = eligibility(env, 'sms', retry);
    const at = result.retryAt;
    // A late 429 cannot arm a retry after a winning stop. If it wins first,
    // the stop transaction itself cancels the retry.
    const schedule = db.prepare(`UPDATE oc_page_deliveries AS d SET status='retry',detail=?,next_attempt=?,updated_at=?
      WHERE id=? AND status='sending' AND attempts=1 AND ? AND EXISTS (${guard.sql})`)
      .bind(result.detail, at, now, claim.id, Number(inWindow(retry, Math.max(at, now))), ...guard.values);
    const end = db.prepare(`UPDATE oc_page_deliveries SET status='failed',detail=?,next_attempt=?,updated_at=?
      WHERE id=? AND status='sending' AND attempts=1`)
      .bind(result.detail + '. No retry within the current escalation step', at, now, claim.id);
    await db.batch([schedule, end]);
    return;
  }
  await db.prepare(`UPDATE oc_page_deliveries SET status=?,to_hint=?,provider_ref=?,detail=?,next_attempt=?,updated_at=?
    WHERE id=? AND status='sending' AND attempts=?`)
    .bind(result.status, 'lastFour' in result ? result.lastFour ?? null : null, 'ref' in result ? result.ref ?? null : null,
      result.detail, now, now, claim.id, claim.attempt).run();
}

export async function dueTextRetries(db: D1Database, at: number) {
  return (await db.prepare(`SELECT id,alert FROM oc_page_deliveries WHERE id GLOB 'sms:*' AND status='retry'
    AND attempts=1 AND next_attempt<=? ORDER BY next_attempt,id LIMIT 50`).bind(at).all<{id: string; alert: string}>()).results;
}

export async function retryTextPages(db: D1Database, env: Bindings, relay: TextRelay | null, state: State,
  pending: Awaited<ReturnType<typeof dueTextRetries>>, at: number, isolated: (work: () => Promise<void>) => Promise<void>) {
  const together = pending.length ? outages(state) : [];
  for (const {id, alert: alertId} of pending) await isolated(async () => {
    const alert = state.alerts.find(alert => alert.id === alertId), run = alert?.onCall;
    const record = run?.records.find(record => 'sms:' + record.id === id);
    const page = alert && run && record ? {alert, run, record} : null;
    const outage = page ? outageOf(together, page.alert) : undefined;
    const message = relay && page ? pageMessage(env, state, page, outage, at) : null;
    if (!relay || !page || !message) {
      await db.prepare("UPDATE oc_page_deliveries SET status='failed',detail=?,updated_at=? WHERE id=? AND status='retry' AND attempts=1")
        .bind('Stopped before retry: rule or relay no longer available', at, id).run();
      return;
    }
    if (outage && choose(outage, page, await sentFor(db, outage), at).send === 'nothing') {
      await db.prepare("UPDATE oc_page_deliveries SET status='skipped',detail=?,updated_at=? WHERE id=? AND status='retry' AND attempts=1").bind(togetherDetail, at, id).run();
      return;
    }
    const retry = {id, page, attempt: 2 as const}, guard = eligibility(env, 'sms', retry);
    const now = Date.now();
    const statement = db.prepare(`UPDATE oc_page_deliveries AS d SET status='sending',attempts=2,reserved_hour=NULL,updated_at=?
      WHERE id=? AND status='retry' AND attempts=1 AND next_attempt<=? AND ? AND EXISTS (${guard.sql})`)
      .bind(now, id, now, Number(inWindow(retry, now)), ...guard.values);
    const cancel = db.prepare(`UPDATE oc_page_deliveries SET status='failed',detail=coalesce(detail || '. ','') ||
      'Stopped before retry: alert answered, escalation advanced or recipient changed',updated_at=?
      WHERE id=? AND status='retry' AND attempts=1 AND next_attempt<=?`).bind(now, id, now);
    const [claimed] = await db.batch([statement, cancel]);
    if (claimed.meta.changes === 1) await sendClaimedTextPage(db, env, relay, {...retry, statement, message});
  });
}

export async function closeInterruptedTextPages(db: D1Database, at: number) {
  const interrupted = "id GLOB 'sms:*' AND status='sending' AND updated_at<?";
  if (!await db.prepare(`SELECT 1 FROM oc_page_deliveries WHERE ${interrupted} LIMIT 1`).bind(at - 300_000).first()) return;
  await db.prepare(`UPDATE oc_page_deliveries SET status='failed',detail='Text relay outcome unknown',updated_at=? WHERE ${interrupted}`)
    .bind(at, at - 300_000).run();
}
