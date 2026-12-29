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
  /** What ended it. Only the monitor's own clear closes the alert in Oncall. Left out, the monitor is assumed. */
  closed_by?: 'monitor' | 'person' | 'timeout';
  /** How many messages the old service sent, and how often it moved on to the next person. */
  pages?: number; escalations?: number;
  /** Each message up to the answer, and whom it went to. Counts cannot stand in for it: three messages may be
   * one person's phone in one minute, or an hour of asking. Left out, nobody knows when the old service asked. */
  asked?: {at: string; to?: string}[];
  /** When the first answer ran out and the old service asked again. */
  asked_again_at?: string;
  /** Only a retained log can also identify a later person's action. It never replaces the first answer. */
  follow_up?: {at: string; by?: string; closed: boolean};
  /** The old service's own record of this event has a known gap, so who answered, and when, is not known. */
  incomplete?: true;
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
      ...(row.asked_again_at ? {asked_again_at: instant(row.asked_again_at, name + 'asked_again_at')} : {}),
      ...(row.asked ? {asked: row.asked.map((ask, n) => ({...ask, at: instant(ask.at, `${name}asked[${n}].at`)}))} : {}),
      ...(row.resolved_at ? {resolved_at: instant(row.resolved_at, name + 'resolved_at')} : {})};
  }), period);
}
function checked(events: OldEvent[], period: Period) {
  events.forEach((event, index) => {
    if (event.at < period.from || event.at >= period.to) fail(`events[${index}] is outside the period from "from" up to "to"`);
    if (event.acknowledged_at && event.acknowledged_at < event.at || event.resolved_at && event.resolved_at < event.at) fail(`events[${index}] was answered or resolved before it began`);
    // Whoever closes a problem without acknowledging it first has answered it.
    if (event.closed_by === 'person' && event.resolved_at && !event.acknowledged_at) event.acknowledged_at = event.resolved_at;
    // A message after the answer asked nobody for it.
    if (event.asked) event.asked = event.asked.filter(ask => ask.at >= event.at && (!event.acknowledged_at || ask.at <= event.acknowledged_at)).sort((a, b) => a.at.localeCompare(b.at));
    if (event.acknowledged_by && !event.acknowledged_at) fail(`events[${index}] names who acknowledged it but not when`);
    if (event.asked_again_at && !(event.acknowledged_at && event.asked_again_at >= event.acknowledged_at)) fail(`events[${index}] was asked about again, but not after an answer`);
  });
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

/** The old service's incidents, as the retained PagerDuty import recorded them, and how many of them cannot be replayed. */
export function importedEvents(plan: ImportPlan, period: Period): {events: OldEvent[]; unreadable: number} {
  const account = pagerdutyAccount(plan), people = new Map(account.records.filter(row => row.kind === 'users').map(row => [row.id, row.name]));
  const services = new Map(account.records.filter(row => row.kind === 'services').map(row => [row.id, row.name]));
  // Every log entry names its own incident. Only a file saved with parent bindings links the two as records.
  const logs = new Map<string, Record<string, any>[]>();
  for (const {id} of account.records.filter(row => row.kind === 'log_entries')) {
    const {source, parent} = account.detail('log_entries', id)!, entry = source as Record<string, any>, incident = String(parent?.id ?? entry.incident?.id ?? '');
    logs.set(incident, [...(logs.get(incident) ?? []), entry]);
  }
  // An ID the file cannot name is no name to compare people by.
  const nameOf = (who: any) => {const name = people.get(who?.id) ?? who?.summary ?? who?.name; return name && name !== who?.id ? String(name).slice(0, 200) : undefined;};
  const read = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : undefined;
  let unreadable = 0;
  const events = account.records.filter(row => row.kind === 'incidents').flatMap((row): OldEvent[] => {
    const incident = account.detail(row.kind, row.id)!.source as Record<string, any>;
    const log = (logs.get(row.id) ?? []).flatMap(entry => {const at = read(entry.created_at); return at ? [{...entry, type: String(entry.type), at} as Record<string, any>] : [];}).sort((a, b) => a.at.localeCompare(b.at));
    const entries = (type: string) => log.filter(entry => entry.type === type + '_log_entry');
    const at = read(incident.created_at) ?? entries('trigger')[0]?.at as string | undefined;
    if (at && !(at >= period.from && at < period.to)) return [];
    // Without a start or a service there is nothing to replay, and guessing either would invent an answer.
    if (!at || !incident.service?.id) {unreadable++; return [];}
    // A monitor or a workflow can acknowledge too. Only a person's acknowledgement is an answer.
    const person = (who: any) => /^user(?:_reference)?$/.test(String(who?.type)), ended = entries('resolve').at(-1), closer = ended ? ended.agent : incident.last_status_change_by;
    const closed_by = ended?.channel?.type === 'timeout' ? 'timeout' as const : person(closer) ? 'person' as const : 'monitor' as const;
    const answered = entries('acknowledge').find(entry => !entry.agent || person(entry.agent)) ?? (closed_by === 'person' ? ended : undefined);
    const cleared = ended?.at ?? read(incident.resolved_at) ?? (incident.status === 'resolved' ? read(incident.last_status_change_at) : undefined);
    const early = !!answered && answered.at < at, answer = early ? undefined : answered, who = nameOf(answer?.agent);
    // A new request can be recorded even when a handoff is not. Only a different person's
    // own acknowledgement or close identifies them, independently of the notification recipient.
    const notifications = entries('notify'), requested = (entry: Record<string, any>) => !['failed', 'blackout'].includes(entry.channel?.notification?.status);
    const lapsed = answer && entries('unacknowledge').find(entry => entry.at >= answer.at);
    const later = lapsed && answer?.agent?.id && log.find(entry => entry.at >= lapsed.at && /^(acknowledge|resolve)_log_entry$/.test(entry.type)
      && person(entry.agent) && entry.agent.id && entry.agent.id !== answer.agent.id);
    const askedAgainAt = lapsed && (later || notifications.some(entry => entry.at >= lapsed.at && requested(entry))) ? lapsed.at : undefined;
    // A log that never says how the incident reached its own status was cut short, or not saved at all.
    const incomplete = !log.length || early || !answer && (incident.status === 'acknowledged' || incident.status === 'resolved' && !ended);
    const until = (entry: Record<string, any>) => !answer || entry.at <= answer.at;
    // Each message, or without them each hand-over: PagerDuty asks whoever it assigns.
    // A later message still counts in the history, but cannot explain the first answer.
    const messages = notifications.filter(until), handed = log.filter(entry => /^(?:assign|escalate)_log_entry$/.test(entry.type)).filter(until);
    const asked = messages.length ? messages.filter(requested).map(entry => ({at: entry.at as string, to: nameOf(entry.user)}))
      : handed.flatMap(entry => (Array.isArray(entry.assignees) && entry.assignees.length ? entry.assignees : [undefined]).map((person: unknown) => ({at: entry.at as string, to: nameOf(person)})));
    return [{at, service: String(incident.service.id), service_name: String(services.get(incident.service.id) ?? incident.service.summary ?? incident.service.id),
      title: String(incident.title ?? row.name).slice(0, 300), urgency: incident.urgency === 'low' ? 'low' : 'high',
      ...(typeof incident.incident_key === 'string' && incident.incident_key ? {key: incident.incident_key.slice(0, 200)} : {}),
      ...(answer ? {acknowledged_at: answer.at, ...(who ? {acknowledged_by: who} : {})} : {}),
      ...(askedAgainAt ? {asked_again_at: askedAgainAt} : {}),
      ...(later ? {follow_up: {at: later.at, by: nameOf(later.agent), closed: later.type === 'resolve_log_entry'}} : {}),
      ...(cleared && cleared >= at ? {resolved_at: cleared, closed_by} : {}),
      ...(notifications.length ? {pages: notifications.length} : {}), ...(messages.length || handed.length ? {escalations: entries('escalate').length, asked: asked.map(({at, to}) => ({at, ...(to ? {to} : {})}))} : {}),
      ...(incomplete ? {incomplete: true as const} : {})}];
  });
  return {events: checked(events, period), unreadable};
}

/** An old service matches an Oncall service by ID, by its PagerDuty ID, or by a name only one service has. */
export function serviceMatcher(state: State) {
  const named = new Map<string, string | null>();
  for (const {id, name} of state.services) {const key = name.trim().toLowerCase(); named.set(key, named.has(key) ? null : id);}
  const known = new Set(state.services.map(row => row.id));
  return ({service, service_name: name = service}: OldEvent) => known.has(service) ? service : known.has(nativeId(service)) ? nativeId(service) : named.get(name.trim().toLowerCase()) ?? null;
}
