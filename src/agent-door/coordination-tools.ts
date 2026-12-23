import { existingDeclaration } from './grouping-tools'
import type { Bindings } from '../auth.server'
import { checklistTarget } from '../incident-workflows/template'
import { command, fail, type Incident } from '../family/response-operations/domain'
import { defineTool, ToolRefusal, type JsonSchema, type ToolContext, type ToolDefinition } from '../modules/agent-door/index.ts'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative } from './native'
import { eventReceivers } from '../automation/model'
import { guardCoordinationPolicy } from './receiver-sponsor'
import { type EffectFence, sponsorFence } from './effect-authority'
import { protectedRecords } from './resources'
import { pagingSnapshot } from '../paging-store'
import { responseContext } from '../manual-pages/context'
import { assignmentRule, responseTargets } from '../manual-pages/model'
import { auditIdentity } from '../audit-store'
import { incidentWithinServices } from '../incident-workflows/scope'
import { deadlineUpdateService, expireAgentDeadline } from './deadlines'

const string = (maxLength = 3000): JsonSchema => ({ type: 'string', minLength: 1, maxLength })
const revision: JsonSchema = { type: 'integer', minimum: 0 }
const member: JsonSchema = { type: ['string', 'null'], maxLength: 100 }
type Args = Record<string, unknown>
const updateFields:Record<string,string[]>={
  'template-check':['incident','revision','item','done'],
  reassign:['incident','revision','member','reason'],
  'assign-role':['incident','revision','role','member','reason'],
  transition:['incident','revision','state','summary','evidence'],
  'manual-page':['service','title','severity','urgency','priority','description','users','policy','incidentType','operationId'],
  snooze:['incident','revision','minutes'],
  'cancel-deadline':['incident','revision'],
  'expire-deadline':['incident','revision','deadline'],
}
type Operation = {
  name: string; title: string; description: string; scope: string; clauses: string[]
  properties: Record<string, JsonSchema>; required: string[]
  input(args: Args): Record<string, unknown>
}
const operations: Operation[] = [
  { name: 'incidents.declare', title: 'Declare an incident', description: 'Declare native coordination with a copied runbook and the current frozen template. Optionally choose incidentType from oncall.templates.read. Inspect template.version on the result. Declaring messages nobody. To reach the person on call, call oncall.incidents.page with the new incident ID. Revision is the current workspace revision. Already linked alerts return the existing incident reference with incidents:read. Inspect mixed links with incidents.grouping.', scope: 'incidents:write', clauses: ['OC-004', 'OC-050', 'OC-056'],
    properties: { service: string(100), revision, incidentType: string(100), title: string(300), summary: string(), severity: { enum: ['critical', 'warning', 'info'] }, alerts: { type: 'array', items: string(100), maxItems: 200, uniqueItems: true } }, required: ['service', 'title', 'summary', 'severity'],
    input: a => ({ type: 'declare', service: a.service, incidentType: a.incidentType, title: a.title, summary: a.summary, severity: a.severity, alerts: a.alerts ?? [] }) },
  { name: 'incidents.update', title: 'Update an incident', description: 'Complete or reopen a frozen response checklist item (template-check, item ID and boolean done) only with your sponsoring commander’s incident or continuing service designation. Record progress only. Reassign responsibility, change a coordination role, record mitigation or recovery, snooze, cancel pending deadlines, or explicitly expire a due deadline at the current revision. Recovery needs evidence, a URL. Leave evidence out when the incident has sourceRecovery: the recovery its monitoring sources reported is then recorded as the evidence. Without either, the change is refused. None of these changes messages anybody: use oncall.incidents.page to page the person on call. The manual-page change declares a new incident and records who was asked. It needs service, title and operationId, and takes severity, urgency, priority, description, incidentType and either users or policy. Send no incident or revision with it.', scope: 'incidents:write', clauses: ['OC-004', 'OC-027', 'OC-050', 'OC-058'],
    properties: { incident: string(100), revision, item: string(100), done: { type: 'boolean' }, change: { enum: ['template-check', 'reassign', 'assign-role', 'transition', 'manual-page', 'snooze', 'cancel-deadline', 'expire-deadline'], description: 'Every change except manual-page needs incident and revision.' }, service: string(100),title:string(300),severity:{enum:['critical','warning','info']},urgency:{enum:['high','low']},priority:{enum:['P1','P2','P3','P4','P5']},policy:string(100),users:{type:'array',items:string(100),maxItems:100,uniqueItems:true,description:'manual-page only: IDs of active responders. Omit it, or omit policy.'},description:string(3000),incidentType:string(100),operationId:{type:'string',pattern:'^[A-Za-z0-9_-]{16,100}$',description:'manual-page only: your own ID for this record. Repeating it returns the same incident.'},deadline:string(100),minutes:{type:'integer',minimum:1},state: { enum: ['mitigating', 'recovered'] }, summary: string(), evidence: string(2000), member, role: { enum: ['commander', 'scribe', 'communications', 'assignee'] }, reason: string() }, required: ['change'],
    input: a => ({...Object.fromEntries((updateFields[String(a.change)]??[]).filter(key=>a[key]!==undefined).map(key=>[key,a[key]])),type:a.change}) },
  { name: 'incidents.acknowledge', title: 'Acknowledge for a named responder', description: 'Record the agent acknowledgment naming an active human responder. This is attributed to the agent, not a human attestation.', scope: 'incidents:write', clauses: ['OC-004', 'OC-053'],
    properties: { incident: string(100), revision, member: string(100), summary: string() }, required: ['incident', 'revision', 'member', 'summary'],
    input: a => ({ type: 'transition', state: 'acknowledged', incident: a.incident, revision: a.revision, member: a.member, summary: a.summary }) },
  { name: 'incidents.resolve', title: 'Resolve a recovered incident', description: 'Commit the resolution of one recovered incident with retained recovery evidence and a summary. An incident goes from declared to acknowledged (oncall.incidents.acknowledge), then recovered (oncall.incidents.update with change transition, state recovered and an evidence URL), then resolved. Company commitment and sensitive policies apply. Requires its current revision.', scope: 'incidents:write', clauses: ['OC-004', 'OC-056'],
    properties: { incident: string(100), revision, summary: string() }, required: ['incident', 'revision', 'summary'],
    input: a => ({ type: 'transition', state: 'resolved', incident: a.incident, revision: a.revision, summary: a.summary }) },
  { name: 'notes.add', title: 'Add an incident note', description: 'Append a literal agent-attributed note at the current incident revision.', scope: 'incidents:write', clauses: ['OC-004', 'OC-008'],
    properties: { incident: string(100), revision, text: string() }, required: ['incident', 'revision', 'text'],
    input: a => ({ type: 'note', incident: a.incident, revision: a.revision, text: a.text }) },
  { name: 'reviews.update', title: 'Write or accept an incident review', description: 'Use oncall.reviews.read on a resolved incident. Pass incidentRevision as revision and workspaceRevision as materialWorkspaceRevision. Supply all three fields. Set accept false to save a draft or true for an attributed commitment. Earlier acceptances remain on the timeline. No follow-up is accepted.', scope: 'incidents:write', clauses: ['OC-036', 'OC-053'],
    properties: { incident: string(100), revision, materialWorkspaceRevision: revision, text: string(10000), rootCause: string(), impact: string(), accept: { type: 'boolean' } },
    required: ['incident', 'revision', 'materialWorkspaceRevision', 'text', 'rootCause', 'impact', 'accept'],
    input: a => ({ type: 'review', incident: a.incident, revision: a.revision, materialRevision: a.revision, materialWorkspaceRevision: a.materialWorkspaceRevision, text: a.text, rootCause: a.rootCause, impact: a.impact, accept: a.accept }) },
  { name: 'actions.create', title: 'Create a follow-up', description: 'Create an owned, due-dated native follow-up. Choose evidence or human-review (default) at any priority, including P1. No production action runs.', scope: 'actions:write', clauses: ['OC-005', 'OC-053'],
    properties: { incident: string(100), revision, title: string(500), owner: string(100), due: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, priority: { enum: ['P1', 'P2', 'P3'] }, completionPolicy: { enum: ['evidence', 'human-review'] }, escalationRecipient: string(100) }, required: ['incident', 'revision', 'title', 'owner', 'due'],
    input: a => ({ type: 'action', incident: a.incident, revision: a.revision, title: a.title, owner: a.owner, due: a.due, priority: a.priority, completionPolicy: a.completionPolicy, escalationRecipient: a.escalationRecipient }) },
  { name: 'actions.submit', title: 'Submit follow-up evidence', description: 'Submit an HTTP(S) evidence URL at the current parent incident revision. The saved evidence policy completes the record at any priority as an automation claim. Human-review work stays open until a person accepts it.', scope: 'actions:write', clauses: ['OC-005', 'OC-053'],
    properties: { incident: string(100), revision, action: string(100), evidence: string(2000) }, required: ['incident', 'revision', 'action', 'evidence'],
    input: a => ({ type: 'complete', incident: a.incident, revision: a.revision, action: a.action, evidence: a.evidence }) },
]

function resolutionEvidence(args:Args, access:Awaited<ReturnType<typeof nativeAccess>>, incident:Incident|undefined) {
  if (!incident || incident.state!=='recovered' || !incident.recovery || incident.revision!==args.revision)
    throw new ToolRefusal('revision_conflict')
  // A receiver URL and active administrator do not establish its downstream audience.
  if (args.native_operation!==undefined || access.client || eventReceivers(access.state,incident.service).length ||
      incident.manualPage || incident.sourceRecovery || incident.deadlines?.length || incident.responderRequests?.length)
    throw new ToolRefusal('effect_evidence_unavailable')
  return {workspaceRevision:access.state.revision,incident:incident.id,incidentRevision:incident.revision,
    service:incident.service,before:'recovered',after:'resolved',receivers:[],automaticObligations:[]}
}

// Only incident record edits with a known internal audience can participate in
// effect policy. Never enroll paging, deadline or responder-request execution.
function coordinationEvidence(name:string, args:Args, current:Awaited<ReturnType<typeof nativeAccess>>, incident?:Incident) {
  if (name === 'incidents.resolve') return resolutionEvidence(args, current, incident)
  const service = incident?.service ?? String(args.service)
  const edit = name === 'incidents.update' ? String(args.change) : name
  const publishes = ['incidents.declare','incidents.acknowledge','actions.create','actions.submit','reassign','assign-role'].includes(edit)
  const recordOnly = ['notes.add','reviews.update','transition','template-check'].includes(edit)
  if (current.client || args.native_operation !== undefined || !(publishes || recordOnly) ||
      publishes && eventReceivers(current.state,service).length ||
      name === 'incidents.acknowledge' && current.state.services.find(row=>row.id===service)?.ackTimeouts?.at(-1)?.minutes ||
      incident?.manualPage || incident?.deadlines?.some(row=>row.state==='pending') ||
      incident?.responderRequests?.length)
    throw new ToolRefusal('effect_evidence_unavailable')
  return {workspaceRevision:current.state.revision,service,incident:incident?.id??null,incidentRevision:incident?.revision??null,
    receivers:[],automaticObligations:[]}
}

export function coordinationTools(env: Bindings): ToolDefinition[] {
  return operations.map(operation => {
    const surfaceId = `oncall.${operation.name}.internal`
    const access = async (args: Args, ctx: ToolContext, replay = false) => {
      const current = await nativeAccess(env, ctx, operation.scope)
      const manualPage = operation.name === 'incidents.update' && args.change === 'manual-page'
      if (manualPage && args.service === undefined) fail('manual-page declares a new incident, so it needs service, title and operationId. To page about an existing incident, call oncall.incidents.page', 400)
      const incident = manualPage || args.incident === undefined ? undefined : current.state.incidents.find(row => row.id === args.incident)
      if(incident&&!incidentWithinServices(current.state,incident,current.services))fail('Record not found in this client scope',404)
      const service = operation.name === 'incidents.declare' || manualPage ? args.service : incident?.service
      if (typeof service !== 'string' || !current.services.includes(service) || !current.state.services.some(row => row.id === service)) fail('Record not found in this client scope', 404)
      let manual
      if (manualPage) {
        const snapshot = await pagingSnapshot(env.DB)
        if (snapshot.workspace.revision !== current.state.revision) fail('Native revision changed; reload before applying', 409)
        const context = responseContext(snapshot, ctx.now())
        const targets = responseTargets(current.state, args, service, context, false)
        const assignment = assignmentRule(current.state, service)
        const services = [...new Set([service, ...targets.filter(target => target.kind !== 'user').map(target => target.id),
          ...(targets.some(target => target.kind === 'user') && assignment.mode === 'escalate' && context.policies.some(policy => policy.service === assignment.policy) ? [assignment.policy] : [])])].sort()
        if (services.some(id => !current.services.includes(id))) fail('Record not found in this client scope', 404)
        manual = { pagingRevision: snapshot.revision, services }
      }
      const existing = operation.name === 'incidents.declare' ? existingDeclaration(current, args, replay) : undefined
      return { current, incident, manual, existing }
    }
    const run = (args:Args, ctx:ToolContext, fence?:EffectFence) => nativeCall(async () => {
        if(!fence&&operation.name==='incidents.update'&&args.change==='expire-deadline')return expireAgentDeadline(env,args,ctx)
        const { current, incident, existing } = await access(args, ctx)
        if (fence) {
          fence=sponsorFence(ctx,fence)
          const evidence=coordinationEvidence(operation.name, args, current, incident)
          if (fence.plan.evidence.workspaceRevision!==evidence.workspaceRevision) throw new ToolRefusal('revision_conflict')
          current.guard.sql+=' AND ('+fence.sql+')'
          current.guard.values.push(...fence.values)
        } else if (ctx.consent && ctx.decidedPolicy?.source === 'business') {
          await guardCoordinationPolicy(env, current, ctx)
        }
        const currentRevision = incident?.revision ?? current.state.revision
        if ((incident||args.revision!==undefined)&&args.revision !== currentRevision) throw new ToolRefusal('revision_conflict', 'Native revision changed; reload before applying', { current_revision: currentRevision })
        if (existing) {
          const guard = await env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=? AND (${current.guard.sql})`)
            .bind(current.state.revision, ...current.guard.values).first()
          if (!guard) throw new ToolRefusal('revision_conflict')
          return {result:{outcome:'already_linked', id:existing.id, revision:existing.revision},
            resources:[{uri:'oncall://incidents/' + existing.id, name:'Existing incident'}]}
        }
        const actor = nativeActor(current, ctx)
        actor.agent = { ...actor.agent!, approvers: ctx.approvers.map(({ id, name }) => ({ id, name })) }
        const nativeInput=operation.input(args)
        // A cleared Scribe is also null. Read the pre-command timeline to distinguish the first assignment.
        const firstScribeAssignment = operation.name === 'incidents.update' && nativeInput.type === 'assign-role'
          && nativeInput.role === 'scribe' && typeof nativeInput.member === 'string' && incident
          && incident.scribe == null && !protectedRecords(incident)
          && !incident.timeline.some(entry => entry.kind === 'assign-role' && entry.text.startsWith('scribe: '))
        let context
        if(['manual-page','snooze','cancel-deadline'].includes(String(nativeInput.type))){
          const snapshot=await pagingSnapshot(env.DB)
          if(snapshot.workspace.revision!==current.state.revision)fail('Native revision changed; reload before applying',409)
          current.guard.sql+=' AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?)';current.guard.values.push(snapshot.revision)
          context=responseContext(snapshot,ctx.now())
        }
        const result = command(current.state, actor, nativeInput, new Date(ctx.now()).toISOString(),context,env.AUTH_ORIGIN) as Incident
        const auditType = operation.name === 'incidents.resolve' ? 'command.transition'
          : operation.name === 'incidents.declare' ? 'command.declare'
          : operation.name === 'incidents.acknowledge' ? 'command.transition'
          : firstScribeAssignment ? 'command.assign-role' : operation.name
        nativeAudit(env, ctx, auditType, result.id)
        if(operation.name==='incidents.acknowledge')auditIdentity(env.DB,{namedMember:{kind:'member',id:String(args.member)}})
        // As for a person, answering an alarm is never refused for want of space.
        await persistNative(env, current, undefined, nativeInput.type === 'transition')
        const uri = `oncall://incidents/${result.id}`
        ctx.emit(operation.name, uri, { incident: result.id, revision: result.revision })
        if(['action','complete'].includes(String(nativeInput.type))){const action=result.actions.find(row=>row.id===args.action)??result.actions.at(-1);if(action)ctx.emit('action.updated',`oncall://actions/${action.id}`,{incident:result.id,action:action.id,revision:result.revision})}
        return { result, resources: [{ uri, name: result.title }] }
      })
    return defineTool({
      name: `oncall.${operation.name}`, title: operation.title, description: operation.description,
      scope: operation.scope, readOnly: false, clauses: operation.clauses, untrusted: true,
      classes: operation.name === 'reviews.update' ? ['standard', 'commitment', 'sensitive']
        : operation.name === 'incidents.resolve' ? ['commitment', 'sensitive']
        : operation.name === 'incidents.declare' ? ['standard']
        : operation.name === 'incidents.update' ? ['standard', 'sensitive', 'live'] : ['standard', 'sensitive'],
      inputSchema: { type: 'object', additionalProperties: false, properties: operation.properties, required: operation.required },
      outputSchema: { type: 'object', properties: { id: string(100), revision: { type: 'integer', minimum: 1 } }, required: ['id', 'revision'] },
      classify: (args, ctx, completed) => nativeCall(async () => {
        const { incident, manual } = await access(args, ctx, !!completed)
        const deadlineChange = operation.name === 'incidents.update' && ['snooze', 'cancel-deadline', 'expire-deadline'].includes(String(args.change))
        // Completed facts come only from Base's exact committed call; native
        // sponsorship and service scope still gate the replay above.
        if ((deadlineChange || operation.name === 'reviews.update') && completed) return [...completed]
        const deadlineService = deadlineChange ? await deadlineUpdateService(env, args, ctx) : null
        const count = protectedRecords(incident) + Number(operation.name === 'reviews.update') + Number(typeof args.evidence === 'string' && !!args.evidence)
        // Resolution and changing review acceptance bind one native incident.
        // It moves no money: XXX denotes no currency, never a caller's valuation.
        const primary = operation.name === 'incidents.resolve' ||
          operation.name === 'reviews.update' && (args.accept || incident?.reviewAcceptance)
          ? { class: 'commitment' as const, facts: { measure: 0, currency: 'XXX', counterparty: 'internal' as const } }
          : { class: 'standard' as const, facts: { measure: 1 } }
        return [primary, ...(count ? [{ class: 'sensitive' as const, facts: { measure: count, kind: 'personal_or_incident_evidence' } }] : []), ...(manual || deadlineService ? [{ class: 'live' as const, facts: { measure: 1, service: manual ? manual.services.join(', ') : deadlineService! } }] : [])]
      }),
      target: (args, ctx) => nativeCall(async () => {
        const { current, incident, existing } = await access(args, ctx)
        if (operation.name === 'incidents.update' && args.change === 'template-check') {
          if (!incident) throw new ToolRefusal('not_found')
          if (args.revision !== incident.revision) throw new ToolRefusal('revision_conflict', 'Reload the current checklist', { current_revision: incident.revision })
          checklistTarget(current.state, nativeActor(current, ctx), operation.input(args))
        }
        if (operation.name === 'reviews.update') {
          if (incident?.state !== 'resolved' || incident.mergedInto || incident.revision !== args.revision ||
              current.state.revision !== args.materialWorkspaceRevision)
            throw new ToolRefusal('revision_conflict', 'Reload the current incident review material')
        }
        if (operation.name === 'actions.submit') {
          // Resolve the scoped follow-up before disclosing its parent revision.
          // Base skips this admission resolver for exact completed-result retries;
          // the execution guard below still protects changes after admission.
          if (!incident?.actions.some(row => row.id === args.action)) throw new ToolRefusal('not_found')
          if (args.revision !== incident.revision) throw new ToolRefusal('revision_conflict', 'Native revision changed; reload before applying', { current_revision: incident.revision })
        }
        if (incident) return { kind: 'incident', id: incident.id }
        if (existing) return {kind:'incident', id:existing.id}
        const service = current.state.services.find(row => row.id === args.service)!
        return { kind: 'service', id: service.id }
      }),
      revision: (args, ctx) => nativeCall(async () => { const { current, incident } = await access(args, ctx); return incident?.revision ?? current.state.revision }),
      summary: (args, ctx) => nativeCall(async () => {
        const { current, incident, manual, existing } = await access(args, ctx)
        if (existing) return {target:{id:existing.id, name:'Existing incident'},
          items:['Return the current link only', existing.id, 'Revision ' + existing.revision]}
        // Fresh preparation checks the scoped incident before creating an approval.
        // Replays skip summary; approval execution checks drift at the write guard.
        if (operation.name === 'incidents.resolve' && incident && !ctx.approvers.length && args.revision !== incident.revision) {
          throw new ToolRefusal('revision_conflict', 'Native revision changed; reload before applying', { current_revision: incident.revision })
        }
        const target = incident ?? current.state.services.find(row => row.id === args.service)!
        const action = incident?.actions.find(row => row.id === args.action)
        const deadlinePaging = operation.name === 'incidents.update' && ['snooze', 'cancel-deadline', 'expire-deadline'].includes(String(args.change))
          ? (await pagingSnapshot(env.DB)).revision : undefined
        const deadlineSummary = operation.name === 'incidents.update' ? ({
          snooze: 'Record a snooze; paging OFF',
          'cancel-deadline': 'Cancel pending re-trigger deadlines; paging OFF',
          'expire-deadline': 'Record due re-trigger expiry; paging OFF',
        } as Record<string, string>)[String(args.change)] : undefined
        return { target: { id: target.id, name: 'title' in target ? target.title : target.name }, items: [operation.title, ...(deadlineSummary ? [deadlineSummary, `Paging revision ${deadlinePaging}`] : []), manual ? `Native revision ${current.state.revision}:${manual.pagingRevision}` : `Revision ${args.revision}`, ...(action ? [action.title] : []), ...Object.entries(operation.input(args)).filter(([key, value]) => !['type', 'incident', 'revision'].includes(key) && value !== undefined).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)] }
      }),
      run,
      effectPolicy:{
        surfaces:[surfaceId],
        prepare:async(args:Args,ctx:ToolContext)=>{
          const {current,incident}=await access(args,ctx)
          return {surfaceId,surface:'business-tool' as const,operation:'ordinary' as const,
            complete:true as const,effects:[operation.name==='incidents.resolve'?{kind:'agreement',action:'internal-resolution'}:{kind:'internal'},{kind:'delivery',customerRecipients:0}],
            evidence:coordinationEvidence(operation.name,args,current,incident)}
        },execute:run,
      },
    })
  })
}
