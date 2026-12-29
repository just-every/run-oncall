import {fail, type Alert, type Event, type Incident, type Service, type State} from '../family/response-operations/domain.ts';
import {heldByWindow, openingEvent} from '../family/response-operations/imported-window.ts';
import {runs} from '../family/response-operations/on-call-notifications/epoch.ts';
import {memberNotificationRules} from '../family/response-operations/on-call-notifications/rules.ts';
import {isPageAlert} from '../manual-pages/page-alert.ts';
import {acknowledgements, marks} from '../reviews/acknowledger.ts';
import {byLevel, worse, worstOf, type Level} from './level.ts';

/** Alerts of a service that open within this many minutes of an outage's first alert page once and are answered once.
 * It covers alerts opened since it was saved. Without it every alert pages by itself. */
export type PageTogether = {minutes: number; since: string};
export const togetherChoices = [5, 10, 15, 30, 60];
export const suggestedMinutes = 15;

export function pageTogether(minutes: unknown, at: string): PageTogether | undefined {
  if (minutes === null) return undefined;
  if (!togetherChoices.includes(minutes as number)) fail(`Choose ${togetherChoices.join(', ')} minutes, or off`);
  return {minutes: minutes as number, since: at};
}
export function validatePageTogether(value: PageTogether) {
  if (!value || Object.keys(value).sort().join() !== 'minutes,since' || !togetherChoices.includes(value.minutes) ||
    typeof value.since !== 'string' || !Number.isFinite(Date.parse(value.since))) fail('Invalid setting for alerts that page together');
}

/** One alert of an outage, with when it opened and when it was over. */
export type Down = {alert: Alert; title: string; opened: number; ended: number | null; levelAt: (at: number) => Level};
export type Outage = Down[];

const problem = (alert: Alert) => JSON.stringify([alert.source, alert.service, alert.environment, alert.key]);

/** Different responders, or a different value of the label the service groups by, mean different problems. */
function belongsTo({id, decision}: Event) {
  const group = decision.correlation;
  return JSON.stringify([decision.policy === null ? null : decision.owner, group?.field.startsWith('labels.') ? group.group ?? id : null]);
}

function levels(alert: Alert, triggers: Event[]) {
  return (at: number): Level => {
    const seen = triggers.filter((event, index) => index === 0 || Date.parse(event.acceptedAt) <= at);
    const urgency = alert.urgencyHistory?.findLast(entry => Date.parse(entry.at) <= at)?.to ?? alert.urgency ?? 'high';
    const priority = seen.map(event => event.decision.transformation?.priority ?? event.priority).filter(value => value !== undefined).sort()[0] ?? alert.priority ?? null;
    return {severity: worstOf(seen.map(event => ({severity: event.decision.transformation?.severity ?? event.severity, urgency, priority}))).severity, urgency, priority};
  };
}

/** When the resolved incidents of each alert were resolved. */
function resolutions(state: State) {
  const found = new Map<string, string[]>();
  for (const incident of state.incidents) if (incident.state === 'resolved') {
    const at = marks(incident).findLast(mark => mark.to === 'resolved')?.entry.at;
    if (at) for (const id of incident.alerts) found.set(id, [...found.get(id) ?? [], at]);
  }
  return found;
}
function endOf(alert: Alert, events: Event[], resolved: Map<string, string[]>, view: 'paging' | 'history'): number | null {
  const recovery = view === 'history' ? events.find(event => event.intent === 'recover') : events.findLast(event => event.intent === 'recover');
  const ends = [
    ...(alert.state === 'recovered' && recovery ? [recovery.acceptedAt] : []),
    ...(alert.coordination?.state === 'closed' ? alert.coordination.history.filter(entry => entry.kind === 'bulk-resolve').slice(-1).map(entry => entry.at) : []),
    ...resolved.get(alert.id) ?? [],
  ].map(at => Date.parse(at));
  return ends.length ? Math.min(...ends) : null;
}

/** An alert that maintenance held opens for people when the maintenance is over, not when its monitor first spoke. */
const openedAt = (alert: Alert, first: Event) => Date.parse(heldByWindow(first) ? runs(alert.onCall).map(run => run.startedAt).sort()[0] ??
  first.routingSnapshot.policies.find(policy => policy.id === first.decision.policy)!.suppressionWindow!.end : first.acceptedAt);

/** Every outage of the services that page together, oldest first. An alert that is held, lowered, unreadable, or a page
 * somebody asked for is never part of one, so it keeps paging as it would alone. */
export function outages(state: State): Outage[] {
  return groupOutages(state, 'paging');
}

/** A repeated all-clear cannot bridge a gap in history. Keep live paging and shared answers on their existing grouping. */
export function outageHistory(state: State): Outage[] {
  return groupOutages(state, 'history');
}

function groupOutages(state: State, view: 'paging' | 'history'): Outage[] {
  const settings = new Map(state.services.flatMap(service => service.pageTogether ? [[service.id, service.pageTogether] as const] : []));
  if (!settings.size) return [];
  const events = new Map(state.events.map(event => [event.id, event])), resolved = resolutions(state);
  const quiet = new Set(state.alerts.filter(alert => alert.quiet).map(problem));
  const unreadable = new Set(state.intakeReceipts?.filter(receipt => receipt.incomplete).map(receipt => receipt.alert));
  const rows = state.alerts.flatMap(alert => {
    const setting = alert.service === null ? undefined : settings.get(alert.service);
    if (!setting || alert.suppressed || isPageAlert(alert) || unreadable.has(alert.id) || quiet.has(problem(alert))) return [];
    const seen = alert.events.map(id => events.get(id)!), first = openingEvent({events: seen}, alert);
    if (first?.intent !== 'trigger' || Date.parse(first.acceptedAt) < Date.parse(setting.since)) return [];
    const down: Down = {alert, title: first.title, opened: openedAt(alert, first), ended: endOf(alert, seen, resolved, view), levelAt: levels(alert, seen.filter(event => event.intent === 'trigger'))};
    return [{down, setting, kind: JSON.stringify([alert.service, belongsTo(first)])}];
  }).sort((a, b) => a.down.opened - b.down.opened);
  const found: Outage[] = [], latest = new Map<string, Outage>();
  for (const {down, setting, kind} of rows) {
    // It joins only while something of that outage is still down. An outage before the latest one of its kind is past.
    const outage = latest.get(kind);
    if (outage && down.opened < outage[0].opened + setting.minutes * 60_000 && outage.some(other => other.ended === null || other.ended > down.opened)) outage.push(down);
    else {
      latest.set(kind, [down]);
      found.push(latest.get(kind)!);
    }
  }
  return found;
}
export const outageOf = (rows: Outage[], alert: Alert) => rows.find(outage => outage.some(down => down.alert.id === alert.id));
/** What is still down: the named alert first, then the worst. */
export const stillDown = (outage: Outage, alert: Alert, now: number) => outage.filter(down => down.ended === null || down.alert.id === alert.id)
  .sort((a, b) => Number(b.alert.id === alert.id) - Number(a.alert.id === alert.id) || byLevel(a.levelAt(now), b.levelAt(now)) || a.opened - b.opened);

/** An acknowledgment somebody gave for one alert, or for the incident it is in, and how bad that was at the time. */
export type Answer = {at: number; member: string; atWork: string; alert: Alert; title: string; incident: Incident | null; level: Level};
// An answer carried over from another alert names that alert, so it never counts as an answer of its own.
const shared = 'with:';
export const isShared = (entry: {operationId?: string}) => !!entry.operationId?.startsWith(shared);
/** The alert whose answer a shared entry carried over. */
export const sharedFrom = (entry: {operationId?: string}) => isShared(entry) ? entry.operationId!.slice(shared.length) : null;
export const answeredWith = (alert: Alert) => {
  const last = alert.coordination?.state === 'acknowledged' ? alert.coordination.history.findLast(entry => entry.kind === 'bulk-acknowledge') : undefined;
  return last?.operationId?.startsWith(shared) ? last.operationId.slice(shared.length) : null;
};

export function answers(state: State, outage: Outage): Answer[] {
  const active = (id: string | null | undefined): id is string => state.members.some(member => member.id === id && member.active);
  return outage.flatMap(({alert, title, opened, levelAt}): Answer[] => {
    const own = alert.coordination?.history.filter(entry => entry.kind === 'bulk-acknowledge' && !isShared(entry)) ?? [];
    const assigned = alert.coordination?.assignee;
    return [
      ...own.map(entry => ({at: Date.parse(entry.at), member: entry.actor, atWork: active(assigned) ? assigned : entry.actor, alert, title, incident: null, level: levelAt(Date.parse(entry.at))})),
      ...state.incidents.filter(incident => incident.state !== 'declared' && !incident.mergedInto && incident.alerts.includes(alert.id)).flatMap(incident => {
        const entry = acknowledgements(incident).at(-1), at = Date.parse(entry?.at ?? ''), atWork = incident.assignee ?? incident.commander;
        if (!(at >= opened) || !active(atWork)) return [];
        const member = active(entry?.actor) ? entry.actor : atWork;
        const linked = outage.filter(down => down.opened <= at && incident.alerts.includes(down.alert.id));
        return [{at, member, atWork, alert, title, incident, level: worstOf(linked.map(down => down.levelAt(at)))}];
      }),
    ].filter(answer => active(answer.member));
  });
}
/** The answer that covers this alert too: one given for something at least as bad. */
export const covering = (given: Answer[], down: Down, now: number) => given.find(answer => !worse(down.levelAt(now), answer.level));

/** An alert that left the answer of its outage, because it became worse or its person could not be told of it, waits for a later one. */
export const leftAnswer = ({coordination}: Alert) => coordination?.state === 'open' ? coordination.history.findLast(isShared)?.at ?? null : null;
const stillCounts = (alert: Alert, answer: Answer) => !(answer.at <= Date.parse(leftAnswer(alert) ?? ''));

/** Whether this person has an email rule for the alert, so that mail can tell them of it. */
export const mailed = (state: State, member: string, alert: Alert) => {
  const {contacts, rules} = memberNotificationRules(state, member);
  return rules.some(rule => rule.urgency === (alert.urgency ?? 'high') && contacts.find(contact => contact.id === rule.contact)?.type === 'email');
};
/** An answer covers an alert somebody was paged for before it was given, and a later one only if the person at work hears
 * of it. Otherwise that alert would be answered while nobody knows of it, so it pages. That its escalation has ended since
 * makes no difference. */
const heard = (state: State, alert: Alert, answer: Answer) => !alert.onCall || alert.onCall.state === 'stopped' || mailed(state, answer.atWork, alert)
  || alert.onCall.records.some(({state, contact, recordedAt}) => state === 'recorded' && contact && contact.type !== 'phone' && Date.parse(recordedAt!) <= answer.at);

const newlyAnswered = new WeakMap<State, Set<string>>();
/** The time an answered alert has in the due index, so that the next sweep checks its answer once. Nothing else is due then:
 * an alert that an earlier version counted as answered is never looked at. */
export const checkAnswerAt = '2000-01-01T00:00:00.000Z';
/** Alerts that this request gave an answer after they had been escalated. The next sweep looks whether anybody was told of them. */
export const answeredNow = (state: State) => [...newlyAnswered.get(state) ?? []];
export function markAnswered(state: State, alert: Alert) {
  if (!newlyAnswered.has(state)) newlyAnswered.set(state, new Set());
  newlyAnswered.get(state)!.add(alert.id);
}

const inIncident = (state: State, alert: Alert) => state.incidents.some(incident => incident.alerts.includes(alert.id));

/** One answer for one outage. Every workspace write gives it to the outage's other open alerts, including one that joined
 * since, and returns the alerts it covers; `given` marks those it covers from now on. A worse alert, and one in an
 * unanswered incident of its own, keeps paging. */
export function shareAnswers(state: State, now: number): {alert: Alert; answer: Answer; given: boolean}[] {
  const covered: ReturnType<typeof shareAnswers> = [];
  for (const outage of outages(state)) {
    if (outage.length < 2 || outage.every(down => down.ended !== null)) continue;
    const given = answers(state, outage);
    if (given.length) for (const down of outage) {
      const {alert} = down, answer = covering(given.filter(answer => answer.alert.id === alert.id || stillCounts(alert, answer) && (inIncident(state, alert) || heard(state, alert, answer))), down, now);
      if (down.ended !== null || !answer || answer.alert.id === alert.id) continue;
      if (inIncident(state, alert)) {
        if (answer.incident?.alerts.includes(alert.id)) covered.push({alert, answer, given: false});
        continue;
      }
      const held = alert.coordination ??= {state: 'open', assignee: alert.owner, snoozeDue: null, history: []};
      if (held.state === 'acknowledged' || held.history.length >= 10000) continue;
      Object.assign(held, {state: 'acknowledged', assignee: answer.atWork, snoozeDue: null});
      held.history.push({id: crypto.randomUUID(), at: new Date(now).toISOString(), actor: answer.member, kind: 'bulk-acknowledge',
        operationId: shared + answer.alert.id, text: `Answered together with “${answer.title}”, as one outage`});
      covered.push({alert, answer, given: true});
    }
  }
  return covered;
}

/** Where a new alert of an outage belongs instead of an incident of its own: the incident whose answer covers it, or the
 * one still waiting for an answer. */
export function sharedIncident(state: State, alert: Alert, now: number): Incident | null {
  const outage = outageOf(outages(state), alert), own = outage?.find(down => down.alert === alert);
  if (!outage || !own || outage.length < 2) return null;
  const others = outage.filter(down => down !== own && down.ended === null).map(down => down.alert.id);
  const open = state.incidents.filter(incident => incident.state !== 'resolved' && !incident.mergedInto && !incident.sourceRecovery && !incident.manualPage &&
    incident.service === alert.service && incident.timeline.length < 10000 && incident.alerts.some(id => others.includes(id)));
  const answer = answers(state, outage).find(row => row.incident && open.includes(row.incident) && stillCounts(alert, row) && !worse(own.levelAt(now), row.level) && mailed(state, row.atWork, alert));
  return answer?.incident ?? open.find(incident => incident.state === 'declared') ?? null;
}
export const joinedKind = 'alert-joined';
export const joinedId = (alert: Alert) => joinedKind + ':' + alert.id;
const unseenKind = 'alert-unseen', unseenId = (alert: Alert, answeredAt: string) => `${unseenKind}:${alert.id}:${answeredAt}`;
/** Whether the person who acknowledged this incident then had opened it before the alert joined. */
export const wasUnseen = (incident: Incident, alert: Alert, answeredAt: string) => incident.timeline.some(entry => entry.id === unseenId(alert, answeredAt));
/** Notes which alerts joined in the last `changes` changes of an incident: whoever acknowledges it as it was before them has
 * not seen those. Each join is a change of its own, so among a few more this names every one of them. */
export function noteUnseen(state: State, incident: Incident, changes: number, actor: string, at: string) {
  const joined = new Set(incident.timeline.filter(entry => entry.kind === joinedKind).slice(-changes).map(entry => entry.id));
  for (const alert of state.alerts) if (joined.has(joinedId(alert)) && incident.alerts.includes(alert.id))
    incident.timeline.push({id: unseenId(alert, at), at, actor, kind: unseenKind,
      text: `${state.events.find(event => event.id === alert.events[0])!.title} joined after this incident was opened to answer it, so Oncall makes sure that the person who answered hears of it`});
}

const released = new WeakMap<State, Set<string>>();
/** Whether this request took the alert out of a shared answer, so its raise may page. */
export const wasReleased = (state: State, alert: Alert) => !!released.get(state)?.has(alert.id);
/** Takes an alert out of the answer of its outage. Null when it has none, or an answer of its own. */
function leaveAnswer(state: State, alert: Alert, at: string, why: string): {incident: Incident | null} | null {
  const incident = state.incidents.find(row => !row.mergedInto && row.alerts.includes(alert.id)) ?? null;
  if (incident) {
    // Only an alert that joined by itself leaves again; one a person linked stays with their incident.
    if (incident.state === 'declared' || !incident.timeline.some(entry => entry.id === joinedId(alert))) return null;
    incident.alerts = incident.alerts.filter(id => id !== alert.id);
    incident.revision++;
  } else if (answeredWith(alert)) alert.coordination!.state = 'open';
  else return null;
  state.audit.push({id: crypto.randomUUID(), at, actor: 'system:on-call', kind: 'alert-answer-ended', text: `Alert ${alert.id} (${alert.key}) ${why} and pages again`});
  return {incident};
}
/** A later trigger made an alert worse than what was answered for it. The shared answer no longer covers it. */
export function releaseWorse(state: State, alert: Alert, at: string) {
  const outage = outageOf(outages(state), alert), own = outage?.find(down => down.alert === alert);
  if (!outage || !own || covering(answers(state, outage), own, Date.parse(at)) || !leaveAnswer(state, alert, at, 'became worse than the alert it was answered with')) return;
  if (!released.has(state)) released.set(state, new Set());
  released.get(state)!.add(alert.id);
}
export const pagesAgainText = 'Pages again: the person who answered this outage could not be told of this alert';
/** Whoever answered the outage could not be told of this alert, and nobody else was. Only an answer from now on covers it:
 * the entry says when that began. */
export function releaseUntold(state: State, alert: Alert, member: string, at: string): boolean {
  const answered = answeredWith(alert), left = leaveAnswer(state, alert, at, 'could not be told to the person who answered its outage');
  if (!left) return false;
  const held = alert.coordination ??= {state: 'open', assignee: null, snoozeDue: null, history: []};
  held.assignee = null;
  held.history.push({id: crypto.randomUUID(), at, actor: member, kind: 'bulk-acknowledge', operationId: shared + (left.incident ? left.incident.alerts[0] : answered), text: pagesAgainText});
  return true;
}

/** Alerts of a service without the setting that would have been one outage under the suggested one. */
export function wouldPageTogether(state: State, service: Service, alert: Alert): Outage | undefined {
  if (service.pageTogether) return undefined;
  const suggested = {...service, pageTogether: {minutes: suggestedMinutes, since: new Date(0).toISOString()}};
  const outage = outageOf(outageHistory({...state, services: [suggested]}), alert);
  return outage && outage.length > 1 ? outage : undefined;
}
