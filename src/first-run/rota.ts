import type { Bindings } from '../auth.server';
import { type Member, type Service, text } from '../family/response-operations/domain.ts';
import { validatePolicy } from '../family/response-operations/escalation.ts';
import { validateSchedule } from '../family/response-operations/schedules.ts';
import { notificationRulesKind, validateNotificationRules } from '../family/response-operations/on-call-notifications/rules.ts';
import { localDate, nextBackup } from '../on-call/rotation.ts';

type Owner = {id: string; email: string; name: string; confirmed: number};
const ownerQuery = `SELECT o.id, o.email, o.display_name AS name, EXISTS(SELECT 1 FROM oa_first_run) AS confirmed
  FROM oa_bootstrap b JOIN oa_operators o ON b.claim_id=o.id
  WHERE b.singleton=1 AND o.status='active' AND o.role='owner'`;

// Bootstrap can already have materialized the single native owner. An existing
// member without that explicit mapping could be a credential-free restore.
const untouched = `NOT EXISTS(SELECT 1 FROM oc_services) AND NOT EXISTS(SELECT 1 FROM credentials)
  AND NOT EXISTS(SELECT 1 FROM paging_schedules) AND NOT EXISTS(SELECT 1 FROM paging_policies)
  AND NOT EXISTS(SELECT 1 FROM oc_audit WHERE id='first-run-rota')
  AND NOT EXISTS(SELECT 1 FROM oc_members m WHERE NOT EXISTS(
    SELECT 1 FROM operator_members l WHERE l.operator_id=?1 AND l.member_id=?1 AND m.id=l.member_id
      AND json_extract(m.data,'$.role')='admin' AND json_extract(m.data,'$.active')=1))
  AND NOT EXISTS(SELECT 1 FROM operator_members WHERE operator_id!=?1 OR member_id!=?1)`;

function roster(owner: Owner, people: unknown) {
  if (!Array.isArray(people)) throw Error('First rota needs a list of company.people.');
  const team = people.map(person => ({name: text(person?.name, 'rota member name', 100), email: person.email?.toLowerCase()}));
  const own = team.find(person => person.email === owner.email.toLowerCase());
  const name = owner.name === 'Owner' && !owner.confirmed && own ? own.name : owner.name;
  const members: Member[] = [{id: owner.id, name: text(name, 'rota owner name', 100), active: true, role: 'admin'}];
  const mailboxes = new Map([[owner.id, owner.email]]);
  const names = new Map<string, string | undefined>([[name.toLowerCase(), owner.email.toLowerCase()]]);
  const emails = new Set([owner.email.toLowerCase()]);
  for (const person of team) {
    if (person.email === owner.email.toLowerCase() || (!person.email && person.name.toLowerCase() === name.toLowerCase())) continue;
    const key = person.name.toLowerCase();
    if (names.has(key) && names.get(key) === person.email) continue;
    if (names.has(key) || (person.email && emails.has(person.email)))
      throw Error('Use distinct names and mailboxes for each person on the first rota.');
    names.set(key, person.email);
    if (person.email) emails.add(person.email);
    const id = crypto.randomUUID();
    if (person.email) mailboxes.set(id, person.email);
    members.push({id, name: person.name, role: 'responder', active: true});
  }
  return {members, mailboxes};
}

export async function applyFirstRota({DB: db}: Pick<Bindings, 'DB'>, content: Record<string, unknown>) {
  const owner = await db.prepare(ownerQuery).first<Owner>();
  if (!owner || !await db.prepare(`SELECT 1 WHERE ${untouched}`).bind(owner.id).first()) return;

  const {members, mailboxes} = roster(owner, content.people);
  const now = new Date();
  const timezone = text(content.timeZone, 'company time zone', 100);
  const name = text(content.name ?? 'Operations', 'company name', 120);
  const service: Service = {id: crypto.randomUUID(), name, owner: owner.id, environment: 'production', pager: '', runbook: []};
  const ids = members.map(member => member.id);
  const rotation = {anchorLocal: localDate(now.getTime(), timezone), periodDays: 7, ambiguity: 'earlier'};
  const schedule = validateSchedule({id: crypto.randomUUID(), name: name + ' on-call', service: service.id, revision: 1,
    timezone, validFrom: now.toISOString(), validUntil: null, overrides: [],
    primary: {...rotation, members: ids}, backup: {...rotation, members: nextBackup(ids)}}, {services: [service], members});
  const policy = validatePolicy({service: service.id, scheduleId: schedule.id, revision: 1, secondStep: ids.length > 1 ? 'backup' : 'none',
    primaryWaitSeconds: 180, backupWaitSeconds: 300, retrySeconds: 10, maxAttempts: 3}, schedule);
  const notifications = Array.from(mailboxes, ([member, address]) => ({
    id: notificationRulesKind + ':' + member, kind: notificationRulesKind, member, active: true, revision: 1, at: now.toISOString(),
    data: validateNotificationRules({
      contacts: [{id: 'email', type: 'email', label: 'Work email', address, countryCode: null}],
      rules: [{id: 'high-email', contact: 'email', delayMinutes: 0, urgency: 'high'}],
    }),
  }));
  const audit = {id: 'first-run-rota', actor: 'system:installer', kind: 'first_run.applied', at: now.toISOString(),
    text: 'Created the first service, weekly rota and escalation policy. Filled missing high-urgency email rules for known mailboxes.'};

  // One D1 transaction wins. Repeat the owner and untouched checks under the
  // write lock, and fence every subsequent statement with this batch's token.
  const token = crypto.randomUUID();
  const gate = 'EXISTS(SELECT 1 FROM workspace_control WHERE id=1 AND write_token=?)';
  const [claim] = await db.batch([
    db.prepare(`INSERT INTO workspace_control(id, revision, write_token) SELECT 1,1,?2
      WHERE ${untouched} AND EXISTS(SELECT 1 FROM (${ownerQuery}) WHERE id=?1 AND email=?3 AND name=?4 AND confirmed=?5)
      ON CONFLICT(id) DO UPDATE SET revision=revision+1,write_token=excluded.write_token`)
      .bind(owner.id, token, owner.email, owner.name, owner.confirmed),
    db.prepare(`UPDATE oa_operators SET display_name=? WHERE id=? AND display_name!=? AND ${gate}`)
      .bind(members[0].name, owner.id, members[0].name, token),
    db.prepare(`INSERT INTO oc_members(id,ordinal,data) SELECT json_extract(value,'$.id'), CAST(key AS INTEGER), value
      FROM json_each(?) WHERE ${gate} ON CONFLICT(id) DO UPDATE SET data=json_set(oc_members.data,'$.name',json_extract(excluded.data,'$.name'))`)
      .bind(JSON.stringify(members), token),
    db.prepare(`INSERT OR IGNORE INTO operator_members(operator_id,member_id) SELECT ?,? WHERE ${gate}`).bind(owner.id, owner.id, token),
    db.prepare(`INSERT INTO oc_schedule_records(id,ordinal,data)
      SELECT json_extract(value,'$.id'), COALESCE((SELECT max(ordinal)+1 FROM oc_schedule_records),0)+CAST(key AS INTEGER), value
      FROM json_each(?) WHERE ${gate} AND NOT EXISTS(SELECT 1 FROM oc_schedule_records r
        WHERE json_extract(r.data,'$.kind')='notification-rules' AND json_extract(r.data,'$.member')=json_extract(value,'$.member'))`)
      .bind(JSON.stringify(notifications), token),
    db.prepare(`INSERT INTO oc_services(id,ordinal,data) SELECT ?,0,? WHERE ${gate}`).bind(service.id, JSON.stringify(service), token),
    db.prepare(`INSERT INTO paging_schedules(id,revision,data) SELECT ?,1,? WHERE ${gate}`).bind(schedule.id, JSON.stringify(schedule), token),
    db.prepare(`INSERT INTO paging_policies(service,revision,data) SELECT ?,1,? WHERE ${gate}`).bind(service.id, JSON.stringify(policy), token),
    db.prepare(`UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND ${gate}`).bind(token, token),
    db.prepare(`INSERT INTO oc_audit(id,ordinal,data) SELECT ?,COALESCE((SELECT max(ordinal)+1 FROM oc_audit),0),? WHERE ${gate}`)
      .bind(audit.id, JSON.stringify(audit), token),
  ]);
  if (!claim.meta.changes && await db.prepare(`SELECT 1 WHERE ${untouched}`).bind(owner.id).first())
    throw Error('The installation owner changed during first setup. Retry to use the current owner.');
}
