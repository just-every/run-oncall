import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import {relayText, type TextRelay} from '../../../paging/text-relay';
import type {State} from '../domain';
import type {DuePage} from './model';
import {budgetRefusal, reservePage} from './budget';

type TextAttempt = {page: DuePage; id: string; statement: D1PreparedStatement; attempt: 1 | 2; message: string | null};
const textId = (page: DuePage) => 'sms:' + page.record.id;

function pageMessage(env: Bindings, state: State, {alert, run}: DuePage) {
  const title = state.events.find(event => event.id === alert.events[0])?.title ?? 'Alert';
  const service = state.services.find(service => service.id === run.policy.service)?.name ?? run.policy.service;
  const link = new URL('/alerts/' + encodeURIComponent(alert.id), env.AUTH_ORIGIN).href;
  const clean = (value: string) => value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  const tail = ` · ${run.urgency} urgency\n${link}`;
  const budget = 300 - tail.length - 3;
  if (budget < 2) return null;
  const fit = (value: string, max: number) => value.length <= max ? value : value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…';
  const serviceName = fit(clean(service) || 'Service', Math.min(70, Math.floor(budget / 2)));
  return `${fit(clean(title) || 'Alert', budget - serviceName.length)} · ${serviceName}${tail}`;
}

const activeOwner = `SELECT m.member_id FROM oa_operators o JOIN operator_members m ON m.operator_id=o.id
  JOIN oc_members w ON w.id=m.member_id WHERE o.email=? AND o.role='owner' AND o.status='active'
  AND json_extract(w.data,'$.active')=1 AND COALESCE(json_extract(w.data,'$.erased'),0)=0`;

export async function claimTextPages(db: D1Database, env: Bindings, state: State, due: DuePage[], token: string, at: number): Promise<TextAttempt[]> {
  if (!due.length) return [];
  const owner = await db.prepare(activeOwner).bind(ownerAddress(env) ?? '').first<string>('member_id');
  return due.map(page => {
    const {alert, run, record} = page, id = textId(page);
    // The local SMS contact selects a channel only. A number saved here has no relay authority.
    const isOwner = owner !== null && record.member === owner;
    const message = isOwner ? pageMessage(env, state, page) : null;
    const refusal = message ? null : isOwner ? 'Alert link does not fit in a text page' : 'Text paging is for the installation owner';
    const statement = db.prepare(`INSERT OR IGNORE INTO oc_page_deliveries
      (id,alert,step,schedule,member,status,attempts,next_attempt,detail,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`)
      .bind(id, alert.id, record.step, run.policy.scheduleId || null, record.member, message ? 'sending' : 'skipped',
        message ? 1 : 0, at, refusal, at, at, token);
    return {page, id, statement, attempt: 1, message};
  });
}

async function stillCurrent(db: D1Database, env: Bindings, {page, attempt}: TextAttempt) {
  const {alert, record} = page;
  return db.prepare(`SELECT 1 FROM oc_alerts a, json_each(a.data,'$.onCall.records') r
    WHERE a.id=? AND json_extract(r.value,'$.id')=? AND json_extract(r.value,'$.member') IN (${activeOwner})
    AND json_extract(a.data,'$.state')='active' AND json_extract(a.data,'$.onCall.state')<>'stopped'
    AND COALESCE(json_extract(a.data,'$.coordination.state'),'') NOT IN ('acknowledged','closed')
    AND (?=1 OR json_extract(a.data,'$.onCall.step')=?)
    AND NOT EXISTS(SELECT 1 FROM oc_incidents i, json_each(i.data,'$.alerts') linked
      WHERE linked.value=a.id AND json_extract(i.data,'$.state')<>'declared')`)
    .bind(alert.id, record.id, ownerAddress(env) ?? '', attempt, record.step).first();
}

export async function sendClaimedTextPage(db: D1Database, env: Bindings, relay: TextRelay, claim: TextAttempt) {
  if (!claim.message) return;
  const result: {status: string; detail: string; lastFour?: string; ref?: string; retryAt?: number} = !await stillCurrent(db, env, claim)
    ? {status: 'failed' as const, detail: 'Stopped before sending: alert answered, escalation advanced or recipient changed'}
    : !await reservePage(db, 'sms', Date.now()) ? {status: 'skipped' as const, detail: budgetRefusal('sms')}
    : await relayText(relay, claim.message, claim.attempt);
  const now = Date.now();
  await db.prepare(`UPDATE oc_page_deliveries SET status=?,to_hint=?,provider_ref=?,detail=?,next_attempt=?,updated_at=?
    WHERE id=? AND status='sending'`)
    .bind(result.status, result.lastFour ?? null, result.ref ?? null, result.detail, result.retryAt ?? now, now, claim.id).run();
}

export async function dueTextRetries(db: D1Database, at: number) {
  return (await db.prepare(`SELECT id,alert FROM oc_page_deliveries WHERE id GLOB 'sms:*' AND status='retry'
    AND attempts=1 AND next_attempt<=? ORDER BY next_attempt,id LIMIT 50`).bind(at).all<{id: string; alert: string}>()).results;
}

export async function retryTextPages(db: D1Database, env: Bindings, relay: TextRelay | null, state: State, pending: Awaited<ReturnType<typeof dueTextRetries>>, at: number) {
  for (const {id, alert: alertId} of pending) {
    const alert = state.alerts.find(alert => alert.id === alertId), run = alert?.onCall;
    const record = run?.records.find(record => 'sms:' + record.id === id);
    const page = alert && run && record ? {alert, run, record} : null;
    const message = relay && page ? pageMessage(env, state, page) : null;
    if (!relay || !page || !message) {
      await db.prepare("UPDATE oc_page_deliveries SET status='failed',detail=?,updated_at=? WHERE id=? AND status='retry'")
        .bind('Stopped before retry: rule or relay no longer available', at, id).run();
      continue;
    }
    const statement = db.prepare(`UPDATE oc_page_deliveries SET status='sending',attempts=2,updated_at=?
      WHERE id=? AND status='retry' AND attempts=1 AND next_attempt<=?`).bind(at, id, at);
    const claim: TextAttempt = {page, id, statement, attempt: 2, message};
    if (!await stillCurrent(db, env, claim)) {
      await db.prepare("UPDATE oc_page_deliveries SET status='failed',detail=?,updated_at=? WHERE id=? AND status='retry'")
        .bind('Stopped before retry: alert answered, escalation advanced or recipient changed', at, id).run();
      continue;
    }
    if ((await statement.run()).meta.changes === 1) await sendClaimedTextPage(db, env, relay, claim);
  }
}

export async function closeInterruptedTextPages(db: D1Database, at: number) {
  const interrupted = "id GLOB 'sms:*' AND status='sending' AND updated_at<?";
  if (!await db.prepare(`SELECT 1 FROM oc_page_deliveries WHERE ${interrupted} LIMIT 1`).bind(at - 300_000).first()) return;
  await db.prepare(`UPDATE oc_page_deliveries SET status='failed',detail='Text relay outcome unknown',updated_at=? WHERE ${interrupted}`)
    .bind(at, at - 300_000).run();
}
