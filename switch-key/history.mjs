// Writes the invented month as the old service would export it, and once more in a plain neutral form.
// The old service's own actions follow its written settings in setup.json: its escalation, its repeat, each person's rules.
import {createHash} from 'node:crypto';
import {cases, minute, signals} from './cases.mjs';
import {setup} from './setup.mjs';

const old = setup.oldService, ms = Date.parse, iso = at => new Date(at).toISOString().replace('.000Z', 'Z');
const people = Object.fromEntries([...setup.start.people, ...setup.changes.flatMap(row => row.person ?? [])].map(row => [row.key, row]));
const services = [...setup.start.services, {id: 'legacy', name: 'Legacy importer', urgency: {mode: 'severity'}}];
const code = (kind, value) => 'P' + BigInt('0x' + createHash('sha256').update(`fernhollow:${kind}:${value}`).digest('hex').slice(0, 20)).toString(36).toUpperCase().slice(0, 6);
export const incidentId = item => code('incident', item.id);
export const incidentNumber = item => item.number ?? 4101 + ordered.indexOf(item);
const ordered = [...cases];

// The account shows New York time. The offset changes on 1 November at 06:00 UTC.
const clock = new Intl.DateTimeFormat('en-CA', {timeZone: old.accountZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset'});
export function shown(at) {
  const part = Object.fromEntries(clock.formatToParts(new Date(at)).map(row => [row.type, row.value]));
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}${part.timeZoneName.replace('GMT', '')}`;
}
const holder = (list, at) => list.findLast(([from]) => ms(from) <= at)?.[1] ?? null;

export function urgencyOf(item) {
  if (item.urgency) return item.urgency;
  const rule = services.find(row => row.id === item.service).urgency;
  if (rule.mode === 'high') return 'high';
  if (rule.mode === 'severity') return ['warning', 'info'].includes(item.severity) ? 'low' : 'high';
  const local = new Intl.DateTimeFormat('en-GB', {timeZone: rule.timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(ms(item.at));
  const part = Object.fromEntries(local.map(row => [row.type, row.value])), time = `${part.hour}:${part.minute}`;
  return !['Sat', 'Sun'].includes(part.weekday) && time >= rule.start && time < rule.end ? rule.inside : rule.outside;
}

/** What the old service did with one case: every step in order. */
export function oldStory(item) {
  const steps = [], end = item.end[1], urgency = urgencyOf(item);
  const put = (at, what, more = {}) => steps.push({at: iso(at), what, ...more});
  put(ms(item.at), 'trigger', {by: item.manual ?? 'monitor'});
  // One stretch of paging: from a moment until somebody answers, starting at a level.
  function page(from, until, high, first, only) {
    const levels = old.escalation, rounds = high ? old.repeats + 1 : 1;
    let at = from;
    for (let round = 0; round < rounds; round++) for (let n = round ? 0 : first; n < levels.length; n++) {
      if (at >= until) return;
      const level = levels[n], who = only && !round && n === first ? only : level.target === 'ines' ? 'ines' : holder(old[level.target], at), last = high ? at + level.minutes * minute : Infinity;
      if (at !== from) put(at, round && !n ? 'repeat' : 'escalate', {who, level: n + 1});
      for (const [by, delay] of old.rules[who][high ? 'high' : 'low']) { const due = at + delay * minute; if (due < Math.min(until, last)) put(due, 'notify', {who, by, level: n + 1}); }
      if (!high) return;
      at = last;
    }
    if (at < until) put(at, 'exhausted');
  }
  const answers = item.acks ?? [], stop = ms(answers[0]?.[1] ?? end), start = ms(item.at);
  const raised = item.raised ? ms(item.raised) : null, first = holder(old.primary, start);
  page(start, Math.min(raised ?? Infinity, stop), urgency === 'high', 0);
  if (raised) { put(raised, 'raised'); page(raised, stop, true, 0, first); }
  answers.forEach(([who, at], n) => {
    if (n) { const [back, reason] = item.unacks[n - 1]; put(ms(back), reason === 'snooze' ? 'snooze over' : 'acknowledgement timed out', {who: answers[n - 1][0]}); page(ms(back), ms(at), true, 0, answers[n - 1][0]); }
    put(ms(at), 'acknowledge', {who});
    if (item.unacks?.[n]?.[1] === 'snooze') put(ms(at), 'snooze', {who, until: item.unacks[n][0]});
  });
  put(ms(end), 'resolve', {by: item.end[0]});
  return steps.map((row, n) => ({...row, n})).sort((a, b) => a.at.localeCompare(b.at) || a.n - b.n).map(({n, ...row}) => row);
}

const reference = (type, id, summary) => ({id, type: type + '_reference', summary});
const user = key => reference('user', code('user', key), people[key].name);
const serviceRef = id => reference('service', code('service', id), services.find(row => row.id === id).name);
const policyRef = reference('escalation_policy', code('policy', 'main'), 'Everyone');
const pages = (name, rows, limit) => Array.from({length: Math.max(1, Math.ceil(rows.length / limit))}, (_, n) => ({[name]: rows.slice(n * limit, (n + 1) * limit), limit, offset: n * limit, more: (n + 1) * limit < rows.length, total: null}));
const kinds = {push: 'push_notification', sms: 'sms_notification', phone: 'phone_notification', email: 'email_notification'};

function logEntries(item) {
  const incident = {id: incidentId(item), type: 'incident_reference'};
  const service = serviceRef(item.service);
  const base = (row, n, type, summary, agent, channel, more = {}) => ({id: code('log', `${item.id}:${n}`), type: type + '_log_entry', summary, created_at: shown(row.at), agent: agent === service ? {id: service.id, type: service.type} : agent, channel, incident, ...more});
  return oldStory(item).map((row, n) => {
    const auto = {type: 'auto'};
    switch (row.what) {
      case 'trigger': return row.by === 'monitor' ? base(row, n, 'trigger', 'Triggered through the API', service, {type: 'api'}) : base(row, n, 'trigger', 'Triggered through the website', user(row.by), {type: 'website'});
      case 'escalate': return base(row, n, 'escalate', `Escalated to ${people[row.who].name} due to timeout`, service, {type: 'timeout'}, {assignees: [user(row.who)]});
      case 'repeat': return base(row, n, 'repeat_escalation_path', `Escalation path repeated; assigned to ${people[row.who].name}`, service, auto, {assignees: [user(row.who)]});
      case 'exhausted': return base(row, n, 'exhaust_escalation_path', 'Escalation path exhausted', service, auto);
      case 'notify': return base(row, n, 'notify', `Notified ${people[row.who].name} via ${row.by}`, service, {type: 'auto', notification: {type: kinds[row.by]}}, {user: user(row.who)});
      case 'raised': return base(row, n, 'urgency_change', 'Urgency changed to high', service, auto);
      case 'acknowledge': return base(row, n, 'acknowledge', `Acknowledged by ${people[row.who].name}`, user(row.who), {type: 'website'}, old.acknowledgementTimeoutSeconds[item.service] ? {acknowledgement_timeout: old.acknowledgementTimeoutSeconds[item.service]} : {});
      case 'snooze': return base(row, n, 'snooze', `Snoozed by ${people[row.who].name}`, user(row.who), {type: 'website'}, {changed_actions: [{type: 'unacknowledge', at: shown(row.until)}]});
      case 'snooze over': case 'acknowledgement timed out': return base(row, n, 'unacknowledge', 'Unacknowledged due to timeout', service, {type: 'timeout'});
      case 'resolve': return row.by === 'monitor' ? base(row, n, 'resolve', 'Resolved through the API', service, {type: 'api'}) : row.by === 'timeout' ? base(row, n, 'resolve', 'Resolved due to timeout', service, {type: 'timeout'}) : base(row, n, 'resolve', `Resolved by ${people[row.by].name}`, user(row.by), {type: 'website'});
    }
  });
}

function incidentRow(item) {
  const end = item.end;
  return {id: incidentId(item), type: 'incident', incident_number: incidentNumber(item), title: item.title,
    created_at: shown(item.at), status: 'resolved', incident_key: item.manual ? null : item.storm ? `${item.key}-1` : item.key, service: serviceRef(item.service), resolved_at: shown(end[1]), urgency: item.raised ? 'high' : urgencyOf(item)};
}
function alertRows(item) {
  if (item.manual) return [];
  const opened = new Map();
  for (const row of signals(item)) if (row.action === 'trigger' && row.at >= item.at && !opened.has(row.key)) opened.set(row.key, row);
  const last = item.more?.at(-1)?.[2];
  return [...opened.values()].map(row => ({id: code('incident', 'alert:' + item.id + row.key), type: 'alert', summary: item.title, created_at: shown(row.at), status: 'resolved', alert_key: row.key, incident: {id: incidentId(item), type: 'incident_reference'}, severity: last ?? row.severity,
    body: {type: 'alert_body', details: {source: item.service + '.example.com', event_timestamp: item.stamp ?? row.at}}}));
}

function rendered(list, from, to) {
  return list.flatMap(([start, who], n) => {
    const a = Math.max(ms(start), ms(from)), b = Math.min(ms(list[n + 1]?.[0] ?? to), ms(to));
    return who && a < b ? [{start: shown(a), end: shown(b), user: user(who)}] : [];
  });
}

export function pagerduty(list = ordered) {
  const range = ['2026-10-12T04:00:00Z', '2026-11-12T05:00:00Z'], rota = setup.changes.findLast(row => row.rota).rota;
  const today = Object.values(people).filter(row => row.key !== 'jonas');
  const contact = {push: 'push_notification_contact_method', sms: 'sms_contact_method', phone: 'phone_contact_method', email: 'email_contact_method'};
  const schedule = (key, name) => ({schedule: {id: code('schedule', key), type: 'schedule', summary: name, name, time_zone: setup.rotaZone, description: null,
    schedule_layers: [{id: code('layer', key), name: 'Weekly', start: shown('2026-11-09T09:00:00Z'), end: null, rotation_virtual_start: shown('2026-11-09T09:00:00Z'), rotation_turn_length_seconds: 604800, users: rota[key].members.map(who => ({user: user(who)})), restrictions: []}],
    final_schedule: {name: 'Final Schedule', rendered_schedule_entries: rendered(old[key], ...range)}, escalation_policies: [policyRef], users: rota[key].members.map(user), teams: []}});
  const override = (id, from, to, who) => ({id: code('override', id), start: shown(from), end: shown(to), user: user(who)});
  const logs = list.flatMap(logEntries).sort((a, b) => ms(a.created_at) - ms(b.created_at));
  const all = {
    users: pages('users', today.map(row => ({id: code('user', row.key), type: 'user', summary: row.name, name: row.name, email: `${row.key}@example.com`, time_zone: setup.rotaZone, role: row.role === 'admin' ? 'owner' : 'user', invitation_sent: false,
      contact_methods: [...new Set(Object.values(old.rules[row.key]).flat().map(rule => rule[0]))].map(by => ({id: code('contact', row.key + by), type: contact[by], label: by, address: by === 'email' ? `${row.key}@example.com` : by === 'push' ? 'invented-device' : row.contacts.find(c => ['phone', 'sms'].includes(c.type))?.address ?? '2025550119', ...(by === 'phone' || by === 'sms' ? {country_code: 1} : {})})),
      notification_rules: Object.entries(old.rules[row.key]).flatMap(([urgency, rules]) => rules.map(([by, delay], n) => ({id: code('rule', row.key + urgency + n), type: 'assignment_notification_rule', start_delay_in_minutes: delay, urgency, contact_method: {id: code('contact', row.key + by), type: contact[by] + '_reference'}})))})), 100),
    schedules: [schedule('primary', 'Primary'), schedule('backup', 'Backup')],
    overrides: [{overrides: [override(1, '2026-10-15T17:00:00Z', '2026-10-16T08:00:00Z', 'lena'), override(2, '2026-10-21T08:00:00Z', '2026-10-24T08:00:00Z', 'tom'), override(3, '2026-11-06T17:00:00Z', '2026-11-09T09:00:00Z', 'marta')]}],
    escalation_policies: pages('escalation_policies', [{id: policyRef.id, type: 'escalation_policy', summary: 'Everyone', name: 'Everyone', num_loops: old.repeats, on_call_handoff_notifications: 'if_has_services',
      escalation_rules: old.escalation.map((row, n) => ({id: code('level', n), escalation_delay_in_minutes: row.minutes, targets: [row.target === 'ines' ? user('ines') : reference('schedule', code('schedule', row.target), row.target === 'primary' ? 'Primary' : 'Backup')]})), services: services.map(row => serviceRef(row.id)), teams: []}], 100),
    services: pages('services', services.map(row => ({id: code('service', row.id), type: 'service', summary: row.name, name: row.name, description: null, status: 'active', auto_resolve_timeout: old.autoResolveSeconds[row.id] ?? null, acknowledgement_timeout: old.acknowledgementTimeoutSeconds[row.id] ?? null, escalation_policy: policyRef, teams: [],
      integrations: [reference('events_api_v2_inbound_integration', code('integration', row.id), 'Events API v2')], alert_creation: 'create_alerts_and_incidents', alert_grouping_parameters: row.id === 'database' ? {type: 'time', config: {timeout: 10}} : null,
      incident_urgency_rule: row.urgency.mode === 'support-hours' ? {type: 'use_support_hours', during_support_hours: {type: 'constant', urgency: 'high'}, outside_support_hours: {type: 'constant', urgency: 'low'}} : {type: 'constant', urgency: row.urgency.mode === 'high' ? 'high' : 'severity_based'},
      ...(row.urgency.mode === 'support-hours' ? {support_hours: {type: 'fixed_time_per_day', time_zone: row.urgency.timezone, start_time: row.urgency.start + ':00', end_time: row.urgency.end + ':00', days_of_week: row.urgency.days},
        scheduled_actions: [{type: 'urgency_change', at: {type: 'named_time', name: 'support_hours_start'}, to_urgency: 'high'}]} : {})})), 100),
    maintenance_windows: pages('maintenance_windows', [{id: code('maintenance', 1), type: 'maintenance_window', summary: 'Database upgrade', sequence_number: 1, start_time: shown('2026-11-05T22:00:00Z'), end_time: shown('2026-11-06T00:00:00Z'), description: 'Database upgrade', created_by: user('ines'), services: [serviceRef('database')], teams: []}], 100),
    incidents: pages('incidents', list.map(incidentRow), 100),
    alerts: pages('alerts', list.flatMap(alertRows), 100),
    log_entries: pages('log_entries', logs, 100),
  };
  return list === ordered ? all : {services: all.services, incidents: all.incidents, alerts: all.alerts, log_entries: all.log_entries};
}

const wall = at => shown(at).slice(0, 19).replace('T', ' ');
const pick = id => cases.find(item => item.id === id);
/** The third history, as a table: the old service's own column names, but broken the ways real files are. */
export function brokenCsv() {
  const cell = value => /[",]/.test(value ?? '') ? `"${value.replaceAll('"', '""')}"` : value ?? '';
  const line = (id, change = {}) => {
    const item = pick(id), ack = item.acks?.[0], value = {id: incidentId(item), incident_number: String(incidentNumber(item)), description: item.title, service_name: services.find(row => row.id === item.service).name,
      created_at: wall(item.at), resolved_at: wall(item.end[1]), seconds_to_first_ack: ack ? String((ms(ack[1]) - ms(item.at)) / 1000) : '', acknowledged_user_names: ack ? people[ack[0]].name : '', ...change};
    return Object.values(value).map(cell).join(',');
  };
  return ['id,incident_number,description,service_name,created_at,resolved_at,seconds_to_first_ack,acknowledged_user_names',
    line('C01'), line('C02'), line('C02'), line('C04'), line('C05', {service_name: ''}), line('C09'), line('C09', {resolved_at: '2026-10-15 19:20:00'}), line('C11', {created_at: '16/10/2026 10:22'}),
    line('C13', {description: 'Database disk controller fault, "20 alerts"'}), line('C19'), line('C27'), line('C35'), line('C36'), line('C42').slice(0, 58)].join('\n');
}
/** The third history, as saved API pages. */
export function brokenJson() {
  const full = id => incidentRow(pick(id)), bare = id => { const row = full(id); for (const key of ['created_at', 'resolved_at']) row[key] = row[key].slice(0, 19); return row; };
  const {service, ...lost} = full('C05');
  return {incidents: [{incidents: [full('C01'), bare('C02'), lost, full('C07')], limit: 4, offset: 0, more: true, total: null}, {incidents: [full('C07'), bare('C09'), full('C13'), full('C19')], limit: 4, offset: 4, more: true, total: null}]};
}

export function neutral(list = ordered) {
  return {
    about: 'The same events as the old service’s export, in plain form. All times are UTC. `reached` is whom the old service tried and how; it does not say they noticed.',
    company: setup.company, from: '2026-10-12T00:00:00Z', to: '2026-11-12T00:00:00Z', rotaZone: setup.rotaZone,
    events: list.map(item => {
      const story = oldStory(item);
      return {id: incidentId(item), number: incidentNumber(item), service: services.find(row => row.id === item.service).name, title: item.title, severity: item.manual ? null : item.more?.at(-1)?.[2] ?? item.severity,
        urgencyAtStart: urgencyOf(item), ...(item.raised ? {raisedToHighAt: item.raised} : {}), startedAt: item.at, ...(item.manual ? {raisedBy: people[item.manual].name} : {}),
        signals: signals(item).filter(row => row.at >= item.at).map(row => ({at: row.at, action: row.action, key: row.key, ...(row.severity && row.severity !== (item.more?.at(-1)?.[2] ?? item.severity) ? {severity: row.severity} : {}), ...(item.stamp && row.action === 'trigger' ? {monitorTimestamp: item.stamp} : {})})),
        reached: story.filter(row => row.what === 'notify').map(row => ({at: row.at, who: people[row.who].name, by: row.by})),
        answers: story.filter(row => ['acknowledge', 'snooze', 'snooze over', 'acknowledgement timed out'].includes(row.what)).map(row => ({at: row.at, what: row.what, who: people[row.who].name})),
        endedAt: item.end[1], endedBy: people[item.end[0]]?.name ?? (item.end[0] === 'monitor' ? 'the monitor' : 'the old service’s timeout')};
    }),
  };
}
