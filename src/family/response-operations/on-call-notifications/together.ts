import type {Alert, State} from '../domain.ts';
import {byLevel, worse, worstOf} from '../../../orchestration/level.ts';
import {leftAnswer, outageOf, outages, type Outage} from '../../../orchestration/outage.ts';
import {pageChannel, telling, type DuePage} from './model.ts';

/** One message a provider took for one alert: a page, or only the news that an outage grew. */
export type Sent = {alert: string; member: string | null; channel: 'email' | 'text'; step: number; rule: string | null; urgency: 'high' | 'low'; told: boolean; at: number};
/** Page the person; tell them by mail that their outage grew; or send nothing, because they already know. */
export type Choice = {send: 'page'} | {send: 'tell' | 'nothing'; with: string | null};

export const toldDetail = 'Told by mail; not paged again';
export const togetherDetail = 'Paged once for this outage, through another of its alerts';
const recent = 5 * 60_000;
// An alert accepted just before a sweep may have been stored just after that sweep read its alerts.
const margin = 10_000;

/** Decided when a message is due, from what was really sent. Only an accepted page that already showed something at least
 * as bad, at this step, spares a person another one. A page that failed spares nobody. Once the escalation that sent it
 * has ended, it spares only the alerts that waited for somebody then: one that opens later is news. */
export function choose(outage: Outage, {alert, run, record}: DuePage, sent: Sent[], now: number): Choice {
  const own = outage.find(down => down.alert.id === alert.id)!, level = own.levelAt(now), channel = pageChannel(record.contact);
  // What was sent before this alert left the answer of its outage was answered with the outage. This alert was not.
  const left = Date.parse(leftAnswer(alert) ?? '') || 0;
  const same = sent.filter(row => row.alert !== alert.id && row.member === record.member && row.channel === channel && row.at >= left);
  const page = telling(run) ? undefined : same.findLast(row => {
    if (row.told || row.step < record.step || row.step === record.step && row.rule !== record.rule?.id && !(row.urgency === 'high' && run.urgency === 'low')) return false;
    if (now - row.at >= recent && row.at < Math.max(own.opened, Date.parse(run.startedAt)) && outage.find(down => down.alert.id === row.alert)?.alert.onCall?.state !== 'running') return false;
    // Once everything that page named is over, what is still down is news.
    const shown = outage.filter(down => down.opened <= row.at);
    return shown.some(down => down.ended === null) && !worse(level, worstOf(shown.map(down => down.levelAt(row.at))));
  });
  if (!telling(run) && !page) return {send: 'page'};
  // A text cannot say that it is only news, so an alert that no message to this person has named yet is texted like a page.
  if (channel === 'text') return sent.some(row => row.member === record.member && (row.alert === alert.id || row.at === now || own.opened + margin <= row.at))
    ? {send: 'nothing', with: page!.alert} : {send: 'page'};
  const named = same.findLast(row => row.at === now || own.opened + margin <= row.at);
  return named ? {send: 'nothing', with: named.alert} : {send: 'tell', with: page?.alert ?? null};
}

const waited = (service: string) => `Waited for the ${service}; sent as one page with others for the same person`;
export const waitedDetail = {email: waited('mail service'), text: waited('text relay')};
/** What a page that was not sent says when another message told the same person. */
export const told: readonly (string | null)[] = [togetherDetail, toldDetail, ...Object.values(waitedDetail)];

/** Whether a message about one alert of an outage, written after another had opened, named that other alert too. */
export const namesToo = (row: {status: string; at: number}, outage: Outage, alert: Alert) =>
  row.status === 'sent' && row.at >= outage.find(down => down.alert.id === alert.id)!.opened + margin;

/** The due pages in the order they are sent: one queue for each outage, its worst alert first. */
export function queues<T extends {page: DuePage}>(state: State, attempts: T[], now: number): {outage: Outage | null; attempts: T[]}[] {
  const all = outages(state), found = new Map<unknown, {outage: Outage | null; attempts: T[]}>();
  for (const attempt of attempts) {
    const outage = outageOf(all, attempt.page.alert) ?? null, key = outage ?? attempt.page.alert.id;
    if (!found.has(key)) found.set(key, {outage, attempts: []});
    found.get(key)!.attempts.push(attempt);
  }
  for (const {outage, attempts} of found.values()) {
    const level = ({alert}: DuePage) => outage?.find(down => down.alert.id === alert.id)?.levelAt(now);
    // Stable sorting retains saved rule order within a channel. A tied email goes first.
    attempts.sort((a, b) => {
      const left = level(a.page), right = level(b.page);
      return (left && right ? byLevel(left, right) : 0) || a.page.record.dueAt.localeCompare(b.page.record.dueAt);
    });
  }
  return [...found.values()];
}

const channels = {email: 'email', sms: 'text'} as const;
/** What the providers have taken for an outage so far. */
export async function sentFor(db: D1Database, outage: Outage): Promise<Sent[]> {
  const alerts = new Map<string, Alert>(outage.map(({alert}) => [alert.id, alert]));
  // A message keeps the time of the sweep that wrote it, which is later than its page when the service was silent.
  const {results} = await db.prepare(`SELECT id,alert,member,step,detail,next_attempt AS at FROM oc_page_deliveries
    WHERE status='sent' AND alert IN (SELECT value FROM json_each(?)) ORDER BY at,rowid`).bind(JSON.stringify([...alerts.keys()]))
    .all<{id: string; alert: string; member: string | null; step: number; detail: string | null; at: number}>();
  return results.flatMap(({id, detail, ...row}): Sent[] => {
    const split = id.indexOf(':'), record = alerts.get(row.alert)!.onCall?.records.find(record => record.id === id.slice(split + 1));
    return record ? [{...row, channel: channels[id.slice(0, split) as keyof typeof channels], rule: record.rule?.id ?? null, urgency: record.rule?.urgency ?? 'high', told: detail === toldDetail}] : [];
  });
}
