import type { Bindings } from '../auth.server'
import type { Delivery } from '../paging/deliveries'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index'
import { nativeAccess } from './native'
import { pagingConfiguration, visibleIncidents } from './incident-list'

export type Page = Pick<Delivery, 'alert' | 'member' | 'step' | 'status' | 'attempts' | 'nextAttempt' | 'updatedAt'> &
  { channel: 'email' | 'sms'; uncertain: number }

export const pageColumns = `alert, member, step, status, attempts, next_attempt AS nextAttempt, updated_at AS updatedAt,
        CASE WHEN id GLOB 'email:*' THEN 'email' ELSE 'sms' END AS channel,
        detail IN ('Mail provider outcome unknown', 'Text relay outcome unknown') AS uncertain`

export function handoff(page: Page) {
  if (page.status === 'sent') return 'accepted'
  if (page.status === 'failed' && page.uncertain) return 'unknown'
  return page.status
}

function summarize(incident: string, rows: Page[]) {
  const counts = { accepted: 0, failed: 0, unknown: 0, skipped: 0, sending: 0, retry: 0 }
  const members = new Set<string>()
  for (const row of rows) {
    const outcome = handoff(row)
    counts[outcome]++
    if (outcome === 'accepted' && row.member) members.add(row.member)
  }
  // Bound the wire result independently of the totals. Never return rule IDs
  // (embedded in page IDs), destinations, provider references or raw details.
  const pages = rows.slice(0, 50).map(row => {
    const outcome = handoff(row)
    return {
      alert: row.alert, member: row.member, step: row.step, channel: row.channel, attempts: row.attempts,
      handoff: outcome, delivery: outcome === 'skipped' ? 'not_applicable' : 'unknown',
      updatedAt: new Date(row.updatedAt).toISOString(),
      ...(outcome === 'retry' ? { retryAt: new Date(row.nextAttempt).toISOString() } : {}),
    }
  })
  return {
    incident, recordedPages: rows.length, handoff: counts, distinctAcceptedMembers: members.size,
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
    alert.service !== null && access.services.includes(alert.service)).map(alert => alert.id)

  // Check the same sponsor, client, policy and workspace revision in the
  // snapshot that supplies these installation-local, mutable page outcomes.
  const [guard, deliveries] = await env.DB.batch<Page>([
    env.DB.prepare(`SELECT 1 FROM workspace_control WHERE id=1 AND revision=? AND (${access.guard.sql})`)
      .bind(access.state.revision, ...access.guard.values),
    env.DB.prepare(`SELECT ${pageColumns}
      FROM oc_page_deliveries WHERE alert IN (SELECT value FROM json_each(?))
        AND (id GLOB 'email:*' OR id GLOB 'sms:*')
      ORDER BY updated_at DESC, rowid DESC`).bind(JSON.stringify(alerts)),
  ])
  if (!guard.results.length) throw new ToolRefusal('revision_conflict')
  return { data, ...pagingConfiguration(env), pageEvidence: summarize(incident.id, deliveries.results) }
}
