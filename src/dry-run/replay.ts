import {receiveCompatible} from '../intake/lifecycle';
import type {IntakeSource} from '../intake/model';
import type {CompatibleInput} from '../intake/provider-types';
import {command, empty, Fault, type Alert, type Member, type State} from '../family/response-operations/domain';
import {advanceOnCall, sends, startOnCall, stopOnCall, unmatchedRotaPrimary, type OnCallRun} from '../family/response-operations/on-call-notifications/model';
import {isUnsent} from '../family/response-operations/on-call-notifications/unsent';
import {choose, queues, type Choice, type Sent} from '../family/response-operations/on-call-notifications/together';
import {answeredWith, joinedId} from '../orchestration/outage';
import type {Schedule} from '../family/response-operations/schedules';
import type {EscalationPolicy} from '../family/response-operations/escalation';
import {windowDue} from '../family/response-operations/imported-window';
import {lapseWindows} from '../family/response-operations/window-end';
import {coordinateAlert} from '../triage-alerts';
import type {OldEvent, Period} from './events';

/** One page the live engine would have handed to its sender, at the minute its schedule runs. */
export type PlannedPage = {member: string; step: number; channel: 'email' | 'text'; rule: string; urgency: 'high' | 'low'; at: number;
  /** When the engine stops waiting for an answer to this step. */
  until: number};
export type Replayed = {
  event: OldEvent; service: string | null;
  /** `opened` started its own alert; `joined` repeated one that was still open. */
  admission: 'opened' | 'joined' | 'refused' | 'no-service';
  /** The case whose alert this event belongs to. */
  alertCase: number | null;
  /** What Oncall was doing about the alert when this event joined it: still asking, or left alone because somebody
   * was already on it. `over` means neither: its steps were used up, or the old service had finished with it. */
  joined: 'asking' | 'answered' | 'over' | null;
  /** The old service's time limit had closed the alert before this event, and no clear from the monitor is on record. */
  leftOpen: boolean;
  /** The case whose page or answer spoke for this one, as one outage. */
  sharedCase: number | null;
  urgency: 'high' | 'low' | null; incident: boolean;
  held: {reason: string; flapping: boolean; first: number | null} | null;
  pages: PlannedPage[];
  /** The first scheduled page that an old answer or close pre-empted. Never a page in this replay. */
  stoppedBeforePage: {by: 'acknowledgement' | 'resolution'; tick: number; index: number} | null;
  escalatedAt: number | null;
  /** What the live engine recorded where a step could reach nobody. */
  reasons: {member: string | null; text: string}[];
};

const minute = 60_000, iso = (at: number) => new Date(at).toISOString();
// A sweep runs before events at its timestamp. A trigger on a minute boundary waits for the next one.
const sweep = (due: number, after: number) => Math.ceil(Math.max(due, after + 1) / minute) * minute;
const nextStepOrRule = (run: OnCallRun) => Math.min(Date.parse(run.endsAt), run.step === 1 ? Date.parse(run.secondStepAt) : Infinity,
  ...run.records.filter(record => record.state === 'pending').map(record => Date.parse(record.dueAt)));
const answererId = 'dry-run:answerer';
const source: Omit<IntakeSource, 'service'> = {id: 'dry-run', name: 'Dry run', provider: 'pagerduty', active: true, revision: 1, createdBy: answererId, updatedAt: iso(0)};

/** Today's settings with none of the workspace's own events, alerts, incidents, clients or deliveries.
 * Everything is a copy, so the live decision code can write to it. */
function rehearsal(workspace: State, saved: Schedule[], from: number, to: number, now: number) {
  const {members, services, policies, teams, scheduleRecords, businessServices} = structuredClone(workspace);
  const answerer: Member = {id: answererId, name: 'Whoever answered', role: 'responder', active: true};
  const state: State = {...empty(), members: [...members, answerer], services, policies, teams, scheduleRecords, businessServices};
  // Settings in force today apply to the whole period, including days before somebody saved them.
  const earlier = (start: string) => Date.parse(start) <= now && Date.parse(start) > from ? iso(from) : start;
  for (const service of services) {
    const current = service.responsePolicies?.at(-1);
    if (current) service.responsePolicies = [{...current, at: earlier(current.at)}];
    if (service.pageTogether) service.pageTogether.since = earlier(service.pageTogether.since);
  }
  // A layer that began during the period is a dated change of the rota, and keeps its date.
  const layerStart = (start: string, first: string) => start === first || Date.parse(start) >= to ? earlier(start) : start;
  const schedules = structuredClone(saved).map(schedule => {
    const first = schedule.layers?.map(layer => layer.start).sort()[0] ?? '';
    return {...schedule, validFrom: earlier(schedule.validFrom), ...(schedule.layers ? {layers: schedule.layers.map(layer => ({...layer, start: layerStart(layer.start, first)}))} : {})};
  });
  return {state, answerer, schedules};
}

type Moment = {at: number; order: number; index: number; kind: 'trigger' | 'answer' | 'close' | 'clear'};
function timeline(events: OldEvent[]): Moment[] {
  const moments: Moment[] = [];
  events.forEach((event, index) => {
    const at = Date.parse(event.at), cleared = event.resolved_at ? Date.parse(event.resolved_at) : null;
    moments.push({at, order: 1, index, kind: 'trigger'});
    if (event.acknowledged_at) moments.push({at: Date.parse(event.acknowledged_at), order: 2, index, kind: 'answer'});
    // A problem that clears in the instant another opens has cleared first, but never before itself.
    // A person closes an alert after answering it. A timeout of the old service tells Oncall nothing.
    if (cleared !== null && event.closed_by !== 'timeout') moments.push(event.closed_by === 'person' ? {at: cleared, order: 3, index, kind: 'close'} : {at: cleared, order: cleared === at ? 3 : 0, index, kind: 'clear'});
  });
  return moments.sort((a, b) => a.at - b.at || a.order - b.order || a.index - b.index);
}

/** Run the old service's events through the live admission, routing, grouping, rota and escalation code.
 * It has no database, sender or clock of its own, so it can reach nobody and change nothing. */
export async function replayHistory(workspace: State, archive: {schedules: Schedule[]; policies: EscalationPolicy[]}, events: OldEvent[],
  period: Period, serviceOf: (event: OldEvent) => string | null, channels: {email: boolean; text: boolean}, now: number,
  check: (page: PlannedPage) => Promise<{ok: boolean; reason: string}>): Promise<Replayed[]> {
  const {state, answerer, schedules} = rehearsal(workspace, archive.schedules, Date.parse(period.from), Date.parse(period.to), now);
  const alertOf: (Alert | null)[] = events.map(() => null), admissions: Replayed['admission'][] = events.map(() => 'no-service');
  const refusals = new Map<number, string>(), opener = new Map<string, number>(), joins = new Map<number, Pick<Replayed, 'joined' | 'leftOpen'>>();
  const accepted: Sent[] = [], sharedWith = new Map<string, string>();
  const sent = new Map<string, PlannedPage[]>(), eventCase = new Map<string, number>();
  const stopped = new Map<string, Replayed['stoppedBeforePage']>();
  const blocked = new Map<string, {member: string; step: number; text: string}[]>();
  // When the maintenance that holds an alert ends. The live due index keeps the same.
  const windows = new Map<string, number>();
  let clock = Date.parse(period.from);

  const nextDue = () => {
    let due = Math.min(Infinity, ...windows.values());
    for (const {onCall: run} of state.alerts) if (run?.state === 'running') due = Math.min(due, nextStepOrRule(run));
    return due;
  };
  const planned = ({run, record}: ReturnType<typeof advanceOnCall>[number], at: number): PlannedPage => ({member: record.member!, step: record.step, channel: record.contact!.type === 'sms' ? 'text' : 'email', rule: record.rule!.id, urgency: run.urgency, at,
    until: Date.parse(record.step === 1 ? run.secondStepAt : run.endsAt)});
  // The engine also records rules for disabled channels. Only a configured channel enters the page queue.
  const scheduled = (state: State, at: number) => advanceOnCall(state, schedules, at, channels).filter(page => sends(page.record, channels));
  // A configured channel can still refuse a particular recipient, for example with owner-only mail.
  // A refused rule cannot count as a page, or as a page that an earlier answer prevented.
  const eligible = async (alert: Alert, page: PlannedPage) => {
    const result = await check(page);
    if (!result.ok) {
      const reasons = blocked.get(alert.id) ?? [];
      reasons.push({member: page.member, step: page.step, text: result.reason});
      blocked.set(alert.id, reasons);
    }
    return result.ok;
  };
  // An empty step can end early, and a delayed rule can fall outside its step. Ask the engine for the
  // next page on a copy, including its round-robin cursor. Only the time can explain a stopped run.
  const firstTick = async (alert: Alert, after: number) => {
    const copy = {...state, audit: [], alerts: [structuredClone(alert)], incidents: structuredClone(state.incidents.filter(row => row.alerts.includes(alert.id))),
      scheduleRecords: state.scheduleRecords?.map(row => row.kind === 'direct-escalation' ? structuredClone(row) : row)};
    while (copy.alerts[0].onCall?.state === 'running') {
      after = sweep(nextStepOrRule(copy.alerts[0].onCall), after);
      for (const page of scheduled(copy, after)) if (await eligible(alert, planned(page, after))) return after;
    }
    return null;
  };
  // The live engine advances pages once a minute.
  const advance = async (until: number) => {
    for (;;) {
      const due = nextDue(), at = sweep(due, clock);
      if (due === Infinity || at > until) break;
      const over = new Set([...windows].filter(([, end]) => end <= at).map(([alert]) => alert));
      if (over.size) {
        for (const id of over) windows.delete(id);
        lapseWindows(state, over, at);
        startOnCall(state, archive.policies, schedules, at, channels);
      }
      for (const {outage, attempts} of queues(state, scheduled(state, at).map(page => ({page})), at)) for (const {page} of attempts) {
        const {alert, run, record} = page, plan = planned(page, at);
        if (!await eligible(alert, plan)) continue;
        const choice: Choice = outage ? choose(outage, page, accepted, at) : {send: 'page'};
        if (choice.send !== 'nothing') accepted.push({alert: alert.id, member: record.member, channel: plan.channel, step: record.step, rule: plan.rule, urgency: run.urgency, told: choice.send === 'tell', at});
        if (choice.send === 'page') sent.set(alert.id, [...(sent.get(alert.id) ?? []), plan]);
        else if (choice.with) sharedWith.set(alert.id, choice.with);
      }
      clock = at;
    }
    clock = Math.max(clock, until === Infinity ? clock : until);
  };
  const signal = (event: OldEvent, index: number, action: CompatibleInput['action']): CompatibleInput => ({action, key: event.key ?? 'event:' + index, title: event.title,
    severity: event.severity ?? (event.urgency === 'high' ? 'critical' : 'warning'), priority: null, observedAt: null, sender: '', links: [], details: {}, truncated: false});

  const services = events.map(serviceOf);
  for (const {at, index, kind} of timeline(events)) {
    await advance(at);
    const event = events[index], service = services[index], alert = alertOf[index];
    if (service === null) continue;
    if (kind !== 'trigger' && alert?.onCall?.state === 'running' && !sent.has(alert.id)) {
      const tick = await firstTick(alert, at);
      if (tick !== null) {
        const closed = kind !== 'answer' || event.closed_by === 'person' && event.resolved_at === event.acknowledged_at;
        stopped.set(alert.id, {by: closed ? 'resolution' : 'acknowledgement', tick, index});
      }
    }
    if (kind === 'trigger') {
      const held = {events: state.events.length, alerts: state.alerts.length, audit: state.audit.length, receipts: state.intakeReceipts?.length ?? 0};
      try {
        const receipt = receiveCompatible(state, {...source, service}, 'pagerduty-v2', signal(event, index, 'trigger'), iso(at));
        const admitted = state.alerts.find(row => row.id === receipt.alert)!;
        admissions[index] = receipt.outcome === 'opened' ? 'opened' : 'joined';
        alertOf[index] = admitted;
        eventCase.set(receipt.event!, index);
        if (!opener.has(admitted.id)) opener.set(admitted.id, index);
        // Admission freezes the settings beside every event. Here they never change, so one copy serves all.
        state.events.at(-1)!.routingSnapshot = {policies: state.policies, members: [], evaluatedAt: iso(at)};
        startOnCall(state, archive.policies, schedules, at, channels);
        for (const row of windowDue(state, at)) windows.set(row.alert, Date.parse(row.at));
        if (opener.get(admitted.id) !== index) {
          const open = events.filter((row, other) => other < index && alertOf[other] === admitted && !(row.resolved_at && Date.parse(row.resolved_at) <= at));
          joins.set(index, {joined: admitted.onCall?.state === 'running' ? 'asking' : open.some(row => row.acknowledged_at && Date.parse(row.acknowledged_at) <= at) ? 'answered' : 'over', leftOpen: !open.length});
        }
      } catch (error) {
        if (!(error instanceof Fault)) throw error;
        // The live door refuses the whole request, so nothing of it stays.
        state.events.length = held.events; state.alerts.length = held.alerts; state.audit.length = held.audit;
        if (state.intakeReceipts) state.intakeReceipts.length = held.receipts;
        admissions[index] = 'refused'; alertOf[index] = null; refusals.set(index, error.message);
      }
    } else if (alert && kind === 'answer') {
      const incident = state.incidents.find(row => row.alerts.includes(alert.id));
      if (incident?.state === 'declared') command(state, answerer, {type: 'transition', incident: incident.id, revision: incident.revision, state: 'acknowledged', summary: 'Answered in the old service'}, iso(at));
      else if (!incident && alert.state === 'active' && (alert.coordination?.state ?? 'open') === 'open')
        coordinateAlert(state, answerer, {id: alert.id, revision: alert.revision ?? 1, action: 'acknowledge', reason: 'Answered in the old service', operationId: 'dry-run:' + index}, iso(at));
      stopOnCall(state, at);
    } else if (alert && kind === 'close') {
      // Closing by hand ends the alert, so the next signal with its key opens a new one, as in the live workspace.
      const incident = state.incidents.find(row => row.alerts.includes(alert.id));
      if (incident) for (const next of ['acknowledged', 'recovered', 'resolved'].slice(['declared', 'acknowledged', 'recovered', 'resolved'].indexOf(incident.state)))
        command(state, answerer, {type: 'transition', incident: incident.id, revision: incident.revision, state: next, summary: 'Closed in the old service', evidence: 'https://old-service.invalid/'}, iso(at));
      else if (alert.state === 'active' && alert.coordination?.state !== 'closed')
        coordinateAlert(state, answerer, {id: alert.id, revision: alert.revision ?? 1, action: 'resolve', reason: 'Closed in the old service', operationId: 'dry-run:close:' + index}, iso(at));
      stopOnCall(state, at);
    } else if (alert) {
      receiveCompatible(state, {...source, service}, 'pagerduty-v2', signal(event, index, 'recover'), iso(at));
      stopOnCall(state, at);
    }
  }
  await advance(Infinity);

  const incidents = new Set(state.incidents.flatMap(incident => incident.alerts));
  return events.map((event, index): Replayed => {
    const alert = alertOf[index], none = {alertCase: null, urgency: null, incident: false, held: null, pages: [], stoppedBeforePage: null, escalatedAt: null, reasons: []};
    const base = {event, service: services[index], admission: admissions[index], ...(joins.get(index) ?? {joined: null, leftOpen: false}), sharedCase: null as number | null};
    if (!alert) return {...base, ...none, reasons: refusals.has(index) ? [{member: null, text: `Oncall would have refused this event: ${refusals.get(index)}`}] : []};
    const run = alert.onCall, first = state.events.find(row => row.id === alert.events[0])!;
    const correlation = first.decision.correlation, group = correlation?.group ? eventCase.get(correlation.group) ?? null : null;
    const pages = sent.get(alert.id) ?? [], at = Date.parse(event.at);
    const failed = (blocked.get(alert.id) ?? []).filter(rule => !pages.some(page => page.step === rule.step && page.member === rule.member));
    const shared = pages.length ? undefined : sharedWith.get(alert.id) ?? answeredWith(alert) ??
      state.incidents.find(incident => incident.timeline.some(entry => entry.id === joinedId(alert)))?.alerts[0];
    return {...base, sharedCase: shared === undefined ? null : opener.get(shared) ?? null, alertCase: opener.get(alert.id)!, urgency: alert.urgency ?? 'high', incident: incidents.has(alert.id), pages,
      held: alert.suppressed ? {reason: correlation?.held ? correlation.reason : first.decision.reason, flapping: !!correlation?.held, first: group} : null,
      stoppedBeforePage: stopped.get(alert.id) ?? null,
      escalatedAt: escalation(run, at), reasons: run ? [...failed, ...unreached(run)] : [unstarted(state, alert, schedules, first.acceptedAt)]};
  });
}

/** A second step the live engine really entered: its records are written only then. */
function escalation(run: OnCallRun | undefined, at: number) {
  const later = run?.records.filter(record => record.step > 1).map(record => Date.parse(record.dueAt) - (record.rule?.delayMinutes ?? 0) * minute) ?? [];
  return later.length && Math.min(...later) >= at ? Math.min(...later) : null;
}
function unreached(run: OnCallRun) {
  const seen = new Set<string>();
  return run.records.flatMap(record => {
    const phone = record.contact && record.contact.type !== 'email' && record.contact.type !== 'sms';
    const text = phone ? `has only a ${record.contact!.type} rule, and Oncall has no sender for it` : record.rule === null || isUnsent(record) ? record.outcome : null;
    if (text === null || seen.has(record.member + text)) return [];
    seen.add(record.member + text);
    return [{member: record.member, text}];
  });
}
/** Why the live engine opened no page run at all. */
function unstarted(state: State, alert: Alert, schedules: Schedule[], at: string) {
  const member = alert.owner ?? unmatchedRotaPrimary(state, alert.service!, schedules, Date.parse(at))?.primary ?? null;
  return member ? {member, text: `has no ${alert.urgency ?? 'high'}-urgency notification rule that can send`} : {member: null, text: 'Nobody is on call for this service and it has no escalation policy'};
}
