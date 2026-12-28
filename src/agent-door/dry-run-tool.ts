import type { Bindings } from '../auth.server'
import { dryRunPath } from '../dry-run/address'
import { importedEvents, maximumDays, maximumEvents, readEvents, readPeriod, serviceMatcher, type OldEvent, type Period } from '../dry-run/events'
import { replayHistory, type PlannedPage } from '../dry-run/replay'
import { dryRunReport, type Sendable } from '../dry-run/report'
import { fail, type State } from '../family/response-operations/domain'
import { reach, type Reach } from '../family/response-operations/on-call-notifications/reach'
import { reviewedAccountSnapshot } from '../move-in/account-adoption'
import { currentPagerDutyImport, importReader } from '../move-in/owner-door'
import { defineTool, ToolRefusal, type ClassAndFacts, type ToolContext, type ToolDefinition } from '../modules/agent-door/index.ts'
import { pagingConfiguration, pagingInputs } from '../paging/channels'
import { pagingSnapshot } from '../paging-store'
import { fenceRecord, recordEffect, type EffectFence } from './effect-authority'
import { nativeAccess, nativeAudit, nativeCall, type NativeAccess } from './native'
import { guardCoordinationPolicy } from './receiver-sponsor'
import { input, peopleFacts, standard } from './read-tools'

type Args = Record<string, unknown>
const time = { type: 'string', format: 'date-time' } as const
const better = { enum: ['old', 'new', 'same', null] }
const nullable = { type: ['string', 'null'] as ('string' | 'null')[] }

/** Whether each planned page could leave today, from the saved settings and consent. It contacts nobody. */
async function deliverable(env: Bindings, state: State, pages: PlannedPage[]): Promise<Sendable> {
  const key = (page: PlannedPage) => JSON.stringify([page.member, page.rule, page.urgency]), known = new Map<string, Reach>()
  for (const page of pages) if (!known.has(key(page))) {
    known.set(key(page), await reach(env.DB, env, state, page.member, page.urgency, { ask: false, rule: page.rule }))
  }
  return page => known.get(key(page))!
}

/** The saved answer and the read-only analytics view accept the same history. */
function dryRunInput() {
  return input({
    from: { ...time, description: 'Start of the period, ISO 8601 with a timezone.' },
    to: { ...time, description: `End of the period, not included and not in the future. At most ${maximumDays} days after from.` },
    events: { type: 'array', maxItems: maximumEvents, description: 'The old service’s incidents in this period. An empty list means it had none.', items: input({
      at: { ...time, description: 'When it began.' },
      service: { type: 'string', minLength: 1, maxLength: 200, description: 'An Oncall service ID, its PagerDuty ID, or the exact name of one service. An unknown one is reported as having no counterpart.' },
      title: { type: 'string', minLength: 1, maxLength: 300, description: 'What the old service called it.' }, urgency: { enum: ['high', 'low'], description: 'How the old service treated it.' },
      key: { type: 'string', minLength: 1, maxLength: 200, description: 'The monitor’s key for this problem. Repeats share it.' },
      severity: { enum: ['critical', 'warning', 'info'], description: 'Left out, high urgency counts as critical and low as warning.' },
      acknowledged_at: { ...time, description: 'When somebody first answered it.' }, acknowledged_by: { type: 'string', minLength: 1, maxLength: 200, description: 'The name of who acknowledged it.' }, resolved_at: { ...time, description: 'When it ended.' },
      closed_by: { enum: ['monitor', 'person', 'timeout'], description: 'What ended it: the monitor’s own clear, a person by hand, or the old service’s own time limit. Always give it for events that share a key. After a close by hand the next event with its key pages again. After a time limit Oncall still holds the alert open until its monitor clears it, so a repeat may page nobody. Left out, the monitor is assumed.' },
      pages: { type: 'integer', minimum: 0, maximum: 10000, description: 'Messages the old service sent.' }, escalations: { type: 'integer', minimum: 0, maximum: 1000, description: 'Times it moved on to the next person.' },
      asked: { type: 'array', maxItems: 200, description: 'Every message the old service sent about it up to the answer: when, and to whom. In PagerDuty these are the notify_log_entry rows; where an export has none, use its assign and escalate rows. An empty list means it asked nobody. Leave it out when the history does not say: a late answer is then reported as one nobody can judge.', items: input({ at: time, to: { type: 'string', minLength: 1, maxLength: 200, description: 'The name of the person asked.' } }, ['at']) },
      asked_again_at: { ...time, description: 'When that answer ran out and the old service asked again, if somebody else then took it up. In PagerDuty this is an unacknowledge_log_entry. An answer in Oncall does not run out.' },
      incomplete: { const: true, description: 'Set it when the old service’s record of this event has a gap: no log, a log that was cut off, or an answer dated before the event began. Leave that answer out. An unanswered event is then reported as one nobody can judge, not as one nobody answered.' },
    }, ['at', 'service', 'title', 'urgency']) },
  }, ['from', 'to'])
}

function historyReplay(env: Bindings) {
  const access = async (ctx: ToolContext) => {
    const current = await nativeAccess(env, ctx, 'analytics:read')
    // One answer covers the whole company, so a grant for some of its services cannot ask for it.
    if (current.member.role !== 'admin' || !current.state.services.every(row => current.services.includes(row.id))) throw new ToolRefusal('native_authority_required', 'A dry run needs an administrator and a grant for every service', { reason: 'A dry run needs an administrator and a grant for every service' })
    return current
  }
  const imported = async (ctx: ToolContext, period: Period) => {
    // The same authority as reading the import itself.
    const current = await nativeAccess(env, ctx, 'imports:read', undefined, true)
    const held = await currentPagerDutyImport(env.DB, { sql: current.guard.sql, params: current.guard.values })
    if (!held?.plan_id || !held.held || held.principal_id !== current.member.id) fail('Oncall holds no PagerDuty import made by your sponsor, so it has no old events of its own. Pass them in events')
    return importedEvents((await reviewedAccountSnapshot(importReader(env.DB, 'pagerduty', current.member.id), held.plan_id)).plan, period)
  }
  const project = async (args: Args, ctx: ToolContext, current: NativeAccess, options: {url: string} | {compare: boolean}) => {
    const now = ctx.now(), period = readPeriod(args.from, args.to, now), supplied = args.events as OldEvent[] | undefined
    const { events, unreadable } = supplied ? { events: readEvents(supplied, period), unreadable: 0 } : await imported(ctx, period)
    if (events.length > maximumEvents) fail(`This period holds ${events.length} events. A dry run covers at most ${maximumEvents}; choose a shorter period`)
    const { workspace, archive, revision } = await pagingSnapshot(env.DB)
    if (workspace.revision !== current.state.revision) throw new ToolRefusal('revision_conflict')
    const channels = pagingInputs(env), sending = channels.email || channels.text, match = serviceMatcher(workspace)
    // With no sender configured the existing dry run assumes both channels for planning only.
    const replay = (input: OldEvent[]) => replayHistory(workspace, archive, input, period, match, sending ? channels : { email: true, text: true }, now)
    const rows = replay(events)
    // Start again from the same snapshot. An answer can also stop a later step or a shared outage.
    // Keep every close, including a manual close which the old service also counted as an answer.
    const alternative = 'compare' in options && options.compare
      ? replay(events.map(({ acknowledged_at, acknowledged_by, asked_again_at, ...event }) => event)) : undefined
    const sendable = sending ? await deliverable(env, workspace, rows.concat(alternative ?? []).flatMap(row => row.pages)) : () => ({ ok: true, reason: '' })
    if ('compare' in options) {
      // An unsaved read has no guarded insert. Recheck the grant and both snapshots before returning it.
      const valid = await env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=?
        AND EXISTS(SELECT 1 FROM paging_control WHERE id=1 AND revision=?) AND (${current.guard.sql})`)
        .bind(workspace.revision, revision, ...current.guard.values).first()
      if (!valid) throw new ToolRefusal('revision_conflict')
    }
    return dryRunReport(workspace, rows, { period, ranAt: new Date(now).toISOString(), url: 'url' in options ? options.url : undefined,
      source: supplied ? 'supplied' : 'import', unreadable, channels, sendable, alternative })
  }
  const classify = (ctx: ToolContext, completed?: readonly ClassAndFacts[]) => nativeCall(async () => {
    await access(ctx)
    return completed ? [...completed] : [...standard, ...peopleFacts]
  })
  return { access, classify, project }
}

/** Keep the saved tool's administrator and sensitive-data checks without writing an answer or a receipt. */
export function withDryRun(env: Bindings, analytics: ToolDefinition): ToolDefinition {
  const { access, classify, project } = historyReplay(env)
  return {
    ...analytics,
    inputSchema: { ...analytics.inputSchema, properties: {
      ...analytics.inputSchema.properties, events: dryRunInput().properties.events,
      compare: { const: 'without_acknowledgements', description: 'Only with view dry_run. Also project the same history without old acknowledgements, retaining independent closes. Read data.comparison for projected outcomes and changes.' },
    } },
    classify: (args, ctx, completed) => {
      if (args.view === 'dry_run') {
        if (args.service !== undefined || args.at !== undefined) throw new ToolRefusal('invalid_arguments', 'The dry_run view takes from, to, events and compare')
        return classify(ctx, completed)
      }
      if (args.events !== undefined || args.compare !== undefined) throw new ToolRefusal('invalid_arguments', 'Use view dry_run for events or compare')
      return analytics.classify(args, ctx, completed)
    },
    // A replay has no single native record to name as its audit target.
    target: async (args, ctx) => args.view === 'dry_run' ? null : analytics.target?.(args, ctx) ?? null,
    run: (args, ctx) => args.view !== 'dry_run' ? analytics.run(args, ctx) : nativeCall(async () => {
      const current = await access(ctx)
      const { all: _all, source: _source, ...data } = await project(args, ctx, current, { compare: args.compare === 'without_acknowledgements' })
      return { result: { data, paging: pagingConfiguration(env).paging } }
    }),
  }
}

/** Ask what Oncall would have done with another pager's past incidents. The answer is the only thing it saves. */
export function dryRunTool(env: Bindings): ToolDefinition {
  const { access, classify, project } = historyReplay(env)
  const save = async (current: NativeAccess, ctx: ToolContext, id: string, report: object) => {
    nativeAudit(env, ctx, 'dry-run', id)
    const saved = await env.DB.prepare(`INSERT INTO oc_dry_runs(id,created_at,report) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND revision=?) AND (${current.guard.sql})`)
      .bind(id, ctx.now(), JSON.stringify(report), current.state.revision, ...current.guard.values).run()
    // The insert's own trigger may remove older answers, so any change means this one was saved.
    if (!saved.meta.changes) throw new ToolRefusal('revision_conflict')
  }
  const replay = (args: Args, ctx: ToolContext, fence?: EffectFence) => nativeCall(async () => {
    const current = await access(ctx)
    // The answer is saved only while the company still allows this call.
    if (fence) fenceRecord(current, ctx, fence)
    else if (ctx.consent && ctx.decidedPolicy?.source === 'business') await guardCoordinationPolicy(env, current, ctx)
    const id = crypto.randomUUID(), url = env.AUTH_ORIGIN + dryRunPath(id)
    const report = await project(args, ctx, current, { url })
    await save(current, ctx, id, report)
    const { all: _all, source: _source, ...answer } = report
    return { result: answer }
  })
  return defineTool({
    name: 'oncall.history.dry_run', title: 'Replay another pager’s history through Oncall',
    description: `See what Oncall would have done with your old pager’s past incidents, before you switch. Give the period, and the old service’s events; leave events out to use the PagerDuty import Oncall already holds (needs imports:read).
It runs today’s services, rules, rota and escalation over each event with the same code that pages live, and says case by case who would have been paged, by email or text, how soon, when it would have moved on, and what it would have grouped, left silent or missed. It says where the old service did better, and where the history is too thin to tell. The headline counts every event; at most 12 come back as examples, those the old service did better on first. Ask again for a shorter period to read more of them.
It sends no page, mail, text or webhook, opens no incident or alert, and changes no report. It saves only its answer, which an administrator reads in full at url. Give repeats of one problem the same key, or each counts as its own problem. For an unsaved comparison without old acknowledgements, use oncall.analytics.read with view dry_run and compare without_acknowledgements.`,
    scope: 'analytics:read', readOnly: false, classes: ['standard', 'sensitive'], clauses: ['OC-038', 'OC-054'], untrusted: true,
    inputSchema: dryRunInput(),
    outputSchema: { type: 'object', required: ['basis', 'period', 'ran_at', 'cases', 'headline', 'measures', 'examples', 'not_compared', 'url'], properties: {
      basis: { enum: ['replay', 'side_by_side'] }, period: { type: 'object', required: ['from', 'to'], properties: { from: time, to: time } }, ran_at: time,
      cases: { type: 'integer', minimum: 0 }, headline: { type: 'string' },
      measures: { type: 'array', maxItems: 8, items: { type: 'object', required: ['label', 'old', 'new', 'better'], properties: { label: { type: 'string' }, old: nullable, new: nullable, better } } },
      examples: { type: 'array', maxItems: 12, items: { type: 'object', required: ['at', 'title', 'old', 'new', 'better'], properties: { at: time, title: { type: 'string' }, old: { type: 'string' }, new: { type: 'string' }, better, note: { type: 'string' }, url: { type: 'string' } } } },
      not_compared: { type: 'array', maxItems: 6, items: { type: 'string' } }, url: { type: 'string' } } },
    classify: (_args, ctx, completed) => classify(ctx, completed),
    summary: (args: Args, ctx) => nativeCall(async () => {
      await access(ctx)
      return { items: [`Compare the old service with Oncall from ${args.from} to ${args.to}.`, 'Save the answer for administrators. Nobody is paged or told.'] }
    }),
    run: replay,
    // It reads this company's own rules and saves one answer. Nobody is paged and no customer hears of it.
    effectPolicy: recordEffect('oncall.history.dry_run', (args, ctx) => nativeCall(async () =>
      ({ access: await access(ctx), evidence: { from: args.from, to: args.to, events: args.events ? 'supplied' : 'import' } })), replay),
  })
}
