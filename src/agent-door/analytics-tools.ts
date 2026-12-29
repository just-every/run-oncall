import type { Bindings } from '../auth.server'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index.ts'
import { pagingSnapshot } from '../paging-store'
import { responseReport } from '../reviews/report'
import { alertNoise } from '../reviews/noise'
import { pageReport } from '../reviews/pages'
import { handoff, isPage, pageColumns, type Page } from './incident-pages'
import { nativeAccess, type NativeAccess } from './native'
import { scopedLoad, scopedState } from './resources'
import { incidentWithinServices } from '../incident-workflows/scope'

const refused = (reason: string) => new ToolRefusal('invalid_arguments', reason, { reason })

/** Existing REST counts and native report views share the same analytics grant. */
export async function readAnalytics(env: Bindings, args: Record<string, unknown>, ctx: ToolContext) {
  const access = await nativeAccess(env, ctx, 'analytics:read', args.service)
  if (args.view === undefined) {
    if (Object.keys(args).length) throw refused('"view" is missing: add response or pages to use from, to, service or at, or send no arguments for the counts')
    // Keep the OC-053 REST response and its class unchanged.
    return access.state.services.filter(row => access.services.includes(row.id)).map(service => {
      const rows = access.state.incidents.filter(row => row.service === service.id && incidentWithinServices(access.state, row, access.services))
      return { service: service.id, incidents: rows.length, open: rows.filter(row => row.state !== 'resolved').length,
        followups: rows.flatMap(row => row.actions).filter(row => !row.done).length }
    })
  }
  if (args.view === 'readiness') {
    if (Object.keys(args).some(key => key !== 'view')) throw refused('The readiness view takes no other argument')
    // Signals and matrix observations are workspace-wide. Refuse before assembly
    // without disclosing a service, a count or whether any observation exists.
    if (!access.state.services.every(row => access.services.includes(row.id))) throw new ToolRefusal('not_found')
    const { assembleReadiness } = await import('../readiness/api')
    const report = await assembleReadiness(env)
    const current = await nativeAccess(env, ctx, 'analytics:read')
    if (current.state.revision !== access.state.revision ||
        !current.state.services.every(row => current.services.includes(row.id))) throw new ToolRefusal('not_found')
    return report
  }
  if (args.view === 'pages') return readPages(env, args, ctx, access)
  if (args.view !== 'response') throw refused('"view" must be response, pages or readiness')
  if (args.at !== undefined && (typeof args.at !== 'string' || !Number.isFinite(Date.parse(args.at)) || Date.parse(args.at) > Date.now()))
    throw refused('"at" must be an ISO 8601 time that is not in the future')
  // Use one native paging snapshot, then scope before any report or coverage
  // generator can join incidents, alerts, schedules or responder hours.
  const snapshot = await pagingSnapshot(env.DB)
  if (snapshot.workspace.revision !== access.state.revision) throw new ToolRefusal('revision_conflict')
  const state = scopedState({ ...access, state: snapshot.workspace })
  const input = Object.fromEntries(['from', 'to', 'service'].filter(key => args[key] !== undefined).map(key => [key, args[key]]))
  const report = responseReport(state, input, args.at as string | undefined)
  const result = { ...report,
    load: scopedLoad(access, state, { revision: snapshot.revision, schedules: snapshot.archive.schedules }, report),
    noise: alertNoise(state, report) }
  const current = await nativeAccess(env, ctx, 'analytics:read', args.service)
  if (current.state.revision !== state.revision || access.services.some(id => !current.services.includes(id)))
    throw new ToolRefusal('revision_conflict')
  return result
}

/** One period's page log for the granted services, with the sponsor, policy and revision checked beside the rows. */
async function readPages(env: Bindings, args: Record<string, unknown>, ctx: ToolContext, access: NativeAccess) {
  if (args.at !== undefined) throw refused('The pages view takes from, to and service')
  const state = scopedState(access)
  const input = Object.fromEntries(['from', 'to', 'service'].filter(key => args[key] !== undefined).map(key => [key, args[key]]))
  const report = responseReport(state, input), { from, to, service } = report.cohort
  const alerts = state.alerts.filter(row => service === null || row.service === service).map(row => row.id)
  // An accepted page counts when the run that handed it over began, so a retry belongs to the shift it reached.
  const time = "CASE WHEN status='sent' THEN next_attempt ELSE created_at END"
  const [guard, deliveries] = await env.DB.batch<Page & { at: number }>([
    env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=? AND (${access.guard.sql})`)
      .bind(state.revision, ...access.guard.values),
    env.DB.prepare(`SELECT ${pageColumns}, ${time} AS at FROM oc_page_deliveries
      WHERE alert IN (SELECT value FROM json_each(?)) AND ${isPage} AND ${time}>=? AND ${time}<?
      ORDER BY at, rowid`).bind(JSON.stringify(alerts), Date.parse(from), Date.parse(to)),
  ])
  if (!guard.results.length) throw new ToolRefusal('revision_conflict')
  return pageReport(state, report, deliveries.results.map(row => ({ alert: row.alert!, member: row.member, step: row.step!,
    channel: row.channel, attempts: row.attempts, handoff: handoff(row), at: row.at })))
}
