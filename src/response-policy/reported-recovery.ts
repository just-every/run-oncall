import type {Alert, Event, Incident, State} from '../family/response-operations/domain.ts';
import {isPageAlert} from '../manual-pages/page-alert.ts';
import {latestRecovery} from './receipts.ts';

type Held = Pick<State, 'alerts' | 'events'>;
const alertPath = (alert: Alert) => '/alerts/' + encodeURIComponent(alert.id);
export const alertAddress = (origin: string, alert: Alert) => new URL(alertPath(alert), origin).href;

/** The recovery that every monitored alert of this incident reported itself, while nothing since contradicts it. */
export function reportedRecovery(state: Held, incident: Incident): {event: Event; alert: Alert} | undefined {
  if (!incident.sourceRecovery) return;
  const linked = state.alerts.filter(alert => incident.alerts.includes(alert.id));
  if (linked.some(alert => alert.state !== 'recovered')) return;
  // Closing a page says nothing about the service, so only the monitored alerts count.
  const monitored = linked.filter(alert => !isPageAlert(alert));
  const event = latestRecovery(state, monitored), alert = event && monitored.find(row => row.events.includes(event.id));
  if (!event || !alert || monitored.some(row => !latestRecovery(state, [row]))) return;
  // The same monitor may have failed again since, or a person may have found that the problem was not over.
  if (state.alerts.some(row => row.state === 'active' && monitored.some(own => own.source === row.source && own.service === row.service && own.key === row.key))) return;
  if (incident.timeline.some(entry => entry.lifecycle?.from === 'recovered' && entry.lifecycle.to === 'mitigating' && Date.parse(entry.at) >= Date.parse(event.acceptedAt))) return;
  return {event, alert};
}

/** The linked alert whose own reported recovery is the retained evidence, when no person linked something else. */
export const evidenceAlert = (state: Held, incident: Incident) => incident.recovery ? state.alerts.find(alert =>
  incident.alerts.includes(alert.id) && !isPageAlert(alert) && new URL(incident.recovery).pathname === alertPath(alert) && latestRecovery(state, [alert])) : undefined;
