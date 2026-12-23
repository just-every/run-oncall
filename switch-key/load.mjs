// Open any built checkout of Oncall with stand-ins at its network edge and put
// the invented company in it, through the product's own HTTP doors only.
//
//   import {openOncall, loadSetting, importHistory} from './load.mjs'
//   const w = await openOncall('/path/to/built/checkout')   // the clock starts at the real time
//   const setting = await loadSetting(w)
//   await w.time(Date.parse('2026-10-13T06:00:00Z'))        // now replay a month
//   await w.close()
//
//   node load.mjs REPO                         open, install the setting, print it, close
//   node load.mjs REPO import FILE [--setting] upload, plan, apply and reconcile a PagerDuty file
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const minute = 60_000;
const native = id => 'pagerduty:' + id;
const mailUrl = 'https://api.resend.com/emails';
const textUrl = 'https://relay.example.invalid/api/managed-mail/text';

/** A running Worker whose clock is moved by hand. Nothing leaves this process. */
export async function openOncall(repo, {at = Date.now(), quiet = true} = {}) {
  repo = resolve(repo);
  process.chdir(repo); // The repository's helpers read dist, migrations and agent-surface.json from here.
  const helper = path => import(pathToFileURL(join(repo, path)).href);
  const {agentRuntime} = await helper('tests/agent-door-runtime.mjs');
  const {ownerDoor} = await helper('tests/worker.mjs');

  const sent = [], refused = [];
  let now = at;
  const key = randomBytes(24).toString('hex');
  const log = console.log;
  if (quiet) console.log = (...args) => String(args[0]).startsWith('Owned runtime') ? undefined : log(...args);
  const w = await agentRuntime({clock: at, pagingRecorder: {
    bindings: {MAIL_PROVIDER: 'resend', MAIL_RECIPIENTS: 'any', MAIL_API_KEY: key, MAIL_FROM: 'Oncall <oncall@marrowby.invalid>', TEXT_RELAY_URL: textUrl},
    async fetch(request) {
      const body = await request.json().catch(() => ({}));
      if (request.method === 'POST' && request.url === mailUrl) {
        const to = [body.to].flat()[0];
        sent.push({at: now, channel: 'email', to, page: request.headers.get('idempotency-key'), subject: body.subject ?? null, text: body.text});
        return Response.json({id: 'mail-' + sent.length});
      }
      if (request.method === 'POST' && request.url === textUrl) {
        // The relay is told no destination: it only ever reaches the owner's confirmed mobile.
        sent.push({at: now, channel: 'sms', to: 'owner mobile', page: null, text: body.text});
        return Response.json({accepted: true, queued: true, to: '…0142', textId: 'text-' + randomUUID()}, {status: 202});
      }
      refused.push({url: request.url, method: request.method});
      return new Response('refused', {status: 403});
    },
  }});
  console.log = log;

  // The database checks session expiry against the machine's own clock, which the harness cannot move. So everybody
  // signs in while the moved clock still shows the real time, and only then is it set to the month being replayed.
  const passwords = new Map(), sessions = new Map();
  const raw = async (path, input, cookie, method = input === undefined ? 'GET' : 'POST', headers = {}) => {
    const response = await w.request(w.origin + path, {method, redirect: 'manual',
      headers: {Origin: w.origin, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {}), ...headers},
      ...(input === undefined ? {} : {body: JSON.stringify(input)})});
    const text = await response.text();
    let value = text;
    try {value = JSON.parse(text);} catch {}
    return {status: response.status, value, cookies: response.headers.getSetCookie().map(line => line.split(';', 1)[0]).filter(line => !line.endsWith('=')).join('; ')};
  };
  const expect = (answer, path, status = [200, 201, 202]) => {
    if (![status].flat().includes(answer.status)) throw Error(`${path} answered ${answer.status}: ${JSON.stringify(answer.value).slice(0, 600)}`);
    return answer.value;
  };
  async function signIn(member) {
    if (member.owner) return w.cookie;
    if (!sessions.has(member.id)) {
      const answer = await raw('/api/login', {name: member.name, password: passwords.get(member.id)});
      expect(answer, '/api/login for ' + member.name);
      sessions.set(member.id, answer.cookies);
    }
    return sessions.get(member.id);
  }

  const handle = {
    repo, origin: w.origin, worker: w, get db() {return w.db;}, sent, refused, passwords, signIn, raw,
    get now() {return now;},
    async time(value) {now = value; await w.time(value);},
    /** The minute Cron, at this instant. */
    async tick(value = now) {
      if (value !== now) await handle.time(value);
      const response = await fetch(w.origin + '/cdn-cgi/local/scheduled');
      if (response.status !== 200) throw Error('Scheduled pass answered ' + response.status);
      await response.body?.cancel();
    },
    /** An HTTP call as a member of the setting (or as the first owner session before there is one). */
    async http(path, input, {as, status} = {}) {
      return expect(await raw(path, input, as ? await signIn(as) : w.cookie), path, status);
    },
    /** An agent tool call. The signed company policy is checked against the database's own clock, so tools answer only
     * while the moved clock is near the real time (before a month is replayed). Everything measured goes over HTTP. */
    async tool(name, args = {}) {
      const {policyEnvelope, autonomousPolicy} = await helper('src/modules/agent-door/conformance/crypto.mjs');
      const signed = await policyEnvelope(w.context, autonomousPolicy(), {});
      const adopted = await raw('/api/rer/agent-policy', {policy: signed.policy}, w.cookie);
      expect(adopted, '/api/rer/agent-policy');
      w.context.seq = signed.payload.seq;
      w.context.revision = signed.payload.revision;
      return w.tool(name.startsWith('oncall.') ? name : 'oncall.' + name, args);
    },
    /** The import door as the owner: the same chunked, checksummed upload as the Move in screen. */
    async door(action, body, vendor = 'pagerduty') {
      return raw('/api/operator/import/' + action, body, w.cookie, 'POST', {'X-Import-Source': vendor});
    },
    ownerDoor: () => ownerDoor({request: w.nativeRequest}, w.cookie),
    async close() {await w.close();},
  };
  return handle;
}

/** Upload, plan and apply a saved PagerDuty file through the import door. Never adopts anything into the workspace. */
export async function importFile(w, bytes, {name = 'pagerduty-export.json', apply = true} = {}) {
  bytes = Buffer.from(bytes);
  const hash = value => createHash('sha256').update(value).digest('hex');
  const totalChunks = Math.max(1, Math.ceil(bytes.length / 65536));
  let uploadId;
  for (let index = 0; index < totalChunks; index++) {
    const chunk = bytes.subarray(index * 65536, (index + 1) * 65536);
    const answer = await w.door('uploads', {uploadId, name, bundleSha256: hash(bytes), totalBytes: bytes.length, totalChunks, index, chunkSha256: hash(chunk), base64: chunk.toString('base64')});
    if (answer.status !== 200) return {ok: false, at: 'upload', status: answer.status, error: answer.value};
    uploadId = answer.value.uploadId;
  }
  const planned = await w.door('plan', {uploadId});
  if (planned.status !== 200) return {ok: false, at: 'plan', status: planned.status, error: planned.value};
  const plan = planned.value;
  if (!apply) return {ok: true, plan};
  let applied;
  do applied = await w.door('apply', {planId: plan.planId, reviewedFingerprint: plan.fingerprint});
  while (applied.status === 200 && ['queued', 'applying'].includes(applied.value.job?.state));
  if (applied.status !== 200) return {ok: false, at: 'apply', status: applied.status, error: applied.value, plan};
  const reconciled = await w.door('reconcile', {planId: plan.planId});
  return {ok: reconciled.status === 200 && reconciled.value.ok === true, at: 'reconcile', status: reconciled.status, plan, job: applied.value.job, reconciled: reconciled.value};
}
export const importHistory = async (w, file) => importFile(w, await readFile(file), {name: file.split('/').slice(-2).join('-')});

/** The saved account the company moved in with: its people, services and the policies that name people directly. */
export function settingAccount(setting) {
  const person = key => setting.members.find(member => member.key === key);
  const ref = (type, id) => ({id, type: type + '_reference'});
  return {
    users: {users: setting.members.map(m => ({id: m.pagerdutyId, type: 'user', name: m.name, email: m.email, role: m.pagerdutyRole, time_zone: setting.timezone, invitation_sent: false, ...m.imported}))},
    services: {services: setting.services.map(s => {
      const policy = setting.directPolicies.find(p => p.service === s.pagerdutyId);
      return {id: s.pagerdutyId, type: 'service', name: s.name, ...(policy ? {escalation_policy: ref('escalation_policy', policy.pagerdutyId)} : {})};
    })},
    escalation_policies: {escalation_policies: setting.directPolicies.map(p => ({id: p.pagerdutyId, type: 'escalation_policy', name: p.name, num_loops: p.repeatCount, services: [ref('service', p.service)],
      escalation_rules: p.levels.map((level, i) => ({id: p.pagerdutyId + 'R' + (i + 1), escalation_delay_in_minutes: level.delayMinutes, targets: level.people.map(key => ref('user', person(key).pagerdutyId))}))})),
      limit: 25, offset: 0, more: false, total: null},
  };
}

/** Install setting.json. Returns members with their Oncall IDs, and each service's Oncall ID and Events API key. */
export async function loadSetting(w, setting) {
  setting = structuredClone(setting ?? JSON.parse(await readFile(join(here, 'setting.json'), 'utf8')));
  const session = await w.http('/api/session'), owner = setting.members.find(member => member.owner);

  // People, services and direct policies: the reviewed account file, adopted as the owner.
  const imported = await importFile(w, JSON.stringify(settingAccount(setting)), {name: 'marrowby-account.json'});
  if (!imported.ok) throw Error('The account file was refused: ' + JSON.stringify(imported.error ?? imported.reconciled).slice(0, 800));
  const review = {planId: imported.plan.planId, reviewedFingerprint: imported.plan.fingerprint, peopleLinks: {[owner.pagerdutyId]: session.member.id}};
  const door = async (action, body) => {
    const answer = await w.door(action, body);
    if (answer.status !== 200) throw Error(action + ' answered ' + answer.status + ': ' + JSON.stringify(answer.value).slice(0, 800));
    return answer.value;
  };
  const {workspaceFingerprint} = await door('account-preview', review);
  const adopted = await door('account-adopt', {...review, workspaceFingerprint});
  for (const member of setting.members) member.id = member.owner ? session.member.id : native(member.pagerdutyId);
  for (const service of setting.services) service.id = native(service.pagerdutyId);
  const id = key => setting.members.find(member => member.key === key).id;

  for (const member of setting.members) {
    if (member.rules) await w.http('/api/members/' + member.id + '/notification-rules', {revision: 0, contacts: member.contacts, rules: member.rules});
    if (member.owner) continue;
    w.passwords.set(member.id, randomBytes(16).toString('hex'));
    await w.http('/api/password', {member: member.id, password: w.passwords.get(member.id)});
  }
  for (const policy of adopted.directPolicies) await w.http('/api/schedule-coordination', {action: 'direct-escalation', id: policy.id, revision: policy.revision, active: true,
    strategies: policy.data.levels.map(() => 'assign_to_everyone')});
  const rotation = (rota, people) => ({anchorLocal: rota.anchorLocal, periodDays: rota.periodDays, members: people.map(id), ambiguity: 'earlier'});
  for (const rota of setting.rotas) await w.http('/api/paging/schedules', {id: rota.id, service: native(rota.service), name: rota.name, revision: 0, timezone: setting.timezone,
    validFrom: '2026-10-01T00:00:00.000Z', validUntil: null, primary: rotation(rota, rota.primary), backup: rotation(rota, rota.backup),
    overrides: rota.overrides.map(cover => ({...cover, member: id(cover.member)}))});
  for (const policy of setting.rotaPolicies) await w.http('/api/paging/policies', {service: native(policy.service), scheduleId: policy.rota, revision: 0, secondStep: policy.secondStep,
    primaryWaitSeconds: policy.primaryWaitSeconds, backupWaitSeconds: policy.backupWaitSeconds, retrySeconds: 10, maxAttempts: 1});
  for (const own of setting.ownRules) await w.http('/api/command', {type: 'policy', service: native(own.service), severity: '*', action: 'route', owner: id(own.member), reason: 'Farah looks after invoicing'});
  for (const service of setting.services) {
    service.key = randomBytes(16).toString('hex');
    await w.http('/api/intake/sources', {id: service.pagerdutyId.toLowerCase(), name: service.name + ' monitor', provider: 'pagerduty', service: service.id, key: service.key, revision: 0});
  }
  for (const member of setting.members) await w.signIn(member);
  w.setting = setting;
  return setting;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [repo, action, file, flag] = process.argv.slice(2);
  if (!repo) throw Error('Usage: node load.mjs REPO [import FILE [--setting]]');
  const path = file && resolve(file), w = await openOncall(repo);
  try {
    if (action !== 'import' || flag === '--setting') {
      const setting = await loadSetting(w);
      console.log('Setting installed:', setting.members.length, 'people,', setting.services.length, 'services; page mail so far', w.sent.length);
    }
    if (action === 'import') {
      const answer = await importHistory(w, path);
      console.log(JSON.stringify({ok: answer.ok, at: answer.at, status: answer.status, error: answer.error, summary: answer.plan?.summary, classification: answer.plan?.classification, job: answer.job?.state}, null, 1));
      process.exitCode = answer.ok ? 0 : 1;
    }
  } finally {await w.close();}
}
