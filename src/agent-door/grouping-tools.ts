import type { Bindings } from '../auth.server'
import { command, type Incident, type State } from '../family/response-operations/domain'
import { groupingConflict, groupingDecision, groupingIncident, groupingReferences, groupingScope, prepareGrouping, type Grouping, type Reference } from '../incident-workflows/grouping'
import { changeHash } from '../changes/credentials'
import { resolveIncidentAlias } from '../incident-workflows/relations'
import { ToolRefusal, type ToolDefinition, type ToolContext } from '../modules/agent-door/index'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative, type NativeAccess } from './native'
import { coordinationReadEffect } from './incident-list'
import { guardCoordinationPolicy } from './receiver-sponsor'
import { sponsorFence, type EffectFence } from './effect-authority'
import { protectedRecords } from './resources'
import { projectMovedAlerts } from './alert-tools'
import { input, standard } from './read-tools'

type Args = Record<string, unknown>
const text = (maxLength: number) => ({type:'string', minLength:1, maxLength})
const id = text(100), revision = {type:'integer', minimum:1}
const reference = input({id, revision}, ['id','revision'])
const ref = (row: Incident) => ({id:row.id, revision:row.revision})
const link = (id: string) => ({uri:'oncall://incidents/' + encodeURIComponent(id), name:'Incident ' + id})
const owner = (state: State, alert: string) => state.incidents.find(row => !row.mergedInto && row.alerts.includes(alert))

// Never answer a declaration with a retained alias or silently drop the
// unlinked half of a request. REST operations have their own receipt contract.
export function existingDeclaration(access: NativeAccess, args: Args, replay: boolean) {
  const ids = args.alerts as string[] | undefined
  if (!ids?.length || args.native_operation !== undefined) return
  const rows = ids.map(id => owner(access.state, id))
  const first = rows.find(Boolean)
  if (!first) return
  if (!access.principal.scopes.includes('incidents:read')) throw new ToolRefusal('insufficient_scope')
  for (const row of new Set(rows)) if (row) groupingIncident(access.state, String(args.service), row.id)
  if (replay) return
  if (rows.some(row => row !== first)) throw new ToolRefusal('revision_conflict', undefined, {
    problem:'Alerts have different links.', next:'Inspect each alert with oncall.incidents.grouping before declaring or regrouping.',
  })
  return first
}

const sha256 = {type:'string', pattern:'^[a-f0-9]{64}$'}
const snapshot = input({count:{type:'integer', minimum:0}, membership:sha256, revisions:sha256},
  ['count','membership','revisions'])

// Keep the request bounded even when a full selection would exceed the MCP body limit.
// Separate membership lets recovery verify the retained alias after later alert edits.
async function wholeSnapshot(delegation: string, row: Incident, alerts: Reference[]) {
  const membership = await changeHash(JSON.stringify(['grouping-v1', delegation, row.service, row.id, alerts.map(a => a.id)]))
  const revisions = await changeHash(JSON.stringify([membership, row.revision, alerts.map(a => a.revision)]))
  return {count:alerts.length, membership, revisions}
}
type Snapshot = Awaited<ReturnType<typeof wholeSnapshot>>

type WholeMerge = Extract<Grouping<{source:Snapshot; target:Snapshot}>, {type:'merge-incidents'}>

async function expandWhole(state: State, actor: ReturnType<typeof nativeActor>, change: WholeMerge, replay: boolean): Promise<Grouping> {
  const {incident, source} = groupingScope(state, actor, change, true)
  const reference = groupingReferences(state, change.service)
  const check = async (row: Incident, expected: Snapshot) => {
    const alerts = row.alerts.map(reference)
    const current = await wholeSnapshot(change.delegation, row, alerts)
    if (current.count !== expected.count || current.membership !== expected.membership ||
        !replay && current.revisions !== expected.revisions)
      groupingConflict('incident', row, 'Whole incident membership or revisions changed.')
    return alerts
  }
  // A completed call is already bound to the exact request digest. Its target
  // may have been edited or split again. Only the retained source supplies moved IDs.
  return {...change, alerts:await check(source, change.alerts.source),
    targetAlerts:replay ? [] : await check(incident, change.alerts.target)}
}

function reader(env: Bindings): ToolDefinition {
  const inspect = (args: Args, ctx: ToolContext) => nativeCall(async () => {
    const access = await nativeAccess(env, ctx, 'incidents:read', args.service)
    const {state} = access, service = String(args.service)
    if (!!args.alert === !!args.incident) throw new ToolRefusal('invalid_arguments', undefined, { reason: 'Send exactly one of "alert" or "incident"' })
    const reference = groupingReferences(state, service)
    const alert = args.alert && reference(String(args.alert))
    const selected = args.alert ? owner(state, String(args.alert))?.id : args.incident
    const row = selected ? groupingIncident(state, service, selected) : null
    const current = row && resolveIncidentAlias(state, row.id)
    const choice = groupingDecision(state, service)
    const delegated = access.member.role === 'admin' && choice?.actor === access.member.id &&
      choice.checklistAgent === ctx.agent.id && ctx.scopes.includes('grouping:write')
    const alerts = current?.alerts.map(reference) ?? []
    const whole = delegated && choice.wholeMerge && current && !row?.mergedInto && current.state !== 'resolved'
      ? await wholeSnapshot(choice.id, current, alerts) : null
    return {service, whole, delegation:delegated ? choice.id : null, ...(alert ? {alert} : {}),
      incident:current && ref(current), alias:row?.mergedInto ? ref(row) : null, state:current?.state ?? null,
      alerts}
  })
  const tool: ToolDefinition = {
    name:'oncall.incidents.grouping', title:'Inspect current alert grouping', scope:'incidents:read',
    description:'Supply service and either alert or incident. Find the current incident, retained alias, all alert revisions and your service delegation. A non-null whole snapshot permits review for a whole merge. Inspect both current incidents by ID. Use incidents.read for each timeline. A null incident means the alert is unlinked.',
    readOnly:true, classes:['standard'], clauses:['OC-050'], inputSchema:input({service:id,alert:id,incident:id}, ['service']),
    outputSchema:{type:'object', properties:{service:id, delegation:{type:['string','null']},
      incident:{anyOf:[reference,{type:'null'}]}, alias:{anyOf:[reference,{type:'null'}]},
      state:{type:['string','null']}, whole:{anyOf:[snapshot,{type:'null'}]}, alert:reference, alerts:{type:'array',items:reference}},
      required:['service','delegation','incident','alias','state','alerts','whole']},
    classify:() => standard,
    target:async (args, ctx) => {
      const result = await inspect(args, ctx)
      return result.incident ? {kind:'incident', id:result.incident.id} : {kind:'alert', id:String(args.alert)}
    },
    run:async (args, ctx) => ({result:await inspect(args, ctx)}),
  }
  return {...tool, effectPolicy:coordinationReadEffect(env, tool)}
}

// The operation ID comes from the admitted decision, never from tool input.
// The native audit and both timeline entries commit together with the links.
function outcome(state: State, ctx: ToolContext, change: Grouping, source: Incident) {
  const audit = state.audit.find(row => row.operationId === ctx.operationId && row.kind === change.type)
  if (!audit?.grouping) return null
  const agent = audit.metadata?.agent
  const marked = (row: Incident) => row.timeline.some(entry => entry.operationId === ctx.operationId &&
    entry.kind === (change.type === 'merge-incidents' ? 'merge' : 'split'))
  const target = state.incidents.find(row => row !== source && marked(row))
  if (!target || !marked(source) || audit.grouping.delegation !== change.delegation ||
      agent?.sponsor !== ctx.person.id || agent.agent.id !== ctx.agent.id ||
      (change.type === 'merge-incidents' ? target.id !== change.incident : target.splitFrom?.incident !== source.id))
    throw new ToolRefusal('not_found')
  groupingIncident(state, change.service, target.id)
  return {outcome:change.type === 'merge-incidents' ? 'merged' : 'split', service:change.service,
    source:{id:source.id, revision:audit.grouping.sourceRevision}, target:{id:target.id, revision:audit.grouping.targetRevision},
    moved:change.alerts.map(row => row.id), operation:ctx.operationId}
}

// A pending timer could otherwise fire on a retained alias. A running page
// could lose its incident on the next sweep. Delivery claims change outside
// workspace revision control, so check them again in the commit itself.
async function protectPendingWork(env: Bindings, current: NativeAccess, source: Incident, target: Incident) {
  const linked = new Set([...source.alerts, ...target.alerts])
  for (const record of [source, target]) {
    if (record.deadlines?.some(d => d.state === 'pending' || d.obligation?.state === 'recorded'))
      throw new ToolRefusal('active_deadline', undefined, {next:'Have a responder review the incident deadline first.'})
  }
  const pending = "SELECT 1 FROM oc_page_deliveries WHERE status IN ('sending','retry') AND alert IN (SELECT value FROM json_each(?))"
  const ids = JSON.stringify([...linked])
  if (current.state.alerts.some(row => linked.has(row.id) && row.onCall?.state === 'running') ||
      await env.DB.prepare(pending).bind(ids).first())
    throw new ToolRefusal('active_page', undefined, {next:'Wait for paging to finish and inspect the grouping again.'})
  current.guard.sql += ' AND NOT EXISTS (' + pending + ')'
  current.guard.values.push(ids)
}

function writer(env: Bindings, merge: boolean): ToolDefinition {
  const event = merge ? 'incidents.merge' : 'incidents.split'
  const name = 'oncall.' + event
  const title = merge ? 'Merge into a current incident' : 'Split alerts into a new incident'
  const selection = {type:'array', minItems:1, maxItems:200, uniqueItems:true, items:reference}
  const whole = input({source:snapshot, target:snapshot}, ['source','target'])
  const fields = {service:id, delegation:id, incident:id, revision, reason:text(3000),
    alerts:merge ? {oneOf:[selection, whole]} : selection,
    ...(merge ? {source:reference} : {title:text(300), summary:text(3000)})}
  const access = async (args: Args, ctx: ToolContext, replay = false) => {
    if (!ctx.scopes.includes('incidents:read')) throw new ToolRefusal('insufficient_scope')
    if (args.native_operation !== undefined) throw new ToolRefusal('invalid_arguments')
    const current = await nativeAccess(env, ctx, 'grouping:write', args.service)
    if (ctx.approvers.length && groupingDecision(current.state, String(args.service))?.id !== args.delegation)
      throw new ToolRefusal('revision_conflict', undefined, {problem:'Grouping delegation changed.',
        next:'Request a new designation and inspect the grouping again.'})
    const actor = nativeActor(current, ctx)
    const change = merge && !Array.isArray(args.alerts)
      ? await expandWhole(current.state, actor, {...args, type:'merge-incidents'} as WholeMerge, replay)
      : {...args, type:merge ? 'merge-incidents' : 'split-incident'} as Grouping
    const prepared = prepareGrouping(current.state, actor, change, replay)
    return {current, change, actor, ...prepared}
  }
  const run = (args: Args, ctx: ToolContext, fence?: EffectFence) => nativeCall(async () => {
    const {current, actor, change, source, incident} = await access(args, ctx)
    if (fence) {
      if (current.state.revision !== fence.plan.evidence.workspaceRevision) throw new ToolRefusal('approval_evidence_changed')
      const guard = sponsorFence(ctx, fence)
      current.guard.sql += ' AND (' + guard.sql + ')'
      current.guard.values.push(...guard.values)
    } else await guardCoordinationPolicy(env, current, ctx)
    const {state} = current
    await protectPendingWork(env, current, source, incident)
    command(state, actor, {...change, operationId:ctx.operationId}, new Date(ctx.now()).toISOString())
    for (const record of new Set([incident, source])) {
      if (record.timeline.length > 10000 || (record.sourceRecoveryHistory?.length ?? 0) > 10000)
        throw new ToolRefusal('rate_or_capacity_limit')
    }
    const result = outcome(state, ctx, change, source)
    if (!result) throw new ToolRefusal('execution_failed')
    nativeAudit(env, ctx, 'command.' + change.type, incident.id)
    try { await persistNative(env, current) }
    catch (error) {
      if (!(error instanceof ToolRefusal) || error.code !== 'revision_conflict') throw error
      const fresh = await access(args, ctx)
      groupingConflict('incident', fresh.incident, 'Concurrent change. Recheck the grouping.')
    }
    const resources = [result.target, result.source].map(row => {
      const resource = link(row.id)
      ctx.emit(event, resource.uri, {incident:row.id, revision:row.revision})
      return resource
    })
    return {result, resources}
  })
  return {
    name, title, scope:'grouping:write', readOnly:false, untrusted:true, clauses:['OC-050'], classes:['standard','sensitive'],
    description:(merge ? 'Keep incident as target. Supply one source reference. For a whole merge set alerts to {source, target} using both whole snapshots from incidents.grouping. Requires explicit whole merge designation, including for zero or over 200 alerts. Alternatively list all 1–200 source alert references. Retain the source as an alias.'
      : 'Supply the source incident and selected alert references. The new target inherits frozen response details, without delegated access.') +
      ' Use incidents.grouping for delegation and current revisions. Requires incidents:read and a current administrator designation within one service. No delivery or deadline execution.',
    inputSchema:input(fields, Object.keys(fields)),
    outputSchema:input({outcome:{enum:['merged','split']}, service:id, source:reference, target:reference,
      moved:{type:'array',items:id}, operation:id}, ['outcome','service','source','target','moved','operation']),
    revision:(args, ctx) => nativeCall(async () => (await access(args, ctx)).incident.revision),
    target:(args, ctx) => nativeCall(async () => ({kind:'incident', id:(await access(args, ctx)).incident.id})),
    classify:(args, ctx, completed) => nativeCall(async () => {
      const {current, change, source, incident} = await access(args, ctx, !!completed)
      if (completed) {
        if (!outcome(current.state, ctx, change, source)) throw new ToolRefusal('not_found')
        return [...completed]
      }
      // A regrouping changes custody of the moved observations. Account for
      // both histories, including evidence that stays on the retained alias.
      const records = new Set([source, incident])
      const moved = new Set(change.alerts.map(row => row.id))
      const observations = projectMovedAlerts(current.state, moved)
      const count = protectedRecords([...records, ...observations])
      return count ? [...standard, {class:'sensitive' as const, facts:{measure:count, kind:'personal_or_incident_evidence'}}] : standard
    }),
    summary:(args, ctx) => nativeCall(async () => {
      const {change, source, incident} = await access(args, ctx)
      return {target:{id:incident.id, name:incident.title}, items:[
        title, 'Service ' + change.service, 'Source ' + source.id + ' revision ' + source.revision,
        ...(change.type === 'merge-incidents' ? ['Keep ' + incident.id + ' revision ' + incident.revision, 'Retain source as alias'] :
          ['New incident ' + change.title, change.summary]),
        ...(change.type === 'merge-incidents' && change.targetAlerts ? [
          'Whole merge · source alerts ' + change.alerts.length + ' · target alerts ' + change.targetAlerts.length,
          ...change.targetAlerts.map(row => 'Keep alert ' + row.id + ' revision ' + row.revision),
        ] : []),
        ...change.alerts.map(row => 'Move alert ' + row.id + ' revision ' + row.revision),
        change.reason, 'No pages, notifications or deadline execution.',
      ]}
    }),
    committedResult:(args, ctx) => nativeCall(async () => {
      const {current, change, source} = await access(args, ctx, true)
      return outcome(current.state, ctx, change, source)
    }),
    run,
    effectPolicy:{surfaces:[name], prepare:(args, ctx) => nativeCall(async () => {
      const {current} = await access(args, ctx)
      if (current.client || !ctx.consent) throw new ToolRefusal('effect_evidence_unavailable')
      return {surfaceId:name, surface:'business-tool' as const, operation:'ordinary' as const, complete:true as const,
        effects:[{kind:'internal' as const}], evidence:{workspaceRevision:current.state.revision}}
    }), execute:run},
  }
}

export const groupingTools = (env: Bindings) => [reader(env), writer(env, true), writer(env, false)]
