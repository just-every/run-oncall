import {fail, text, type Entry, type Member, type Service, type State} from '../family/response-operations/domain.ts';

export function templateDecision(state: State, service: Service) {
  if (!service.templateDelegation) return;
  return state.audit.findLast(entry => entry.id === service.templateDelegation && entry.kind === 'template-delegate' &&
    entry.checklistService === service.id && entry.checklistAgent);
}

export function removeServiceDelegation(state: State, entry: Entry) {
  if (entry.kind !== 'template-delegate' && entry.kind !== 'grouping-delegate') return;
  const service = state.services.find(row => row.id === entry.checklistService);
  const field = entry.kind === 'grouping-delegate' ? 'groupingDelegation' : 'templateDelegation';
  if (service?.[field] === entry.id) delete service[field];
}

const delegationText = (service: string, agent: string | null) =>
  `Service ${service}: ${agent ? 'Delegated' : 'Withdrew'} incident template publication for future declarations`;

export const groupingText = (service: string, agent: string | null, whole = false) =>
  `Service ${service}: ${agent ? 'Delegated' : 'Withdrew'} alert grouping` + (whole ? ' including whole incident merges' : '');

export function designateServiceAgent(state: State, admin: Member, service: Service, kind: 'grouping-delegate' | 'template-delegate', agent: string | null, at: string, whole = false) {
  const grouping = kind === 'grouping-delegate';
  const field = grouping ? 'groupingDelegation' : 'templateDelegation';
  if (agent?.startsWith('oncall-client:')) {
    const client = state.apiClients?.find(row => 'oncall-client:' + row.id === agent);
    if (!client?.active || client.owner !== admin.id || !client.permissions.includes(grouping ? 'grouping:write' : 'templates:write') ||
        grouping && !client.permissions.includes('incidents:read') ||
        !client.services.includes(service.id)) fail('Choose a sponsored agent with the required permissions for this service', 403);
  }
  if (!agent && !service[field]) fail('No service delegation to withdraw', 409);
  const entry: Entry = {id: crypto.randomUUID(), actor: admin.id, at, kind,
    checklistService: service.id, checklistAgent: agent, ...(whole ? {wholeMerge:true} : {}),
    text: grouping ? groupingText(service.id, agent, whole) : delegationText(service.id, agent)};
  state.audit.push(entry);
  if (agent) service[field] = entry.id;
  else delete service[field];
  return entry;
}

/** A later grant to the same agent must never revive a pending approval. */
export function requirePublisher(state: State, service: Service, actor: Member, delegation: unknown) {
  const decision = templateDecision(state, service);
  if (!actor.machine || !actor.agent || !decision || decision.actor !== actor.agent.sponsor ||
      decision.checklistAgent !== actor.agent.agent.id || decision.id !== delegation ||
      !state.members.some(row => row.id === decision.actor && row.active && row.role === 'admin'))
    fail('A current administrator must delegate template publication for this service', 403);
  return decision;
}

/** Resolve the decision in force at each publication, including equal timestamps. */
export function publicationHistory(state: State) {
  const latest = new Map<string, Entry>();
  const publications = new Map<string, {entry: Entry; decision?: Entry}>();
  const key = (by: string, at: string, description: string) => JSON.stringify([by, at, description]);
  for (const entry of state.audit) {
    if (entry.kind === 'template-delegate') {
      const service = entry.checklistService!, agent = entry.checklistAgent!;
      if (Object.keys(entry).length !== 7 || !state.services.some(row => row.id === service) ||
          !state.members.some(member => member.id === entry.actor) ||
          (agent === null ? !latest.has(service) : text(agent, 'Template agent', 200) !== agent) ||
          entry.text !== delegationText(service, agent) || agent?.startsWith('oncall-client:') &&
          !state.apiClients?.some(client => 'oncall-client:' + client.id === agent && client.owner === entry.actor))
        fail('Invalid template delegation');
      if (agent) latest.set(service, entry);
      else latest.delete(service);
    } else if (entry.kind === 'service-template') {
      const identity = key(entry.actor, entry.at, entry.text);
      if (publications.has(identity)) fail('Duplicate template publication audit');
      const decision = entry.metadata ? latest.get(entry.checklistService!) : undefined;
      if (entry.metadata) {
        if (!decision || Object.keys(entry).length !== 7 || Object.keys(entry.metadata).length !== 1 ||
            Date.parse(decision.at) > Date.parse(entry.at)) fail('Invalid template publication audit');
      }
      publications.set(identity, {entry, decision});
    }
  }
  for (const service of state.services) {
    if (service.templateDelegation !== undefined && service.templateDelegation !== latest.get(service.id)?.id)
      fail('Invalid active template delegation');
  }
  return {publications, key};
}

export function templateView(state: State, service: Service, member: Member, agent: string) {
  const decision = templateDecision(state, service);
  const template = service.incidentTemplates?.at(-1) ?? null;
  return {service: service.id, baseVersion: template?.version ?? 0, template,
    delegation: member.role === 'admin' && decision?.actor === member.id && decision.checklistAgent === agent ? decision.id : null};
}
