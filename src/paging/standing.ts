import type {Bindings} from '../auth.server';
import type {Alert, Entry, State} from '../family/response-operations/domain';
import {servicePolicy, type EscalationPolicy} from '../family/response-operations/escalation';
import {alertAnswers} from '../family/response-operations/on-call-notifications/answer';
import {unmatchedRotaPrimary, type OnCallRun} from '../family/response-operations/on-call-notifications/model';
import {reach, type Reach} from '../family/response-operations/on-call-notifications/reach';
import {coverage, type Schedule} from '../family/response-operations/schedules';
import {alertAcknowledger} from '../reviews/acknowledger';
import {directPolicies} from '../schedule-coordination/direct';
import type {PagingStanding} from './words';

type Escalation = {people: (string | null)[]; same: (policy: OnCallRun['policy']) => boolean};

/** Whom an unanswered new alert on this service goes to now, and which earlier runs took the same way. */
function escalation(state: State, policies: EscalationPolicy[], schedules: Schedule[], service: string, now: number): Escalation {
  const saved = servicePolicy(policies, service);
  if (saved) {
    const schedule = schedules.find(row => row.id === saved.scheduleId), duty = schedule && coverage(schedule, state.members, now);
    return {people: duty ? [duty.primary, saved.secondStep === undefined || saved.secondStep === 'backup' ? duty.backup : null, saved.thirdStep ?? null] : [],
      same: policy => policy.secondStep !== 'direct' && policy.scheduleId === saved.scheduleId && policy.revision === saved.revision};
  }
  const direct = directPolicies(state).find(row => row.active && row.data.services.includes(service));
  if (direct) return {people: direct.data.levels.flatMap(level => level.targets.map(target => target.member)),
    same: policy => policy.secondStep === 'direct' && policy.id === direct.id && policy.revision === direct.revision};
  return {people: [unmatchedRotaPrimary(state, service, schedules, now)?.primary ?? null], same: policy => policy.revision === 0};
}

type Answered = {alert: Alert; run: OnCallRun; member: string; at: string};
/** Escalated alerts with the person who acknowledged each, or its incident, newest first. An agent's acknowledgment does not show that anybody woke up. */
function answers(state: State): Answered[] {
  const incidents = new Map<string, Entry>();
  for (const {alerts, timeline} of state.incidents) {
    const entry = timeline.find(row => row.lifecycle?.to === 'acknowledged');
    if (entry) for (const id of alerts) if (!incidents.has(id)) incidents.set(id, entry);
  }
  return state.alerts.flatMap(alert => {
    const own = alertAnswers(alert)[0], entry = own ?? incidents.get(alert.id);
    const agent = own ? alertAcknowledger(state, own).by === 'agent' : entry?.metadata?.agent;
    return alert.onCall && entry && !agent ? [{alert, run: alert.onCall, member: entry.actor, at: entry.at}] : [];
  }).sort((a, b) => b.at.localeCompare(a.at));
}
const recent = 200;

/** What Oncall can do here now, service by service: whom it reaches, and where somebody it paged has answered.
 * Reads only. It asks no relay and sends nothing. */
export async function pagingStanding(db: D1Database, env: Bindings, state: State, now = Date.now()): Promise<PagingStanding> {
  const [policies, schedules] = await db.batch<{data: string}>([
    db.prepare('SELECT data FROM paging_policies ORDER BY rowid'), db.prepare('SELECT data FROM paging_schedules ORDER BY rowid')]);
  const rules = policies.results.map(row => JSON.parse(row.data) as EscalationPolicy), rotas = schedules.results.map(row => JSON.parse(row.data) as Schedule);
  const answered = answers(state).slice(0, recent);
  const sent = answered.length ? (await db.prepare(`SELECT DISTINCT alert,member FROM oc_page_deliveries WHERE status='sent' AND alert IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(answered.map(row => row.alert.id))).all<{alert: string; member: string | null}>()).results : [];
  const known = new Map<string, Promise<Reach>>();
  const reaches = (member: string) => known.get(member) ?? known.set(member, reach(db, env, state, member, 'high', {ask: false})).get(member)!;
  const services = await Promise.all(state.services.map(async ({id, name}) => {
    const way = escalation(state, rules, rotas, id, now), channels = new Set<'email' | 'text'>();
    for (const member of new Set(way.people)) {
      const found = member === null ? undefined : await reaches(member);
      if (found?.ok) channels.add(found.reason === 'email' ? 'email' : 'text');
    }
    const last = answered.find(({alert, run, member}) => alert.service === id && way.same(run.policy) && sent.some(row => row.alert === alert.id && row.member === member));
    return {name, by: [...channels].sort(), answered: last?.at ?? null};
  }));
  return {services};
}
