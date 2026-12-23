// Drives the built Oncall over the invented month. The real Worker, its real local database and its real minute job run;
// the clock is moved, and the mail provider at the network edge is a ledger. Nothing leaves this machine.
import {randomBytes} from 'node:crypto';
import {automationRuntime} from '../tests/worker.mjs';
import {cases as month, minute, signals} from './cases.mjs';
import {setup} from './setup.mjs';

const iso = at => new Date(at).toISOString().replace('.000Z', 'Z');
const ms = value => Date.parse(value);
// The first Set-Cookie line retires an old name; the session is in a later one.
const jar = answer => answer.headers.getSetCookie().map(line => line.split(';')[0]).filter(pair => !pair.endsWith('=')).join('; ');

export async function open() {
  const start = setup.start, ledger = [], notes = [];
  let now = ms(start.at), cookie, last = -Infinity;
  const w = await automationRuntime(async request => {
    if (new URL(request.url).hostname !== 'api.resend.com') return new Response('refused', {status: 403});
    const mail = await request.json(), receipt = 'receipt-' + (ledger.length + 1);
    ledger.push({at: iso(now), to: [mail.to].flat()[0], subject: mail.subject, receipt});
    return Response.json({id: receipt});
  }, {clock: now, d1Clock: true, bindings: origin => ({
    SESSION_SECRET: randomBytes(32).toString('hex'), AUTH_LOCAL: 'true', AUTH_ORIGIN: origin, OWNER_EMAIL: 'owner@example.com',
    MAIL_PROVIDER: 'resend', MAIL_RECIPIENTS: 'any', MAIL_API_KEY: randomBytes(16).toString('hex'), MAIL_FROM: 'Oncall <oncall@example.com>',
  })});
  const ids = {}, keys = {}, people = Object.fromEntries(start.people.map(person => [person.key, person]));
  const move = async at => { if (at < now) throw Error('Time went backwards'); now = at; await w.time(at); };
  // The sign-in view compares with the database's own clock, which cannot be moved. Without this every sign-in in the past is already over.
  const hold = () => w.db.prepare('UPDATE sessions SET expires=?').bind(Math.max(now, Date.now()) + 12 * 60 * minute).run();
  const as = async key => {
    const signed = await w.request('/api/login', {name: people[key].name, password: start.password});
    if (signed.status < 300) await hold();
    return signed.status < 300 ? {cookie: jar(signed)} : {refused: `${signed.status} ${signed.value?.error ?? ''}`.trim()};
  };
  async function owner(path, body) {
    if (now - last > 6 * 60 * minute) { const signed = await as('ines'); if (signed.refused) throw Error('Owner sign-in ' + signed.refused); cookie = signed.cookie; last = now; }
    const answer = await w.request(path, body, cookie);
    if (answer.status >= 300) throw Error(`${iso(now)} ${path} answered ${answer.status} ${JSON.stringify(answer.value).slice(0, 400)}`);
    return answer.value;
  }
  const state = () => owner('/api/state');
  const saved = async () => JSON.parse(JSON.stringify((await owner('/api/paging/state')).schedules.find(row => row.id === start.schedule.id)));

  async function person(entry) {
    people[entry.key] = entry;
    if (!ids[entry.key]) ids[entry.key] = (await owner('/api/members', {name: entry.name, role: entry.role, password: start.password})).id;
    await owner(`/api/members/${ids[entry.key]}/notification-rules`, {revision: 0, contacts: entry.contacts, rules: entry.rules});
  }
  const side = value => ({periodDays: 7, ambiguity: 'earlier', ...value, members: value.members.map(key => ids[key])});

  await move(now);
  const first = await w.request('/api/setup', {name: start.owner, password: start.password});
  if (first.status >= 300) throw Error('First sign-in ' + first.status);
  await hold();
  cookie = jar(first); last = now; ids.ines = first.value.member.id;
  for (const entry of start.people) await person(entry);
  for (const service of start.services) await owner('/api/command', {type: 'service', id: service.id, name: service.name, environment: 'production', owner: ids.ines, runbook: [], pager: ''});
  const rota = start.schedule;
  await owner('/api/paging/schedules', {...rota, primary: side(rota.primary), backup: side(rota.backup)});
  for (const service of start.services) {
    const u = service.urgency, hours = u.mode === 'support-hours';
    await owner('/api/urgency/services/' + service.id, {baseVersion: 0, mode: u.mode, timezone: u.timezone ?? 'UTC', weekly: hours ? u.days.map(day => ({day, start: u.start, end: u.end})) : [], holidays: [],
      inside: u.inside ?? 'high', outside: u.outside ?? 'low', reason: 'As in the old service'});
    await owner('/api/response/services/' + service.id, {baseVersion: 0, ...start.response, rules: [], reason: 'Every alert opens an incident'});
    await owner('/api/paging/policies', {service: service.id, scheduleId: rota.id, revision: 0, ...start.escalation});
    keys[service.id] = randomBytes(16).toString('hex');
    await owner('/api/intake/sources', {id: service.id + '-monitor', name: service.name + ' monitor', provider: 'pagerduty', service: service.id, key: keys[service.id], revision: 0});
  }
  keys.legacy = randomBytes(16).toString('hex'); // The old integration key; Oncall never learned it.

  async function change(entry) {
    if (entry.override) await owner(`/api/schedules/${rota.id}/overrides`, {revision: (await saved()).revision, override: {...entry.override, member: ids[entry.override.member]}});
    if (entry.person) await person(entry.person);
    if (entry.deactivate) await owner('/api/command', {type: 'member', id: ids[entry.deactivate], role: people[entry.deactivate].role, active: false});
    if (entry.maintenance) await owner('/api/command', {type: 'policy', service: entry.maintenance.service, severity: '*', action: 'suppress', owner: ids.ines, reason: entry.why, baseVersion: 0,
      suppressionWindow: {start: new Date(entry.maintenance.start).toISOString(), end: new Date(entry.maintenance.end).toISOString()}});
    const view = {from: now, to: now + 28 * 1440 * minute};
    if (entry.rota) {
      const old = await saved(), schedule = {...old, primary: side(entry.rota.primary), backup: side(entry.rota.backup)};
      const review = await owner(`/api/schedules/${rota.id}/review`, {schedule, ...view});
      await owner(`/api/schedules/${rota.id}/apply`, {schedule, ...view, digest: review.digest, confirmed: true});
    }
    if (entry.holiday) {
      const {id, member, start, end} = entry.holiday, body = {revision: (await saved()).revision, member: ids[member], entries: [{id, member: ids[member], start, end, reason: 'Holiday'}], ...view};
      const review = await owner(`/api/schedules/${rota.id}/pto-review`, body);
      await owner(`/api/schedules/${rota.id}/pto-apply`, {...body, digest: review.digest, confirmed: true});
    }
  }
  const tick = async () => {
    const answer = await fetch(w.origin + '/cdn-cgi/local/scheduled');
    if (answer.status !== 200) throw Error('Minute job answered ' + answer.status);
    await answer.text();
  };
  const send = (item, signal) => w.request('/v2/enqueue', {routing_key: keys[item.service], event_action: signal.action, dedup_key: signal.key,
    ...(signal.action === 'trigger' ? {payload: {summary: item.title, source: item.service + '.example.com', severity: signal.severity, timestamp: item.stamp ?? signal.at}} : {})});
  return {w, ids, people, keys, ledger, notes, move, as, owner, state, change, tick, send, now: () => now, close: () => w.close()};
}

/** The company as it stood at a moment, with nothing raised yet. */
export async function load(until) {
  const o = await open();
  for (const entry of setup.changes) if (ms(entry.at) <= ms(until)) { await o.move(ms(entry.at)); await o.change(entry); }
  return o;
}

/** Replays the month. `answers` true: the people of the old service answer in Oncall at the same moments. False: nobody ever answers. */
export async function replay({answers, list = month, log = () => {}}) {
  const o = await open(), seen = new Map(list.map(item => [item.id, {alerts: new Set(), intake: [], people: []}]));
  const plan = [];
  const add = (at, order, run) => plan.push({at: ms(at), order, run});
  for (const entry of setup.changes) add(entry.at, 0, () => o.change(entry));
  const ticks = new Set();
  for (const item of list) {
    const record = seen.get(item.id), sent = signals(item);
    for (const signal of sent) {
      add(signal.at, 1, async () => {
        const answer = await o.send(item, signal);
        const after = await o.state();
        const receipt = answer.status < 300 ? after.intakeReceipts?.at(-1) : undefined;
        if (receipt?.alert && signal.action === 'trigger') record.alerts.add(receipt.alert);
        record.intake.push({at: signal.at, sent: signal.action, http: answer.status, ...(answer.status >= 300 ? {said: answer.value?.error ?? answer.value?.message ?? answer.value} : {outcome: receipt?.outcome, incomplete: receipt?.incomplete})});
      });
      // Every minute from each signal until both waits have run out and a little more.
      for (let at = Math.ceil(ms(signal.at) / minute) * minute, n = 0; n <= 18; n++, at += minute) ticks.add(at);
    }
    if (item.raised) for (let n = 0; n <= 18; n++) ticks.add(ms(item.raised) + n * minute);
    for (const [at] of item.unacks ?? []) for (let n = 0; n <= 5; n++) ticks.add(Math.ceil(ms(at) / minute) * minute + n * minute);
    if (!answers) continue;
    const act = (who, at, what) => add(at, 2, async () => {
      const mine = (await o.state()).incidents.filter(row => row.alerts.some(id => record.alerts.has(id)));
      const signed = await o.as(who);
      if (signed.refused) { record.people.push({at, who, what, result: signed.refused}); return; }
      const results = {};
      for (const incident of mine) {
        const result = what === 'acknowledge' ? await acknowledge(incident, signed.cookie) : await close(incident, signed.cookie);
        results[result] = (results[result] ?? 0) + 1;
      }
      record.people.push({at, who, what, result: mine.length ? results : 'nothing open to answer'});
    });
    for (const [who, at] of item.acks ?? []) act(who, at, 'acknowledge');
    if (!['monitor', 'timeout'].includes(item.end[0])) act(item.end[0], item.end[1], 'close');
  }
  const transition = (incident, revision, state, cookie, more = {}) => o.w.request('/api/command', {type: 'transition', incident: incident.id, revision, state, summary: 'As in the old service', ...more}, cookie);
  async function acknowledge(incident, cookie) {
    if (incident.state !== 'declared') return 'already ' + incident.state;
    const answer = await transition(incident, incident.revision, 'acknowledged', cookie);
    return answer.status < 300 ? 'acknowledged' : `${answer.status} ${answer.value?.error}`;
  }
  async function close(incident, cookie) {
    if (incident.state === 'resolved') return 'already resolved';
    let current = incident;
    for (const [state, more] of [['acknowledged'], ['recovered', {evidence: 'https://status.example.com/'}], ['resolved']]) {
      if (current.state === state || current.state === 'acknowledged' && state === 'acknowledged' || current.state === 'recovered' && state !== 'resolved') continue;
      const answer = await transition(current, current.revision, state, cookie, more);
      if (answer.status >= 300) return `${state}: ${answer.status} ${answer.value?.error}`;
      current = (await o.state()).incidents.find(row => row.id === incident.id);
    }
    return 'resolved';
  }
  for (const at of ticks) add(iso(at), 3, o.tick);
  plan.sort((a, b) => a.at - b.at || a.order - b.order);
  try {
    let day = '';
    for (const step of plan) {
      if (iso(step.at).slice(0, 10) !== day) log(day = iso(step.at).slice(0, 10));
      await o.move(step.at);
      await step.run();
    }
    await o.move(ms(setup.today));
    const final = await o.state(), names = Object.fromEntries(Object.entries(o.ids).map(([key, id]) => [id, key]));
    const pages = (await o.w.db.prepare('SELECT * FROM oc_page_deliveries ORDER BY created_at,id').all()).results;
    const runs = (await o.owner('/api/on-call/notifications')).runs;
    const mail = new Map(o.ledger.map(row => [row.receipt, row])), mailed = new Set();
    const result = {};
    for (const item of list) {
      const record = seen.get(item.id), from = ms((item.before?.[0] ?? [item.at])[0]);
      // A later case can fall into an alert an earlier case opened; only what happened from this case's own start is its own.
      const until = Math.min(...list.filter(other => other.key === item.key && ms(other.at) > ms(item.at)).map(other => ms(other.at)), Infinity);
      const mine = at => ms(at) >= from && ms(at) < until;
      const reached = [], recordedOnly = [], refused = [], assigned = [];
      for (const run of runs.filter(row => record.alerts.has(row.alert))) for (const row of run.records) if (row.recordedAt && mine(row.recordedAt)) {
        const who = names[row.person?.id] ?? null;
        assigned.push({at: iso(ms(row.dueAt)), step: row.step, who, state: row.state, says: row.outcome, by: row.contact?.type ?? null});
        if (row.state === 'recorded' && ['phone', 'sms'].includes(row.contact?.type)) recordedOnly.push({at: iso(ms(row.recordedAt)), who, by: row.contact.type, step: row.step});
      }
      for (const page of pages.filter(row => record.alerts.has(row.alert))) {
        const sent = [...mail.values()].find(row => page.provider_ref === row.receipt);
        const at = sent?.at ?? iso(Number(page.updated_at) || ms(page.updated_at));
        if (!mine(at)) continue;
        if (sent) { mailed.add(sent.receipt); reached.push({at, who: sent.to.split('@')[0], by: 'email'}); }
        else refused.push({at, by: page.id.split(':')[0], status: page.status, says: page.detail});
      }
      const alerts = final.alerts.filter(row => record.alerts.has(row.id)), incidents = final.incidents.filter(row => row.alerts.some(id => record.alerts.has(id)));
      result[item.id] = {intake: record.intake.length > 6 ? [...record.intake.slice(0, 2), `and ${record.intake.length - 2} more`] : record.intake, people: record.people, reached: reached.sort((a, b) => a.at.localeCompare(b.at)), recordedOnly: recordedOnly.sort((a, b) => a.at.localeCompare(b.at)), refused, assigned,
        alerts: alerts.length, incidents: incidents.length, urgency: [...new Set(alerts.map(row => row.urgency ?? 'high'))], suppressed: alerts.some(row => row.suppressed),
        runs: runs.filter(row => record.alerts.has(row.alert)).map(row => ({urgency: row.urgency, state: row.state, step: row.step, says: row.outcome, assigned: names[row.assignedOnCall?.id] ?? null})),
        left: incidents.map(row => row.state), alertLeft: alerts.map(row => row.state)};
    }
    return {result, unclaimed: o.ledger.filter(row => !mailed.has(row.receipt)), mails: o.ledger.length, requests: (await o.w.outboundRequests()).map(row => new URL(row.url).hostname), samplePage: pages[0]};
  } finally { await o.close(); }
}
