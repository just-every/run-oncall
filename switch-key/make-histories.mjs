// Writes history-1, history-2 and history-3. The old service is simulated: for each incident its escalation
// policy, schedules and people's notification rules AS THEY WERE THEN decide which log entries exist.
// No clock and no randomness: the same bytes every time.
import {createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ms = value => Date.parse(value);
const stamp = value => new Date(value).toISOString().replace('.000Z', 'Z');
const code = (prefix, text, length) => prefix + createHash('sha256').update(text).digest('hex').toUpperCase().slice(0, length);
const ref = (type, id, summary) => ({id, type: type + '_reference', ...(summary ? {summary} : {})});
const web = 'https://marrowby.pagerduty.example';

const high = (...rows) => rows.map(([after, channel]) => ({after, channel}));
const people = {
  alex: {id: 'PMALEX', name: 'Alex Chen', email: 'alex@example.invalid', role: 'owner', high: high([0, 'push'], [2, 'sms'], [5, 'phone']), low: high([0, 'email'])},
  bea: {id: 'PMBEAL', name: 'Bea Lindqvist', email: 'bea@marrowby.invalid', role: 'admin', high: high([0, 'sms'], [5, 'phone']), low: high([0, 'email'])},
  carlos: {id: 'PMCARL', name: 'Carlos Mbeki', email: 'carlos@marrowby.invalid', role: 'user', high: high([0, 'push'], [3, 'sms'], [6, 'phone']), low: high([0, 'email'])},
  dina: {id: 'PMDINA', name: 'Dina Farouk', email: 'dina@marrowby.invalid', role: 'user', high: high([0, 'push'], [5, 'phone']), low: high([0, 'email'])},
  edwin: {id: 'PMEDWI', name: 'Edwin Pace', email: 'edwin@marrowby.invalid', role: 'limited_user', high: high([0, 'sms'], [5, 'phone']), low: high([0, 'email'])},
  farah: {id: 'PMFARA', name: 'Farah Nolan', email: 'farah@marrowby.invalid', role: 'user', high: high([0, 'push'], [4, 'sms'], [8, 'phone']), low: high([0, 'email'])},
  goran: {id: 'PMGORA', name: 'Goran Vuk', email: 'goran@marrowby.invalid', role: 'limited_user', high: high([0, 'phone'], [3, 'phone']), low: []},
  hana: {id: 'PMHANA', name: 'Hana Ito', email: 'hana@marrowby.invalid', role: 'user', high: high([0, 'push'], [5, 'sms']), low: []},
  // Last working day 16 October, but the account stayed on the rota until it was deleted on the 18th. The people list was
  // saved before that; the audit trail holds the deletion.
  ivo: {id: 'PMIVOB', name: 'Ivo Brandt', email: 'ivo@marrowby.invalid', role: 'user', gone: '2026-10-18T15:00:00Z', high: high([0, 'push'], [5, 'phone']), low: high([0, 'email'])},
  // Left in December, already missing from the people list. Only a log entry still names this person.
  jo: {id: 'PMJOKE', name: 'Jo Kestrel', unlisted: true, high: [], low: []},
};
const phones = {alex: '0142', bea: '0151', carlos: '0152', dina: '0153', edwin: '0154', farah: '0155', goran: '0166', hana: '0157', ivo: '0158'};
const person = id => Object.values(people).find(p => p.id === id);

// Weekly turns change on Mondays at 09:00 in New York: 13:00 UTC until the clocks go back on 1 November, then 14:00.
const turns = ['2026-10-05T13:00:00Z', '2026-10-12T13:00:00Z', '2026-10-19T13:00:00Z', '2026-10-26T13:00:00Z', '2026-11-02T14:00:00Z', '2026-11-09T14:00:00Z', '2026-11-16T14:00:00Z'].map(ms);
const weekly = names => at => names[(turns.findLastIndex(start => start <= at)) % names.length];
const checkoutPrimary = weekly(['carlos', 'dina']);
const schedules = {
  PCHKPRI: {name: 'Checkout primary', names: ['carlos', 'dina'], on: at => at >= ms('2026-10-22T13:00:00Z') && at < ms('2026-10-23T13:00:00Z') ? 'bea'
    : at < ms(people.ivo.gone) ? 'ivo' : checkoutPrimary(at)},
  PCHKBAK: {name: 'Checkout backup', names: ['edwin', 'farah'], on: weekly(['edwin', 'farah'])},
  PTRKPRI: {name: 'Tracking', names: ['farah', 'carlos'], on: weekly(['farah', 'carlos'])},
  PSTKPRI: {name: 'Stock', names: ['bea', 'dina'], on: weekly(['bea', 'dina'])},
};
const level = (wait, ...targets) => ({wait, targets});
const policies = {
  PECHECK: {name: 'Checkout', loops: 2, levels: [level(10, 'PCHKPRI'), level(10, 'PCHKBAK')]},
  PETRACK: {name: 'Tracking', loops: 0, levels: [level(15, 'PTRKPRI')]},
  PELABEL: {name: 'Label printing', loops: 0, levels: [level(5, 'carlos'), level(10, 'edwin'), level(15, 'bea', 'alex', 'dina')]},
  PEDEPOT: {name: 'Depot scanners', loops: 1, levels: [level(5, 'dina'), level(10, 'farah')], updated: '2026-10-27T15:12:00Z',
    before: {until: '2026-10-27T15:12:00Z', loops: 2, levels: [level(10, 'dina'), level(10, 'farah')]}},
  PEINVOI: {name: 'Invoicing', loops: 2, levels: [level(30, 'farah')]},
  PEGATES: {name: 'Depot gates', loops: 0, levels: [level(5, 'goran'), level(10, 'edwin'), level(10, 'hana')]},
  PESTOCK: {name: 'Stock', loops: 0, levels: [level(5, 'PSTKPRI'), level(15, 'PSTKPRI')]},
  PEFAXGW: {name: 'Fax gateway', loops: 0, levels: [level(30, 'edwin')]},
};
const services = {
  PSCHECK: {name: 'Booking checkout', policy: 'PECHECK', autoResolve: 14400}, PSTRACK: {name: 'Parcel tracking', policy: 'PETRACK'},
  PSLABEL: {name: 'Label printing', policy: 'PELABEL'}, PSDEPOT: {name: 'Depot scanners', policy: 'PEDEPOT'},
  PSINVOI: {name: 'Invoicing', policy: 'PEINVOI'}, PSGATES: {name: 'Depot gate control', policy: 'PEGATES'},
  PSSTOCK: {name: 'Warehouse stock sync', policy: 'PESTOCK', urgency: 'low'}, PSFAXGW: {name: 'Legacy fax gateway', policy: 'PEFAXGW'},
};

const span = text => {const [m, s = 0] = String(text).split(':').map(Number); return (m * 60 + s) * 1000;};
let counter = 0;
function simulate(event) {
  const number = event.number ?? 4100 + ++counter;
  const at = ms(event.at), service = services[event.service], id = event.id ?? code('Q', 'incident' + event.at + event.service, 13);
  const urgency = event.urgency ?? service.urgency ?? 'high';
  const current = policies[service.policy], policy = current.before && at < ms(current.before.until) ? current.before : current;
  const acked = event.ack ? at + span(event.ack[1]) : Infinity, resolved = event.resolve ? at + span(event.resolve[0]) : Infinity;
  const stop = Math.min(acked, resolved), logs = [];
  const serviceRef = ref('service', event.service, service.name), incident = ref('incident', id, `[#${number}] ${event.title}`);
  const who = key => ref('user', people[key].id, people[key].name);
  const log = (when, type, summary, agent, channel, extra = {}) => logs.push({id: code('R', id + type + when + summary, 24), type, summary, created_at: stamp(when), agent, channel, service: serviceRef, incident, ...extra});
  for (const again of [0, ...(event.again ?? []).map(span)]) log(at + again, 'trigger_log_entry', 'Triggered through the API.', serviceRef, {type: 'api', summary: event.title, client: 'Marrowby monitor'});
  let from = at;
  outer: for (let pass = 0; pass <= policy.loops; pass++) for (const [index, step] of policy.levels.entries()) {
    if (from >= stop) break outer;
    const keys = step.targets.map(target => schedules[target] ? schedules[target].on(from) : target);
    const names = keys.map(key => people[key].name).join(', '), assignees = keys.map(who);
    if (pass || index) log(from, 'escalate_log_entry', `Escalated to ${names} by timeout.`, serviceRef, {type: 'timeout'}, {assignees});
    else log(from + 1000, 'assign_log_entry', `Assigned to ${names}.`, serviceRef, {type: 'auto'}, {assignees});
    const until = Math.min(stop, from + step.wait * 60_000);
    for (const key of keys) for (const rule of people[key][urgency]) {
      const when = from + rule.after * 60_000 + 4000;
      if (when < until) log(when, 'notify_log_entry', `Notified ${people[key].name} by ${rule.channel === 'phone' ? 'phone call' : rule.channel === 'push' ? 'push notification' : rule.channel === 'sms' ? 'SMS' : 'email'}.`, serviceRef,
        {type: 'auto', notification: {type: rule.channel, status: 'success'}}, {user: who(key)});
    }
    from += step.wait * 60_000;
  }
  if (event.ack) log(acked, 'acknowledge_log_entry', `Acknowledged by ${people[event.ack[0]].name}.`, who(event.ack[0]), {type: event.ack[2] ?? 'mobile'});
  if (event.resolve) {
    const by = event.resolve[1];
    log(resolved, 'resolve_log_entry', by === 'monitor' ? 'Resolved through the API.' : by === 'timeout' ? 'Resolved by timeout.' : `Resolved by ${people[by].name}.`,
      ['monitor', 'timeout'].includes(by) ? serviceRef : who(by), {type: by === 'monitor' ? 'api' : by === 'timeout' ? 'timeout' : 'website'});
  }
  logs.sort((a, b) => ms(a.created_at) - ms(b.created_at));
  const last = logs.at(-1);
  return {
    logs: logs.filter(entry => !(event.omit ?? []).includes(entry.type)),
    incident: {id, type: 'incident', summary: incident.summary, self: 'https://api.pagerduty.example/incidents/' + id, html_url: web + '/incidents/' + id, incident_number: number, title: event.title, description: event.title,
      created_at: stamp(at), updated_at: last.created_at, status: event.resolve ? 'resolved' : event.ack ? 'acknowledged' : 'triggered', incident_key: event.key ?? 'marrowby/' + id.toLowerCase(), service: serviceRef,
      assignments: [], assigned_via: 'escalation_policy', last_status_change_at: last.created_at, last_status_change_by: last.agent, first_trigger_log_entry: {id: logs[0].id, type: 'trigger_log_entry_reference'},
      alert_counts: {all: 1, triggered: 0, resolved: 1}, escalation_policy: ref('escalation_policy', service.policy, current.name), teams: [], pending_actions: [], acknowledgements: [], priority: null, urgency},
  };
}

// People were read with include[]=contact_methods&include[]=notification_rules, so those details sit inside each person.
function account(events) {
  const rows = events.map(simulate), listed = Object.entries(people).filter(([, p]) => !p.unlisted);
  const list = (kind, items, wrap = kind) => ({[kind]: [{[wrap]: items, limit: 100, offset: 0, more: false, total: null}]});
  const channel = {email: 'email', sms: 'sms', phone: 'phone', push: 'push_notification'};
  const contactsOf = (key, p) => [...new Set([...p.high, ...p.low].map(rule => rule.channel))].map(kind => ({id: p.id.replace('PM', 'PC') + kind[0].toUpperCase() + kind[1].toUpperCase(), type: channel[kind] + '_contact_method', kind,
    label: {email: 'Work email', sms: 'Mobile', phone: 'Mobile', push: 'Phone app'}[kind], address: kind === 'email' ? p.email : kind === 'push' ? 'app-' + key : '202555' + phones[key], ...(['sms', 'phone'].includes(kind) ? {country_code: 1} : {}), enabled: true, blacklisted: false}));
  const contacts = new Map(listed.map(([key, p]) => [key, contactsOf(key, p)]));
  const rules = new Map(listed.map(([key, p]) => [key, ['high', 'low'].flatMap(urgency => p[urgency].map((rule, i) => {
    const contact = contacts.get(key).find(c => c.kind === rule.channel);
    return {id: p.id.replace('PM', 'PN') + urgency[0].toUpperCase() + i, type: 'assignment_notification_rule', start_delay_in_minutes: rule.after, urgency, contact_method: {id: contact.id, type: contact.type + '_reference'}};
  }))]));
  const targetRef = target => schedules[target] ? ref('schedule', target, schedules[target].name) : ref('user', people[target].id, people[target].name);
  const bundle = {
    ...list('users', listed.map(([key, p]) => ({id: p.id, type: 'user', summary: p.name, name: p.name, email: p.email, time_zone: 'America/New_York', role: p.role, job_title: null, invitation_sent: false, teams: [],
      contact_methods: contacts.get(key).map(({kind, ...c}) => c), notification_rules: rules.get(key)}))),
    schedules: Object.entries(schedules).map(([id, s]) => ({schedule: {id, type: 'schedule', summary: s.name, name: s.name, time_zone: 'America/New_York', description: null,
      schedule_layers: [{id: id.replace('P', 'L'), name: 'Weekly', start: '2026-10-05T09:00:00-04:00', end: null, rotation_virtual_start: '2026-10-05T09:00:00-04:00', rotation_turn_length_seconds: 604800, users: s.names.map(key => ({user: ref('user', people[key].id, people[key].name)})), restrictions: []}],
      escalation_policies: Object.entries(policies).filter(([, p]) => p.levels.some(l => l.targets.includes(id))).map(([pid, p]) => ref('escalation_policy', pid, p.name)), teams: []}})),
    overrides: [{schedule_id: 'PCHKPRI', overrides: [{id: 'PO22OCT', schedule_id: 'PCHKPRI', start: '2026-10-22T09:00:00-04:00', end: '2026-10-23T09:00:00-04:00', user: ref('user', people.bea.id, people.bea.name)}]}],
    ...list('escalation_policies', Object.entries(policies).map(([id, p]) => ({id, type: 'escalation_policy', summary: p.name, name: p.name, description: null, num_loops: p.loops, on_call_handoff_notifications: 'if_has_services',
      escalation_rules: p.levels.map((l, i) => ({id: id + 'R' + (i + 1), escalation_delay_in_minutes: l.wait, targets: l.targets.map(targetRef)})), services: Object.entries(services).filter(([, s]) => s.policy === id).map(([sid, s]) => ref('service', sid, s.name)), teams: []}))),
    ...list('services', Object.entries(services).map(([id, s]) => ({id, type: 'service', summary: s.name, name: s.name, description: null, status: 'active', created_at: '2024-03-11T15:00:00Z', auto_resolve_timeout: s.autoResolve ?? null, acknowledgement_timeout: null,
      escalation_policy: ref('escalation_policy', s.policy, policies[s.policy].name), incident_urgency_rule: {type: 'constant', urgency: s.urgency ?? 'severity_based'}, alert_creation: 'create_alerts_and_incidents', teams: []}))),
    ...list('incidents', rows.map(row => row.incident)),
    log_entries: rows.map(row => ({log_entries: row.logs, limit: 100, offset: 0, more: false, total: null})),
    audit_records: [{records: [{id: 'PDAUDIT01', execution_time: people.ivo.gone, action: 'delete', method: {type: 'browser'}, actors: [ref('user', people.alex.id, people.alex.name)], root_resource: ref('user', people.ivo.id, people.ivo.name)},
      {id: 'PDAUDIT02', execution_time: policies.PEDEPOT.updated, action: 'update', method: {type: 'browser'}, actors: [ref('user', people.bea.id, people.bea.name)], root_resource: ref('escalation_policy', 'PEDEPOT', 'Depot scanners'),
        details: {resource: ref('escalation_policy', 'PEDEPOT', 'Depot scanners'), fields: [{name: 'num_loops', before_value: '2', value: '1'}, {name: 'escalation_rules[0].escalation_delay_in_minutes', before_value: '10', value: '5'}]}}], limit: 100, next_cursor: null}],
  };
  return bundle;
}
const records = bundle => Object.entries(bundle).filter(([kind]) => kind !== '_bindings').reduce((sum, [kind, pages]) => sum + pages.reduce((n, page) => n + (kind === 'schedules' ? 1 : (page[kind === 'audit_records' ? 'records' : kind] ?? []).length), 0), 0);

const night = ['notify_log_entry', 'escalate_log_entry', 'assign_log_entry'];
/** tag: which part of the out-of-steps question. ack: [who, minutes:seconds after, by]. resolve: [after, who]. */
export const one = [
  {at: '2026-10-13T14:20:10Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', ack: ['ivo', '2:15'], resolve: ['24', 'monitor']},
  {at: '2026-10-14T09:41:32Z', service: 'PSLABEL', title: 'Label queue older than 10 minutes', resolve: ['2:50', 'monitor']},
  {at: '2026-10-15T06:12:05Z', service: 'PSSTOCK', title: 'Stock sync behind by 400 rows', ack: ['dina', '6:20', 'website'], resolve: ['40', 'dina']},
  {at: '2026-10-15T18:03:44Z', service: 'PSTRACK', title: 'Tracking page slow for customers', ack: ['carlos', '3:30'], resolve: ['31', 'monitor']},
  {at: '2026-10-16T11:55:20Z', service: 'PSCHECK', title: 'Card payments timing out', ack: ['ivo', '6:40', 'phone'], resolve: ['52', 'monitor']},
  {at: '2026-10-17T16:08:51Z', service: 'PSFAXGW', title: 'Fax gateway not answering', ack: ['edwin', '4:10', 'sms'], resolve: ['35', 'edwin']},
  {at: '2026-10-17T20:31:26Z', service: 'PSCHECK', title: 'Checkout queue growing', ack: ['farah', '15:10'], resolve: ['42', 'monitor']},
  {tag: 'g', at: '2026-10-18T03:30:12Z', service: 'PSDEPOT', title: 'Scanners offline in Newark depot', ack: ['farah', '52'], resolve: ['95', 'monitor']},
  {at: '2026-10-19T12:55:00Z', service: 'PSCHECK', title: 'Checkout health check failing', ack: ['edwin', '12:20', 'sms'], resolve: ['44', 'monitor']},
  {tag: 'a', at: '2026-10-20T06:14:25Z', service: 'PSCHECK', title: 'Checkout database connections exhausted', ack: ['carlos', '21:40'], resolve: ['58', 'monitor']},
  {at: '2026-10-20T15:27:09Z', service: 'PSINVOI', title: 'Invoice export failed once', resolve: ['1:30', 'monitor']},
  {tag: 'b', at: '2026-10-21T08:05:40Z', service: 'PSSTOCK', title: 'Stock sync stopped', ack: ['bea', '55:15', 'website'], resolve: ['80', 'bea']},
  {at: '2026-10-22T20:10:18Z', service: 'PSCHECK', title: 'Coupon service errors at checkout', ack: ['bea', '3:05', 'sms'], resolve: ['27', 'monitor']},
  {at: '2026-10-23T17:44:02Z', service: 'PSDEPOT', title: 'Scanner battery fleet low', urgency: 'low', resolve: ['12', 'monitor']},
  {tag: 'a', at: '2026-10-24T05:20:33Z', service: 'PSINVOI', title: 'Invoice run stuck at customer 218', ack: ['farah', '31:10'], resolve: ['70', 'farah']},
  {at: '2026-10-24T13:02:47Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', key: 'checkout/error-rate', again: ['1:30', '4'], ack: ['carlos', '5:20'], resolve: ['33', 'monitor']},
  {tag: 'e', at: '2026-10-25T02:41:15Z', service: 'PSCHECK', title: 'Checkout latency above 4 s', ack: ['edwin', '19:40', 'sms'], resolve: ['47', 'monitor']},
  {tag: 'e', at: '2026-10-25T21:16:00Z', service: 'PSCHECK', title: 'Checkout pods restarting', ack: ['edwin', '20', 'phone'], resolve: ['49', 'monitor']},
  {tag: 'c', at: '2026-10-26T18:33:08Z', service: 'PSTRACK', title: 'Tracking map tiles missing', ack: ['carlos', '17:30'], resolve: ['41', 'monitor']},
  {at: '2026-10-27T06:31:58Z', service: 'PSSTOCK', title: 'Stock sync behind by 120 rows', resolve: ['7:10', 'monitor']},
  {tag: 'h', at: '2026-10-27T09:12:21Z', service: 'PSGATES', title: 'Gate 3 will not open', ack: ['goran', '3:10', 'phone'], resolve: ['19', 'goran']},
  {tag: 'c', at: '2026-10-28T02:07:36Z', service: 'PSLABEL', title: 'Label printers rejecting jobs', ack: ['edwin', '41:25', 'sms'], resolve: ['66', 'monitor']},
  {tag: 'a', at: '2026-10-29T04:48:55Z', service: 'PSCHECK', title: 'Checkout down in two regions', ack: ['farah', '51:30'], resolve: ['99', 'monitor']},
  {tag: 'd', at: '2026-10-30T03:25:17Z', service: 'PSCHECK', title: 'Checkout certificate rejected by partners', ack: ['dina', '43:05'], resolve: ['71', 'monitor'], omit: night},
  {tag: 'e', at: '2026-10-30T19:50:28Z', service: 'PSTRACK', title: 'Tracking import lagging', ack: ['carlos', '15:45'], resolve: ['38', 'monitor']},
  {at: '2026-11-01T05:40:13Z', service: 'PSCHECK', title: 'Checkout orders delayed', ack: ['dina', '4:25'], resolve: ['73', 'monitor']},
  {at: '2026-11-02T13:30:39Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', ack: ['dina', '2:55'], resolve: ['18', 'monitor']},
  {tag: 'g', at: '2026-11-03T04:18:06Z', service: 'PSDEPOT', title: 'Scanners offline in Trenton depot', ack: ['farah', '37:20'], resolve: ['64', 'monitor']},
  {at: '2026-11-03T21:25:44Z', service: 'PSFAXGW', title: 'Fax gateway not answering', resolve: ['3:40', 'monitor']},
  {at: '2026-11-04T10:22:50Z', service: 'PSLABEL', title: 'Label printer 7 offline', key: 'printer-7/offline', ack: ['carlos', '2:05'], resolve: ['21', 'carlos']},
  {tag: 'i', at: '2026-11-04T13:41:19Z', service: 'PSLABEL', title: 'Label printer 7 offline', key: 'printer-7/offline', ack: ['carlos', '3:45'], resolve: ['55', 'monitor']},
  {tag: 'f', at: '2026-11-05T05:09:27Z', service: 'PSCHECK', title: 'Gift card balance check failing', key: 'checkout/gift-cards', resolve: ['240', 'timeout']},
  {tag: 'i', at: '2026-11-05T10:31:42Z', service: 'PSCHECK', title: 'Gift card balance check failing', key: 'checkout/gift-cards', ack: ['carlos', '3:15'], resolve: ['36', 'monitor']},
  {at: '2026-11-05T20:14:58Z', service: 'PSLABEL', title: 'Label template missing', ack: ['alex', '18:10'], resolve: ['46', 'alex']},
  {tag: 'd', at: '2026-11-06T03:37:11Z', service: 'PSINVOI', title: 'Invoice emails bouncing', ack: ['farah', '61:30'], resolve: ['88', 'farah'], omit: ['notify_log_entry']},
  {tag: 'b', at: '2026-11-06T06:02:34Z', service: 'PSTRACK', title: 'Tracking events not arriving', ack: ['farah', '182:20', 'website'], resolve: ['205', 'farah']},
  {tag: 'e', at: '2026-11-07T01:19:45Z', service: 'PSCHECK', title: 'Checkout payment provider errors', ack: ['carlos', '20:40'], resolve: ['51', 'monitor']},
  {at: '2026-11-07T15:33:22Z', service: 'PSGATES', title: 'Gate 1 camera feed lost', ack: ['edwin', '7:15', 'sms'], resolve: ['29', 'edwin']},
  {tag: 'h', at: '2026-11-08T04:26:03Z', service: 'PSGATES', title: 'Gate 2 stuck open', ack: ['hana', '26:10'], resolve: ['48', 'hana']},
  {tag: 'g', at: '2026-11-08T07:55:31Z', service: 'PSDEPOT', title: 'Scanner login service down', ack: ['dina', '128:40'], resolve: ['150', 'dina']},
  {tag: 'c', at: '2026-11-08T22:11:56Z', service: 'PSLABEL', title: 'Label service out of memory', ack: ['dina', '33:15'], resolve: ['60', 'monitor']},
  {tag: 'f', at: '2026-11-09T07:03:14Z', service: 'PSGATES', title: 'Gate sensors reporting stale data', resolve: ['50', 'monitor']},
  {at: '2026-11-09T16:47:20Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', ack: ['jo', '5:50', 'website'], resolve: ['26', 'monitor']},
  {tag: 'f', at: '2026-11-10T05:36:49Z', service: 'PSCHECK', title: 'Checkout search returning nothing', resolve: ['75', 'monitor']},
  {at: '2026-11-10T14:05:07Z', service: 'PSDEPOT', title: 'Scanners offline in Newark depot', ack: ['dina', '1:20'], resolve: ['17', 'monitor']},
  {at: '2026-11-11T12:29:53Z', service: 'PSTRACK', title: 'Tracking page slow for customers', resolve: ['4:40', 'monitor']},
];
export const two = [
  {number: 5201, at: '2026-10-28T15:06:30Z', service: 'PSDEPOT', title: 'Scanners offline in Newark depot', ack: ['dina', '2:20'], resolve: ['22', 'monitor']},
  {number: 5202, tag: 'a', at: '2026-11-04T04:12:15Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', ack: ['carlos', '42:10'], resolve: ['63', 'monitor']},
];

/** History three: real incidents damaged in the ways a hand-saved export is. `broken` is the readable note. */
function three() {
  const events = [
    {id: 'Q3CLEAN', at: '2026-10-14T15:01:20Z', service: 'PSCHECK', title: 'Checkout error rate above 5%', ack: ['ivo', '3'], resolve: ['20', 'monitor']},
    {id: 'Q3NOLOGS', at: '2026-10-15T07:30:10Z', service: 'PSTRACK', title: 'Tracking page slow for customers', ack: ['carlos', '19'], resolve: ['41', 'monitor']},
    {id: 'Q3NOSERVICE', at: '2026-10-16T12:10:00Z', service: 'PSLABEL', title: 'Label queue older than 10 minutes', ack: ['carlos', '2'], resolve: ['9', 'monitor']},
    {id: 'Q3NOTITLE', at: '2026-10-17T18:22:45Z', service: 'PSDEPOT', title: 'Scanner sync failed', ack: ['dina', '4'], resolve: ['30', 'monitor']},
    {id: 'Q3NULLS', at: '2026-10-20T14:15:30Z', service: 'PSINVOI', title: 'Invoice run stuck', ack: ['farah', '2'], resolve: ['25', 'monitor']},
    {id: 'Q3TWICE', at: '2026-10-21T16:40:05Z', service: 'PSCHECK', title: 'Card payments timing out', ack: ['carlos', '3:30'], resolve: ['28', 'monitor']},
    {id: 'Q3OFFSETS', at: '2026-10-22T19:05:50Z', service: 'PSCHECK', title: 'Coupon service errors at checkout', ack: ['bea', '2:40'], resolve: ['21', 'monitor']},
    {id: 'Q3STRANGE', at: '2026-10-27T10:44:12Z', service: 'PSLABEL', title: 'Label printer 7 offline', ack: ['edwin', '7:10'], resolve: ['33', 'monitor']},
    {id: 'Q3OPEN', at: '2026-11-03T06:18:40Z', service: 'PSTRACK', title: 'Tracking events not arriving'},
    {id: 'Q3EARLYACK', at: '2026-11-04T17:25:00Z', service: 'PSCHECK', title: 'Checkout latency above 4 s', ack: ['carlos', '6'], resolve: ['32', 'monitor']},
    {id: 'Q3CUTOFF', at: '2026-11-06T04:50:35Z', service: 'PSCHECK', title: 'Checkout down in two regions', ack: ['carlos', '44'], resolve: ['90', 'monitor']},
    {id: 'Q3GHOST', at: '2026-11-07T13:00:25Z', service: 'PSTRACK', title: 'Tracking import lagging', ack: ['farah', '3'], resolve: ['16', 'monitor']},
    {id: 'Q3NOTIME', at: '2026-11-08T11:00:00Z', service: 'PSDEPOT', title: 'Scanner login service down', ack: ['dina', '2'], resolve: ['12', 'monitor']},
    {id: 'Q3NOUSER', at: '2026-11-10T09:12:55Z', service: 'PSLABEL', title: 'Label template missing', ack: ['carlos', '2:30'], resolve: ['14', 'monitor']},
  ].map((event, i) => ({...event, number: 6301 + i}));
  const bundle = account(events), incidents = bundle.incidents[0].incidents, broken = {};
  const find = id => incidents.find(row => row.id === id), page = id => bundle.log_entries[events.findIndex(e => e.id === id)];
  const drop = [];
  drop.push('Q3NOLOGS'); broken.Q3NOLOGS = 'Its log entries were never saved, so who was asked and who answered is not in the file.';
  delete find('Q3NOSERVICE').service; page('Q3NOSERVICE').log_entries.forEach(entry => delete entry.service); page('Q3NOSERVICE').log_entries.forEach(entry => {if (entry.agent.type === 'service_reference') entry.agent = null;});
  find('Q3NOSERVICE').escalation_policy = null; broken.Q3NOSERVICE = 'No service anywhere on the incident or its log entries, so it cannot be delivered to one.';
  for (const field of ['title', 'description', 'summary']) delete find('Q3NOTITLE')[field];
  page('Q3NOTITLE').log_entries.forEach(entry => {delete entry.incident.summary; if (entry.channel.summary) delete entry.channel.summary;}); broken.Q3NOTITLE = 'No title, description or summary. Delivered under the placeholder title "(no title)".';
  Object.assign(find('Q3NULLS'), {created_at: null, urgency: null, assignments: null, incident_key: null, last_status_change_by: null}); broken.Q3NULLS = 'created_at, urgency, incident_key and assignments are null. The start is taken from its trigger entry and the missing urgency is read as high, the safe reading.';
  incidents.push({...structuredClone(find('Q3TWICE')), status: 'triggered', last_status_change_at: find('Q3TWICE').created_at, updated_at: find('Q3TWICE').created_at}); page('Q3TWICE').log_entries.push(structuredClone(page('Q3TWICE').log_entries[2]));
  broken.Q3TWICE = 'The incident is listed twice under one id, once resolved and once still triggered, and one of its notify entries is saved twice. Counted once; the later status is used.';
  const offset = value => {const local = new Date(ms(value) - 4 * 3600_000).toISOString().slice(0, 19); return local + '-04:00';};
  for (const field of ['created_at', 'updated_at', 'last_status_change_at']) find('Q3OFFSETS')[field] = offset(find('Q3OFFSETS')[field]);
  page('Q3OFFSETS').log_entries.forEach((entry, i) => {if (i % 2) entry.created_at = offset(entry.created_at);}); broken.Q3OFFSETS = 'Times mix UTC and -04:00 offsets. They are the same instants once read properly.';
  const strange = page('Q3STRANGE').log_entries;
  strange.splice(3, 0, {id: 'RSTRANGE1', type: 'reach_responder_log_entry', summary: 'Unknown entry', created_at: '2026-10-27T10:47:00Z', agent: {id: 'PWF1', type: 'workflow_reference'}, channel: {type: 'workflow'}}, {id: 'RSTRANGE2', type: null, created_at: '2026-10-27T10:48:00Z', channel: null}, 'cut here');
  broken.Q3STRANGE = 'Its log holds an entry type nobody documents, an entry whose type is null, and a bare string. The entries around them are sound.';
  broken.Q3OPEN = 'Never acknowledged and never resolved: it was still open when the file was saved.';
  const early = page('Q3EARLYACK').log_entries.find(entry => entry.type === 'acknowledge_log_entry'); early.created_at = '2026-11-04T17:22:30Z';
  broken.Q3EARLYACK = 'The acknowledgement is dated two and a half minutes before the trigger, so how long the answer took cannot be known.';
  const cut = page('Q3CUTOFF'); cut.log_entries = cut.log_entries.slice(0, 6); Object.assign(cut, {limit: 6, more: true});
  broken.Q3CUTOFF = 'Only the first page of its log was saved ("more": true, six entries). The incident was resolved, but later messages and the answer are on the missing pages.';
  page('Q3GHOST').log_entries.find(entry => entry.type === 'acknowledge_log_entry').agent = {id: 'PMNOBODY', type: 'user_reference', summary: null, deleted_at: '2026-11-20T00:00:00Z'};
  broken.Q3GHOST = 'Acknowledged by a person who is not in the saved people list and has no name.';
  Object.assign(find('Q3NOTIME'), {created_at: 'last Sunday', last_status_change_at: '', updated_at: undefined}); drop.push('Q3NOTIME'); broken.Q3NOTIME = 'created_at reads "last Sunday" and no log was saved, so it has no time to be delivered at.';
  const nouser = page('Q3NOUSER').log_entries; nouser.filter(entry => entry.type === 'notify_log_entry').forEach(entry => {entry.user = null; entry.channel = {type: 'auto'}; entry.summary = null;});
  broken.Q3NOUSER = 'Its notify entries name neither a person nor a channel. That messages went, and when, is still there.';
  bundle.log_entries = bundle.log_entries.filter((_, i) => !drop.includes(events[i].id));
  bundle.log_entries.push({log_entries: [{id: 'RORPHAN', type: 'trigger_log_entry', summary: 'Triggered through the API.', created_at: '2026-11-09T10:00:00Z', incident: ref('incident', 'Q3MISSING'), service: ref('service', 'PSCHECK')}], limit: 100, offset: 0, more: false});
  bundle.incidents[0].more = true; bundle.incidents[0].total = 212;
  const file = 'The incident list itself is a first page only ("more": true, total 212), one log belongs to an incident that is not in the file, and the import door is expected to refuse the whole file.';
  // The same damage to single incidents, without the faults for which the import door refuses a whole file.
  const importable = structuredClone(bundle), once = new Set();
  importable.incidents[0] = {...importable.incidents[0], more: false, total: null, incidents: importable.incidents[0].incidents.filter(row => !once.has(row.id) && once.add(row.id))};
  importable.log_entries = importable.log_entries.filter(p => p.log_entries[0].id !== 'RORPHAN').map(p => ({...p, log_entries: p.log_entries.filter((row, i, all) => typeof row === 'object' && all.findIndex(other => other.id === row.id) === i)}));
  return {bundle, importable, events, broken, file};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const third = three();
  for (const [name, bundle, events, extra, importable] of [['history-1', account(one), one, {}], ['history-2', account(two), two, {}], ['history-3', third.bundle, third.events, {broken: third.broken, file: third.file}, third.importable]]) {
    await mkdir(join(here, name), {recursive: true});
    const bytes = JSON.stringify(bundle, null, 1) + '\n', compact = JSON.stringify(bundle) + '\n';
    await writeFile(join(here, name, 'pagerduty.json'), Buffer.byteLength(bytes) < 500 * 1024 ? bytes : compact);
    if (importable) await writeFile(join(here, name, 'pagerduty-importable.json'), JSON.stringify(importable, null, 1) + '\n');
    // Notes for the examiner only: which part of the question an event belongs to, and what was damaged.
    const tags = Object.fromEntries(events.filter(e => e.tag).map(e => [e.id ?? code('Q', 'incident' + e.at + e.service, 13), e.tag]));
    await writeFile(join(here, name, 'notes.json'), JSON.stringify({question: tags, ...extra}, null, 1) + '\n');
    console.log(name, events.length, 'incidents', records(bundle), 'records', Buffer.byteLength(bytes), 'bytes pretty', Buffer.byteLength(compact), 'compact');
  }
}
