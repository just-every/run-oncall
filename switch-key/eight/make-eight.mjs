// Eight new incidents of a second invented company, each of a kind the first examination did not have.
//   node make-eight.mjs     writes history-1/pagerduty.json beside this file; the same bytes every time
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const names = {ana: ['PWANA1', 'Ana Sorel', 'owner'], bo: ['PWBOH1', 'Bo Harlan', 'admin'], cy: ['PWCYD1', 'Cy Dammers', 'user'], dov: ['PWDOV1', 'Dov Imhof', 'user'], eli: ['PWELI1', 'Eli Wendt', 'user']};
const services = {PWPUMP: ['Pump station', 'PWEPUMP'], PWBILL: ['Billing site', 'PWEBILL'], PWLABF: ['Lab freezer', 'PWELABF'], PWMETR: ['Meter readings', 'PWEMETR']};
const policies = {
  PWEPUMP: {name: 'Pump station', loops: 0, levels: [[20, 'dov'], [20, 'eli']]}, PWEBILL: {name: 'Billing', loops: 1, levels: [[10, 'cy'], [10, 'eli']]},
  PWELABF: {name: 'Lab freezer', loops: 0, levels: [[30, 'dov', 'eli', 'cy']]}, PWEMETR: {name: 'Meter readings', loops: 0, levels: [[30, 'eli']]},
};
const user = key => ({id: names[key][0], type: 'user_reference', summary: names[key][1]});
const refer = (type, id, summary) => ({id, type: type + '_reference', summary});
// Each line of a log: [minutes:seconds after the start, what, who, more].
const cases = [
  {id: 'QOWNEXPIRED1', at: '2026-10-13T01:10:00Z', service: 'PWBILL', key: 'bill/queue', title: 'Billing queue stuck', status: 'resolved', log: [
    ['0:01', 'assign', 'cy'], ['0:04', 'push', 'cy'], ['3:00', 'ack', 'cy'], ['33:00', 'unack'], ['33:04', 'push', 'cy'], ['38:04', 'phone', 'cy'], ['43:00', 'escalate', 'eli'], ['43:04', 'push', 'eli'], ['45:00', 'ack', 'eli'], ['70:00', 'resolve', 'eli']]},
  {id: 'QOWNHANDED02', at: '2026-10-15T09:20:00Z', service: 'PWLABF', key: 'lab/door', title: 'Freezer door left open', status: 'resolved', log: [
    ['0:01', 'assign', 'dov', 'eli', 'cy'], ['0:04', 'push', 'dov'], ['0:04', 'push', 'eli'], ['0:04', 'push', 'cy'], ['4:00', 'reassign', 'dov', 'ana'], ['4:04', 'push', 'ana'], ['6:00', 'ack', 'ana'], ['20:00', 'resolve', 'monitor']]},
  {id: 'QOWNSHORTER3', at: '2026-10-17T22:35:00Z', service: 'PWPUMP', key: 'pump/2/pressure', title: 'Pump 2 pressure low', status: 'resolved', log: [
    ['0:01', 'assign', 'dov'], ['0:04', 'push', 'dov'], ['5:04', 'phone', 'dov'], ['20:00', 'escalate', 'eli'], ['20:04', 'push', 'eli'], ['21:00', 'ack', 'eli'], ['50:00', 'resolve', 'monitor']]},
  {id: 'QOWNWHOLETM4', at: '2026-10-21T03:05:00Z', service: 'PWLABF', key: 'lab/temp', title: 'Freezer above -60', status: 'resolved', log: [
    ['0:01', 'assign', 'dov', 'eli', 'cy'], ['0:04', 'push', 'dov'], ['0:04', 'push', 'eli'], ['0:04', 'push', 'cy'], ['1:30', 'ack', 'cy'], ['35:00', 'resolve', 'monitor']]},
  {id: 'QOWNFLAPONE5', at: '2026-10-27T18:00:00Z', service: 'PWPUMP', key: 'pump/4/power', title: 'Pump 4 lost power', status: 'resolved', log: [
    ['0:01', 'assign', 'dov'], ['0:04', 'push', 'dov'], ['1:20', 'resolve', 'monitor']]},
  {id: 'QOWNFLAPTWO6', at: '2026-10-27T18:03:00Z', service: 'PWPUMP', key: 'pump/4/power', title: 'Pump 4 lost power', status: 'resolved', log: [
    ['0:01', 'assign', 'dov'], ['0:04', 'push', 'dov'], ['2:30', 'ack', 'dov'], ['30:00', 'resolve', 'monitor']]},
  {id: 'QOWNLOWRULE7', at: '2026-11-03T08:15:00Z', service: 'PWMETR', key: 'meter/late', title: 'Meter readings late', urgency: 'low', status: 'resolved', log: [
    ['0:01', 'assign', 'eli'], ['0:04', 'email', 'eli'], ['12:00', 'ack', 'eli'], ['40:00', 'resolve', 'eli']]},
  {id: 'QOWNPASTEND8', at: '2026-11-12T04:50:00Z', service: 'PWBILL', key: 'bill/login', title: 'Customers cannot sign in', status: 'resolved', log: [
    ['0:01', 'assign', 'cy'], ['0:04', 'push', 'cy'], ['5:04', 'phone', 'cy'], ['10:00', 'escalate', 'eli'], ['10:04', 'push', 'eli'], ['15:04', 'phone', 'eli'], ['20:00', 'escalate', 'cy'], ['20:04', 'push', 'cy'], ['21:30', 'ack', 'cy'], ['55:00', 'resolve', 'monitor']]},
];
const span = text => {const [m, s] = text.split(':').map(Number); return (m * 60 + s) * 1000;};
const stamp = at => new Date(at).toISOString().replace('.000Z', 'Z');
const built = cases.map((one, n) => {
  const at = Date.parse(one.at), [service, policy] = services[one.service], own = refer('service', one.service, service), number = 700 + n, incident = refer('incident', one.id, `[#${number}] ${one.title}`);
  const words = {push: 'push notification', phone: 'phone call', email: 'email'};
  const log = [['0:00', 'trigger'], ...one.log].map(([when, what, ...who], i) => {
    const row = {id: `R${one.id.slice(1)}${String(i).padStart(2, '0')}`, created_at: stamp(at + span(when)), service: own, incident, agent: own, channel: {type: 'auto'}};
    const all = who.filter(key => names[key]).map(user), list = all.map(person => person.summary).join(', ');
    if (what === 'trigger') return {...row, type: 'trigger_log_entry', summary: 'Triggered through the API.', channel: {type: 'api', summary: one.title}};
    if (what === 'assign') return {...row, type: 'assign_log_entry', summary: `Assigned to ${list}.`, assignees: all};
    if (what === 'reassign') return {...row, type: 'assign_log_entry', summary: `Reassigned to ${all[1].summary} by ${all[0].summary}.`, agent: all[0], channel: {type: 'mobile'}, assignees: all.slice(1)};
    if (what === 'escalate') return {...row, type: 'escalate_log_entry', summary: `Escalated to ${list} by timeout.`, channel: {type: 'timeout'}, assignees: all};
    if (what === 'unack') return {...row, type: 'unacknowledge_log_entry', summary: 'Unacknowledged due to timeout.', channel: {type: 'timeout'}};
    if (what === 'ack') return {...row, type: 'acknowledge_log_entry', summary: `Acknowledged by ${list}.`, agent: all[0], channel: {type: 'mobile'}};
    if (what === 'resolve') return {...row, type: 'resolve_log_entry', summary: all[0] ? `Resolved by ${list}.` : 'Resolved through the API.', agent: all[0] ?? own, channel: {type: all[0] ? 'website' : 'api'}};
    return {...row, type: 'notify_log_entry', summary: `Notified ${list} by ${words[what]}.`, channel: {type: 'auto', notification: {type: what, status: 'success'}}, user: all[0]};
  });
  const last = log.at(-1);
  return {log, incident: {id: one.id, type: 'incident', summary: incident.summary, incident_number: number, title: one.title, description: one.title, created_at: stamp(at), updated_at: last.created_at, status: one.status, incident_key: one.key,
    service: own, assignments: [], last_status_change_at: last.created_at, last_status_change_by: last.agent, escalation_policy: refer('escalation_policy', policy, policies[policy].name), teams: [], pending_actions: [], acknowledgements: [], priority: null, urgency: one.urgency ?? 'high'}};
});
const page = (kind, rows) => ({[kind]: [{[kind]: rows, limit: 100, offset: 0, more: false, total: null}]});
const bundle = {
  ...page('users', Object.entries(names).map(([key, [id, name, role]]) => ({id, type: 'user', name, summary: name, email: (key === 'bo' ? 'bo' : key) + '@tollen.invalid', role, time_zone: 'Europe/Berlin', invitation_sent: false, teams: []}))),
  ...page('escalation_policies', Object.entries(policies).map(([id, p]) => ({id, type: 'escalation_policy', name: p.name, summary: p.name, num_loops: p.loops, teams: [], services: Object.entries(services).filter(([, s]) => s[1] === id).map(([sid, s]) => refer('service', sid, s[0])),
    escalation_rules: p.levels.map(([wait, ...who], i) => ({id: id + 'R' + (i + 1), escalation_delay_in_minutes: wait, targets: who.map(user)}))}))),
  ...page('services', Object.entries(services).map(([id, [name, policy]]) => ({id, type: 'service', name, summary: name, status: 'active', acknowledgement_timeout: id === 'PWBILL' ? 1800 : null, auto_resolve_timeout: null, teams: [], escalation_policy: refer('escalation_policy', policy, policies[policy].name)}))),
  ...page('incidents', built.map(one => one.incident)),
  log_entries: built.map(one => ({log_entries: one.log, limit: 100, offset: 0, more: false, total: null})),
};
await mkdir(join(here, 'history-1'), {recursive: true});
await writeFile(join(here, 'history-1', 'pagerduty.json'), JSON.stringify(bundle) + '\n');
console.log(cases.length, 'incidents');
