#!/usr/bin/env node
// Deterministic saved GET responses from a fictional company. No network calls.
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const range = (count, make) => Array.from({ length: count }, (_, index) => make(index))
const ids = { user: 'U', team: 'T', schedule: 'S', override: 'O', escalation_policy: 'P', service: 'V', integration: 'I', maintenance_window: 'M', incident: 'N', business_service: 'B', log_entry: 'L', layer: 'Y', notification_rule: 'R', contact_method: 'C', status_rule: 'K' }
const id = (kind, index) => `P${ids[kind]}${String(index + 1).padStart(5, '0')}`
const ref = (kind, index) => ({ id: id(kind, index), type: `${kind}_reference` })
const email = index => `responder-${index + 1}@example.com`
const names = ['Élodie 王', 'Ari Nwosu', 'Sam Rivera', 'Sam Rivera', 'Ирина Волкова']
const zones = ['UTC', 'America/New_York', 'Europe/Paris', 'Asia/Kathmandu', 'Australia/Lord_Howe']
const roles = ['admin', 'user', 'user', 'limited_user', 'observer', 'read_only_user']
const start = '2026-11-24T09:00:00Z'
const recent = (day, hour, minute = '00') => `2026-11-${day}T${hour}:${minute}:00Z`
const rows = {}, bindings = [], counts = {}
function add(kind, records, { wrapper = kind, detail = false } = {}) {
 counts[kind] = records.length
 rows[kind] = detail ? records.map(record => ({ [wrapper]: record })) : range(Math.ceil(records.length / 25), index => ({
  [wrapper]: records.slice(index * 25, index * 25 + 25), limit: 25, offset: index * 25,
  more: index * 25 + 25 < records.length, total: records.length,
 }))
}
function scoped(kind, wrapper, parentKind, parentIndex, records, { paged = false, detail = false } = {}) {
 const pages = rows[kind] ??= [], page = pages.length, parentId = id(parentKind, parentIndex)
 counts[kind] = (counts[kind] ?? 0) + records.length
 const parentCategory = { user: 'users', team: 'teams', schedule: 'schedules', service: 'services', incident: 'incidents', business_service: 'business_services' }[parentKind]
 if (paged) bindings.push({ pointer: `/${kind}/${page}`, parentKind: parentCategory, parentId })
 else for (const index of records.keys()) bindings.push({ pointer: `/${kind}/${page}/${wrapper}${detail ? '' : `/${index}`}`, parentKind: parentCategory, parentId })
 pages.push({ [wrapper]: detail ? records[0] : records, ...(paged ? { limit: 25, offset: 0, more: false, total: records.length } : {}) })
}

const contactType = index => ['email_contact_method', 'phone_contact_method', 'sms_contact_method'][index]
const contactRef = (person, index) => ({ ...ref('contact_method', person * 3 + index), type: `${contactType(index)}_reference` })
const users = range(54, index => ({ ...ref('user', index), type: 'user', name: names[index] ?? `Meridian Responder ${index + 1}`,
 email: email(index), time_zone: zones[index % 5], role: roles[index % 6], job_title: index % 2 ? 'Site Reliability Engineer' : 'Incident Coordinator',
 teams: [ref('team', index % 6)], contact_methods: range(index < 9 ? 3 : 1, contact => contactRef(index, contact)),
 notification_rules: range(index < 9 ? 3 : 1, rule => ({ ...ref('notification_rule', index * 3 + rule), type: 'assignment_notification_rule_reference' })),
}))
add('users', users)
const scimSchema = 'urn:ietf:params:scim:schemas:core:2.0:User'
const provisioning = range(54, index => ({ id: `MERIDIANSCIM${String(index + 1).padStart(15, '0')}`, schemas: [scimSchema],
 userName: index === 52 ? email(4).toUpperCase() : index === 53 ? 'past-responder@example.org' : email(index),
 displayName: index < 52 ? users[index].name : index === 52 ? 'Duplicate directory address' : 'Marisol Nowak',
 active: ![1, 53].includes(index), roles: [{ primary: true, type: 'base', value: users[index].role }], meta: { resourceType: 'User' },
}))
rows.scim_users = range(3, index => {
 const Resources = provisioning.slice(index * 20, (index + 1) * 20)
 return { schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], Resources, startIndex: index * 20 + 1, itemsPerPage: Resources.length, totalResults: provisioning.length }
})
counts.scim_users = provisioning.length
for (const [index, person] of users.entries()) {
 const contactCount = person.contact_methods.length
 scoped('contact_methods', 'contact_methods', 'user', index, range(contactCount, contact => ({
  ...contactRef(index, contact), type: contactType(contact), label: ['Work', 'Voice standby', 'SMS standby'][contact],
  address: contact ? `202555${String(100 + index).padStart(4, '0')}` : person.email,
  ...(contact ? { country_code: 1, blacklisted: index === 1 } : { send_short_email: false }), enabled: index !== 1,
 })))
 scoped('notification_rules', 'notification_rules', 'user', index, range(contactCount, rule => ({ ...person.notification_rules[rule],
  type: 'assignment_notification_rule', contact_method: contactRef(index, rule), start_delay_in_minutes: rule * 5, urgency: rule === 2 ? 'low' : 'high',
 })))
 if (index < 12) scoped('status_update_notification_rules', 'status_update_notification_rules', 'user', index,
  [{ id: id('status_rule', index), type: 'status_update_notification_rule', contact_method: contactRef(index, 0), created_at: start }])
}
const teams = ['Quartz Platforms', 'Kiln Fleet', 'Loading Dock', 'Design Lab', 'SRE — Europe', 'Night Shift']
add('teams', teams.map((name, index) => ({ id: id('team', index), type: 'team', name, default_role: index === 5 ? 'none' : 'manager', description: `Operations for ${name}` })))
for (const index of teams.keys()) scoped('team_members', 'members', 'team', index,
 range(9, member => ({ user: ref('user', member * 6 + index), role: member === 0 ? 'manager' : 'responder' })), { paged: true })
const layer = (index, people, options = {}) => ({ id: id('layer', index), name: 'Primary rotation', start,
 rotation_virtual_start: start, rotation_turn_length_seconds: 604800, users: people.map(user => ({ user: ref('user', user) })), restrictions: [], ...options })
add('schedules', range(9, index => {
 const zone = index < 3 ? 'UTC' : zones[(index - 3) % 4 + 1]
 const first = index === 0 ? [0, 2] : index === 1 ? [1, 3] : [index + 2, index + 10]
 const primary = layer(index, first, index < 3 ? {} : { restrictions: [{ type: 'weekly_restriction', start_day_of_week: 1 + index % 5, start_time_of_day: '09:00:00', duration_seconds: 28800 }] })
 const historical = index === 2 ? [layer(20, [2, 3], { name: 'Retired weekday rotation', start: recent('01', '09'), rotation_virtual_start: recent('01', '09'), end: start })] : []
 const second = index === 4 ? [layer(21, [6, 7], { name: 'Night rotation', restrictions: [{ type: 'daily_restriction', start_time_of_day: '21:00:00', duration_seconds: 28800 }] })] : []
 const until = '2026-11-25T09:00:00Z'
 return { id: id('schedule', index), type: 'schedule', name: `${teams[index % teams.length]} rota ${index + 1}`, time_zone: zone,
  description: 'Meridian monitoring rota', schedule_layers: [...historical, primary, ...second],
  ...(index < 3 ? { final_schedule: { name: 'Final Schedule', start, end: until, rendered_schedule_entries: [{ start, end: until, user: ref('user', first[0]) }] } } : {}),
 }
}), { wrapper: 'schedule', detail: true })
for (const index of range(9, index => index)) scoped('overrides', 'overrides', 'schedule', index,
 [{ id: id('override', index), start: recent('29', '12'), end: recent('29', '18'), user: ref('user', index + 12) }], { paged: true })
add('escalation_policies', range(9, index => ({ id: id('escalation_policy', index), type: 'escalation_policy', name: `${teams[index % teams.length]} handoff ${index + 1}`,
 description: 'Escalation for Meridian service owners', num_loops: index >= 6 ? 2 : 0, on_call_handoff_notifications: index % 2 ? 'if_has_services' : 'always',
 escalation_rules: [{ id: `PE${index}`, escalation_delay_in_minutes: index === 0 ? 0 : 10, targets: [ref('schedule', index), ...(index === 7 ? [ref('user', 0)] : [])] }],
 teams: [ref('team', index % 6)], services: [ref('service', index), ref('service', index + 9)],
})))
const integrationKind = index => index % 6 === 5 ? 'aws_cloudwatch_inbound_integration' : 'events_api_v2_inbound_integration'
add('services', range(18, index => ({ id: id('service', index), type: 'service', name: `${teams[index % 6]} / ${['Fulfilment', 'Production', 'Import'][Math.floor(index / 6)]}`,
 description: 'Meridian Glassworks telemetry', status: index === 17 ? 'disabled' : 'active', created_at: recent('01', '08'), last_incident_timestamp: recent('29', '15'),
 escalation_policy: ref('escalation_policy', index % 9), teams: [ref('team', index % 6)], integrations: [{ ...ref('integration', index), type: `${integrationKind(index)}_reference` }],
 auto_resolve_timeout: index % 2 ? 14400 : null, acknowledgement_timeout: 1800, incident_urgency_rule: { type: 'constant', urgency: index % 2 ? 'low' : 'high' },
})))
for (const index of range(18, index => index)) scoped('integrations', 'integration', 'service', index,
 [{ id: id('integration', index), type: integrationKind(index), name: `Meridian monitor ${index + 1}`, service: ref('service', index), created_at: recent('01', '08') }], { detail: true })
add('maintenance_windows', range(6, index => ({ id: id('maintenance_window', index), type: 'maintenance_window', description: `Kiln calibration ${index + 1}`,
 sequence_number: index + 1, start_time: recent('30', '01'), end_time: recent('30', '03'), created_by: ref('user', 0), services: [ref('service', index), ref('service', index + 6)], teams: [ref('team', index)],
})))
const longNote = 'Verify debouncing, compare the thermocouple readings and retain the raw trend for the next shift. '.repeat(44) + 'Fin de vérification. 温度確認。'
add('incidents', range(18, index => ({ id: id('incident', index), type: 'incident', incident_number: 701 + index,
 title: index === 0 ? 'Four à verre · temperature Δ outside tolerance' : `Meridian telemetry interruption ${index + 1}`,
 created_at: recent('29', '14'), updated_at: recent('29', '15'), last_status_change_at: recent('29', '15'),
 status: index % 3 === 0 ? 'resolved' : index % 3 === 1 ? 'acknowledged' : 'triggered', resolved_at: index % 3 === 0 ? recent('29', '15') : null,
 service: ref('service', index), escalation_policy: ref('escalation_policy', index % 9), teams: [ref('team', index % 6)],
 assignments: [{ at: recent('29', '14'), assignee: ref('user', index) }], urgency: index % 2 ? 'low' : 'high',
 priority: { id: 'PT00101', type: 'priority', name: 'P2', description: 'Partial production interruption' },
 ...(index === 0 ? { body: { type: 'incident_body', details: { observations: 'A secondary sensor confirmed an intermittent fault.' } } } : {}),
})))
for (const index of range(18, index => index)) {
 const log = (position, type, created_at, extra) => ({ id: id('log_entry', index * 3 + position), type, created_at,
  service: ref('service', index), incident: ref('incident', index), ...extra })
 const sourceOrder = [log(2, 'annotate_log_entry', recent('29', '15'), { channel: { type: 'note' },
  agent: index === 0 ? { id: 'PU00999', type: 'user_reference', summary: 'Marisol Nowak', self: null, html_url: null } : ref('user', index),
  note: index === 0 ? longNote : 'Shift handoff reviewed the alert.',
  ...(index === 0 ? { contexts: [{ type: 'link', href: 'https://ops.example.org/restricted/701', text: 'Restricted trend report' }, { type: 'image', src: 'https://ops.example.org/restricted/701.png', text: 'Thermocouple graph' }] } : {}),
 }), log(1, 'acknowledge_log_entry', recent('29', '14', '20'), { channel: { type: 'website' }, agent: ref('user', index) }),
 log(0, 'trigger_log_entry', recent('29', '14'), { channel: { type: 'api' }, agent: ref('service', index) })]
 // Each list is a complete PagerDuty response, newest first.
 scoped('log_entries', 'log_entries', 'incident', index, sourceOrder, { paged: true })
}
const subscriber = (index, indirect = false) => ({ subscriber_id: id(indirect ? 'team' : 'user', index), subscriber_type: indirect ? 'team' : 'user',
 has_indirect_subscription: indirect, subscribed_via: indirect ? [{ id: id('business_service', 0), type: 'business_service' }] : null })
for (const index of range(5, index => index)) scoped('incident_subscribers', 'subscribers', 'incident', index,
 index < 4 ? [subscriber(index * 2), subscriber(index === 0 ? 1 : index, true)] : [], { paged: true })
add('business_services', range(4, index => ({ id: id('business_service', index), type: 'business_service', name: `Meridian status ${index + 1}`,
 description: 'Status for glassworks operations', team: ref('team', index), point_of_contact: 'Meridian Operations' })))
for (const index of range(4, index => index)) scoped('subscribers', 'subscribers', 'business_service', index,
 [0, 1].map(member => ({ subscriber_id: id('user', index * 2 + member), subscriber_type: 'user' })), { paged: true })
rows._bindings = bindings
const serialized = `${JSON.stringify(rows)}\n`
const sourceRecords = Object.values(counts).reduce((total, count) => total + count, 0)
if (sourceRecords > 500 || Buffer.byteLength(serialized) > 512 * 1024) throw Error('Fixture exceeds Oncall saved-file bounds')
const output = resolve(process.argv[2] ?? fileURLToPath(new URL('../tests/fixtures/meridian-pagerduty.json', import.meta.url)))
await writeFile(output, serialized)
console.log(JSON.stringify({ sourceRecords, counts, bytes: Buffer.byteLength(serialized), sha256: createHash('sha256').update(serialized).digest('hex') }))
