import { removeServiceDelegation } from './template-access.ts';
import { coversCommand, currentCommand } from './checklist-command.ts';
import type { Entry, Incident, Service, State } from '../family/response-operations/domain.ts';
import { incidentWithinServices } from './scope.ts';

// Service records hold only live references. The decisions themselves stay in
// the installation's ordered audit, including after withdrawal and restore.
export function standingDecision(state: State, service: Service, sponsor: string) {
  const active = service.checklistStanding;
  if (!active?.length) return;
  return state.audit.findLast(row => row.kind === 'checklist-standing' && row.actor === sponsor &&
    row.checklistService === service.id && active.includes(row.id));
}

export function acceptsStanding(state: State, incident: Incident) {
  if (!incident.template?.checklist.length || !incident.commander || incident.mergedInto || incident.splitFrom ||
    incident.state === 'resolved' || incident.timeline.some(row => row.kind === 'checklist-delegate') ||
    !incidentWithinServices(state, incident, [incident.service])) return false;
  const command = currentCommand(incident);
  return !!command && (command.member === undefined || command.member === incident.commander);
}

export function checklistDecision(state: State, incident: Incident): Entry | undefined {
  if (!incident.commander || !incident.checklistDelegation) return;
  const local = incident.timeline.find(row => row.id === incident.checklistDelegation);
  if (local) return local.kind === 'checklist-delegate' ? local : undefined;
  const service = state.services.find(row => row.id === incident.service);
  if (!service || !acceptsStanding(state, incident)) return;
  const decision = standingDecision(state, service, incident.commander);
  if (decision?.id === incident.checklistDelegation && coversCommand(decision, currentCommand(incident))) return decision;
}

// Bind on the first command only. Returning after a transfer or timeout must
// never silently revive the prior lead's access on the same incident.
export function applyStandingOnFirstCommand(state: State, incident: Incident) {
  if (!incident.commander || !incident.template?.checklist.length) return;
  const command = currentCommand(incident);
  if (!command?.first || command.entry !== incident.timeline.at(-1) || command.member !== incident.commander) return;
  const service = state.services.find(row => row.id === incident.service);
  const decision = service && standingDecision(state, service, incident.commander);
  if (decision && acceptsStanding(state, incident)) incident.checklistDelegation = decision.id;
}

export function removeStanding(state: State, decision: Entry, replacement?: string) {
  const service = state.services.find(row => row.id === decision.checklistService);
  if (!service?.checklistStanding?.includes(decision.id)) return;
  service.checklistStanding = service.checklistStanding.filter(id => id !== decision.id);
  if (!service.checklistStanding.length) delete service.checklistStanding;
  for (const incident of state.incidents) {
    if (incident.checklistDelegation !== decision.id) continue;
    if (replacement && acceptsStanding(state, incident)) incident.checklistDelegation = replacement;
    else delete incident.checklistDelegation;
    incident.revision++;
  }
}

export function revokeClientStanding(state: State, client: string) {
  for (const entry of state.audit) {
    if (entry.checklistAgent !== 'oncall-client:' + client) continue;
    if (entry.kind === 'checklist-standing') removeStanding(state, entry);
    removeServiceDelegation(state, entry);
  }
}
