import type {Alert, Incident, State} from '../family/response-operations/domain.ts';

/** A page somebody asked for is an ordinary alert linked to its incident. The
 * same engine, mail path, quiet rules and stops therefore apply to it. */
export const pageSource = 'page:incident';
export const isPageAlert = (alert: Pick<Alert, 'source'>) => alert.source === pageSource;
/** The generation keeps who asked, so a page without its agent's retained authority never sends. */
export const isAgentPage = (alert: Pick<Alert, 'source' | 'generation'>) => isPageAlert(alert) && alert.generation.startsWith('agent:');
/** Custody key for the asking agent's principal. */
export const pageCustody = (alert: string) => 'page:' + alert;
/** The alerts a monitoring source opened. A page is not evidence about a service. */
export function sourceAlertIds(state: State, incident: Incident) {
  const pages = new Set(state.alerts.filter(isPageAlert).map(alert => alert.id));
  return incident.alerts.filter(id => !pages.has(id));
}
