import {validateOnCall,validOnCallEntry} from "./on-call-notifications/validate.ts";
import {validateTeams,type Team} from '../../teams/model.ts';
import {approveWorkflow,workflowShape,type ApprovedWorkflow} from '../../orchestration/workflows.ts';
import {transform,validateTransformation,validateTransformationEvents,type Transformation,type TransformationDecision} from '../../orchestration/transformation.ts';
import {correlate,validateCorrelation,validateCorrelationDecision,validateCorrelationEvents,type CorrelationRule,type CorrelationDecision} from '../../orchestration/correlation.ts';
import {validateAlertCoordination,type AlertCoordination} from '../../triage-alerts.ts';
import {validateScheduleRecords,type ScheduleRecord} from '../../schedule-coordination/model.ts';
import {identityLimit} from '../../intake/identity-bounds.ts';
import { removeServiceDelegation } from '../../incident-workflows/template-access.ts';
import { applyStandingOnFirstCommand, removeStanding } from '../../incident-workflows/checklist-standing.ts';
import { serviceDelegationCommand, standingChecklistCommand, publishIncidentTemplate, instantiateIncidentTemplate, checklistCommand, validateIncidentTemplateArchive } from '../../incident-workflows/template.ts';
import type { IncidentTemplate, TemplateSnapshot } from '../../incident-workflows/types-template.ts';
import { relationCommand, validateIncidentRelations, incidentAlertLinkAllowed } from '../../incident-workflows/relations.ts';
import type { IncidentRelations } from '../../incident-workflows/relations.ts';
import {deadlineCommand,afterDeadlineCommand} from '../../incident-deadlines/model.ts';
import {validateDeadlines,validDeadlineEntry} from '../../incident-deadlines/archive.ts';
import type {AckTimeout,IncidentDeadline} from '../../incident-deadlines/types.ts';
import { manualCommand, finishManualRecords, type PolicyContext } from '../../manual-pages/model.ts';
import { validateManualRecords } from '../../manual-pages/archive.ts';
import { closeAnsweredPages, pageCommand } from '../../manual-pages/page.ts';
import { pageSource } from '../../manual-pages/page-alert.ts';
import type { AssignmentRule, ManualPage, ResponderRequest } from '../../manual-pages/types';
import type { BusinessService } from '../../business-status/types.ts';
import { validateBusinessStatus } from '../../business-status/archive.ts';
import type { ResponsePolicy, AutomaticDeclaration, IncidentSourceRecovery } from '../../response-policy/types.ts';
import { refreshIncidentRecovery } from '../../response-policy/model.ts';
import { validateResponseArchive, validResponseSourceEntry } from '../../response-policy/archive.ts';
import { currentGeneration, sameGeneration } from '../../ended-by-person.ts';
import { recordAlertObligation, validateAlertObligation, type AlertObligation } from '../../alert-obligation.ts';
import { validateErasureFences, type ErasureFence } from '../../erasure-fence.ts'
import {validateAllowances,type KeyAllowance} from '../../intake-rate/model.ts';
import { enqueueEvents, machineAuthority, validateAutomation, type Client, type Endpoint, type Operation, type Outbox } from '../../automation/model.ts';
import { validateEmailArchive } from '../../email/archive.ts';
import type { EmailAddress, EmailVersion, EmailSample, EmailReceipt, EmailQuarantine } from '../../email/types.ts';
import { validateIntakeArchive, type IntakeSource, type IntakeReceipt } from '../../intake/model.ts';
import { reviewCommand, validateReviewFields, validateLifecycleEntry } from '../../reviews/review-controls.ts';
import { dependencies, validateChangeArchive, type ChangeRecord, type ChangeSource } from "../../changes/model.ts";
import { incidentControl, isResponseChange, recoveryEvidence, validateIncidentControls } from "./incident-controls.ts";
import { heldByImportedWindow, heldByWindow, importedWindow, insideWindow, openingEvent } from "./imported-window.ts";
import { validateTriageRecords, type TriageRecord } from "./triage.ts";
import type { AlertUrgencyEntry, Urgency, UrgencyDecision, UrgencyRule } from '../../urgency/types.ts';
import { admitAlertUrgency, declarationUrgency, serviceUrgency } from '../../urgency/model.ts';
import { validateUrgencyArchive } from '../../urgency/archive.ts';
import { admitUnderQuiet, validateQuiet } from '../../quiet/model.ts';
import { noteUnseen, pageTogether, validatePageTogether, type PageTogether } from '../../orchestration/outage.ts';
export type Role = "admin" | "responder" | "viewer" | "stakeholder";
export type AgentAttribution = {agent:{id:string;name:string};for:{id:string;name:string};label:string;sponsor:string;client?:string;clientRevision?:number;approvers?:{id:string;name:string}[]};
export type Member = { id: string; name: string; role: Role; active: boolean; erased?:true; machine?: true; agent?:AgentAttribution };
export type Service = {
  team?: string | null; ownership?: { source: "backstage"; entity: string; importId: string; importedAt: string };
  id: string;
  name: string;
  environment: string;
  owner: string;
  runbook: string[];
  pager: string;
  dependencies?: string[];
  dependencyImport?: import('../../teams/provenance').DependencyProvenance;
  urgencyRules?: UrgencyRule[];
  responsePolicies?: ResponsePolicy[];
  incidentTemplates?: IncidentTemplate[];
  checklistStanding?: string[];
  templateDelegation?: string;
  groupingDelegation?: string;
  userAssignments?: AssignmentRule[];
  ackTimeouts?: AckTimeout[];
  pageTogether?: PageTogether;
};
export type Policy = {
  workflow?:ApprovedWorkflow;
  transformation?:Transformation;
  correlation?:CorrelationRule;
  suppressionWindow?: {start: string; end: string};
  id: string;
  version: number;
  service: string;
  severity: string;
  action: "route" | "suppress";
  owner: string;
  reason: string;
};
export type Signal = {
  priority?: "P1" | "P2" | "P3" | "P4" | "P5";
  source: string;
  eventId: string;
  service: string;
  environment: string;
  key: string;
  generation: string;
  intent: "trigger" | "recover";
  severity: "critical" | "warning" | "info";
  title: string;
  observedAt: string;
  evidence: string;
};
export type Decision = {
  transformation?:TransformationDecision;
  correlation?:CorrelationDecision;
  policy: string | null;
  version: number | null;
  action: "route" | "suppress" | "unmatched";
  owner: string | null;
  reason: string;
};
export type Event = Signal & {
  id: string;
  acceptedAt: string;
  decision: Decision;
  urgency?: UrgencyDecision;
  routingSnapshot: {
    policies: Policy[];
    members: Member[];
    evaluatedAt: string;
  };
};
export type Alert = {
  onCall?: import("./on-call-notifications/model").OnCallRun;
  quiet?: import("../../quiet/model.ts").Quiet[];
  originalSeverity?: Signal['severity'];
  originalPriority?: Signal['priority'] | null;
  revision?:number;
  coordination?:AlertCoordination;
  id: string;
  source: string;
  service: string | null;
  obligation?: AlertObligation;
  environment: string;
  key: string;
  generation: string;
  state: "active" | "recovered";
  events: string[];
  owner: string | null;
  suppressed: boolean;
  urgency?: Urgency;
  urgencyRevision?: number;
  urgencyHistory?: AlertUrgencyEntry[];
  priority?: "P1" | "P2" | "P3" | "P4" | "P5";
};
export type Entry = {
  id: string;
  at: string;
  actor: string;
  kind: string;
  text: string;
  operationId?: string;
  wholeMerge?: true;
  grouping?: { delegation: string; sourceRevision: number; targetRevision: number };
  actionId?: string;
  checklistAgent?: string | null;
  checklistService?: string;
  checklistCommands?: string[];
  commander?: string | null;
  metadata?: {event?:string;policyVersion?:number;rule?:string|null;receipt?:string|null;agent?:AgentAttribution};
  lifecycle?: {from: Incident["state"] | null; to: Incident["state"]; evidence?: string; member?: string | null};
  review?: {rootCause:string;impact:string;review:string;materialRevision:number;workspaceRevision:number};
};
export type Action = {
  id: string;
  title: string;
  owner: string;
  due: string;
  done: boolean;
  evidence: string;
  priority?: "P1" | "P2" | "P3";
  completionPolicy?: "evidence" | "human-review";
  escalationRecipient?: string;
  submission?: {by:string;at:string;evidence:string};
  accepted?: {by:string;at:string};
};
export type Incident = IncidentRelations & {
  template?: TemplateSnapshot;
  checklistDelegation?: string;
  sourceRecoveryHistory?: (IncidentSourceRecovery & {alerts:string[]})[];
  deadlines?:IncidentDeadline[];
  automaticDeclaration?: AutomaticDeclaration;
  sourceRecovery?: IncidentSourceRecovery;
  id: string;
  title: string;
  service: string;
  severity: string;
  state: "declared" | "acknowledged" | "mitigating" | "recovered" | "resolved";
  commander: string | null;
  revision: number;
  createdAt: string;
  alerts: string[];
  timeline: Entry[];
  runbook: { text: string; done: boolean }[];
  actions: Action[];
  recovery: string;
  review: string;
  rootCause?: string;
  impact?: string;
  manualPage?: ManualPage;
  responderRequests?: ResponderRequest[];
  responders?: string[];
  reviewAcceptance?: {rootCause:string;impact:string;by:string;at:string;materialRevision:number;workspaceRevision:number};
  assignee?: string | null;
  urgency?: "high" | "low";
  priority?: "P1" | "P2" | "P3" | "P4" | "P5" | null;
  scribe?: string | null;
  communications?: string | null;
};
export type State = {
  teams?: Team[];
  erasedReportCases?: {id:string;service:string;declaredAt:string}[];
  scheduleRecords?: ScheduleRecord[];
  businessServices?: BusinessService[];
  erasureFences?: ErasureFence[];
  keyAllowances?: KeyAllowance[];
  apiClients?: Client[];
  apiEndpoints?: Endpoint[];
  apiOperations?: Operation[];
  apiOutbox?: Outbox[];
  schemaVersion: 1;
  revision: number;
  members: Member[];
  services: Service[];
  policies: Policy[];
  events: Event[];
  alerts: Alert[];
  incidents: Incident[];
  audit: Entry[];
  triage?: TriageRecord[];
  changes?: ChangeRecord[];
  changeSources?: ChangeSource[];
  intakeSources?: IntakeSource[];
  intakeReceipts?: IntakeReceipt[];
  emailAddresses?: EmailAddress[];
  emailRules?: EmailVersion[];
  emailSamples?: EmailSample[];
  emailReceipts?: EmailReceipt[];
  emailQuarantine?: EmailQuarantine[];
};
export const empty = (): State => ({
  schemaVersion: 1,
  revision: 0,
  members: [],
  services: [],
  policies: [],
  events: [],
  alerts: [],
  incidents: [],
  audit: [],
});
export class Fault extends Error {
  status: number;
  readonly conflictFields?: Record<string, unknown>;
  constructor(status: number, message: string, conflictFields?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.conflictFields = conflictFields;
  }
}
export function fail(message: string, status = 400): never {
  throw new Fault(status, message);
}
export function text(value: unknown, name: string, max = 1000): string {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    return fail(`${name} is required (maximum ${max} characters)`);
  return value.trim();
}
export function memberDisplayName(name: string): string {
  return name.length <= 100 ? name : name.slice(0, 99).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
}
export function link(value: unknown): string {
  if (value === "" || value == null) return "";
  const v = text(value, "evidence", 2000);
  try {
    const u = new URL(v);
    if (!["http:", "https:"].includes(u.protocol))
      fail("Only HTTP(S) evidence links are supported");
  } catch {
    fail("Evidence must be an HTTP(S) URL");
  }
  return v;
}
const stamp = (
  actor: string,
  kind: string,
  value: string,
  at: string,
): Entry => ({ id: crypto.randomUUID(), at, actor, kind, text: value });
export function authority(state: State, actor: Member, admin = false) {
  if(actor.machine) {
    machineAuthority(state,actor);
    if(admin&&actor.agent&&!actor.agent.client&&!state.members.some(m=>m.id===actor.agent!.sponsor&&m.active&&m.role==='admin'))fail('Current admin required',403);
    return;
  }
  const member = state.members.find((m) => m.id === actor.id && m.active);
  if (!member) fail("Access revoked", 401);
  if (!["admin", "responder"].includes(member.role) || (admin && member.role !== "admin"))
    fail("Insufficient role", 403);
}
function suppressionWindow(value: any) {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='end,start'||
    [value.start,value.end].some(at=>typeof at!=='string'||!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at)||Date.parse(value.start)>=Date.parse(value.end))fail('Suppression window needs ordered canonical UTC start and end timestamps');
  return {start:value.start as string,end:value.end as string};
}
export function route(state: State, signal: Signal, at=new Date().toISOString(),eventId="preview:"+signal.source+":"+signal.eventId,labels?:Record<string,string>,admissionState:State=state): Decision {
  const policy = state.policies.find(
    (p) =>
      p.service === signal.service &&
      (p.severity === "*" || p.severity === signal.severity) &&
      (!importedWindow(p) || insideWindow(p.suppressionWindow, Date.parse(at))),
  );
  if (!policy)
    return {
      policy: null,
      version: null,
      action: "unmatched",
      owner: null,
      reason: "No matching coordination rule",
    };
  const owner = state.members.find(
    (m) => m.id === policy.owner && m.active && ["admin", "responder"].includes(m.role),
  );
  const window=policy.suppressionWindow;
  const active=window&&Date.parse(at)>=Date.parse(window.start)&&Date.parse(at)<Date.parse(window.end);
  const action=window?(active?'suppress':'route'):policy.action;
  const reason=window?`${active?'Maintenance active':Date.parse(at)<Date.parse(window.start)?'Maintenance not started':'Maintenance expired'} (${window.start} – ${window.end}); ${policy.reason}`:policy.reason;
  if (action === "route" && !owner)
    return {
      policy: policy.id,
      version: policy.version,
      action: "unmatched",
      owner: null,
      reason: "Configured responder is inactive or unavailable",
    };
  const transformation=transform(admissionState,signal,policy,eventId,labels);
  const decision:Decision={
    ...(transformation?{transformation}:{}),
    policy: policy.id,
    version: policy.version,
    action,
    owner: action === "route" || window || policy.correlation ? owner?.id??null : null,
    reason,
  };
  return policy.correlation?correlate(state,signal,policy,decision,eventId,labels):decision;
}
export function signalInput(input: any, exactKey = false, keyLimit = 200): Signal {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("Signal must be an object");
  if (!["trigger", "recover"].includes(input.intent))
    fail('"intent" must be "trigger" or "recover"');
  if (!["critical", "warning", "info"].includes(input.severity))
    fail('"severity" must be "critical", "warning" or "info"');
  if (typeof input.observedAt !== "string" || !Number.isFinite(Date.parse(input.observedAt)))
    fail('"observedAt" must be an ISO-8601 timestamp with a timezone');
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(input.observedAt))
    fail('"observedAt" must include a timezone (Z or an offset)');
  if(input.priority!==undefined&&(typeof input.priority!=='string'||!/^P[1-5]$/.test(input.priority)))fail('Invalid signal priority');
  let evidence: string;
  try { evidence = link(input.evidence); }
  catch { fail('"evidence" must be an HTTP or HTTPS URL, or empty'); }
  return {
    ...(input.priority!==undefined?{priority:input.priority}:{}),
    source: text(input.source, '"source"', 100),
    eventId: text(input.eventId, '"eventId"', 200),
    service: text(input.service, '"service"', 100),
    environment: text(input.environment, '"environment"', 100),
    key: exactKey && typeof input.key==='string' && input.key.length>0 && input.key.length<=keyLimit ? input.key : text(input.key, '"key"', keyLimit),
    generation: text(input.generation, '"generation"', 100),
    intent: input.intent,
    severity: input.severity,
    title: text(input.title, '"title"', 300),
    observedAt: new Date(input.observedAt).toISOString(),
    evidence,
  };
}
const admissionAudits = new WeakMap<Event, Entry>();
const eventAuditText = (event: Event) => `${event.intent} ${event.eventId}: ${event.decision.reason}`;
export function updateAdmissionDecision(event: Event, decision: Decision) {
  event.decision = decision;
  const audit = admissionAudits.get(event);
  if (audit) audit.text = eventAuditText(event);
}
export function admit(state: State, input: any, at = new Date().toISOString(), exactKey = false, keyLimit = 200,labels?:Record<string,string>) {
  const signal = signalInput(input,exactKey,keyLimit);
  const old = state.events.find(
    (e) => e.source === signal.source && e.eventId === signal.eventId,
  );
  if (old) {
    const { id, acceptedAt, decision, routingSnapshot, urgency, ...original } = old;
    if (sameGeneration(original.generation, signal.generation)) original.generation = signal.generation;
    if (JSON.stringify(original) !== JSON.stringify(signal))
      fail("Event identity already accepted with different content", 409);
    return {
      event: old,
      alert: state.alerts.find((a) => a.events.includes(old.id))?.id ?? null,
      duplicate: true,
    };
  }
  if (
    !state.services.some(
      (s) => s.id === signal.service && s.environment === signal.environment,
    )
  )
    fail('Unknown "service" / "environment" combination');
  if (state.events.length >= 10000)
    fail("Local event capacity reached; export before extending capacity", 429);
  signal.generation = currentGeneration(state, signal, Date.parse(at));
  const eventId=crypto.randomUUID();
  const event: Event = {
    ...signal,
    id: eventId,
    acceptedAt: at,
    decision: route(state, signal, at,eventId,labels),
    urgency: serviceUrgency(state, signal.service, signal.severity, at),
    routingSnapshot: {
      policies: structuredClone(state.policies),
      members: structuredClone(state.members),
      evaluatedAt: at,
    },
  };
  let alert = state.alerts.find(
    (a) =>
      a.source === signal.source &&
      a.service === signal.service &&
      a.environment === signal.environment &&
      a.key === signal.key &&
      a.generation === signal.generation,
  );
  const created = !alert;
  if (!alert) {
    alert = {
      ...(event.decision.transformation?{originalSeverity:signal.severity,originalPriority:signal.priority??null}:{}),
      id: crypto.randomUUID(),
      source: signal.source,
      service: signal.service,
      environment: signal.environment,
      key: signal.key,
      generation: signal.generation,
      state: signal.intent === "recover" ? "recovered" : "active",
      events: [],
      owner: event.decision.owner,
      suppressed: event.decision.action === "suppress",
    };
    state.alerts.push(alert);
  }
  if (alert) {
    const priorEvent=state.events.find(e=>e.id===alert.events.at(-1));
    const wasWindowed=priorEvent?.routingSnapshot.policies.some(p=>p.id===priorEvent.decision.policy&&(p.suppressionWindow||p.correlation));
    if(signal.intent==='trigger'&&(wasWindowed||event.decision.correlation||state.policies.find(p=>p.id===event.decision.policy)?.suppressionWindow)){
      const opening=openingEvent(state,alert);
      alert.suppressed=event.decision.action==='suppress';
      // An imported window holds an alert that opened outside it without taking it from its responder.
      // Once the end of maintenance has paged somebody, later signals leave the alert with them.
      const pagedAtEnd=alert.onCall&&heldByWindow(state.events.find(e=>e.id===alert.events[0]));
      if(!pagedAtEnd&&(!opening||heldByImportedWindow(opening)||![priorEvent,event].some(e=>e&&importedWindow(e.routingSnapshot.policies.find(p=>p.id===e.decision.policy)))))alert.owner=event.decision.owner;
    }
    admitUnderQuiet(state, alert, event);
    admitAlertUrgency(state, alert, event, created);
    if(event.intent==='trigger'&&event.decision.transformation?.priority)alert.priority=event.decision.transformation.priority;
    else if(created&&signal.priority)alert.priority=signal.priority;
    alert.events.push(event.id);
    if (signal.intent === "recover") alert.state = "recovered";
    recordAlertObligation(alert, event.id);
  }
  state.events.push(event);
  const audit = stamp(`source:${signal.source}`, 'event', eventAuditText(event), at);
  state.audit.push(audit);
  admissionAudits.set(event, audit);
  return { event, alert: alert?.id ?? null, duplicate: false };
}
/** `origin` is this installation's address, so that a recovery its sources reported can be linked as the evidence. */
export function command(state:State,actor:Member,input:any,at=new Date().toISOString(),context:PolicyContext={policies:[],eligible:{}},origin?:string) {
  if(actor.agent&&!actor.machine)fail('Invalid agent actor',403);
  const grouping = input.type === 'merge-incidents' || input.type === 'split-incident';
  const priorEntries=actor.agent?new Set(state.incidents.flatMap(i=>i.timeline.map(e=>e.id))):null,priorAudit=state.audit.length;
  if(actor.machine) {
    machineAuthority(state,actor);
    if(actor.agent){
      const service=['declare','manual-page','service','service-template'].includes(input.type)?input.service??input.id:state.incidents.find(i=>i.id===input.incident)?.service;
      const client=actor.agent.client?state.apiClients?.find(c=>c.id===actor.agent!.client):undefined;
      if(client){
        if(!client.services.includes(service))fail('Record not found in this client scope',404);
        const permission=grouping?'grouping:write':input.type==='service-template'?'templates:write':input.type==='service'?'services:write':['action','complete'].includes(input.type)?'actions:write':'incidents:write';
        if(!client.permissions.includes(permission))fail('Token lacks the required permission',403);
      }
      actor={...actor,id:actor.agent.client??actor.agent.agent.id};
    }
    if(!['service','declare','manual-page','snooze','cancel-deadline','transition','reassign','assign-role','action','complete',...(actor.agent?['page','merge-incidents','split-incident','note','review','template-check','service-template',...(!actor.agent.client&&state.members.some(m=>m.id===actor.agent!.sponsor&&m.active&&m.role==='admin')?['member']:[])]:[])].includes(input.type))fail('Machine action is not authorized',403);
    if(input.type==='complete') {
      const action=state.incidents.find(i=>i.id===input.incident)?.actions.find(a=>a.id===input.action);
      if(!actor.agent&&action?.completionPolicy!=='evidence')fail('Human review requires a current human session',403);
    }
    if(input.type==='transition'&&input.state==='acknowledged'&&!state.members.some(m=>m.id===input.member&&m.active&&["admin", "responder"].includes(m.role)))fail('An explicit active responsible member is required; the client is not a human responder');
  }
  const responseRevision = isResponseChange(input.type) ? state.incidents.find(i=>i.id===input.incident)?.revision : undefined;
  const beforeLinks = grouping ? state.incidents.map(i=>({id:i.id,alerts:[...i.alerts],marker:i.sourceRecovery?structuredClone(i.sourceRecovery):undefined})) : [];
  const result=input.type==='page'?pageCommand(state,actor,input,at):['snooze','cancel-deadline','acknowledgment-timeout'].includes(input.type)?deadlineCommand(state,actor,input,at,context):['manual-page','user-assignment','request-responders','respond-request','cancel-request'].includes(input.type)?manualCommand(state,actor,input,at,context,data=>applyCommand(state,actor,data,at) as Incident):applyCommand(state,actor,input,at,origin);
  for (const prior of beforeLinks) {
    const changed=state.incidents.find(i=>i.id===prior.id)!;
    if(JSON.stringify(prior.alerts)===JSON.stringify(changed.alerts))continue;
    if(prior.marker){(changed.sourceRecoveryHistory??=[]).push({...prior.marker,alerts:prior.alerts});delete changed.sourceRecovery;}
    refreshIncidentRecovery(state,changed,at,undefined,actor);
  }
  // Checklist decisions only record progress. They never run response steps.
  if (result && 'timeline' in result && input.type !== 'template-check' && input.type !== 'checklist-delegate' &&
    (!isResponseChange(input.type) || result.revision !== responseRevision)) {
    const incident = result as Incident;
    if (incident.state === 'resolved') delete incident.checklistDelegation;
    if (input.type === 'assign-role' || input.type === 'transition' || input.type === 'bulk-acknowledge')
      applyStandingOnFirstCommand(state, incident);
    if (!actor.agent || !grouping) {
      afterDeadlineCommand(state,incident,actor,input,at,context);
      finishManualRecords(incident,actor,at);
      enqueueEvents(state,incident,input,actor);
    }
    closeAnsweredPages(state,incident,at);
    refreshIncidentRecovery(state,incident,at,undefined,actor);
  }
  if(actor.agent){
    if (grouping && result && 'timeline' in result) {
      const source = state.incidents.find(row => row.id === (input.type === 'merge-incidents' ? input.source.id : input.incident))!;
      const audit = state.audit[priorAudit];
      audit.grouping = {delegation:input.delegation, sourceRevision:source.revision, targetRevision:result.revision};
      audit.operationId = text(input.operationId, 'Grouping operation', 100);
      for (const row of [source, result]) for (const entry of row.timeline)
        if (!priorEntries!.has(entry.id) && ['merge', 'split'].includes(entry.kind)) entry.operationId = audit.operationId;
    }
    const attribution=JSON.parse(JSON.stringify(actor.agent)) as AgentAttribution;
    for(const incident of state.incidents)for(const entry of incident.timeline)if(!priorEntries!.has(entry.id))entry.metadata={...entry.metadata,agent:attribution};
    // The admission of a requested page is the source's own entry, as for every alert.
    for(const entry of state.audit.slice(priorAudit))if(entry.actor!=='source:'+pageSource)entry.metadata={...entry.metadata,agent:attribution};
  }
  return result;
}
function applyCommand(
  state: State,
  actor: Member,
  input: any,
  at = new Date().toISOString(),
  origin?: string,
) {
  authority(state, actor, ["service", "service-dependencies", "service-template", "template-delegate", "grouping-delegate", "policy", "member"].includes(input.type));
  if (input.type === 'checklist-standing') return standingChecklistCommand(state,actor,input,at);
  if (input.type === 'template-delegate' || input.type === 'grouping-delegate') return serviceDelegationCommand(state,actor,input,at);
  if (input.type === 'service-template') return publishIncidentTemplate(state,actor,input,at);
  if (input.type === 'template-check' || input.type === 'checklist-delegate') return checklistCommand(state,actor,input,at);
  const related=relationCommand(state,actor,input,at);if(related)return related;
  if (input.type === "service-dependencies") {
    if (input.workspaceRevision !== state.revision) fail("Workspace changed. Reload dependencies before saving.", 409);
    const service = state.services.find(s => s.id === input.service);
    if (!service) fail("Unknown service", 404);
    const next = dependencies(state, service.id, input.dependencies);
    if (JSON.stringify([...(service.dependencies ?? [])].sort()) === JSON.stringify([...next].sort())) return {changed: false, message: 'Nothing to change'};
    service.dependencies = next;
    delete service.dependencyImport;
    state.audit.push(stamp(actor.id, "service-dependencies", `Saved direct dependencies for ${service.name}`, at));
    return service;
  }
  if (input.type === "service" && input.field !== undefined) {
    const service = state.services.find(row => row.id === input.id);
    if (!service) fail("Unknown service", 404);
    if (input.field === 'pageTogether') {
      if (actor.machine) fail('An administrator chooses which alerts page together', 403);
      const saved = service.pageTogether?.minutes ?? null;
      if (saved !== input.from) fail("This value changed. Review the saved value before applying your edit.", 409);
      const next = pageTogether(input.to, at);
      if (saved === (next?.minutes ?? null)) return {changed: false, message: 'Nothing to change'};
      if (next) service.pageTogether = next;
      else delete service.pageTogether;
      state.audit.push(stamp(actor.id, 'service', next ? `Alerts of ${service.name} that open within ${next.minutes} minutes page together` : `Every alert of ${service.name} pages by itself`, at));
      return service;
    }
    if (!["name", "owner", "runbook", "pager", "team"].includes(input.field)) fail("Choose a service field");
    const field = input.field as 'name' | 'owner' | 'runbook' | 'pager' | 'team';
    const current = field === 'team' ? service.team ?? null : service[field];
    if (JSON.stringify(current) !== JSON.stringify(input.from)) fail("This value changed. Review the saved value before applying your edit.", 409);
    let value: any;
    if (field === 'name') value = text(input.to, 'name', 200);
    else if (field === 'owner') {
      value = input.to === null || input.to === '' ? '' : text(input.to, 'owner', 100);
      if (value && !state.members.some(m => m.id === value && m.active && ['admin', 'responder'].includes(m.role))) fail('Owner must be an active responder');
    } else if (field === 'runbook') {
      if (!Array.isArray(input.to) || input.to.length > 30) fail('Maximum 30 runbook steps');
      value = input.to.map((step: unknown) => text(step, 'runbook step', 500));
    } else if (field === 'pager') value = link(input.to);
    else {
      value = input.to === null || input.to === '' ? null : text(input.to, 'owning team', 100);
      if (value !== null && !state.teams?.some(team => team.id === value && team.active)) fail('Choose an available owning team or Unassigned.');
    }
    if (JSON.stringify(current) === JSON.stringify(value)) return {changed: false, message: 'Nothing to change'};
    (service as any)[field] = value;
    if (field === 'team') delete service.ownership;
    state.audit.push(stamp(actor.id, 'service', `Changed ${field === 'team' ? 'owning team' : field} of ${service.name}`, at));
    return service;
  }
  if (input.type === "service") {
    const id = input.id
      ? text(input.id, "service ID", 100)
      : crypto.randomUUID();
    const previous = state.services.find(s => s.id === id);
    if (previous && input.pageTogether !== undefined) fail('Change which alerts page together on the service itself');
    const together = input.pageTogether === undefined ? undefined : pageTogether(input.pageTogether, at);
    const service: Service = {
      ...previous,
      ...(together ? {pageTogether: together} : {}),
      id,
      name: text(input.name, "name", 200),
      environment: text(input.environment, "environment", 100),
      owner: input.owner === null || input.owner === "" ? "" : text(input.owner, "owner", 100),
      runbook: (input.runbook ?? []).map((x: unknown) =>
        text(x, "runbook step", 500),
      ),
      pager: link(input.pager),
      ...(input.dependencies !== undefined ? {dependencies: dependencies(state, id, input.dependencies)} : previous?.dependencies !== undefined ? {dependencies: [...previous.dependencies]} : {}),
    };
    if(input.dependencies!==undefined&&JSON.stringify([...(previous?.dependencies??[])].sort())!==JSON.stringify([...service.dependencies!].sort()))delete service.dependencyImport;
    if (service.runbook.length > 30) fail("Maximum 30 runbook steps");
    if (
      service.owner !== "" && !state.members.some(
        (m) => m.id === service.owner && m.active && ["admin", "responder"].includes(m.role),
      )
    )
      fail("Owner must be an active responder");
    const idx = state.services.findIndex((s) => s.id === id);
    if (idx >= 0 && state.services[idx].environment !== service.environment)
      fail("Service environment is immutable; create another service");
    if (idx < 0) state.services.push(service);
    else state.services[idx] = service;
    state.audit.push(stamp(actor.id, "service", `Saved ${service.name}`, at));
    return service;
  }
  if (input.type === "policy") {
    if (!state.services.some((s) => s.id === input.service))
      fail("Unknown service");
    if (
      !["route", "suppress"].includes(input.action) ||
      !["*", "critical", "warning", "info"].includes(input.severity)
    )
      fail("Invalid routing rule");
    if (
      input.action === "route" &&
      !state.members.some(
        (m) => m.id === input.owner && m.active && ["admin", "responder"].includes(m.role),
      )
    )
      fail("Route requires active responder");
    const old = state.policies.find(
      (p) => p.service === input.service && p.severity === input.severity,
    );
    if(input.baseVersion!==undefined&&input.baseVersion!==(old?.version??0))fail('Coordination rule changed; review the newer version before publishing',409);
    const workflow=input.workflow===null?undefined:input.workflow===undefined?old?.workflow:approveWorkflow(state,actor,input.workflow,old?.workflow,at);
    if((workflow||old?.workflow)&&input.baseVersion!==(old?.version??0))fail('Workflow rule changed; reload before approval',409);
    if(workflow&&input.action!=='route')fail('Approved workflows require a routed service rule',409);
    const correlation=input.correlation===null?undefined:input.correlation===undefined?old?.correlation:validateCorrelation(input.correlation);
    if(correlation&&!state.members.some(m=>m.id===input.owner&&m.active&&["admin","responder"].includes(m.role)))fail("Grouping requires an active coordination owner");
    const transformation=input.transformation===null?undefined:input.transformation===undefined?old?.transformation:validateTransformation(input.transformation);
    if((transformation||old?.transformation)&&input.baseVersion!==(old?.version??0))fail('Transformation policy changed; reload before publishing',409);
    const window=input.suppressionWindow===undefined?undefined:suppressionWindow(input.suppressionWindow);
    if(window&&(input.action!=='suppress'||!state.members.some(m=>m.id===input.owner&&m.active&&['admin','responder'].includes(m.role))))fail('Windowed suppression requires an active queue owner');
    if((window||old?.suppressionWindow||correlation||old?.correlation)&&input.baseVersion!==(old?.version??0))fail('Suppression policy changed; reload before publishing',409);
    const rule: Policy = {
      ...(workflow?{workflow}:{}),
      ...(transformation?{transformation}:{}),
      ...(window?{suppressionWindow:window}:{}),
      ...(correlation?{correlation}:{}),
      id: old?.id ?? crypto.randomUUID(),
      version: (old?.version ?? 0) + 1,
      service: input.service,
      severity: input.severity,
      action: input.action,
      owner: input.owner ?? "",
      reason: text(input.reason, "reason", window?300:500),
    };
    if (old) state.policies[state.policies.indexOf(old)] = rule;
    else state.policies.push(rule);
    state.policies.sort(
      (a, b) => Number(a.severity === "*") - Number(b.severity === "*"),
    );
    state.audit.push(
      stamp(
        actor.id,
        "policy",
        `${rule.id} version ${rule.version}: ${rule.reason}`,
        at,
      ),
    );
    return rule;
  }
  if (input.type === "member") {
    const member = state.members.find((m) => m.id === input.id);
    if (!member) fail("Unknown member");
    if(member.erased)fail("Erased identities cannot be reactivated; create a new member explicitly",410);
    if (input.field !== undefined) {
      if (!['role', 'active', 'access'].includes(input.field)) fail('Choose role or access');
      const field = input.field === 'access' ? 'active' : input.field;
      if (JSON.stringify((member as any)[field]) !== JSON.stringify(input.from)) fail('This value changed. Review the saved value before applying your edit.', 409);
      if (field === 'active' && typeof input.to !== 'boolean') fail('Choose active or revoked access');
      input = {...input, role: field === 'role' ? input.to : member.role, active: field === 'active' ? input.to : member.active};
    }
    if (!["admin", "responder", "viewer", "stakeholder"].includes(input.role))
      fail("Invalid role");
    if (
      member.role === "admin" &&
      (input.role !== "admin" || !input.active) &&
      state.members.filter((m) => m.role === "admin" && m.active).length === 1
    )
      fail("Cannot remove last admin");
    if (member.role === input.role && member.active === Boolean(input.active)) return {changed: false, message: 'Nothing to change'};
    if(!['admin','responder'].includes(input.role))for(const team of state.teams??[])if(team.managers.includes(member.id)){team.managers=team.managers.filter(id=>id!==member.id);team.revision++;}
    member.role = input.role;
    member.active = Boolean(input.active);
    if (!member.active || member.role !== 'admin') {
      for (const entry of state.audit) if (entry.actor === member.id) removeServiceDelegation(state, entry);
    }
    if (!member.active || !['admin','responder'].includes(member.role)) {
      for (const entry of state.audit) if (entry.kind === 'checklist-standing' && entry.actor === member.id) removeStanding(state, entry);
    }
    state.audit.push(
      stamp(actor.id, "member", `Changed ${member.name} ${input.field === 'role' ? 'role' : input.field ? 'access' : 'role/access'}`, at),
    );
    return member;
  }
  if (input.type === "declare") {
    const service = state.services.find((s) => s.id === input.service);
    if (!service) fail("Unknown service");
    if (!["critical", "warning", "info"].includes(input.severity))
      fail("Invalid severity");
    const ids = input.alerts ?? [];
    if (
      !Array.isArray(ids) ||
      ids.some(
        (id: string) =>
          !state.alerts.some((a) => a.id === id && (a.service === service.id || a.service===null&&state.intakeSources?.some(source=>a.source==='intake:'+source.id&&source.routing?.scope.includes(service.id)))),
      )
    )
      fail("Invalid linked alerts. Each one must be an existing alert on this service; declare one incident per service");
    const linked = state.incidents.find((incident) =>
      incident.alerts.some((id) => ids.includes(id)),
    );
    if (linked)
      // The linked incident may belong to a service the asking agent cannot read.
      throw new Fault(409, `An incident already exists for this alert: ${linked.title}. Open it from Alerts & events.`,
        {reason: 'An incident already exists for one of these alerts'});
    const incident: Incident = {
      id: crypto.randomUUID(),
      title: text(input.title, "title", 300),
      service: service.id,
      severity: input.severity,
      state: "declared",
      commander: null,
      revision: 1,
      createdAt: at,
      alerts: ids,
      timeline: [
        {...stamp(actor.id, "declared", text(input.summary, "impact summary", 3000), at), lifecycle:{from:null,to:"declared"}},
      ],
      runbook: service.runbook.map((text) => ({ text, done: false })),
      actions: [],
      recovery: "",
      review: "",
    };
    const urgency = declarationUrgency(state, service, ids, input.severity, at);
    if (urgency !== undefined) incident.urgency = urgency;
    instantiateIncidentTemplate(state,incident,input.incidentType);
    state.incidents.unshift(incident);
    return incident;
  }
  const incident = state.incidents.find((i) => i.id === input.incident);
  if (!incident) fail("Unknown incident", 404);
  if (incident.mergedInto && !["complete","accept-action"].includes(input.type)) fail("This incident is a retained alias; open the merged incident",409);
  // A note or the incident's own timers are no conflict for the person who answers it. Somebody else who was given it is, and
  // so is another incident that somebody merged into it.
  const taken = () => [incident.assignee, incident.commander].some(member => member && member !== actor.id) &&
    incident.timeline.some(entry => ["reassign", "assign-role"].includes(entry.kind));
  const unread = incident.revision - input.revision, waiting = !actor.machine && input.type === "transition" && input.state === "acknowledged" &&
    incident.state === "declared" && unread > 0 && !taken() && !incident.timeline.some(entry => entry.kind === "merge");
  if (input.revision !== incident.revision && !waiting)
    fail("Incident changed. Reload before applying your edit.", 409);
  const controlled = incidentControl(state, actor, incident, input, at, origin);
  if (controlled) return incident;
  const reviewResult = reviewCommand(state, actor, incident, input, at);
  if (reviewResult !== null) {
    incident.revision++;
    const accepted = input.type === 'review' && input.accept === true ? incident.reviewAcceptance : null;
    // Agent drafts also identify their author. Only acceptance carries a snapshot.
    if (input.type !== 'review' || accepted || actor.agent) {
      const kind = input.type === 'review' && !accepted ? 'review-draft' : input.type;
      const entry = stamp(actor.id, kind, reviewResult, at);
      if (input.type === 'complete') entry.actionId = input.action;
      if (accepted) entry.review = {rootCause:accepted.rootCause,impact:accepted.impact,review:incident.review,materialRevision:accepted.materialRevision,workspaceRevision:accepted.workspaceRevision};
      incident.timeline.push(entry);
    }
    return incident;
  }
  let lifecycle: Entry['lifecycle'];
  let description = "";
  if (input.type === "note") {
    description = text(input.text, "note", 3000);
  } else if (input.type === "transition") {
    const next: Record<string, string[]> = {
      declared: ["acknowledged"],
      acknowledged: ["mitigating", "recovered"],
      mitigating: ["recovered"],
      recovered: ["mitigating", "resolved"],
      resolved: [],
    };
    if (!next[incident.state].includes(input.state))
      fail(next[incident.state].length
        ? `This incident is ${incident.state}. Its next state is ${next[incident.state].join(" or ")}, not ${text(input.state, "state", 40)}.`
        : `This incident is ${incident.state}, so its state can no longer change.`);
    description = `${incident.state} → ${input.state}: ${text(input.summary, "transition summary", 3000)}`;
    if (input.state === "acknowledged") {
      const responder = actor.machine ? input.member : actor.id;
      if (!incident.commander) incident.commander = responder;
      incident.assignee = responder;
    }
    if (input.state === "recovered") {
      const evidence = recoveryEvidence(state, incident, input.evidence, origin);
      incident.recovery = evidence.url;
      if (evidence.reported) description += `. ${evidence.reported}`;
    }
    if (input.state === "resolved" && !incident.recovery)
      fail("Recovery must be evidenced before resolution");
    lifecycle={from:incident.state,to:input.state,...(input.state==='recovered'?{evidence:incident.recovery}:{}),...(actor.machine&&input.state==='acknowledged'?{member:input.member}:{})};
    incident.state = input.state;
  } else if (input.type === "runbook") {
    if (!Number.isInteger(input.index) || !incident.runbook[input.index])
      fail("Unknown runbook step");
    incident.runbook[input.index].done = Boolean(input.done);
    description = `Runbook ${input.index + 1}: ${input.done ? "completed" : "reopened"} — ${incident.runbook[input.index].text}`;
  } else return fail("Unknown command");
  incident.revision++;
  incident.timeline.push({...stamp(actor.id, input.type, description, at), ...(lifecycle ? {lifecycle} : {})});
  if (waiting) noteUnseen(state, incident, unread, actor.id, at);
  return incident;
}
export function validateArchive(value: any): State {
  if (!value || value.schemaVersion !== 1) fail("Unsupported archive");
  const object = (v: any, keys: string[], optional: string[] = []) => {
    if (
      !v ||
      typeof v !== "object" ||
      Array.isArray(v) ||
      Object.keys(v).some((k) => !keys.includes(k) && !optional.includes(k)) ||
      keys.some((k) => !(k in v))
    )
      fail("Invalid archive object fields");
  };
  const array = (v: any) => {
    if (!Array.isArray(v) || v.length > 10000) fail("Invalid archive array");
  };
  const integer = (v: any) => {
    if (!Number.isInteger(v) || v < 0) fail("Invalid archive integer");
  };
  const bool = (v: any) => {
    if (typeof v !== "boolean") fail("Invalid archive boolean");
  };
  const date = (v: any) => {
    if (typeof v !== "string" || !Number.isFinite(Date.parse(v)))
      fail("Invalid archive timestamp");
  };
  const entry = (e: any) => {
    object(e, ["id", "at", "actor", "kind", "text"], ["operationId", "grouping", "wholeMerge", "lifecycle", "review", "metadata", "actionId", "checklistAgent", "checklistService", "checklistCommands", "commander"]);
    if (e.wholeMerge !== undefined && (e.wholeMerge !== true || e.kind !== 'grouping-delegate' || !e.checklistAgent)) fail('Invalid whole merge designation');
    if (e.grouping !== undefined && !['merge-incidents','split-incident'].includes(e.kind)) fail('Unexpected grouping receipt');
    if (e.commander !== undefined && (e.kind !== 'assign-role' || e.commander !== null && !hasMember(e.commander)))
      fail('Invalid assigned commander');
    if (e.checklistCommands !== undefined && e.kind !== 'checklist-standing') fail('Unexpected checklist command history');
    if ((e.kind === "checklist-standing" || e.kind === "template-delegate" || e.kind === "grouping-delegate" || e.kind === "service-template" && !!e.metadata?.agent) !== (e.checklistService !== undefined) ||
        (e.kind === "checklist-delegate" || e.kind === "checklist-standing" || e.kind === "template-delegate" || e.kind === "grouping-delegate") !== (e.checklistAgent !== undefined)) fail("Unexpected checklist designation");
    validateLifecycleEntry(e);
    if(e.actionId!==undefined){
      if(e.kind!=='complete')fail('Unexpected follow-up reference');
      text(e.actionId,'follow-up reference',100);
    }
    if(e.metadata!==undefined){
      object(e.metadata,[],['event','policyVersion','rule','receipt','agent']);
      for(const key of ['event','rule','receipt'])if(e.metadata[key]!==undefined&&e.metadata[key]!==null)text(e.metadata[key],'metadata '+key,200);
      if(e.metadata.policyVersion!==undefined&&(!Number.isSafeInteger(e.metadata.policyVersion)||e.metadata.policyVersion<1))fail('Invalid timeline policy version');
      const agent=e.metadata.agent;
      if(agent!==undefined){
        object(agent,['agent','for','label','sponsor'],['client','clientRevision','approvers']);
        for(const person of [agent.agent,agent.for]){object(person,['id','name']);text(person.id,'agent attribution identity',200);text(person.name,'agent attribution name',200);}
        text(agent.label,'agent attribution label',500);text(agent.sponsor,'agent sponsor',100);
        if(agent.for.id!==agent.sponsor||!value.members.some((m:any)=>m.id===agent.sponsor))fail('Invalid agent sponsor');
        if(agent.client!==undefined&&(!value.apiClients?.some((c:any)=>c.id===agent.client&&c.owner===agent.sponsor)||e.actor!==agent.client))fail('Invalid agent client attribution');
        if(agent.clientRevision!==undefined&&(!Number.isSafeInteger(agent.clientRevision)||agent.clientRevision<1))fail('Invalid agent client revision');
        if(agent.client===undefined&&e.actor!==agent.agent.id)fail('Invalid agent actor attribution');
        if(agent.approvers!==undefined){array(agent.approvers);if(agent.approvers.length>100||new Set(agent.approvers.map((p:any)=>p.id)).size!==agent.approvers.length)fail('Invalid agent approvers');for(const person of agent.approvers){object(person,['id','name']);text(person.name,'approver name',200);if(!value.members.some((m:any)=>m.id===person.id))fail('Invalid agent approver');}}
      }
    }
    if (e.operationId !== undefined) text(e.operationId, "operation ID", 100);
    text(e.id, "entry ID", 100);
    date(e.at);
    text(e.actor, "actor", 200);
    text(e.kind, "kind", 100);
    text(e.text, "entry text", 10000);
  };
  const member = (m: any) => {
    object(m, ["id", "name", "role", "active"],["erased"]);
    if(m.erased!==undefined&&(m.erased!==true||m.active||!(m.name==='Erased member'||/^Erased integration(?: [1-9][0-9]*)?$/.test(m.name))))fail("Invalid erased identity placeholder");
    text(m.id, "member ID", 100);
    text(m.name, "member name", 100);
    if (!["admin", "responder", "viewer", "stakeholder"].includes(m.role))
      fail("Invalid archive role");
    bool(m.active);
  };
  const policy = (p: any) => {
    object(p, [
      "id",
      "version",
      "service",
      "severity",
      "action",
      "owner",
      "reason",
    ], ["suppressionWindow","correlation","transformation","workflow"]);
    if(p.workflow!==undefined){workflowShape(p.workflow);if(p.action!=="route")fail("Invalid workflow rule");}
    if(p.transformation!==undefined)validateTransformation(p.transformation);
    if(p.correlation!==undefined){validateCorrelation(p.correlation);if(!p.owner)fail("Grouping requires an owner");}
    if(p.suppressionWindow!==undefined){suppressionWindow(p.suppressionWindow);if(p.action!=="suppress"||!p.owner)fail("Invalid windowed suppression");text(p.reason,"reason",300);}
    integer(p.version);
    text(p.id, "policy ID", 100);
    text(p.reason, "reason", 500);
    if (
      !["route", "suppress"].includes(p.action) ||
      !["*", "critical", "warning", "info"].includes(p.severity)
    )
      fail("Invalid archive policy");
  };
  const decision = (d: any) => {
    object(d, ["policy", "version", "action", "owner", "reason"],["correlation","transformation"]);
    if(d.correlation!==undefined)validateCorrelationDecision(d.correlation);
    if (!["route", "suppress", "unmatched"].includes(d.action))
      fail("Invalid routing decision");
    text(d.reason, "reason", 500);
    if (d.version !== null) integer(d.version);
    if (d.policy !== null) text(d.policy, "policy", 100);
    if (d.owner !== null) text(d.owner, "owner", 100);
  };
  object(value, [
    "schemaVersion",
    "revision",
    "members",
    "services",
    "policies",
    "events",
    "alerts",
    "incidents",
    "audit",
  ], ["teams", "erasedReportCases", "scheduleRecords", "businessServices", "erasureFences", "keyAllowances", "triage", "changes", "changeSources", "intakeSources", "intakeReceipts", "emailAddresses", "emailRules", "emailSamples", "emailReceipts", "emailQuarantine", "apiClients", "apiEndpoints", "apiOperations", "apiOutbox"]);
  if (value.schemaVersion !== 1) fail("Unsupported archive");
  integer(value.revision);
  if(value.erasureFences!==undefined)validateErasureFences(value.erasureFences);
  for (const key of [
    "members",
    "services",
    "policies",
    "events",
    "alerts",
    "incidents",
    "audit",
  ]) {
    // Intake audit and once-per-window owner notices are retained history;
    // their count is not an authored-record allocation or an eviction policy.
    if(key==='audit') { if(!Array.isArray(value[key]))fail("Invalid archive array"); }
    else array(value[key]);
    if (
      value[key].some((v: any) => !v || typeof v.id !== "string") ||
      new Set(value[key].map((v: any) => v.id)).size !== value[key].length
    )
      fail("Invalid archive identities");
  }
  validateAllowances(value);
  validateBusinessStatus(value);
  validateManualRecords(value);
  validateDeadlines(value);
  value.members.forEach(member);
  validateTeams(value);
  if (!value.members.some((m: any) => m.active && m.role === "admin"))
    fail("Archive needs an active administrator");
  const hasMember = (id: any) => value.members.some((m: any) => m.id === id);
  const hasService = (id: any) => value.services.some((s: any) => s.id === id);
  if (
    new Set(value.members.filter((m:any)=>!m.erased).map((m: any) => m.name)).size !== value.members.filter((m:any)=>!m.erased).length
  )
    fail("Duplicate member names");
  for (const s of value.services) {
    object(s, ["id", "name", "environment", "owner", "runbook", "pager"], ["team", "ownership", "dependencies", "dependencyImport", "urgencyRules", "responsePolicies", "incidentTemplates", "templateDelegation", "groupingDelegation", "checklistStanding", "userAssignments", "ackTimeouts", "pageTogether"]);
    if (s.pageTogether !== undefined) validatePageTogether(s.pageTogether);
    text(s.name, "service", 200);
    text(s.environment, "environment", 100);
    if (s.owner !== "" && !hasMember(s.owner)) fail("Invalid service references");
    array(s.runbook);
    if (s.runbook.length > 30) fail("Invalid runbook length");
    s.runbook.forEach((v: any) => text(v, "runbook", 500));
    link(s.pager);
  }
  for (const p of value.policies) {
    policy(p);
    if (!hasService(p.service) || ((p.action === "route" || p.suppressionWindow) && !hasMember(p.owner)))
      fail("Invalid policy references");
  }
  if (
    new Set(value.policies.map((p: any) => p.service + ":" + p.severity))
      .size !== value.policies.length
  )
    fail("Duplicate policy selectors");
  const eventKeys = new Set();
  for (const e of value.events) {
    object(e, [
      "source",
      "eventId",
      "service",
      "environment",
      "key",
      "generation",
      "intent",
      "severity",
      "title",
      "observedAt",
      "evidence",
      "id",
      "acceptedAt",
      "decision",
      "routingSnapshot",
    ], ["urgency","priority"]);
    signalInput(e,typeof e.source==="string"&&e.source.startsWith("email:"),typeof e.source==="string"&&e.source.startsWith("intake:")?identityLimit(value.intakeSources?.find((source:any)=>source.id===e.source.slice(7))?.provider??"native"):200);
    date(e.acceptedAt);
    if (
      !value.services.some(
        (s: any) => s.id === e.service && s.environment === e.environment,
      )
    )
      fail("Invalid event references");
    decision(e.decision);
    object(e.routingSnapshot, ["policies", "members", "evaluatedAt"]);
    array(e.routingSnapshot.policies);
    array(e.routingSnapshot.members);
    e.routingSnapshot.policies.forEach(policy);
    e.routingSnapshot.members.forEach(member);
    date(e.routingSnapshot.evaluatedAt);
    if(e.routingSnapshot.policies.some((p:any)=>p.id===e.decision.policy&&p.version===e.decision.version&&p.correlation)&&e.decision.action!=="unmatched"&&!e.decision.correlation)fail("Missing frozen correlation explanation");
    const k = JSON.stringify([e.source, e.eventId]);
    if (eventKeys.has(k)) fail("Duplicate source event identities");
    eventKeys.add(k);
  }
  const alertKeys = new Set();
  for (const a of value.alerts) {
    object(a, [
      "id",
      "source",
      "service",
      "environment",
      "key",
      "generation",
      "state",
      "events",
      "owner",
      "suppressed",
    ], ["urgency", "urgencyRevision", "urgencyHistory", "priority", "obligation", "revision", "coordination", "originalSeverity", "originalPriority", "onCall", "quiet"]);
    if (
      !(a.service===null ? a.environment==='' && a.events.length===0 && value.intakeReceipts?.some((r:any)=>r.alert===a.id&&r.incomplete&&r.service===null&&r.source===a.source.slice(7)&&r.key===a.key&&r.generation===a.generation) : value.services.some(
        (s: any) => s.id === a.service && s.environment === a.environment,
      )) ||
      !["active", "recovered"].includes(a.state) ||
      (a.owner !== null && !hasMember(a.owner))
    )
      fail("Invalid alert references");
    const firstClassification=value.events.find((e:any)=>e.id===a.events[0]);
    if(firstClassification?.decision.transformation||a.originalSeverity!==undefined||a.originalPriority!==undefined){const first=firstClassification;if(!first?.decision.transformation||a.originalSeverity!==first.severity||a.originalPriority!==(first.priority??null))fail('Invalid original alert classification');}
    validateAlertCoordination(value,a);
    validateAlertObligation(value,a);
    validateQuiet(value,a);
    validateOnCall(value,a);
    text(a.generation, "generation", 100);
    bool(a.suppressed);
    if(a.priority!==undefined&&!/^P[1-5]$/.test(a.priority))fail("Invalid alert priority");
    array(a.events);
    if (
      a.events.some(
        (id: any) =>
          !value.events.some(
            (e: any) =>
              e.id === id &&
              e.source === a.source &&
              e.service === a.service &&
              e.environment === a.environment &&
              e.key === a.key &&
              e.generation === a.generation,
          ),
      )
    )
      fail("Invalid alert event references");
    const k = JSON.stringify([
      a.source,
      a.service,
      a.environment,
      a.key,
      a.generation,
    ]);
    if (alertKeys.has(k)) fail("Duplicate alert generations");
    alertKeys.add(k);
  }
  for (const i of value.incidents) {
    object(i, [
      "id",
      "title",
      "service",
      "severity",
      "state",
      "commander",
      "revision",
      "createdAt",
      "alerts",
      "timeline",
      "runbook",
      "actions",
      "recovery",
      "review",
    ], ["assignee", "urgency", "priority", "scribe", "communications", "rootCause", "impact", "reviewAcceptance", "automaticDeclaration", "sourceRecovery", "sourceRecoveryHistory", "template", "checklistDelegation", "mergedInto", "mergedSources", "splitFrom", "manualPage", "responderRequests", "responders", "deadlines"]);
    validateIncidentControls(i, value.members);
    text(i.title, "incident", 300);
    if (
      !hasService(i.service) ||
      ![
        "declared",
        "acknowledged",
        "mitigating",
        "recovered",
        "resolved",
      ].includes(i.state) ||
      !["critical", "warning", "info"].includes(i.severity) ||
      (i.commander !== null && !hasMember(i.commander))
    )
      fail("Invalid incident");
    integer(i.revision);
    date(i.createdAt);
    array(i.alerts);
    if (
      i.alerts.some(
        (id: any) =>
          !value.alerts.some(
            (a: any) => a.id === id && incidentAlertLinkAllowed(value,i,a),
          ),
      )
    )
      fail("Invalid incident alert references");
    array(i.timeline);
    i.timeline.forEach(entry);
    if(i.timeline.some((e:any)=>e.lifecycle?.member!=null&&!hasMember(e.lifecycle.member)))fail("Invalid named responder reference");
    if (i.timeline.some((e: any) => !hasMember(e.actor) && !value.apiClients?.some((c:any)=>c.id===e.actor) && !e.metadata?.agent && !validResponseSourceEntry(value,i,e) && !validDeadlineEntry(i,e) && !validOnCallEntry(value,i,e)))
      fail("Invalid incident attribution");
    array(i.runbook);
    for (const r of i.runbook) {
      object(r, ["text", "done"]);
      text(r.text, "runbook", 500);
      bool(r.done);
    }
    array(i.actions);
    for (const a of i.actions) {
      object(a, ["id", "title", "owner", "due", "done", "evidence"], ["priority", "completionPolicy", "escalationRecipient", "submission", "accepted"]);
      text(a.id, "action ID", 100);
      text(a.title, "action", 500);
      date(a.due);
      bool(a.done);
      link(a.evidence);
      if (!hasMember(a.owner) || (a.done && !a.evidence))
        fail("Invalid follow-up references/evidence");
    }
    link(i.recovery);
    if (["recovered", "resolved"].includes(i.state) && !i.recovery)
      fail("Missing recovery evidence");
    if (typeof i.review !== "string" || i.review.length > 10000)
      fail("Invalid review");
  }
  value.audit.forEach(entry);
  validateUrgencyArchive(value);
  validateIncidentRelations(value);
  validateIncidentTemplateArchive(value);
  validateResponseArchive(value);
  validateReviewFields(value);
  validateChangeArchive(value);
  validateIntakeArchive(value);
  validateCorrelationEvents(value);
  validateTransformationEvents(value);
  validateEmailArchive(value);
  validateAutomation(value);
  if(value.erasedReportCases!==undefined){
    if(!Array.isArray(value.erasedReportCases)||value.erasedReportCases.length>10000)fail('Invalid erased report cases');
    const ids=new Set<string>();
    for(const row of value.erasedReportCases){
      object(row,['id','service','declaredAt']);
      if(typeof row.id!=='string'||!/^erased-case-[0-9a-f-]{36}$/.test(row.id)||ids.has(row.id))fail('Invalid erased report case identity');
      ids.add(row.id);if(!value.services.some((service:any)=>service.id===row.service))fail('Invalid erased report case service');date(row.declaredAt);
    }
  }
  validateScheduleRecords(value);
  if (value.triage !== undefined) validateTriageRecords(value.triage, value);
  return structuredClone(value);
}
