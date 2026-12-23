// Deliver each saved PagerDuty incident to a real built Oncall at its own time and write down what came out.
//
//   node measure.mjs REPO                 all three histories side by side, one Worker each
//   node measure.mjs REPO history-1       one history
//   node measure.mjs REPO history-2 --every-minute   run the Cron on every single minute while anything is open
//
// Writes measured/<history>.json. Oncall's part comes from the captured network edge; its own page log is only
// used to name the step a captured message belongs to.
import {execFileSync, spawn} from 'node:child_process';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {loadSetting, minute, openOncall} from './load.mjs';

// KEY=switch-key/eight measures the eight new cases instead.
const here = process.env.KEY ? resolve(process.env.KEY) : dirname(fileURLToPath(import.meta.url));
const iso = at => at === null || at === undefined ? null : new Date(at).toISOString();
const after = (at, from) => at === null || from === null ? null : Math.round((at - from) / 6000) / 10;
const time = value => {
  const at = typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
const list = value => Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];

/** What the file itself says about each incident. Nothing is inferred: what is not there is null. */
export function readHistory(file) {
  const names = new Map(file.users.flatMap(page => list(page.users)).map(user => [user.id, user.name]));
  const services = new Map(file.services.flatMap(page => list(page.services)).map(service => [service.id, service.name]));
  const entries = new Map(), cut = new Set();
  for (const page of file.log_entries) for (const entry of list(page.log_entries)) {
    const id = entry.incident?.id;
    if (page.more) cut.add(id);
    if (!entries.has(id)) entries.set(id, new Map());
    entries.get(id).set(entry.id, entry); // An entry saved twice is one entry.
  }
  const seen = new Map();
  for (const row of file.incidents.flatMap(page => list(page.incidents))) {
    const held = seen.get(row.id), changed = value => time(value.last_status_change_at) ?? 0;
    if (!held || changed(row) > changed(held)) seen.set(row.id, row);
  }
  return [...seen.values()].map(row => {
    const log = [...entries.get(row.id)?.values() ?? []].filter(entry => time(entry.created_at) !== null).sort((a, b) => time(a.created_at) - time(b.created_at));
    const of = type => log.filter(entry => entry.type === type + '_log_entry');
    const triggers = of('trigger'), at = time(row.created_at) ?? time(triggers[0]?.created_at);
    const who = agent => agent?.type === 'user_reference' ? {id: agent.id, name: names.get(agent.id) ?? agent.summary ?? null, listed: names.has(agent.id)} : null;
    const [ack] = of('acknowledge'), resolve = of('resolve').at(-1), closed = !resolve && row.status === 'resolved' ? time(row.last_status_change_at) : null, asks = of('notify'), first = asks[0], last = asks.at(-1), passes = of('escalate');
    return {
      id: row.id, at: iso(at), service: row.service?.id ?? null, serviceName: services.get(row.service?.id) ?? row.service?.summary ?? null, title: row.title ?? row.description ?? row.summary ?? null,
      urgency: row.urgency ?? null, key: row.incident_key ?? null, repeats: triggers.slice(1).map(entry => iso(time(entry.created_at))),
      old: {
        messages: asks.length || null, people: asks.length ? [...new Set(asks.map(entry => names.get(entry.user?.id) ?? null))] : null,
        channels: asks.length ? [...new Set(asks.map(entry => entry.channel?.notification?.type ?? null))] : null,
        asked: asks.map(entry => ({member: names.get(entry.user?.id) ?? null, channel: entry.channel?.notification?.type ?? null, at: iso(time(entry.created_at)), minutesAfter: after(time(entry.created_at), at)})),
        firstAsked: iso(time(first?.created_at)), lastAsked: iso(time(last?.created_at)), lastAskedMinutesAfter: after(time(last?.created_at), at),
        passedOn: log.length ? passes.map(entry => ({at: iso(time(entry.created_at)), minutesAfter: after(time(entry.created_at), at), to: list(entry.assignees).map(person => names.get(person.id) ?? person.summary ?? null)})) : null,
        answer: ack ? {by: who(ack.agent)?.name ?? null, id: who(ack.agent)?.id ?? null, stillListed: who(ack.agent)?.listed ?? null, at: iso(time(ack.created_at)), minutesAfter: after(time(ack.created_at), at)} : null,
        resolved: resolve ? {at: iso(time(resolve.created_at)), minutesAfter: after(time(resolve.created_at), at), by: resolve.channel?.type === 'timeout' ? 'the old service gave up waiting' : who(resolve.agent)?.name ?? 'the monitor', id: who(resolve.agent)?.id ?? null, timeout: resolve.channel?.type === 'timeout', from: 'its log'}
          : closed ? {at: iso(closed), minutesAfter: after(closed, at), by: null, id: row.last_status_change_by?.type === 'user_reference' ? row.last_status_change_by.id : null, timeout: false, from: 'the incident itself; its log does not show it'} : null,
        status: row.status ?? null, logCutOff: cut.has(row.id), logSaved: log.length > 0,
      },
    };
  });
}

export async function measure(repo, name, {everyMinute = false} = {}) {
  const began = Date.now(), file = JSON.parse(await readFile(join(here, name, 'pagerduty.json'), 'utf8')), events = readHistory(file).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const w = await openOncall(repo);
  try {
    const setting = await loadSetting(w, JSON.parse(await readFile(join(here, 'setting.json'), 'utf8'))), member = id => setting.members.find(m => m.pagerdutyId === id), admin = setting.members.find(m => m.key === 'bea');
    const byMail = new Map(setting.members.flatMap(m => (m.contacts ?? []).filter(c => c.type === 'email').map(c => [c.address, m.name]))), owner = setting.members.find(m => m.owner);
    const nameOf = id => setting.members.find(m => m.id === id)?.name ?? id;
    const agenda = [];
    for (const event of events) {
      const service = setting.services.find(s => s.pagerdutyId === event.service), at = time(event.at);
      event.oncall = {delivered: false};
      if (at === null) {event.oncall.notDelivered = 'The file gives no usable time for it.'; continue;}
      if (event.service === null) {event.oncall.notDelivered = 'The file does not say which service it belongs to.'; continue;}
      if (!service) {event.oncall.notDelivered = 'This service has no counterpart in Oncall.'; continue;}
      const key = event.key ?? 'saved/' + event.id;
      const send = (action, id) => w.raw('/v2/enqueue', {routing_key: service.key, event_action: action, dedup_key: key,
        ...(action === 'trigger' ? {payload: {summary: event.title ?? '(no title)', source: 'marrowby-monitor', severity: event.urgency === 'low' ? 'warning' : 'critical'}} : {})}).then(answer => {
        if (answer.status !== 202) throw Error(`${event.id} ${action} answered ${answer.status} ${JSON.stringify(answer.value)}`);
      });
      const state = () => w.http('/api/state', undefined, {as: admin});
      const alertOf = (whole, id) => whole.alerts.find(alert => alert.id === (id ?? event.oncall.alert));
      const act = async (action, id) => {
        const actor = member(id) ?? admin, row = alertOf(await state());
        const answer = await w.http('/api/triage/bulk', {operationId: randomUUID(), action, items: [{kind: 'alert', id: row.id, revision: row.revision ?? 1}], confirmedCount: 1, reason: 'As in the old service'}, {as: actor});
        const [result] = answer.results;
        return {by: actor.name, at: iso(w.now), minutesAfter: after(w.now, at), accepted: result.ok, ...(result.ok ? {} : {refusal: result.error}), ...(member(id) ? {} : {insteadOf: id ?? 'nobody named'})};
      };
      const run = alert => alert?.onCall ? {state: alert.onCall.state, step: alert.onCall.step, startedAt: alert.onCall.startedAt, stepsEndAt: alert.onCall.policy.secondStep === 'direct' ? undefined : alert.onCall.endsAt, endedAt: alert.onCall.endedAt, outcome: alert.onCall.outcome, urgency: alert.onCall.urgency} : null;
      agenda.push({at, order: 0, async do() {
        const before = await state();
        await send('trigger');
        const now = await state(), alert = now.alerts.findLast(a => a.service === service.id && a.key === key);
        const earlier = before.alerts.find(a => a.id === alert.id);
        Object.assign(event.oncall, {delivered: true, alert: alert.id, urgency: alert.urgency ?? 'high', joined: earlier ? events.find(e => e !== event && e.oncall?.alert === alert.id)?.id ?? 'an earlier alert' : null,
          ...(earlier ? {joinedState: {alert: earlier.state, coordination: earlier.coordination?.state ?? 'open', steps: earlier.onCall?.state ?? 'none'}} : {})});
      }});
      for (const again of event.repeats) agenda.push({at: time(again), order: 1, do: () => send('trigger')});
      const {answer, resolved} = event.old;
      if (answer && time(answer.at) < at) event.oncall.answerNotReplayed = 'The answer is dated before the trigger, so there is no believable minute at which to give it to Oncall.';
      else if (answer) agenda.push({at: time(answer.at), order: 2, async do() {
        event.oncall.stepsWhenAnswered = run(alertOf(await state()));
        event.oncall.acknowledged = await act('acknowledge', answer.id);
      }});
      if (resolved && !resolved.timeout) agenda.push({at: Math.max(time(resolved.at), at), order: 3, async do() {
        event.oncall.stepsWhenResolved = run(alertOf(await state()));
        if (resolved.id) event.oncall.resolved = await act('resolve', resolved.id);
        else {await send('resolve'); event.oncall.resolved = {by: 'the monitor', at: iso(w.now), minutesAfter: after(w.now, at), accepted: true};}
      }});
    }
    agenda.sort((a, b) => a.at - b.at || a.order - b.order);

    // The Cron fires at the top of each minute. A pass with nothing due returns before it reads the workspace, so only
    // minutes at or after the earliest due time are run. --every-minute runs them all, to show that this changes nothing.
    let lastTick = 0, ticks = 0;
    const ceil = value => Math.ceil(value / minute) * minute;
    const nextTick = async () => {
      if (everyMinute) {
        const open = await w.db.prepare("SELECT count(*) AS n FROM oc_alerts WHERE json_extract(data,'$.onCall.state')='running'").first('n');
        return open ? Math.max(ceil(w.now), lastTick + minute) : Infinity;
      }
      const due = await w.db.prepare('SELECT min(due_at) AS due FROM oc_on_call_due').first('due');
      return due === null ? Infinity : Math.max(ceil(Math.round((due - 2440587.5) * 86_400_000)), lastTick + minute);
    };
    const runTo = async limit => {
      for (let next = await nextTick(); next < limit; next = await nextTick()) {
        await w.tick(next);
        lastTick = next;
        ticks++;
      }
    };
    for (const step of agenda) {
      // What people and monitors do at an instant happens before the Cron pass of the same instant.
      await runTo(step.at);
      await w.time(step.at);
      await step.do();
    }
    await runTo((agenda.at(-1)?.at ?? 0) + 6 * 3600_000);

    // Read the captured edge back per event.
    const whole = await w.http('/api/state', undefined, {as: admin});
    for (const event of events.filter(e => e.oncall.delivered)) {
      const {oncall} = event, at = time(event.at), alert = whole.alerts.find(a => a.id === oncall.alert);
      const later = events.filter(e => e !== event && e.oncall.alert === oncall.alert && time(e.at) > at).map(e => time(e.at)).sort()[0] ?? Infinity;
      const {runs} = await w.http('/api/on-call/notifications?alert=' + alert.id, undefined, {as: admin}), [view] = runs;
      const log = view?.pages ?? [], used = new Set();
      const messages = w.sent.filter(mail => mail.text.includes('/alerts/' + alert.id) && mail.at >= at && mail.at < later).map(mail => {
        const name = mail.channel === 'sms' ? owner.name : byMail.get(mail.to) ?? mail.to;
        const row = log.find(page => !used.has(page.id) && (mail.page ? page.id === mail.page : page.channel === 'sms' && page.status === 'sent'));
        if (row) used.add(row.id);
        return {member: name, channel: mail.channel === 'sms' ? 'text' : 'email', at: iso(mail.at), minutesAfter: after(mail.at, at), step: row?.step ?? null};
      });
      const final = alert.onCall;
      const direct = final?.policy.secondStep === 'direct', waits = direct ? final.policy.waits.reduce((a, b) => a + b, 0) * (1 + final.policy.repeatCount) * minute : null;
      // When its steps would have run out had nobody answered. A one-step-of-own-rules run and a rota run hold this as endsAt.
      const stepsEnd = final && !oncall.joined ? direct ? Date.parse(final.startedAt) + waits : Date.parse(final.endsAt) : null;
      Object.assign(oncall, {reached: messages, stepsEndAt: iso(stepsEnd), stepsEndMinutesAfter: after(stepsEnd, at), ranOut: final?.state === 'completed' && !oncall.joined,
        stoppedAsking: messages.at(-1)?.at ?? null, stoppedAskingMinutesAfter: messages.at(-1)?.minutesAfter ?? null, ended: final && !oncall.joined ? {at: final.endedAt, outcome: final.outcome} : null,
        notReached: (view?.records ?? []).filter(record => !oncall.joined && !log.some(page => page.status === 'sent' && page.id.endsWith(record.id)))
          .map(record => ({member: record.person?.name ?? null, step: record.step, why: record.state === 'recorded' && record.contact?.type === 'phone' ? 'telephone only; Oncall has no voice sender' : log.find(page => page.id.endsWith(record.id))?.detail ?? record.outcome})),
      });
    }
    const result = {history: name, commit: execFileSync('git', ['rev-parse', 'HEAD'], {cwd: repo, encoding: 'utf8'}).trim(), seconds: Math.round((Date.now() - began) / 1000), cronPasses: ticks, everyMinute, refusedAtEdge: w.refused, messages: w.sent.length, unmatchedMessages: w.sent.filter(mail => !events.some(e => e.oncall.alert && mail.text.includes(e.oncall.alert))).length, events};
    await mkdir(join(here, 'measured'), {recursive: true});
    await writeFile(join(here, 'measured', name + (everyMinute ? '-every-minute' : '') + '.json'), JSON.stringify(result, null, 1) + '\n');
    return result;
  } finally {await w.close();}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [repo, only, ...flags] = process.argv.slice(2);
  if (!repo) throw Error('Usage: node measure.mjs REPO [history-1|history-2|history-3] [--every-minute]');
  if (only) {
    const {events, ...rest} = await measure(resolve(repo), only, {everyMinute: flags.includes('--every-minute')});
    console.log(JSON.stringify({...rest, events: events.length, delivered: events.filter(e => e.oncall.delivered).length}));
  } else {
    // Each history has its own process: the repository's helpers read files relative to the working directory.
    const codes = await Promise.all(['history-1', 'history-2', 'history-3'].map(name => new Promise(done =>
      spawn(process.execPath, [fileURLToPath(import.meta.url), resolve(repo), name], {stdio: ['ignore', 'inherit', 'inherit']}).on('exit', done))));
    process.exitCode = codes.some(Boolean) ? 1 : 0;
  }
}
