import {fail, type State} from '../family/response-operations/domain';
import type {ImportPlan} from '../modules/import-kit/src/types';
import {pagerdutyAccount} from '../move-in/pagerduty-saved-account';
import {nativeId} from '../move-in/pagerduty-coverage';

export type Period = {from: string; to: string};
/** One incident of the old service in a form no provider owns. */
export type OldEvent = {
  at: string; service: string; title: string; urgency: 'high' | 'low';
  /** Repeats of one problem share a key, as in the monitor that sent them. */
  key?: string; severity?: 'critical' | 'warning' | 'info';
  acknowledged_at?: string; acknowledged_by?: string; resolved_at?: string;
  /** How many messages the old service sent, and how often it moved on to the next person. */
  pages?: number; escalations?: number;
  /** Each message up to the answer, and whom it went to. Counts cannot stand in for it: three messages may be
   * one person's phone in one minute, or an hour of asking. Left out, nobody knows when the old service asked. */
  asked?: {at: string; to?: string}[];
  /** The name beside an imported service ID. */
  service_name?: string;
};
export const maximumEvents = 1000, maximumDays = 366;
const day = 86_400_000;

function instant(value: unknown, name: string) {
  if (typeof value !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) fail(`"${name}" must be an ISO 8601 time with a timezone`);
  return new Date(Date.parse(value as string)).toISOString();
}
export function readPeriod(from: unknown, to: unknown, now: number): Period {
  const period = {from: instant(from, 'from'), to: instant(to, 'to')};
  const start = Date.parse(period.from), end = Date.parse(period.to);
  if (end <= start) fail('"to" must be later than "from"');
  if (end > now) fail('"to" is in the future. A dry run covers events that already happened');
  if (end - start > maximumDays * day) fail(`A dry run covers at most ${maximumDays} days. Choose a shorter period`);
  return period;
}
/** The door has checked each field's type. What is left is what the times must mean together. */
export function readEvents(value: OldEvent[], period: Period): OldEvent[] {
  return checked(value.map((row, index) => {
    const name = `events[${index}].`;
    return {...row, title: row.title.trim() || fail(`"${name}title" is empty`), at: instant(row.at, name + 'at'),
      ...(row.acknowledged_at ? {acknowledged_at: instant(row.acknowledged_at, name + 'acknowledged_at')} : {}),
      ...(row.asked ? {asked: row.asked.map((ask, n) => ({...ask, at: instant(ask.at, `${name}asked[${n}].at`)}))} : {}),
      ...(row.resolved_at ? {resolved_at: instant(row.resolved_at, name + 'resolved_at')} : {})};
  }), period);
}
function checked(events: OldEvent[], period: Period) {
  events.forEach((event, index) => {
    if (event.at < period.from || event.at >= period.to) fail(`events[${index}] is outside the period from "from" up to "to"`);
    if (event.acknowledged_at && event.acknowledged_at < event.at || event.resolved_at && event.resolved_at < event.at) fail(`events[${index}] was answered or resolved before it began`);
    // A message after the answer asked nobody for it.
    if (event.asked) event.asked = event.asked.filter(ask => ask.at >= event.at && (!event.acknowledged_at || ask.at <= event.acknowledged_at)).sort((a, b) => a.at.localeCompare(b.at));
    if (event.acknowledged_by && !event.acknowledged_at) fail(`events[${index}] names who acknowledged it but not when`);
  });
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

/** The old service's incidents, as the retained PagerDuty import recorded them. */
export function importedEvents(plan: ImportPlan, period: Period): OldEvent[] {
  const account = pagerdutyAccount(plan), people = new Map(account.records.filter(row => row.kind === 'users').map(row => [row.id, row.name]));
  const services = new Map(account.records.filter(row => row.kind === 'services').map(row => [row.id, row.name]));
  // Every log entry names its own incident. Only a file saved with parent bindings links the two as records.
  const logs = new Map<string, Record<string, any>[]>();
  for (const {id} of account.records.filter(row => row.kind === 'log_entries')) {
    const {source, parent} = account.detail('log_entries', id)!, entry = source as Record<string, any>, incident = String(parent?.id ?? entry.incident?.id ?? '');
    logs.set(incident, [...(logs.get(incident) ?? []), entry]);
  }
  return checked(account.records.filter(row => row.kind === 'incidents').flatMap((row): OldEvent[] => {
    const incident = account.detail(row.kind, row.id)!.source as Record<string, any>;
    const at = new Date(Date.parse(incident.created_at));
    if (!(at.toISOString() >= period.from && at.toISOString() < period.to)) return [];
    const log = [...(logs.get(row.id) ?? [])]
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    const entries = (type: string) => log.filter(entry => entry.type === type + '_log_entry' && Date.parse(entry.created_at) >= at.getTime());
    const answered = entries('acknowledge')[0], who = answered?.agent;
    const cleared = entries('resolve').at(-1)?.created_at ?? incident.resolved_at ?? (incident.status === 'resolved' ? incident.last_status_change_at : undefined);
    const time = (value: unknown) => typeof value === 'string' && Date.parse(value) >= at.getTime() ? new Date(Date.parse(value)).toISOString() : undefined;
    const acknowledged_at = time(answered?.created_at), resolved_at = time(cleared);
    // An export without message entries does not say how many messages there were.
    const told = log.some(entry => /^(?:notify|escalate)_log_entry$/.test(String(entry.type)));
    return [{at: at.toISOString(), service: String(incident.service?.id ?? 'No service'), service_name: String(services.get(incident.service?.id) ?? incident.service?.summary ?? incident.service?.id ?? 'No service'),
      title: String(incident.title ?? row.name).slice(0, 300), urgency: incident.urgency === 'low' ? 'low' : 'high',
      ...(typeof incident.incident_key === 'string' && incident.incident_key ? {key: incident.incident_key.slice(0, 200)} : {}),
      ...(acknowledged_at ? {acknowledged_at, ...(who ? {acknowledged_by: String(people.get(who.id) ?? who.summary ?? who.name ?? who.id).slice(0, 200)} : {})} : {}),
      ...(resolved_at ? {resolved_at} : {}),
      ...(told ? {pages: entries('notify').length, escalations: entries('escalate').length} : {})}];
  }), period);
}

/** An old service matches an Oncall service by ID, by its PagerDuty ID, or by a name only one service has. */
export function serviceMatcher(state: State) {
  const named = new Map<string, string | null>();
  for (const {id, name} of state.services) {const key = name.trim().toLowerCase(); named.set(key, named.has(key) ? null : id);}
  const known = new Set(state.services.map(row => row.id));
  return ({service, service_name: name = service}: OldEvent) => known.has(service) ? service : known.has(nativeId(service)) ? nativeId(service) : named.get(name.trim().toLowerCase()) ?? null;
}
