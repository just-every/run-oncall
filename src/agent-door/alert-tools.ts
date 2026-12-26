import type { Alert, Event, Incident, State } from '../family/response-operations/domain'
import { firstAnswer } from '../family/response-operations/on-call-notifications/answer'
import { currentRecord } from '../family/response-operations/on-call-notifications/epoch'
import { isUnsent, recordOutcome } from '../family/response-operations/on-call-notifications/unsent'
import { visibleIncidents } from './incident-list'
import type { IntakeReceipt } from '../intake/model'
import { ToolRefusal, type ToolContext } from '../modules/agent-door/index.ts'
import type { Bindings } from '../auth.server'
import { nativeAccess } from './native'
import { alertPages } from './incident-pages'
import { nobodyReached } from '../paging/nobody-reached'
import { liveQuiet, quietView } from '../quiet/model'
import { changeHash } from '../changes/credentials'

function routing(receipt?: IntakeReceipt) {
  const held = receipt?.routing
  // Diagnostics and routing input may name other services or contain source
  // payloads. Only the retained selection for this observation is disclosed.
  return held ? { key: held.key, version: held.version, rule: held.rule,
    kind: held.kind, service: held.service,
    ...(held.dynamic ? { dynamic: { field: held.dynamic.field, value: held.dynamic.value } } : {}),
  } : null
}

function observation(event: Event | undefined, receipt: IntakeReceipt | undefined) {
  const decision = event?.decision ?? receipt?.routing?.serviceDecision
  return {
    id: event?.id ?? receipt!.id, eventId: event?.eventId ?? null, receipt: receipt?.id ?? null,
    source: event?.source ?? 'intake:' + receipt!.source, provider: receipt?.provider ?? 'native',
    service: event?.service ?? receipt!.service, environment: event?.environment ?? null,
    key: event?.key ?? receipt!.key, generation: event?.generation ?? receipt!.generation,
    intent: event?.intent ?? receipt!.action, title: event?.title ?? receipt!.title,
    severity: event?.severity ?? receipt!.severity, priority: event?.priority ?? receipt?.priority ?? null,
    observedAt: event?.observedAt ?? receipt?.observedAt ?? null,
    acceptedAt: event?.acceptedAt ?? receipt!.acceptedAt, evidence: event?.evidence ?? '',
    truncated: receipt?.truncated ?? false, incomplete: Boolean(receipt?.incomplete),
    decision: decision ? { policy: decision.policy, version: decision.version, action: decision.action,
      owner: decision.owner, reason: decision.reason, service: event?.service ?? receipt!.service } : null,
    routing: routing(receipt),
  }
}

/** An allowlist, never a spread of payload custody or a routing member snapshot. */
export function projectAlert(state: Pick<State, 'events' | 'intakeReceipts' | 'members'>, alert: Alert) {
  const events = state.events.filter(event => event.service === alert.service && alert.events.includes(event.id))
  const receipts = (state.intakeReceipts ?? []).filter(receipt => receipt.alert === alert.id && receipt.service === alert.service)
  const first = events.find(event => event.intent === 'trigger') ?? events[0]
  const observations = [
    ...events.map(event => observation(event, receipts.find(receipt => receipt.event === event.id))),
    ...receipts.filter(receipt => receipt.event === null).map(receipt => observation(undefined, receipt)),
  ].sort((a, b) => compare(a.acceptedAt, b.acceptedAt) || compare(a.id, b.id))
  return { id: alert.id, service: alert.service, source: alert.source, environment: alert.environment,
    key: alert.key, generation: alert.generation, state: alert.state, urgency: alert.urgency ?? null,
    originalSeverity: alert.originalSeverity ?? first?.severity ?? receipts[0]?.severity ?? null,
    originalPriority: alert.originalPriority !== undefined ? alert.originalPriority : first?.priority ?? receipts[0]?.priority ?? null,
    priority: alert.priority ?? null, suppressed: alert.suppressed, owner: alert.owner, paging: alertPaging(alert, state.members), observations }
}

/** The coordination decision only picks an owner. Whether anybody is being paged is the notification run's to say. */
function alertPaging(alert: Alert, members: State['members']) {
  const run = alert.onCall
  if (!run) return null
  // An urgency raise reuses step numbers and keeps the earlier records as history.
  const step = run.records.filter(record => record.step === run.step && currentRecord(run, record))
  // Erasure also clears the rule and contact, even on a page that was accepted.
  const unsent = step.filter(record => isUnsent(record) || (record.state === 'recorded' && record.rule === null
    && !members.some(member => member.id === record.member && member.erased)))
  const ids = (records: typeof step) => [...new Set(records.flatMap(record => record.member ?? []))]
  const people = ids(step.filter(record => !unsent.includes(record)))
  // Somebody whose only rules cannot send was never paged, however far the run has gone.
  const notSent = ids(unsent).filter(member => !people.includes(member))
    .map(member => ({ member, reason: recordOutcome(unsent.find(record => record.member === member)!) }))
  return { state: run.state, step: run.step, people, ...notSent.length ? { notSent } : {}, startedAt: run.startedAt, outcome: run.outcome ?? null }
}

// A whole merge can touch the entire service. Index the input once while
// keeping the same observation allowlist and protected-record accounting.
export function projectMovedAlerts(state: State, moved: Set<string>) {
  const events = new Map(state.events.map(event => [event.id, event]))
  const receipts = new Map<string, IntakeReceipt[]>()
  for (const receipt of state.intakeReceipts ?? []) {
    if (!receipt.alert || !moved.has(receipt.alert)) continue
    const rows = receipts.get(receipt.alert) ?? []
    rows.push(receipt)
    receipts.set(receipt.alert, rows)
  }
  return state.alerts.filter(alert => moved.has(alert.id)).map(alert => projectAlert({
    events:[...new Set(alert.events)].map(id => events.get(id)).filter(event => event !== undefined),
    intakeReceipts:receipts.get(alert.id),
    members:state.members,
  }, alert))
}

/** Who answered first and when, as the alert page shows it. Null means these incidents and the alert record no answer. */
export function alertAcknowledged(alert: Alert, incidents: Incident[]) {
  const answer = firstAnswer(alert, incidents.filter(incident => incident.alerts.includes(alert.id)))
  return answer ? { by: answer.actor, at: answer.at } : null
}

/** Set while pages for this alert are held or lowered. Null means it pages as its service says. */
export function alertQuiet(state: State, alert: Alert, now: number) {
  const quiet = liveQuiet(state, alert, now)
  return quiet ? quietView(state, alert, quiet, now) : null
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

/** Cursors contain only an authorized anchor and bind its filters and principal. */
export async function listAlerts(env: Bindings, args: Record<string, unknown>, ctx: ToolContext) {
  const access = await nativeAccess(env, ctx, 'incidents:read', args.service)
  const rows = access.state.alerts.filter(alert => alert.service !== null && access.services.includes(alert.service)
    && (args.service === undefined || alert.service === args.service)
    && (args.state === undefined || alert.state === args.state)
    && (args.urgency === undefined || alert.urgency === args.urgency)).sort((a, b) => compare(a.id, b.id))
  const query = await changeHash(JSON.stringify([ctx.agent.id, [...access.services].sort(), args.service ?? null, args.state ?? null, args.urgency ?? null]))
  let after = -1
  if (args.cursor !== undefined) {
    try {
      const cursor = JSON.parse(atob(String(args.cursor)))
      if (cursor.query !== query || typeof cursor.id !== 'string') throw new Error()
      after = rows.findIndex(row => row.id === cursor.id)
      if (after < 0) throw new Error()
    } catch { throw new ToolRefusal('invalid_cursor') }
  }
  const limit = Number(args.limit ?? 50), page = rows.slice(after + 1, after + 1 + limit)
  const incidents = visibleIncidents(access), missed = await nobodyReached(env, access.state, page)
  return { alerts: page.map(alert => ({ ...projectAlert(access.state, alert), nobodyReached: missed.find(row => row.alert === alert.id)?.message ?? null,
    acknowledged: alertAcknowledged(alert, incidents), quiet: alertQuiet(access.state, alert, ctx.now()) })), pageEvidence: await alertPages(env, page),
    ...(after + 1 + limit < rows.length ? { nextCursor: btoa(JSON.stringify({ query, id: page.at(-1)!.id })) } : {}) }
}
