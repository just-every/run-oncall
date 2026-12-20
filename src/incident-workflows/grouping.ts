import {fail, Fault, text, type Entry, type Incident, type Member, type State} from '../family/response-operations/domain.ts';
import {incidentWithinServices} from './scope.ts';
import {groupingText} from './template-access.ts';

export type Reference = {id: string; revision: number};
export type Grouping = {
  service: string; delegation: string; incident: string; revision: number;
  alerts: Reference[]; reason: string;
} & ({type: 'merge-incidents'; source: Reference} | {type: 'split-incident'; title: string; summary: string});

export function groupingDecision(state: State, service: string) {
  const id = state.services.find(row => row.id === service)?.groupingDelegation;
  return id === undefined ? undefined : state.audit.find(row => row.id === id && row.kind === 'grouping-delegate' && row.checklistService === service);
}

export function groupingIncident(state: State, service: string, id: unknown) {
  const record = state.incidents.find(row => row.id === id);
  if (!record || !incidentWithinServices(state, record, [service], true)) fail('Incident unavailable in this service', 404);
  return record;
}

export function groupingAlert(state: State, service: string, id: unknown) {
  const alert = state.alerts.find(row => row.id === id && row.service === service);
  if (!alert) fail('Alert unavailable in this service', 404);
  return {id: alert.id, revision: alert.revision ?? 1};
}

export function groupingConflict(kind: string, row: Reference, problem: string): never {
  throw new Fault(409, problem, {kind, id:row.id, current_revision:row.revision, problem,
    next:'Inspect oncall.incidents.grouping and review the current records before using a fresh key.'});
}

// Resolve the entire scope before returning any conflict details. On replay the
// original revisions have been consumed, but authority must still hold today.
export function prepareGrouping(state: State, actor: Member, input: Grouping, replay = false) {
  const decision = groupingDecision(state, input.service);
  const client = actor.agent?.client && state.apiClients?.find(row => row.id === actor.agent?.client);
  if (!actor.machine || !actor.agent || !decision || !decision.checklistAgent || decision.id !== input.delegation ||
      decision.actor !== actor.agent.sponsor || decision.checklistAgent !== actor.agent.agent.id ||
      !state.members.some(row => row.id === decision.actor && row.role === 'admin' && row.active) ||
      actor.agent.client && (!client || !client.services.includes(input.service) ||
        !client.permissions.includes('incidents:read') || !client.permissions.includes('grouping:write')))
    fail('The current administrator must delegate grouping for this service', 403);
  const incident = groupingIncident(state, input.service, input.incident);
  const source = input.type === 'merge-incidents' ? groupingIncident(state, input.service, input.source.id) : incident;
  if (!Array.isArray(input.alerts) || !input.alerts.length || input.alerts.length > 200 ||
      new Set(input.alerts.map(row => row.id)).size !== input.alerts.length ||
      input.type === 'merge-incidents' && source === incident) fail('Choose distinct records');
  const alerts = input.alerts.map(row => groupingAlert(state, input.service, row.id));
  if (!replay) {
    const check = (row: Incident, revision: number) => {
      if (row.mergedInto) groupingConflict('incident', row, 'Retained alias. Inspect its current target.');
      if (row.state === 'resolved') groupingConflict('incident', row, 'Resolved incident. Choose an open incident.');
      if (row.revision !== revision) groupingConflict('incident', row, 'Incident changed.');
    };
    check(incident, input.revision);
    if (input.type === 'merge-incidents') check(source, input.source.revision);
    if (input.type === 'merge-incidents' && source.alerts.length !== alerts.length ||
        alerts.some(row => !source.alerts.includes(row.id)))
      groupingConflict('incident', source, 'Review the exact alerts linked to the source.');
    alerts.forEach((row, index) => {
      if (row.revision !== input.alerts[index].revision) groupingConflict('alert', row, 'Alert changed.');
    });
    text(input.reason, 'Reason', 3000);
    if (input.type === 'split-incident') {
      text(input.title, 'Title', 300);
      text(input.summary, 'Impact summary', 3000);
    }
  }
  const common = {type:input.type, incident:incident.id, revision:input.revision, reason:input.reason};
  const command = input.type === 'merge-incidents' ? {...common, sources:[input.source]} :
    {...common, alerts:alerts.map(row => row.id), title:input.title, summary:input.summary};
  return {incident, source, command, decision};
}

// Restore validates historical sponsorship in audit order. A restored service
// loses the live pointer even when its entire decision history is retained.
export function groupingHistory(state: State) {
  const latest = new Map<string, Entry>();
  const receipts = new Map<string, string>();
  for (const row of state.audit) {
    if (row.kind === 'grouping-delegate') {
      const service = row.checklistService!, agent = row.checklistAgent!;
      if (Object.keys(row).length !== 7 || !state.services.some(item => item.id === service) ||
          !state.members.some(member => member.id === row.actor) || row.text !== groupingText(service, agent) ||
          (agent === null ? !latest.has(service) : text(agent, 'Agent', 200) !== agent) ||
          agent?.startsWith('oncall-client:') && !state.apiClients?.some(client => 'oncall-client:' + client.id === agent &&
            client.owner === row.actor && client.services.includes(service) && client.permissions.includes('incidents:read') &&
            client.permissions.includes('grouping:write'))) fail('Invalid grouping designation');
      if (agent) latest.set(service, row);
      else latest.delete(service);
    }
    if (!['merge-incidents','split-incident'].includes(row.kind)) continue;
    const agent = row.metadata?.agent, saved = row.grouping;
    if (!agent && saved === undefined) continue;
    const decision = saved && state.audit.find(entry => entry.id === saved.delegation);
    if (!agent || !decision || !saved || Object.keys(saved).sort().join(',') !== 'delegation,sourceRevision,targetRevision' ||
        ![saved.sourceRevision,saved.targetRevision].every(n => Number.isSafeInteger(n) && n > 0) ||
        !row.operationId || receipts.has(row.operationId) || latest.get(decision.checklistService!) !== decision ||
        agent.sponsor !== decision.actor || agent.agent.id !== decision.checklistAgent || Date.parse(decision.at) > Date.parse(row.at))
      fail('Invalid grouping receipt');
    receipts.set(row.operationId, decision.checklistService!);
  }
  for (const service of state.services) {
    if (service.groupingDelegation !== undefined && latest.get(service.id)?.id !== service.groupingDelegation)
      fail('Invalid active grouping delegation');
  }
  return receipts;
}
