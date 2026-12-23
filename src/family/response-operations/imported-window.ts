import type {Alert, Event, Policy, State} from './domain.ts';
import {personEndedAt} from '../../ended-by-person.ts';

/** A maintenance window the PagerDuty import carried over. PagerDuty only holds alerts inside it, so outside it the rule
 * matches nothing and its author is nobody's recipient. The saved ID names its origin. Once a person gives the rule another
 * job, such as grouping, that person also chose its owner and it routes like any other windowed rule. */
export const importedWindow = (policy: Policy | undefined): policy is Policy & {suppressionWindow: {start: string; end: string}} =>
  !!policy?.suppressionWindow && policy.id.startsWith('pagerduty:') && !policy.correlation && !policy.transformation && !policy.workflow;
export const insideWindow = (window: {start: string; end: string}, at: number) => at >= Date.parse(window.start) && at < Date.parse(window.end);
export const heldByImportedWindow = (event: Event) => event.decision.action === 'suppress' &&
  importedWindow(event.routingSnapshot.policies.find(policy => policy.id === event.decision.policy));

const ruleOf = (event: Event) => event.routingSnapshot.policies.find(policy => policy.id === event.decision.policy);
/** Held for a time by maintenance, whoever set it. */
export const heldByWindow = (event: Event | undefined) => event?.decision.action === 'suppress' && !!ruleOf(event)?.suppressionWindow;
/** Held for a time by maintenance or as a flapping repeat. */
const heldForNow = (event: Event) => heldByWindow(event) || event.decision.action === 'suppress' && !!event.decision.correlation?.held;

/** The event that puts an alert before the people on call: its first, or the first after whatever held it for a time. */
export function openingEvent(state: Pick<State, 'events'>, alert: Alert): Event | undefined {
  const read = (id: string) => state.events.find(event => event.id === id), first = read(alert.events[0]);
  if (!first || !heldForNow(first)) return first;
  return alert.events.map(read).find(event => event?.intent === 'trigger' && !heldForNow(event)) ?? first;
}

const lastTrigger = (state: Pick<State, 'events'>, alert: Alert) => alert.events.map(id => state.events.find(event => event.id === id)).findLast(event => event?.intent === 'trigger');
/** The maintenance that still holds this alert's latest signal: its end, `null` for none, or `Infinity` for a rule without an end. */
function heldUntil(state: Pick<State, 'policies'>, event: Event, now: number): number | null {
  let until: number | null = null;
  // One window can follow another. Each turn passes the end of at least one, so there are no more turns than rules.
  for (let turn = 0; turn <= state.policies.length; turn++) {
    const at = until ?? now, rule = state.policies.find(policy => policy.service === event.service && (policy.severity === '*' || policy.severity === event.severity) &&
      (!importedWindow(policy) || insideWindow(policy.suppressionWindow, at)));
    if (rule?.action !== 'suppress') break;
    if (!rule.suppressionWindow) return Infinity;
    if (!insideWindow(rule.suppressionWindow, at)) break;
    until = Date.parse(rule.suppressionWindow.end);
  }
  return until;
}
const waiting = (state: Pick<State, 'events' | 'incidents'>, alert: Alert) => {
  const last = alert.state === 'active' && alert.suppressed && alert.service !== null && personEndedAt(state, alert) === null ? lastTrigger(state, alert) : undefined;
  return heldByWindow(last) ? last : undefined;
};
/** Open alerts that maintenance holds, with the time it ends: at once where somebody ended it early. A window that ran out
 * before this version took over has no entry, so nobody is woken for it. */
export function windowDue(state: State, now: number) {
  if (!state.alerts.some(alert => alert.suppressed)) return [];
  return state.alerts.flatMap(alert => {
    const last = waiting(state, alert), until = last ? heldUntil(state, last, now) : null;
    if (!last || until === Infinity) return [];
    if (until === null) return Date.parse(ruleOf(last)!.suppressionWindow!.end) > now ? [{alert: alert.id, at: new Date(now).toISOString()}] : [];
    return [{alert: alert.id, at: new Date(until).toISOString()}];
  });
}
/** The latest signal of an alert whose maintenance is over with no all-clear since. */
export const outlivedWindow = (state: State, alert: Alert, now: number) => {
  const last = waiting(state, alert);
  return last && heldUntil(state, last, now) === null ? last : undefined;
};
