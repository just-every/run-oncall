import {admit, authority, fail, type Alert, type Incident, type Member, type State} from '../family/response-operations/domain.ts';
import {finishResponseAdmission} from '../response-policy/model.ts';
import {stopOnCall} from '../family/response-operations/on-call-notifications/model.ts';
import {isPageAlert, pageSource} from './page-alert.ts';

/** The page this incident still holds. An acknowledgment or resolution closes it. */
export const openPage = (state: State, incident: Incident) =>
  state.alerts.findLast(alert => isPageAlert(alert) && alert.state === 'active' && incident.alerts.includes(alert.id));

function signal(alert: Pick<Alert, 'service' | 'environment' | 'key' | 'generation'>, incident: Incident, intent: 'trigger' | 'recover', at: string) {
  // Asked-for pages are high urgency unless the incident itself was set low.
  // The service's own urgency rule still has the last word at admission.
  const severity = incident.urgency !== 'low' ? 'critical' : incident.severity === 'critical' ? 'warning' : incident.severity;
  return {source: pageSource, eventId: `${alert.key}:${alert.generation}:${intent}`, service: alert.service, environment: alert.environment,
    key: alert.key, generation: alert.generation, intent, severity, title: incident.title, observedAt: at, evidence: ''};
}

/** Raise the page as an alert. The caller starts its run and saves only a page that can go out. */
export function pageCommand(state: State, actor: Member, input: any, at: string): Incident {
  authority(state, actor);
  const incident = state.incidents.find(row => row.id === input.incident);
  if (!incident) fail('Unknown incident', 404);
  if (incident.mergedInto) fail('This incident was merged. Page from the incident it was merged into', 409);
  if (incident.state !== 'declared') fail('This incident is already acknowledged. A page goes out only while nobody has acknowledged it', 409);
  const prior = openPage(state, incident);
  if (prior) closePage(state, incident, prior, at);
  const service = state.services.find(row => row.id === incident.service)!;
  const pages = state.alerts.filter(alert => isPageAlert(alert) && alert.key === incident.id).length;
  const admitted = admit(state, signal({service: service.id, environment: service.environment, key: incident.id,
    generation: `${actor.agent ? 'agent' : 'person'}:${pages + 1}`}, incident, 'trigger', at), at);
  const alert = state.alerts.find(row => row.id === admitted.alert)!;
  if (incident.sourceRecovery) {
    (incident.sourceRecoveryHistory ??= []).push({...incident.sourceRecovery, alerts: [...incident.alerts]});
    delete incident.sourceRecovery;
  }
  // Linked before admission finishes, so no response policy declares a second incident.
  incident.alerts = [...incident.alerts, alert.id];
  finishResponseAdmission(state, alert, admitted.event, admitted.event.id);
  incident.revision++;
  incident.timeline.push({id: crypto.randomUUID(), at, actor: actor.id, kind: 'page',
    text: 'Asked Oncall to page the person on call. The backup is paged if nobody acknowledges.'});
  return incident;
}

function closePage(state: State, incident: Incident, alert: Alert, at: string) {
  stopOnCall(state, Date.parse(at));
  // Closing is bookkeeping: the run has already stopped. A full event store must not refuse an acknowledgment.
  if (state.events.length >= 10000) return;
  const {event} = admit(state, signal(alert, incident, 'recover', at), at);
  finishResponseAdmission(state, alert, event, event.id);
}

/** An answered incident has no page left to send. */
export function closeAnsweredPages(state: State, incident: Incident, at: string) {
  if (incident.state === 'declared' || incident.mergedInto) return;
  for (const alert of state.alerts) if (isPageAlert(alert) && alert.state === 'active' && incident.alerts.includes(alert.id))
    closePage(state, incident, alert, at);
}
