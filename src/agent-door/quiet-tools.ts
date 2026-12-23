import type { Bindings } from '../auth.server'
import { fail } from '../family/response-operations/domain'
import { beginOnCall } from '../family/response-operations/on-call-notifications/model'
import { defineTool, type ToolContext, type ToolDefinition } from '../modules/agent-door/index.ts'
import { pagingInputs } from '../paging/channels'
import { endQuiet, liveQuiet, maximumQuietDays, planQuiet, quietView, setQuiet } from '../quiet/model'
import { fenceRecord, recordEffect, type EffectFence } from './effect-authority'
import { nativeAccess, nativeActor, nativeAudit, nativeCall, persistNative } from './native'
import { guardCoordinationPolicy } from './receiver-sponsor'
import { input, standard, string } from './read-tools'

type Args = Record<string, unknown>
const reason = { type: 'string', minLength: 8, maxLength: 500, pattern: '\\S' } as const

/** One alert at a time, for a stated time. Whole-service rules stay with a person in service settings. */
export function quietTools(env: Bindings): ToolDefinition[] {
  const read = async (args: Args, ctx: ToolContext) => {
    const access = await nativeAccess(env, ctx, 'incidents:write')
    const alert = access.state.alerts.find(row => row.id === args.alert && row.service !== null && access.services.includes(row.service))
    if (!alert) fail('Record not found in this client scope', 404)
    return { access, alert, title: access.state.events.findLast(event => alert.events.includes(event.id))?.title ?? alert.key }
  }
  const save = async (access: Awaited<ReturnType<typeof nativeAccess>>, ctx: ToolContext, kind: string, id: string, fence?: EffectFence) => {
    if (fence) fenceRecord(access, ctx, fence)
    else if (ctx.consent && ctx.decidedPolicy?.source === 'business') await guardCoordinationPolicy(env, access, ctx)
    const paging = await beginOnCall(env.DB, access.state, () => pagingInputs(env))
    access.guard.sql += ' AND ' + paging.sql
    access.guard.values.push(...paging.values)
    nativeAudit(env, ctx, kind, id)
    await persistNative(env, access, undefined, kind === 'alert-quiet-end')
  }
  const target = (args: Args, ctx: ToolContext) => nativeCall(async () => ({ kind: 'alert', id: (await read(args, ctx)).alert.id }))
  const quieten = (args: Args, ctx: ToolContext, fence?: EffectFence) => nativeCall(async () => {
    const { access, alert } = await read(args, ctx), actor = nativeActor(access, ctx)
    const before = access.state.audit.length, quiet = setQuiet(access.state, actor, alert, args as { mode: unknown; until: unknown; reason: unknown }, ctx.now())
    for (const row of access.state.audit.slice(before)) if (row.kind !== 'alert-urgency') row.metadata = { agent: actor.agent! }
    await save(access, ctx, 'alert-quiet', alert.id, fence)
    return { result: { alert: alert.id, service: alert.service, key: alert.key, quiet: quietView(access.state, alert, quiet, ctx.now()) } }
  })
  const end = (args: Args, ctx: ToolContext, fence?: EffectFence) => nativeCall(async () => {
    const { access, alert } = await read(args, ctx), actor = nativeActor(access, ctx), now = ctx.now()
    const quiet = liveQuiet(access.state, alert, now)
    if (!quiet) return fail('This alert is not quiet. See quiet in oncall.alerts.list', 409)
    const before = access.state.audit.length
    endQuiet(access.state, alert, quiet, { at: new Date(now).toISOString(), by: actor.id, reason: String(args.reason).trim() })
    for (const row of access.state.audit.slice(before)) if (row.kind !== 'alert-urgency') row.metadata = { agent: actor.agent! }
    await save(access, ctx, 'alert-quiet-end', alert.id, fence)
    return { result: { alert: alert.id, service: alert.service, key: alert.key, quiet: quietView(access.state, alert, quiet, now) } }
  })
  // Quiet time changes when Oncall's own responders are paged. No customer hears of it.
  const effect = (name: string, run: Parameters<typeof recordEffect>[2]) => recordEffect(name, (args, ctx) => nativeCall(async () => {
    const { access, alert } = await read(args, ctx)
    return { access, evidence: { alert: alert.id, service: alert.service } }
  }), run)
  return [defineTool({
    name: 'oncall.alerts.quieten', title: 'Quieten one noisy alert for a while',
    description: `Stop one noisy alert from waking people, for a time and a reason you state. Use it when the pages report or the alert list shows the same alert flapping or repeating with nothing for a person to do. mode hold sends no pages; mode low applies the low-urgency notification rules instead. It covers this alert’s source, service and key, including the next times it opens, until the time in until (at most ${maximumQuietDays} days). Events, alerts and incidents are still recorded and counted. A higher severity, urgency or priority ends it and pages at once, and every other alert on the service pages as before. If the alert is still open and unanswered when the time ends, it pages then. Returns who asked, until when, what still pages and what was counted. To quieten a whole service, ask an administrator. End it early with oncall.alerts.end_quiet. Your company policy decides whether this runs, waits for approval or is refused.`,
    scope: 'incidents:write', readOnly: false, classes: ['live'], clauses: ['OC-057', 'OC-060'], untrusted: true,
    inputSchema: input({ alert: { ...string, description: 'Alert ID from oncall.alerts.list. A recovered alert is allowed when it keeps coming back.' },
      mode: { enum: ['hold', 'low'] }, until: { type: 'string', format: 'date-time', description: 'When it ends, ISO 8601 with a timezone.' }, reason }, ['alert', 'mode', 'until', 'reason']),
    outputSchema: { type: 'object' }, target,
    classify: (args, ctx, completed) => nativeCall(async () => {
      const { access, alert } = await read(args, ctx)
      if (completed) return [...completed]
      planQuiet(access.state, alert, args as { mode: unknown; until: unknown; reason: unknown }, ctx.now())
      return [{ class: 'live', facts: { measure: 1, service: alert.service! } }]
    }),
    summary: (args, ctx) => nativeCall(async () => {
      const { access, alert, title } = await read(args, ctx), quiet = planQuiet(access.state, alert, args as { mode: unknown; until: unknown; reason: unknown }, ctx.now())
      return { target: { id: alert.id, name: title }, items: [
        `${quiet.mode === 'hold' ? 'Send no pages' : 'Use low-urgency rules'} for “${title}” (${alert.key}) on ${alert.service} until ${quiet.until}.`, `Reason: ${quiet.reason}`,
        `Still pages: anything above severity ${quiet.severity}, ${quiet.urgency} urgency${quiet.priority ? ', priority ' + quiet.priority : ''}, and every other alert on this service.`] }
    }),
    run: quieten, effectPolicy: effect('oncall.alerts.quieten', quieten),
  }), defineTool({
    name: 'oncall.alerts.end_quiet', title: 'Let a quietened alert page again',
    description: 'End the quiet time on one alert before its end time. Use it when the noise is fixed or the alert turns out to matter. Restores the urgency the source asked for. If the alert is open and nobody has answered it, paging starts again now. Returns what was counted while it was quiet. Any agent or person with incident write access may end it.',
    scope: 'incidents:write', readOnly: false, classes: ['standard'], clauses: ['OC-057', 'OC-060'], untrusted: true,
    inputSchema: input({ alert: { ...string, description: 'Any alert ID of the quietened problem, from oncall.alerts.list.' }, reason }, ['alert', 'reason']),
    outputSchema: { type: 'object' }, target,
    classify: (args, ctx, completed) => nativeCall(async () => { await read(args, ctx); return completed ? [...completed] : [...standard] }),
    summary: (args, ctx) => nativeCall(async () => { const { alert, title } = await read(args, ctx); return { target: { id: alert.id, name: title }, items: [`Let “${title}” page again now`] } }),
    run: end, effectPolicy: effect('oncall.alerts.end_quiet', end),
  })]
}
