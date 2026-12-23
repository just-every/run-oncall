import type { Bindings } from '../auth.server'
import type { Alert } from '../family/response-operations/domain'
import { handoffOf, unknownOutcome, type Delivery } from '../paging/deliveries'
import { toldDetail } from '../family/response-operations/on-call-notifications/together'
import { missingOwnerPhone } from '../paging/text-relay'
import { nobodyReached } from '../paging/nobody-reached'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index'
import { nativeAccess } from './native'
import { pagingConfiguration, visibleIncidents } from './incident-list'

export type Page = Pick<Delivery, 'alert' | 'member' | 'step' | 'status' | 'attempts' | 'nextAttempt' | 'updatedAt' | 'detail'> &
  { channel: 'email' | 'sms'; uncertain: number }

export const pageColumns = `alert, member, step, status, attempts, next_attempt AS nextAttempt, updated_at AS updatedAt, detail,
        CASE WHEN id GLOB 'email:*' THEN 'email' ELSE 'sms' END AS channel,
        ${unknownOutcome} AS uncertain`

/** A mail that only says an outage grew paged nobody. */
export const isPage = `(id GLOB 'email:*' OR id GLOB 'sms:*') AND detail IS NOT '${toldDetail}'`

export const handoff = (page: Page) => handoffOf(page.status, !!page.uncertain)

const pageRows = `SELECT ${pageColumns}
      FROM oc_page_deliveries WHERE alert IN (SELECT value FROM json_each(?))
        AND ${isPage}
      ORDER BY updated_at DESC, rowid DESC`

function summarize(rows: Page[], limit = 50) {
  const counts = { accepted: 0, failed: 0, unknown: 0, skipped: 0, sending: 0, retry: 0 }
  const members = new Set<string>()
  for (const row of rows) {
    const outcome = handoff(row)
    counts[outcome]++
    if (outcome === 'accepted' && row.member) members.add(row.member)
  }
  // Bound the wire result independently of the totals. Never return rule IDs
  // (embedded in page IDs), destinations or provider references. A reason is Oncall's own sentence, never the provider's.
  const pages = rows.slice(0, limit).map(row => {
    const outcome = handoff(row)
    const reason = outcome === 'accepted' ? null : row.detail?.startsWith(missingOwnerPhone) ? missingOwnerPhone : row.detail
    return {
      alert: row.alert, member: row.member, step: row.step, channel: row.channel, attempts: row.attempts,
      handoff: outcome, delivery: outcome === 'skipped' ? 'not_applicable' : 'unknown',
      updatedAt: new Date(row.updatedAt).toISOString(),
      ...(reason ? { reason } : {}),
      ...(outcome === 'retry' ? { retryAt: new Date(row.nextAttempt).toISOString() } : {}),
    }
  })
  return {
    recordedPages: rows.length, handoff: counts, distinctAcceptedMembers: members.size,
    delivery: { tracking: 'unavailable', confirmed: 0, unknownAfterAcceptance: counts.accepted },
    pages, omittedPages: rows.length - pages.length,
  }
}

export async function readIncident(env: Bindings, ctx: ToolContext, id: unknown) {
  const access = await nativeAccess(env, ctx, 'incidents:read')
  const data = visibleIncidents(access, id)
  const [incident] = data
  const linked = new Set(incident.alerts)
  const alerts = access.state.alerts.filter(alert => linked.has(alert.id) && alert.onCall &&
    alert.service !== null && access.services.includes(alert.service))

  // Check the same sponsor, client, policy and workspace revision in the
  // snapshot that supplies these installation-local, mutable page outcomes.
  const [guard, deliveries] = await env.DB.batch<Page>([
    env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=? AND (${access.guard.sql})`)
      .bind(access.state.revision, ...access.guard.values),
    env.DB.prepare(pageRows).bind(JSON.stringify(alerts.map(alert => alert.id))),
  ])
  if (!guard.results.length) throw new ToolRefusal('revision_conflict')
  return { data, ...pagingConfiguration(env), pageEvidence: { incident: incident.id, ...summarize(deliveries.results),
    nobodyReached: await nobodyReached(env, access.state, alerts) } }
}

/** The same evidence before anyone declares an incident, naming who each page was for. */
export async function alertPages(env: Bindings, alerts: Alert[]) {
  const covered = alerts.flatMap(alert => alert.onCall ? [{ alert: alert.id, run: alert.onCall }] : [])
  const rows = covered.length ? (await env.DB.prepare(pageRows).bind(JSON.stringify(covered.map(row => row.alert))).all<Page>()).results : []
  return covered.map(({ alert, run }) => {
    const own = rows.filter(row => row.alert === alert), evidence = summarize(own, 10)
    return {
      alert, escalation: { state: run.state, step: run.step, startedAt: run.startedAt, secondStepAt: run.secondStepAt, endsAt: run.endsAt, endedAt: run.endedAt },
      ...evidence, pages: evidence.pages.map(({ alert: _alert, ...page }) => page),
    }
  })
}
