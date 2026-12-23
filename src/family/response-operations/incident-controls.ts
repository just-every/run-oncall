import { fail, link, text, type Incident, type Member, type State } from './domain.ts';
import { alertAddress, reportedRecovery } from '../../response-policy/reported-recovery.ts';

/** What a person links always wins. Without a link the sources' own report is the evidence, and nothing else is. */
export function recoveryEvidence(state: State, incident: Incident, supplied: unknown, origin?: string): {url: string; reported?: string} {
  const url = link(supplied);
  if (url) return {url};
  const report = origin ? reportedRecovery(state, incident) : undefined;
  if (!report) fail('Recovery evidence URL is required. No monitoring source reports this incident as recovered');
  return {url: alertAddress(origin!, report.alert), reported: `The monitoring source reported recovery at ${report.event.acceptedAt}`};
}

export function incidentAssignee(i: Incident): string | null {
  return i.assignee === undefined ? i.commander : i.assignee;
}
export const incidentUrgency = (i: Incident) => i.urgency ?? (i.severity === 'critical' ? 'high' : 'low');
export const incidentUpdated = (i: Incident) => new Date(i.timeline.at(-1)?.at ?? i.createdAt).toISOString();
export const isResponseChange = (type: string) => ['assign-role', 'reassign', 'set-priority', 'set-urgency', 'set-severity'].includes(type);

export function incidentControl(state: State, actor: Member, i: Incident, input: any, at: string, origin?: string): boolean {
  if (!isResponseChange(input.type) && !['bulk-acknowledge', 'bulk-resolve'].includes(input.type)) return false;
  const previousState=i.state;
  let description: string;
  const required = ['bulk-acknowledge', 'bulk-resolve'].includes(input.type) || input.type === 'set-urgency' && incidentUrgency(i) === 'high' && input.urgency === 'low';
  const reason = required ? text(input.reason, 'Reason', 3000) : input.reason === undefined || input.reason === '' ? '' : text(input.reason, 'Reason', 3000);
  const suffix = reason ? `: ${reason}` : '';
  if (input.type === 'assign-role' || input.type === 'reassign') {
    const role = input.type === 'reassign' ? 'assignee' : input.role;
    if (!['commander', 'scribe', 'communications', 'assignee'].includes(role)) fail('Unknown response role');
    const member = input.member === null ? null : state.members.find(m => m.id === input.member && m.active && ["admin", "responder"].includes(m.role));
    if (input.member !== null && !member) fail('Choose an active responder');
    const old = (i as any)[role] ?? (role === 'assignee' ? incidentAssignee(i) : null);
    if (old === (member?.id ?? null)) return true;
    if (role === 'commander') delete i.checklistDelegation;
    (i as any)[role] = member?.id ?? null;
    description = `${role}: ${state.members.find(m => m.id === old)?.name ?? 'Unassigned'} → ${member?.name ?? 'Unassigned'}${suffix}`;
  } else if (input.type === 'set-priority') {
    if (input.priority !== null && !['P1', 'P2', 'P3', 'P4', 'P5'].includes(input.priority)) fail('Invalid priority');
    if ((i.priority ?? null) === input.priority) return true;
    description = `Priority: ${i.priority ?? 'unset'} → ${input.priority ?? 'unset'}${suffix}`;
    i.priority = input.priority;
  } else if (input.type === 'set-urgency') {
    if (!['high', 'low'].includes(input.urgency)) fail('Invalid urgency');
    if (incidentUrgency(i) === input.urgency) return true;
    description = `Urgency: ${incidentUrgency(i)} → ${input.urgency}${suffix}`;
    i.urgency = input.urgency;
  } else if (input.type === 'set-severity') {
    if (!['critical', 'warning', 'info'].includes(input.severity)) fail('Invalid severity');
    if (i.severity === input.severity) return true;
    description = `Severity: ${i.severity} → ${input.severity}${suffix}`;
    // A lower severity must not silently lower the independent urgency.
    i.urgency = incidentUrgency(i);
    i.severity = input.severity;
  } else if (input.type === 'bulk-acknowledge') {
    if (i.state !== 'declared') fail(`Cannot acknowledge an incident in ${i.state} state`, 409);
    i.state = 'acknowledged';
    i.assignee = actor.id;
    if (!i.commander) i.commander = actor.id;
    description = `declared → acknowledged${suffix}`;
  } else {
    if (i.state === 'resolved') fail('Incident is already resolved', 409);
    const evidence = recoveryEvidence(state, i, input.evidence, origin);
    i.recovery = evidence.url;
    i.state = 'resolved';
    description = evidence.reported ? `Resolved. ${evidence.reported}${suffix}` : `Resolved with human recovery attestation ${evidence.url}${suffix}`;
  }
  i.revision++;
  i.timeline.push({id: crypto.randomUUID(), at, actor: actor.id, kind: input.type, text: description,
    ...(input.type === 'assign-role' && input.role === 'commander' && i.template?.checklist.length ? {commander:i.commander} : {}),
    ...(['bulk-acknowledge','bulk-resolve'].includes(input.type)?{lifecycle:{from:previousState,to:i.state,...(input.type==='bulk-resolve'?{evidence:i.recovery}:{})}}:{}),
    ...(input.operationId ? {operationId: text(input.operationId, 'Operation ID', 100)} : {})});
  return true;
}

export function validateIncidentControls(i: any, members: Member[]) {
  for (const key of ['assignee', 'scribe', 'communications']) {
    if (i[key] !== undefined && i[key] !== null && !members.some(m => m.id === i[key])) fail('Invalid incident response role reference');
  }
  if (i.urgency !== undefined && !['high', 'low'].includes(i.urgency)) fail('Invalid incident urgency');
  if (i.priority !== undefined && i.priority !== null && !['P1', 'P2', 'P3', 'P4', 'P5'].includes(i.priority)) fail('Invalid incident priority');
}
