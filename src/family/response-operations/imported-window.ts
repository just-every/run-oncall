import type {Alert, Event, Policy, State} from './domain.ts';

/** A maintenance window the PagerDuty import carried over. PagerDuty only holds alerts inside it, so outside it the rule
 * matches nothing and its author is nobody's recipient. The saved ID names its origin. Once a person gives the rule another
 * job, such as grouping, that person also chose its owner and it routes like any other windowed rule. */
export const importedWindow = (policy: Policy | undefined): policy is Policy & {suppressionWindow: {start: string; end: string}} =>
  !!policy?.suppressionWindow && policy.id.startsWith('pagerduty:') && !policy.correlation && !policy.transformation && !policy.workflow;
export const insideWindow = (window: {start: string; end: string}, at: number) => at >= Date.parse(window.start) && at < Date.parse(window.end);
export const heldByImportedWindow = (event: Event) => event.decision.action === 'suppress' &&
  importedWindow(event.routingSnapshot.policies.find(policy => policy.id === event.decision.policy));

/** The event that puts an alert before the people on call: its first, or the first outside the imported window that held it. */
export function openingEvent(state: Pick<State, 'events'>, alert: Alert): Event | undefined {
  const read = (id: string) => state.events.find(event => event.id === id), first = read(alert.events[0]);
  if (!first || !heldByImportedWindow(first)) return first;
  return alert.events.map(read).find(event => event?.intent === 'trigger' && !heldByImportedWindow(event)) ?? first;
}
