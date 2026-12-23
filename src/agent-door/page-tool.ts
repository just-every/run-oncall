import type { Bindings } from '../auth.server'
import { fail } from '../family/response-operations/domain'
import { incidentWithinServices } from '../incident-workflows/scope'
import { pageCustody } from '../manual-pages/page-alert'
import { preparePage, type PageResult } from '../manual-pages/send-page'
import { defineTool, ToolRefusal, type ToolContext, type ToolDefinition } from '../modules/agent-door/index.ts'
import { pagingSnapshot } from '../paging-store'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative, principalCustody } from './native'
import { guardCoordinationPolicy } from './receiver-sponsor'

type Args = Record<string, unknown>
const description = `Page the person on call about an incident nobody has acknowledged. Use it when you found a problem no check caught: declare the incident, then page with its ID.
Oncall follows the service's saved rota and escalation, with the same mail, quiet rules and limits as an alert. It messages the primary, then the backup if nobody acknowledges. Acknowledging the incident stops it.
The answer says what happened in outcome and message: paging (who, and when the backup follows), already_paging or already_paged (a repeated call sends nothing more), held_by_rule, nobody_on_call or not_sendable. Only paging starts new messages. Call again to see what was sent.
This sends a message outside Oncall to a known person, so your company's policy for external messages decides whether it goes, waits for approval or is refused.`

/** Approval compares this text again when the person decides, so it names people and order, never clock times. */
function pageOrder(result: PageResult) {
  const people = result.recipients.filter(row => ['queued', 'planned'].includes(row.status))
  if (!people.length || result.outcome !== 'paging') return [`Nothing new would be sent now (${result.outcome.replaceAll('_', ' ')}).`]
  const steps = [...new Set(people.map(row => row.step))].sort((a, b) => a - b)
  return steps.map((step, index) => `${index ? 'If nobody acknowledges, then' : 'First'} ${[...new Set(people.filter(row => row.step === step).map(row => row.name))].join(', ')}.`)
}

/** A page is a message to a known person outside the product. It carries that class and no switch of its own. */
export function pageTool(env: Bindings): ToolDefinition {
  const access = async (args: Args, ctx: ToolContext) => {
    const current = await nativeAccess(env, ctx, 'incidents:write')
    const incident = current.state.incidents.find(row => row.id === args.incident)
    if (!incident || !current.services.includes(incident.service) || !incidentWithinServices(current.state, incident, current.services)) fail('Record not found in this client scope', 404)
    return { current, incident }
  }
  const prepare = async (args: Args, ctx: ToolContext, options?: { named?: boolean; probe?: boolean }) => {
    const { current, incident } = await access(args, ctx)
    const snapshot = await pagingSnapshot(env.DB)
    if (snapshot.workspace.revision !== current.state.revision) fail('The workspace changed while this page was prepared. Try again', 409)
    const actor = nativeActor(current, ctx)
    actor.agent = { ...actor.agent!, approvers: ctx.approvers.map(({ id, name }) => ({ id, name })) }
    const title = incident.title
    return { current, incident, title, page: await preparePage(env, { ...snapshot, workspace: current.state }, actor, incident.id, ctx.now(), options) }
  }
  return defineTool({
    name: 'oncall.incidents.page', title: 'Page the person on call', description,
    scope: 'incidents:write', readOnly: false, classes: ['external'], clauses: ['OC-026', 'OC-027', 'OC-068'], untrusted: true,
    inputSchema: { type: 'object', additionalProperties: false, required: ['incident'],
      properties: { incident: { type: 'string', minLength: 1, maxLength: 100, description: 'ID of a declared incident, from oncall.incidents.declare or oncall.triage.list.' } } },
    outputSchema: { type: 'object', required: ['id', 'revision', 'outcome', 'message', 'recipients'], properties: {
      id: { type: 'string' }, revision: { type: 'integer', minimum: 1 }, message: { type: 'string' },
      outcome: { enum: ['paging', 'already_paging', 'already_paged', 'held_by_rule', 'nobody_on_call', 'not_sendable'] },
      recipients: { type: 'array', items: { type: 'object' } } } },
    classify: (args, ctx, completed) => nativeCall(async () => {
      if (completed) { await access(args, ctx); return [...completed] }
      const { page } = await prepare(args, ctx, { probe: false })
      const people = new Set(page.result.recipients.filter(row => ['queued', 'planned'].includes(row.status)).map(row => row.member))
      return [{ class: 'external', facts: { measure: Math.max(1, people.size), counterparty: 'known' } }]
    }),
    target: (args, ctx) => nativeCall(async () => ({ kind: 'incident', id: (await access(args, ctx)).incident.id })),
    summary: (args, ctx) => nativeCall(async () => {
      const { title, incident, page } = await prepare(args, ctx, { probe: false })
      return { target: { id: incident.id, name: title }, recipients: [...new Set(page.result.recipients.flatMap(row => row.name ? [row.name] : []))],
        items: [`Page about “${title}”.`, ...pageOrder(page.result)] }
    }),
    run: (args, ctx) => nativeCall(async () => {
      const named = ctx.scopes.includes('responders:read') || ctx.scopes.includes('schedules:read')
      const { current, incident, title, page } = await prepare(args, ctx, { named })
      if (ctx.consent && ctx.decidedPolicy?.source === 'business') await guardCoordinationPolicy(env, current, ctx)
      const uri = `oncall://incidents/${incident.id}`, answer = { result: page.result, resources: [{ uri, name: title }] }
      if (!page.guard) {
        // Nothing is saved, so prove the caller and the state this answer describes together.
        const seen = await env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=? AND (${current.guard.sql})`)
          .bind(current.state.revision, ...current.guard.values).first()
        if (!seen) throw new ToolRefusal('revision_conflict')
        return answer
      }
      current.guard.sql += ' AND ' + page.guard.sql
      current.guard.values.push(...page.guard.values)
      nativeAudit(env, ctx, 'command.page', incident.id)
      await persistNative(env, current, token => [env.DB.prepare(`INSERT INTO oc_agent_outbox(outbox,principal) SELECT ?,?
        WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)`).bind(pageCustody(page.alert!.id), principalCustody(current), token)], true)
      ctx.emit('incidents.page', uri, { incident: incident.id, revision: page.result.revision, outcome: page.result.outcome })
      return answer
    }),
  })
}
