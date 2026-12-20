import { designateServiceAgent, publicationHistory, requirePublisher } from './template-access.ts';
import { assignsCommand, commandHistory, coversCommand, currentCommand, type CommandPeriod } from './checklist-command.ts';
import { acceptsStanding, checklistDecision, standingDecision, removeStanding } from './checklist-standing.ts';
import { sameValue } from './relations.ts';
import { incidentWithinServices } from './scope.ts';
import { fail, text, type Entry, type Incident, type Member, type Service, type State } from '../family/response-operations/domain.ts';
import type { IncidentTemplate, TemplateCheck, TemplateSnapshot } from './types-template.ts';

export type { IncidentTemplate, TemplateSnapshot, TemplateCheck } from './types-template.ts';

const definitionFields = ['version', 'by', 'at', 'reason', 'severityWording', 'impactPrompt', 'incidentTypes', 'checklist'];

function templateFields(value: unknown) {
  return value && typeof value === 'object' && 'delegation' in value
    ? [...definitionFields, 'delegation', 'sponsor'] : definitionFields;
}

function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key)) ||
    Object.keys(value).some(key => !keys.includes(key))) fail('Invalid incident template fields');
  return value as Record<string, unknown>;
}
function bounded(value: unknown, label: string, max: number): string {
  const clean = text(value, label, max);
  if (clean !== value) fail(`${label} must not contain surrounding whitespace`);
  return clean;
}
function date(value: unknown): string {
  if (typeof value !== 'string' || value.length > 40 || !Number.isFinite(Date.parse(value))) fail('Invalid template timestamp');
  return value;
}
function integer(value: unknown, minimum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum) fail('Invalid template version or revision');
  return value as number;
}
function list(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(`Invalid template list (maximum ${max})`);
  return value;
}
function human(state: State, actor: Member, admin = false): Member {
  if (actor.machine) fail('Incident templates require a human session', 403);
  const current = state.members.find(member => member.id === actor.id && member.active);
  if (!current) fail('Access revoked', 401);
  if (current.role === 'viewer' || admin && current.role !== 'admin') fail('Insufficient role', 403);
  return current;
}

/** Strict structural validation also serves standalone handoff snapshots. */
export function validateIncidentTemplate(value: unknown): IncidentTemplate {
  const v = fields(value, templateFields(value));
  const wording = fields(v.severityWording, ['critical', 'warning', 'info']);
  const incidentTypes = list(v.incidentTypes, 20).map(type => bounded(type, 'Incident type', 100));
  if (new Set(incidentTypes).size !== incidentTypes.length) fail('Duplicate incident types');
  const checklist = list(v.checklist, 30).map(item => {
    const row = fields(item, ['id', 'text']);
    return {id: bounded(row.id, 'Checklist item ID', 100), text: bounded(row.text, 'Checklist item', 500)};
  });
  if (new Set(checklist.map(item => item.id)).size !== checklist.length) fail('Duplicate checklist item IDs');
  return {
    version: integer(v.version, 1), by: bounded(v.by, 'Template author', v.delegation === undefined ? 100 : 200), at: date(v.at),
    ...(v.delegation === undefined ? {} : {delegation: bounded(v.delegation, 'Template delegation', 100),
      sponsor: bounded(v.sponsor, 'Template sponsor', 100)}),
    reason: bounded(v.reason, 'Template reason', 3000),
    severityWording: {
      critical: bounded(wording.critical, 'Critical severity wording', 300),
      warning: bounded(wording.warning, 'Warning severity wording', 300),
      info: bounded(wording.info, 'Info severity wording', 300),
    },
    impactPrompt: bounded(v.impactPrompt, 'Impact prompt', 1000), incidentTypes, checklist,
  };
}

export const incidentTemplateAuditText = (service: Service, template: IncidentTemplate) =>
  `Service ${service.id} incident template v${template.version}: ${template.reason}`;

export function serviceDelegationCommand(state: State, actor: Member, command: unknown, at: string) {
  const admin = human(state, actor, true);
  const whole = !!command && typeof command === 'object' && 'wholeMerge' in command;
  const v = fields(command, ['type', 'service', 'workspaceRevision', 'agent', ...(whole ? ['wholeMerge'] : [])]);
  if (whole && (v.wholeMerge !== true || v.type !== 'grouping-delegate' || v.agent === null)) fail('Invalid whole merge designation');
  if (v.type !== 'template-delegate' && v.type !== 'grouping-delegate') fail('Unknown delegation command');
  if (integer(v.workspaceRevision, 0) !== state.revision) fail('Reload before changing service access', 409);
  const service = state.services.find(row => row.id === v.service);
  if (!service) fail('Unknown service', 404);
  return designateServiceAgent(state, admin, service, v.type, v.agent === null ? null : bounded(v.agent, 'Agent ID', 200), date(at), whole);
}

export function prepareIncidentTemplate(state: State, actor: Member, command: unknown, at: string) {
  if (!actor.machine) human(state, actor, true);
  const v = fields(command, ['type', 'service', 'baseVersion', 'severityWording', 'impactPrompt', 'incidentTypes', 'checklist', 'reason',
    ...(actor.machine ? ['delegation'] : [])]);
  if (v.type !== 'service-template') fail('Unknown template command');
  const service = state.services.find(row => row.id === v.service);
  if (!service) fail('Unknown service', 404);
  const decision = actor.machine ? requirePublisher(state, service, actor, v.delegation) : undefined;
  if (decision && Date.parse(at) < Date.parse(decision.at)) fail('Template publication predates delegation');
  integer(v.baseVersion, 0);
  const history = service.incidentTemplates;
  const previous = history?.at(-1);
  if (v.baseVersion !== (previous?.version ?? 0)) fail('Incident template changed; reload before publishing', 409);
  const template = validateIncidentTemplate({version: (previous?.version ?? 0) + 1, by: actor.id, at,
    ...(decision ? {delegation: decision.id, sponsor: decision.actor} : {}),
    reason: v.reason, severityWording: v.severityWording, impactPrompt: v.impactPrompt,
    incidentTypes: v.incidentTypes, checklist: v.checklist});
  if (previous && Date.parse(at) < Date.parse(previous.at)) fail('Template publication precedes its previous version');
  return {service, template};
}

export function publishIncidentTemplate(state: State, actor: Member, command: unknown, at: string): IncidentTemplate {
  const {service, template} = prepareIncidentTemplate(state, actor, command, at);
  (service.incidentTemplates ??= []).push(template);
  state.audit.push({id: crypto.randomUUID(), at, actor: actor.id, kind: 'service-template',
    ...(actor.machine ? {checklistService: service.id} : {}), text: incidentTemplateAuditText(service, template)});
  return template;
}

/** Freeze the definition once at human or automatic declaration; no template means no snapshot. */
export function instantiateIncidentTemplate(state: State, incident: Incident, incidentType?: unknown): void {
  if (incident.template !== undefined) fail('Incident template is already frozen', 409);
  const service = state.services.find(row => row.id === incident.service);
  if (!service) fail('Unknown service', 404);
  const template = service.incidentTemplates?.at(-1);
  if (incidentType === '') incidentType = undefined;
  if (!template) {
    if (incidentType !== undefined) fail('Service has no incident template');
    return;
  }
  if (incidentType !== undefined && (typeof incidentType !== 'string' || !template.incidentTypes.includes(incidentType))) fail('Unknown incident type for this template');
  if (Date.parse(template.at) > Date.parse(incident.createdAt)) fail('Template publication follows incident declaration');
  incident.template = {...structuredClone(template), service: service.id, incidentType: (incidentType as string | undefined) ?? null,
    checklist: template.checklist.map(item => ({...item, done: false, history: []}))};
}

export const templateCheckText = (template: TemplateSnapshot, item: {id: string; text: string}, done: boolean) =>
  `Template v${template.version} checklist ${item.id}: ${done ? 'completed' : 'reopened'} — ${item.text}`;
const checkAuditText = (incident: Incident, description: string) => `Incident ${incident.id}: ${description}`;

const delegateText = (agent: string | null) => agent === null
  ? 'Withdrew response checklist delegation' : 'Delegated response checklist updates';

function recordChange(state: State, incident: Incident, entry: Entry): Incident {
  incident.revision++;
  incident.timeline.push(entry);
  state.audit.push({...entry, text: checkAuditText(incident, entry.text)});
  return incident;
}

function checklistAgent(state: State, actor: Member, value: unknown, service: string, incident?: Incident) {
  const agent = value === null ? null : bounded(value, 'Agent ID', 200);
  if (agent?.startsWith('oncall-client:')) {
    const client = state.apiClients?.find(row => 'oncall-client:' + row.id === agent);
    if (!client?.active || client.owner !== actor.id || actor.role !== 'admin' ||
      !client.permissions.includes('incidents:write') || !client.services.includes(service) ||
      incident && !incidentWithinServices(state, incident, client.services))
      fail('Choose a sponsored client with access to this service', 403);
  }
  return agent;
}

const standingText = (service: string, agent: string | null) =>
  `Service ${service}: ${agent ? 'Delegated' : 'Withdrew'} continuing checklist updates while leading`;

export function standingChecklistCommand(state: State, actor: Member, command: unknown, at: string) {
  const current = human(state, actor);
  const fromIncident = Object.hasOwn(command as object, 'incident');
  const v = fields(command, ['type', 'service', 'workspaceRevision', 'agent', ...(fromIncident ? ['incident', 'revision'] : [])]);
  if (v.type !== 'checklist-standing') fail('Unknown checklist command');
  if (integer(v.workspaceRevision, 0) !== state.revision) fail('Workspace changed. Reload before changing delegation.', 409);
  const service = state.services.find(row => row.id === v.service);
  if (!service) fail('Unknown service', 404);
  const previous = standingDecision(state, service, current.id);
  if (fromIncident) {
    const incident = state.incidents.find(row => row.id === v.incident && row.service === service.id);
    if (!incident || incident.commander !== current.id) fail('Only the current lead can delegate here', 403);
    if (incident.revision !== integer(v.revision, 0) || incident.mergedInto || incident.state === 'resolved' ||
      !incident.template?.checklist.length) fail('Reload the open incident checklist', 409);
  } else if (v.agent !== null && current.role !== 'admin') fail('Choose this from an incident you lead', 403);
  const agent = checklistAgent(state, current, v.agent, service.id);
  if (!agent && !previous) fail('No continuing delegation to withdraw', 409);
  const id = crypto.randomUUID();
  const decision: Entry = {id, actor: current.id, at: date(at), kind: 'checklist-standing',
    checklistService: service.id, checklistAgent: agent, text: standingText(service.id, agent)};
  state.audit.push(decision);
  if (previous) removeStanding(state, previous, agent ? id : undefined);
  if (agent) {
    (service.checklistStanding ??= []).push(id);
    for (const incident of state.incidents) {
      if (incident.service !== service.id || incident.commander !== current.id ||
        !acceptsStanding(state, incident)) continue;
      const command = currentCommand(incident)!;
      if (!command.first) (decision.checklistCommands ??= []).push(command.entry.id);
      if (incident.checklistDelegation) continue;
      incident.checklistDelegation = id;
      incident.revision++;
    }
  }
  return decision;
}

/** Used before an approval is offered and again on the current write snapshot. */
export function checklistTarget(state: State, actor: Member, command: unknown) {
  const delegate = (command as {type?: string})?.type === 'checklist-delegate';
  const v = fields(command, ['type', 'incident', 'revision', ...(delegate ? ['agent'] : ['item', 'done'])]);
  if (!delegate && v.type !== 'template-check') fail('Unknown checklist command');
  const incident = state.incidents.find(row => row.id === v.incident);
  if (!incident) fail('Unknown incident', 404);
  if (incident.mergedInto) fail('Merged incident is an alias; open the canonical incident', 409);
  integer(v.revision, 0);
  if (v.revision !== incident.revision) fail('Incident changed. Reload before applying your edit.', 409);
  const decision = actor.machine ? checklistDecision(state, incident) : undefined;
  if (actor.machine) {
    if (delegate || !actor.agent || actor.agent.sponsor !== incident.commander ||
      !decision || decision.actor !== incident.commander ||
      decision.checklistAgent !== actor.agent.agent.id) fail('Only the commander’s designated agent may update this checklist', 403);
  } else if (incident.commander !== human(state, actor).id) fail('Only the current incident commander may change its response checklist', 403);
  if (incident.state === 'resolved') fail('Incident is already resolved', 409);
  const snapshot = incident.template;
  if (!snapshot?.checklist.length) fail('Incident has no frozen checklist', 409);
  if (delegate) {
    const agent = checklistAgent(state, actor, v.agent, incident.service, incident);
    return {incident, agent};
  }
  const item = snapshot.checklist.find(row => row.id === v.item);
  if (!item) fail('Unknown response checklist item');
  if (typeof v.done !== 'boolean') fail('Checklist completion must be boolean');
  return {incident, snapshot, item, decision, done: v.done};
}

export function checklistCommand(state: State, actor: Member, command: unknown, at: string): Incident {
  const target = checklistTarget(state, actor, command);
  const {incident} = target;
  date(at);
  const id = crypto.randomUUID();
  if (target.agent !== undefined) {
    if (Date.parse(at) < Date.parse(incident.createdAt)) fail('Delegation predates the incident');
    if (target.agent === null) delete incident.checklistDelegation;
    else incident.checklistDelegation = id;
    return recordChange(state, incident, {id, at, actor: actor.id, kind: 'checklist-delegate',
      checklistAgent: target.agent, text: delegateText(target.agent)});
  }
  const {snapshot, item, done, decision} = target;
  if (decision && Date.parse(at) < Date.parse(decision.at)) fail('Checklist change predates delegation');
  if (Date.parse(at) < Math.max(Date.parse(incident.createdAt), Date.parse(item.history.at(-1)?.at ?? incident.createdAt))) fail('Checklist change precedes its history');
  const check: TemplateCheck = {id, by: actor.id, at, done,
    ...(decision ? {sponsor: decision.actor, delegation: decision.id} : {})};
  if (decision?.kind === 'checklist-standing') {
    // The same service decision can cover many incidents. Also bind the
    // particular command period in which this agent recorded progress.
    const lead = currentCommand(incident)?.entry;
    if (!lead) fail('Missing checklist command history', 409);
    check.commandEntry = lead.id;
  }
  item.history.push(check);
  item.done = done;
  return recordChange(state, incident, {id, at, actor: actor.id, kind: 'template-check', text: templateCheckText(snapshot, item, done)});
}

// Restore keeps the audit but requires fresh human choices for publication and progress.
export function holdChecklistDelegations(state: State) {
  for (const service of state.services) {
    delete service.checklistStanding;
    delete service.templateDelegation;
    delete service.groupingDelegation;
  }
  for (const incident of state.incidents) delete incident.checklistDelegation;
}

export function validateIncidentTemplateHistory(service: Service, members?: Member[]): void {
  if (service.incidentTemplates === undefined) return;
  const history = service.incidentTemplates;
  if (!Array.isArray(history)) fail('Invalid incident template history');
  if (!history.length) fail('Empty incident template history');
  let previousAt = -Infinity;
  history.forEach((row, index) => {
    const template = validateIncidentTemplate(row);
    if (template.version !== index + 1 || Date.parse(template.at) < previousAt ||
      members && !members.some(member => member.id === (template.sponsor ?? template.by))) fail('Invalid incident template version attribution');
    previousAt = Date.parse(template.at);
  });
}

function sameDefinition(left: IncidentTemplate, right: IncidentTemplate): boolean {
  return JSON.stringify(validateIncidentTemplate(left)) === JSON.stringify(validateIncidentTemplate(right));
}

function frozenDefinition(snapshot: TemplateSnapshot): IncidentTemplate {
  return {version: snapshot.version, by: snapshot.by,
    ...(snapshot.delegation ? {delegation: snapshot.delegation, sponsor: snapshot.sponsor} : {}), at: snapshot.at, reason: snapshot.reason,
    severityWording: snapshot.severityWording, impactPrompt: snapshot.impactPrompt, incidentTypes: snapshot.incidentTypes,
    checklist: snapshot.checklist.map(({id, text}) => ({id, text}))};
}

/** A split inherits the exact checklist prefix held when its source recorded that split. */
function validateSplitChecklist(state: State, incident: Incident, inheritedIds: Set<string>): void {
  const split = incident.splitFrom;
  if (!split) return;
  const parent = state.incidents.find(row => row.id === split.incident);
  if (!parent) fail('Missing checklist split provenance');
  const snapshot = incident.template, original = parent.template;
  if (!snapshot && !original) return;
  if (!snapshot || !original || !sameDefinition(frozenDefinition(snapshot), frozenDefinition(original)) ||
    snapshot.incidentType !== original.incidentType || snapshot.service !== original.service) fail('Split must retain its source frozen template');
  const description = `Split ${split.alerts.length} alert(s) from incident ${parent.id} into ${incident.id}: ${split.reason}`;
  const splitIndex = parent.timeline.findIndex(entry => entry.kind === 'split' && entry.at === split.at &&
    entry.actor === split.by && entry.text === description);
  if (splitIndex < 0) fail('Missing checklist split timeline provenance');
  const positions = new Map(parent.timeline.map((entry, index) => [entry.id, index]));
  for (let index = 0; index < original.checklist.length; index++) {
    const beforeSplit = original.checklist[index].history.filter(check => {
      const ownIndex = positions.get(check.id) ?? -1;
      return ownIndex < 0 || ownIndex < splitIndex;
    });
    const inherited = snapshot.checklist[index].history.slice(0, beforeSplit.length);
    if (!sameValue(inherited, beforeSplit)) fail('Split checklist changed its inherited history');
    for (const check of inherited) {
      if (Date.parse(check.at) > Date.parse(split.at)) fail('Checklist change follows its split');
      inheritedIds.add(check.id);
    }
  }
}

export function validateIncidentTemplateSnapshot(incident: Incident, services: Service[], members?: Member[]): void {
  const snapshot = incident.template;
  if (snapshot === undefined) {
    if (incident.timeline.some(entry => entry.kind === 'template-check')) fail('Checklist history requires a frozen template');
    return;
  }
  const keys = templateFields(snapshot);
  const v = fields(snapshot, [...keys, 'service', 'incidentType']);
  const checklist = list(v.checklist, 30);
  const definition = validateIncidentTemplate({...Object.fromEntries(keys.map(key => [key, v[key]])),
    checklist: checklist.map(item => {
      const row = fields(item, ['id', 'text', 'done', 'history']);
      return {id: row.id, text: row.text};
    })});
  const service = services.find(row => row.id === incident.service);
  const published = service?.incidentTemplates?.find(row => row.version === definition.version);
  if (v.service !== incident.service || !published || !sameDefinition(definition, published) ||
    Date.parse(definition.at) > Date.parse(incident.createdAt) ||
    v.incidentType !== null && !definition.incidentTypes.includes(v.incidentType as string)) fail('Invalid frozen incident template version');
  const ids = new Set<string>();
  for (const item of snapshot.checklist) {
    if (typeof item.done !== 'boolean') fail('Invalid checklist completion');
    const history = item.history;
    if (!Array.isArray(history)) fail('Invalid checklist history');
    let previousAt = -Infinity;
    for (const row of history) {
      const delegated = row?.delegation !== undefined;
      const check = fields(row, ['id', 'by', 'at', 'done', ...(delegated ? ['delegation', 'sponsor'] : []),
        ...(delegated && row.commandEntry !== undefined ? ['commandEntry'] : [])]);
      if (check.commandEntry !== undefined) bounded(check.commandEntry, 'Checklist command entry', 100);
      if (delegated) {
        bounded(check.delegation, 'Checklist delegation', 100);
        bounded(check.sponsor, 'Checklist sponsor', 100);
      }
      const id = bounded(check.id, 'Checklist history ID', 100);
      const by = bounded(check.by, 'Checklist actor', delegated ? 200 : 100), at = date(check.at);
      if (ids.has(id) || typeof check.done !== 'boolean' || Date.parse(at) < previousAt || Date.parse(at) < Date.parse(definition.at) ||
        members && !members.some(member => member.id === (delegated ? check.sponsor : by))) fail('Invalid checklist history attribution');
      ids.add(id);
      previousAt = Date.parse(at);
    }
    if (item.done !== (item.history.at(-1)?.done ?? false)) fail('Checklist completion disagrees with its history');
  }
}

function validateStandingHistory(state: State) {
  // Audit order also disambiguates withdrawal and replacement in the same
  // millisecond. A check must reference the decision in force at that point.
  const key = (row: Entry) => JSON.stringify([row.checklistService, row.actor]);
  const latest = new Map<string, Entry>();
  const decisions = new Map<string, Entry>();
  const positions = new Map<string, number>();
  const ended = new Map<string, number>();
  state.audit.forEach((entry, index) => {
    if (entry.kind === 'template-check') positions.set(entry.id, index);
    if (entry.kind !== 'checklist-standing') return;
    fields(entry, ['id', 'actor', 'at', 'kind', 'text', 'checklistService', 'checklistAgent',
      ...(entry.checklistCommands === undefined ? [] : ['checklistCommands'])]);
    if (entry.checklistCommands !== undefined) {
      const ids = list(entry.checklistCommands, 10000);
      if (!entry.checklistAgent || !ids.length || new Set(ids).size !== ids.length) fail('Invalid command references');
      for (const id of ids) bounded(id, 'Command reference', 100);
    }
    const service = bounded(entry.checklistService, 'Checklist service', 100);
    const agent = entry.checklistAgent === null ? null : bounded(entry.checklistAgent, 'Agent ID', 200);
    if (!state.services.some(row => row.id === service) || !state.members.some(row => row.id === entry.actor) ||
      entry.text !== standingText(service, agent) || agent?.startsWith('oncall-client:') &&
      !state.apiClients?.some(client => 'oncall-client:' + client.id === agent && client.owner === entry.actor))
      fail('Invalid continuing checklist delegation');
    const previous = latest.get(key(entry));
    if (previous) ended.set(previous.id, index);
    if (agent) latest.set(key(entry), entry);
    else {
      if (!previous) fail('Missing continuing delegation before withdrawal');
      latest.delete(key(entry));
    }
    decisions.set(entry.id, entry);
    positions.set(entry.id, index);
  });
  for (const service of state.services) {
    if (service.checklistStanding === undefined) continue;
    const active = list(service.checklistStanding, state.members.length);
    if (!active.length || new Set(active).size !== active.length) fail('Invalid active checklist decisions');
    for (const id of active) {
      const entry = decisions.get(bounded(id, 'Checklist delegation', 100));
      if (!entry || entry.checklistService !== service.id || latest.get(key(entry)) !== entry)
        fail('Invalid active continuing checklist delegation');
    }
  }
  return (incident: Incident, check: TemplateCheck) => {
    const decision = check.delegation && decisions.get(check.delegation);
    if (!decision) return;
    const position = positions.get(check.id)!;
    if (!decision.checklistAgent || incident.splitFrom || decision.checklistService !== incident.service ||
      position <= positions.get(decision.id)! || position >= (ended.get(decision.id) ?? Infinity))
      fail('Checklist update outside continuing delegation');
    return decision;
  };
}

/** Whole-state validation adds permanent audit and exact timeline provenance to the shape validators. */
export function validateIncidentTemplateArchive(state: State): void {
  const historicalStanding = validateStandingHistory(state);
  const audit = new Map(state.audit.filter(entry => entry.kind === 'checklist-delegate' || entry.kind === 'template-check')
    .map(entry => [entry.id, entry]));
  const {publications, key} = publicationHistory(state);
  for (const service of state.services) {
    validateIncidentTemplateHistory(service, state.members);
    for (const template of service.incidentTemplates ?? []) {
      const identity = key(template.by, template.at, incidentTemplateAuditText(service, template));
      const publication = publications.get(identity);
      if (!publication || publication.decision && publication.decision.checklistService !== service.id)
        fail('Missing permanent incident template publication audit');
      validateChecklistActor(state, publication.entry, template, publication.decision);
      publications.delete(identity);
    }
  }
  if (publications.size) fail('Unlinked template publication audit');
  const commands = new Map<string, {service: string; period: CommandPeriod}>();
  for (const incident of state.incidents) validateIncidentTemplateSnapshot(incident, state.services, state.members);
  for (const incident of state.incidents) {
    const inherited = new Set<string>();
    validateSplitChecklist(state, incident, inherited);
    const changes = new Map<string, {check: TemplateCheck; text: string; previous?: string}>();
    for (const item of incident.template?.checklist ?? []) {
      let previous;
      for (const check of item.history) {
        // Inherited changes are verified on their source, without inheriting its authority.
        if (inherited.has(check.id)) continue;
        changes.set(check.id, {check, text: templateCheckText(incident.template!, item, check.done), previous});
        previous = check.id;
      }
    }
    let decision: Entry | undefined;
    let explicit = false;
    const advance = commandHistory(incident);
    for (const entry of incident.timeline) {
      if (['checklist-standing', 'grouping-delegate', 'template-delegate', 'service-template'].includes(entry.kind)) fail('Service decision cannot be an incident entry');
      const lead = advance(entry);
      if (lead?.entry === entry && incident.template?.checklist.length) {
        if (commands.has(entry.id)) fail('Duplicate checklist command identity');
        commands.set(entry.id, {service: incident.service, period: lead});
      }
      if (assignsCommand(entry) ||
          entry.kind === 'deadline-fired' && !lead) decision = undefined;
      if (entry.kind !== 'checklist-delegate' && entry.kind !== 'template-check') continue;
      if (entry.lifecycle || entry.review || entry.operationId || entry.actionId ||
        Date.parse(entry.at) < Date.parse(incident.createdAt) ||
        !sameValue(audit.get(entry.id), {...entry, text: checkAuditText(incident, entry.text)}))
        fail('Missing checklist timeline or permanent audit attribution');
      audit.delete(entry.id);
      if (entry.kind === 'checklist-delegate') {
        const agent = entry.checklistAgent === null ? null : bounded(entry.checklistAgent, 'Agent ID', 200);
        if (!incident.template?.checklist.length || entry.metadata || entry.text !== delegateText(agent) ||
          !state.members.some(member => member.id === entry.actor)) fail('Invalid checklist delegation');
        if (agent?.startsWith('oncall-client:') &&
          !state.apiClients?.some(client => 'oncall-client:' + client.id === agent && client.owner === entry.actor))
          fail('Invalid checklist client sponsor');
        explicit = true;
        decision = agent ? entry : undefined;
        continue;
      }
      const change = changes.get(entry.id);
      if (!change || change.previous && changes.has(change.previous) || change.text !== entry.text ||
        change.check.at !== entry.at || change.check.by !== entry.actor) fail('Invalid checklist timeline order or attribution');
      changes.delete(entry.id);
      const authorization = explicit ? decision : historicalStanding(incident, change.check);
      if (authorization?.kind === 'checklist-standing'
        ? !coversCommand(authorization, lead) || change.check.commandEntry !== lead?.entry.id
        : change.check.commandEntry !== undefined) fail('Checklist update outside the recorded command');
      validateChecklistActor(state, entry, change.check, authorization);
    }
    if (changes.size) fail('Missing checklist source timeline');
    if (!explicit) decision = checklistDecision(state, incident);
    if (incident.checklistDelegation !== undefined && (incident.mergedInto || incident.state === 'resolved' || !decision || decision.id !== incident.checklistDelegation ||
      decision.actor !== incident.commander)) fail('Invalid current checklist delegation');
  }
  if (audit.size) fail('Unlinked checklist audit entry');
  for (const decision of state.audit) {
    for (const id of decision.checklistCommands ?? []) {
      const command = commands.get(id);
      if (!command || command.service !== decision.checklistService || command.period.first ||
        command.period.member !== undefined && command.period.member !== decision.actor)
        fail('Unlinked continuing checklist command');
    }
  }
}

function validateChecklistActor(state: State, entry: Entry, check: TemplateCheck | IncidentTemplate, decision?: Entry) {
  if (!check.delegation) {
    if (entry.metadata) fail('Unexpected agent on human checklist change');
    return;
  }
  const agent = entry.metadata?.agent;
  if (!agent || Object.keys(entry.metadata!).length !== 1 || decision?.id !== check.delegation ||
    decision.actor !== check.sponsor || agent.sponsor !== check.sponsor || decision.checklistAgent !== agent.agent.id ||
    Date.parse(decision.at) > Date.parse(check.at) || agent.label !== agent.agent.name + ' for ' + agent.for.name)
    fail('Invalid delegated checklist attribution');
  if (agent.client) {
    const client = state.apiClients?.find(row => row.id === agent.client);
    if (!client || agent.agent.id !== 'oncall-client:' + client.id || !agent.clientRevision || agent.clientRevision > client.revision)
      fail('Invalid checklist client revision');
  } else if (agent.agent.id.startsWith('oncall-client:') || agent.clientRevision !== undefined)
    fail('Unexpected checklist client identity');
}
