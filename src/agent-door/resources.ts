import {pagingConfiguration} from '../paging/channels'
import type { Bindings } from '../auth.server'
import type { Incident, State } from '../family/response-operations/domain'
import { Fault } from '../family/response-operations/domain'
import { coverage } from '../family/response-operations/schedules'
import { templateView } from '../incident-workflows/template-access'
import { incidentWithinServices } from '../incident-workflows/scope'
import { resolveIncidentAlias } from '../incident-workflows/relations'
import { recentChanges } from '../changes/model'
import { reviewMaterial } from '../reviews/material'
import { pagingSnapshot } from '../paging-store'
import { handoffSnapshot } from '../handoff-store'
import { responseReport, type ResponseReport } from '../reviews/report'
import { coverageLoad, type Scheduling } from '../reviews/load'
import { alertNoise } from '../reviews/noise'
import { ToolRefusal, type ClassAndFacts, type ResourceContext, type ResourceDefinition } from '../modules/agent-door/index.ts'
import { nativeAccess, type NativeAccess } from './native'

type RecordBody = { json: unknown; service?: string; untrusted?: boolean }
type Reader = (access: NativeAccess, id: string) => Promise<RecordBody | null> | RecordBody | null

/** Identifiers alone are not a disclosure of a person's native profile. */
export function protectedRecords(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((total, item) => total + protectedRecords(item), 0)
  if (!value || typeof value !== 'object') return 0
  const fields = value as Record<string, unknown>
  const evidence = ['evidence', 'recovery', 'rootCause', 'impact', 'review', 'actorName', 'author']
    .some(key => typeof fields[key] === 'string' && Boolean((fields[key] as string).trim()))
  const people = Array.isArray(fields.people) ? fields.people.length : 0
  const profile = typeof fields.name === 'string' && typeof fields.role === 'string' && typeof fields.active === 'boolean'
  return Number(evidence) + Number(profile) + people + Object.entries(fields)
    .filter(([key]) => key !== 'people').reduce((total, [, child]) => total + protectedRecords(child), 0)
}

function classify(record: { json?: unknown }): ClassAndFacts[] {
  const sensitive = protectedRecords(record.json)
  return [{ class: 'standard', facts: { measure: 1 } },
    ...(sensitive ? [{ class: 'sensitive' as const, facts: { measure: sensitive, kind: 'personal_or_incident_evidence' } }] : [])]
}

function visibleIncident(state: State, id: string, services: string[]): Incident | null {
  const requested = state.incidents.find(row => row.id === id)
  if (!requested || !incidentWithinServices(state, requested, services)) return null
  const canonical = resolveIncidentAlias(state, id)
  if (!incidentWithinServices(state, canonical, services)) return null
  return requested
}

/** Scope before generators join dependency changes, source evidence or people. */
export function scopedState(access: NativeAccess): State {
  const { state, services } = access
  const events = state.events.filter(row => services.includes(row.service))
  const eventIds = new Set(events.map(row => row.id))
  const alerts = state.alerts.filter(row => row.service !== null && services.includes(row.service))
    .map(row => ({ ...row, events: row.events.filter(id => eventIds.has(id)) }))
  const alertIds = new Set(alerts.map(row => row.id))
  return { ...state,
    services: state.services.filter(row => services.includes(row.id))
      .map(row => ({ ...row, dependencies: row.dependencies?.filter(id => services.includes(id)) })),
    incidents: state.incidents.filter(row => visibleIncident(state, row.id, services))
      .map(row => ({ ...row, alerts: row.alerts.filter(id => alertIds.has(id)) })),
    alerts, events,
    changes: state.changes?.filter(row => services.includes(row.service)),
    changeSources: state.changeSources?.filter(row => services.includes(row.service)),
    erasedReportCases: state.erasedReportCases?.filter(row => services.includes(row.service)),
  }
}

/** Load from the rotas this access can read. Narrower access always carries the same note, so the note
 * itself never tells whether a rota is missing. The readiness view already refuses on the same test. */
export function scopedLoad({ state: { services }, services: granted }: NativeAccess, state: State, { revision, schedules }: Scheduling, report: ResponseReport) {
  const load = coverageLoad(state, { revision, schedules: schedules.filter(row => granted.includes(row.service)) }, report)
  if (services.every(row => granted.includes(row.id))) return load
  return { mayUndercount: 'This access does not cover every service. Load counts only rotas whose first service it covers, so a rota shared with other services can be missing. ' +
    'This note appears on every such answer, whether or not a rota is missing. Read scheduled hours as minimums. A person can be missing, and someone who was on duty can be counted as outside coverage. ' +
    'Do not judge coverage gaps, rates or shares from this answer. Acknowledgement and resolution times are not affected. A workspace member can read every rota in Reviews, Response numbers.', ...load }
}

function resource(env: Bindings, path: string, name: string, permission: string, read: Reader, admin = false): ResourceDefinition {
  const effectSurface = ({
    'templates/{id}': 'oncall.resources.read.template',
    'incidents/{id}': 'oncall.resources.read.incident',
    'incidents/{id}/review-material': 'oncall.resources.read.review',
    'actions/{id}': 'oncall.resources.read.action',
  } as Record<string,string>)[path]
  const template = `oncall://${path}`
  const [prefix, suffix] = template.split(/\{(?:id|period)\}/)
  return {
    uriTemplate: template, name, effectSurface, mimeType: 'application/json', scope: permission,
    classes: ['standard', 'sensitive'], classify,
    async read(uri: string, ctx: ResourceContext) {
      if (!uri.startsWith(prefix) || !uri.endsWith(suffix)) return null
      const segment = uri.slice(prefix.length, suffix ? -suffix.length : undefined)
      let id: string
      try { id = decodeURIComponent(segment) } catch { return null }
      if (!id || segment.includes('/')) return null
      try {
        const access = await nativeAccess(env, ctx, permission, undefined, admin)
        const record = await read(access, id)
        if (!record || record.service!==undefined&&!access.services.includes(record.service)) return null
        // Generation may await scheduling storage. Re-read native membership,
        // client revision and service grants immediately before disclosing it.
        const current = await nativeAccess(env, ctx, permission, record.service, admin)
        if (current.state.revision !== access.state.revision ||
          access.services.some(service => !current.services.includes(service))) return null
        return { json: record.json, untrusted: record.untrusted ?? true }
      } catch (error) {
        if (error instanceof ToolRefusal || error instanceof Fault && [401, 403, 404].includes(error.status)) return null
        throw error
      }
    },
  }
}

export function oncallResources(env: Bindings): ResourceDefinition[] {
  // A single transport request classifies and re-reads the same observation.
  // Native records and authority are still freshly read at both boundaries.
  const observedAt = Date.now()
  return [
    resource(env, 'alerts/{id}', 'Alert generation', 'incidents:read', (access, id) => {
      const state = scopedState(access), alert = state.alerts.find(row => row.id === id)
      if (!alert || !alert.service) return null
      const observations = state.events.filter(row => alert.events.includes(row.id))
        .map(({ id, title, evidence, observedAt, intent }) => ({ id, title, evidence, observedAt, intent }))
      return { service: alert.service, json: { ...alert, observations } }
    }),
    resource(env, 'schedules/{id}', 'Saved native schedule', 'schedules:read', async (access, id) => {
      const snapshot = await pagingSnapshot(env.DB)
      const schedule = snapshot.archive.schedules.find(row => row.id === id && access.services.includes(row.service))
      if (!schedule || snapshot.workspace.revision !== access.state.revision) return null
      return { service: schedule.service, json: schedule }
    }),
    resource(env, 'handoffs/{id}', 'Retained native handoff', 'incidents:read', async (access, id) => {
      const snapshot = await handoffSnapshot(env.DB)
      const record = snapshot.archive.records.find(row => row.id === id)
      if (!record || snapshot.workspace.revision !== access.state.revision ||
        !visibleIncident(snapshot.workspace, record.source.incident.id, access.services) ||
        !access.services.includes(record.source.incident.service) || !access.services.includes(record.source.service.id)) return null
      return { service: record.source.incident.service, json: { ...record, source: { ...record.source,
        service: { ...record.source.service, dependencies: record.source.service.dependencies?.filter(service => access.services.includes(service)) } } } }
    }),
    resource(env, 'changes/{id}', 'Retained native change', 'services:read', (access, id) => {
      const change = access.state.changes?.find(row => row.id === id && access.services.includes(row.service))
      return change ? { service: change.service, json: change } : null
    }),
    resource(env, 'reports/{period}', 'Monthly native response report', 'analytics:read', async (access, period) => {
      if (!/^(20\d{2})-(0[1-9]|1[0-2])$/.test(period)) return null
      const from = period + '-01T00:00:00.000Z'
      const end = new Date(from)
      end.setUTCMonth(end.getUTCMonth() + 1)
      // Reports use completed calendar months, with a stable observation time.
      // An empty scoped cohort gives no existence signal about another service.
      if (end.getTime() > observedAt) return null
      const snapshot = await pagingSnapshot(env.DB)
      if (snapshot.workspace.revision !== access.state.revision) return null
      const state = scopedState({ ...access, state: snapshot.workspace }), to = end.toISOString()
      const report = responseReport(state, { from, to }, to)
      return report.cohort.count ? { json: { ...report,
        load: scopedLoad(access, state, { revision: snapshot.revision, schedules: snapshot.archive.schedules }, report),
        noise: alertNoise(state, report) } } : null
    }),
    resource(env,'members/{id}','Native member','access:read',(access,id)=>{const member=access.state.members.find(row=>row.id===id);return member?{json:{people:[member]}}:null},true),
    resource(env,'teams/{id}','Public native team','access:read',(access,id)=>{const team=access.state.teams?.find(row=>row.id===id&&row.visibility==='public');return team?{json:team}:null},true),
    resource(env,'automation/clients/{id}','Native client authority','integrations:read',(access,id)=>{const client=access.state.apiClients?.find(row=>row.id===id);return client?{json:client}:null},true),
    resource(env,'automation/endpoints/{id}','Approved endpoint authority','integrations:read',(access,id)=>{const endpoint=access.state.apiEndpoints?.find(row=>row.id===id);return endpoint?{json:endpoint}:null},true),
    resource(env,'erasures/{id}','Native erasure fence','privacy:write',(access,id)=>{const fence=access.state.erasureFences?.find(row=>row.id===id);return fence?{json:{state:'complete',fence:fence.id,externalDeletion:'not-requested'},untrusted:false}:null},true),
    resource(env, 'templates/{id}', 'Current service incident template', 'templates:read', (access, id) => {
      const service = access.state.services.find(row => row.id === id && access.services.includes(row.id))
      return service ? {service: id, json: templateView(access.state, service, access.member, access.principal.agent.id)} : null
    }),
    resource(env, 'services/{id}', 'Service', 'services:read', (access, id) => {
      const service = access.state.services.find(row => row.id === id && access.services.includes(row.id))
      return service ? { service: id, json: { ...service, dependencies: service.dependencies?.filter(value => access.services.includes(value)) } } : null
    }),
    resource(env, 'incidents/{id}', 'Incident', 'incidents:read', (access, id) => {
      const incident = visibleIncident(access.state, id, access.services)
      return incident ? { service: incident.service, json: incident } : null
    }),
    resource(env, 'incidents/{id}/review-material', 'Incident review material', 'incidents:read', (access, id) => {
      const incident = visibleIncident(access.state, id, access.services)
      return incident ? { service: incident.service, json: reviewMaterial(scopedState(access), id, new Date(observedAt).toISOString()) } : null
    }),
    resource(env, 'services/{id}/changes', 'Recent service changes', 'services:read', (access, id) => {
      if (!access.services.includes(id) || !access.state.services.some(row => row.id === id)) return null
      return { service: id, json: recentChanges(scopedState(access), id, new Date(observedAt).toISOString(), 24) }
    }),
    resource(env, 'schedules/{id}/coverage', 'Current schedule coverage', 'schedules:read', async (access, id) => {
      const snapshot = await pagingSnapshot(env.DB)
      const schedule = snapshot.archive.schedules.find(row => row.id === id && access.services.includes(row.service))
      if (!schedule || snapshot.workspace.revision !== access.state.revision) return null
      const now = coverage(schedule, snapshot.workspace.members, observedAt)
      const ids = new Set([now.primary, now.backup, ...now.windows.map(window => window.member)])
      const people = snapshot.workspace.members.filter(member => ids.has(member.id))
        .map(({ id, name, active, role }) => ({ id, name, active, role }))
      return { service: schedule.service, json: { paging: pagingConfiguration(env).paging, service: schedule.service, schedule, now, people } }
    }),
    resource(env, 'actions/{id}', 'Incident follow-up', 'actions:read', (access, id) => {
      const incident = access.state.incidents.find(row => row.actions.some(action => action.id === id))
      if (!incident || !visibleIncident(access.state, incident.id, access.services)) return null
      return { service: incident.service, json: { ...incident.actions.find(action => action.id === id)!, incident: incident.id, service: incident.service, revision: incident.revision } }
    }),
    resource(env, 'automation/outbox/{id}', 'Response event delivery record', 'automation:write', (access, id) => {
      const row = access.state.apiOutbox?.find(item => item.id === id)
      if (!row) return null
      if (access.client ? row.client!==access.client.id : access.member.role!=='admin') return null
      if (!access.services.includes(row.service) || !visibleIncident(access.state, row.incident, access.services)) return null
      const { lease: _lease, leaseUntil: _leaseUntil, ...record } = row
      return { service: row.service, json: record, untrusted: false }
    }),
  ]
}
