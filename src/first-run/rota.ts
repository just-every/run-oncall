import type { Bindings } from '../auth.server';
import { type Member, type Service, memberDisplayName, text } from '../family/response-operations/domain.ts';
import { validatePolicy } from '../family/response-operations/escalation.ts';
import { validateSchedule } from '../family/response-operations/schedules.ts';
import { notificationRulesKind, validateNotificationRules } from '../family/response-operations/on-call-notifications/rules.ts';
import { localDate, nextBackup } from '../on-call/rotation.ts';
import { suggestedMinutes } from '../orchestration/outage.ts';
import { firstServices } from '../first-services.mjs';

type Owner = {id: string; email: string; name: string; confirmed: number};
const ownerQuery = `SELECT o.id, o.email, o.display_name AS name, EXISTS(SELECT 1 FROM oa_first_run) AS confirmed
  FROM oa_bootstrap b JOIN oa_operators o ON b.claim_id=o.id
  WHERE b.singleton=1 AND o.status='active' AND o.role='owner'`;

// Bootstrap can already have materialized the single native owner. An existing
// member without that mapping could be a credential-free restore. Restore
// receipts also protect archives that have no rota or responders.
const untouched = `NOT EXISTS(SELECT 1 FROM oc_services) AND NOT EXISTS(SELECT 1 FROM credentials)
  AND NOT EXISTS(SELECT 1 FROM paging_schedules) AND NOT EXISTS(SELECT 1 FROM paging_policies)
  AND NOT EXISTS(SELECT 1 FROM oc_audit WHERE id='first-run-rota')
  AND NOT EXISTS(SELECT 1 FROM oc_admin_audit WHERE outcome='accepted'
    AND kind IN ('restore.installation','restore.restore','recovery.restore'))
  AND NOT EXISTS(SELECT 1 FROM oc_members m WHERE NOT EXISTS(
    SELECT 1 FROM operator_members l WHERE l.operator_id=?1 AND l.member_id=?1 AND m.id=l.member_id
      AND json_extract(m.data,'$.role')='admin' AND json_extract(m.data,'$.active')=1))
  AND NOT EXISTS(SELECT 1 FROM operator_members WHERE operator_id!=?1 OR member_id!=?1)`;

function roster(owner: Owner, people: unknown) {
  if (!Array.isArray(people)) throw Error('First rota needs a list of company.people.');
  const team: {name: string; email?: string}[] = people.map(person => ({
    name: text(person?.name, 'rota member name', 160), email: person.email?.toLowerCase(),
  }));
  const ownerEmail = owner.email.toLowerCase();
  const own = team.find(person => person.email === ownerEmail);
  const displayName = owner.name === 'Owner' && !owner.confirmed && own ? memberDisplayName(own.name) : owner.name;
  const members: Member[] = [{id: owner.id, name: memberDisplayName(displayName), active: true, role: 'admin'}];
  const mailboxes = new Map([[owner.id, owner.email]]);
  const names = new Set([displayName.toLowerCase(), ...team.filter(person => person.email).map(person => person.name.toLowerCase())]);
  const emails = new Set([ownerEmail]);
  for (const person of team) {
    const name = person.name.toLowerCase();
    if (person.email ? emails.has(person.email) : names.has(name)) continue;
    const id = crypto.randomUUID();
    if (person.email) {
      emails.add(person.email);
      mailboxes.set(id, person.email);
    } else names.add(name);
    members.push({id, name: memberDisplayName(person.name), role: 'responder', active: true});
  }
  return {displayName, members, mailboxes};
}

type WorkspaceContent = {members: Member[]; services: Service[]};

export async function applyFirstRota({DB: db}: Pick<Bindings, 'DB'>, content: Record<string, unknown>,
  validateWorkspace?: (content: WorkspaceContent) => Promise<void>) {
  const owner = await db.prepare(ownerQuery).first<Owner>();
  if (!owner || !await db.prepare(`SELECT 1 WHERE ${untouched}`).bind(owner.id).first()) return;

  const {displayName, members, mailboxes} = roster(owner, content.people ?? []);
  const now = new Date();
  const timezone = text(content.timeZone, 'company time zone', 100);
  const name = text(content.name ?? 'Operations', 'company name', 120);
  const explicit = content.services !== undefined;
  const services: Service[] = (explicit ? firstServices({services: content.services}) : [{name, environment: 'production', runbook: []}])
    .map(service => ({...service, id: crypto.randomUUID(), owner: owner.id, pager: '', pageTogether: {minutes: suggestedMinutes, since: now.toISOString()}}));
  if (explicit) await validateWorkspace?.({members, services});
  const ids = members.map(member => member.id);
  // A weekly handoff at the current minute could hit a spring clock gap.
  const localNow = localDate(now.getTime(), timezone);
  const noon = localNow.slice(0, 10) + 'T12:00';
  const anchorLocal = localNow >= noon ? noon
    : new Date(Date.parse(noon + 'Z') - 86_400_000).toISOString().slice(0, 16);
  const rotation = {anchorLocal, periodDays: 7, ambiguity: 'earlier'};
  const rotas = services.map(service => ({service, schedule: validateSchedule({id: crypto.randomUUID(), name: service.name.slice(0, 192).trimEnd() + ' on-call', service: service.id, revision: 1,
    timezone, validFrom: now.toISOString(), validUntil: null, overrides: [],
    primary: {...rotation, members: ids}, backup: {...rotation, members: nextBackup(ids)}}, {services, members})}));
  const policies = rotas.map(({service, schedule}) => validatePolicy({service: service.id, scheduleId: schedule.id, revision: 1,
    secondStep: ids.length > 1 ? 'backup' : 'none', primaryWaitSeconds: 180, backupWaitSeconds: 300, retrySeconds: 10, maxAttempts: 3}, schedule));
  const notifications = Array.from(mailboxes, ([member, address]) => ({
    id: notificationRulesKind + ':' + member, kind: notificationRulesKind, member, active: true, revision: 1, at: now.toISOString(),
    data: validateNotificationRules({
      contacts: [{id: 'email', type: 'email', label: 'Work email', address, countryCode: null}],
      rules: [{id: 'high-email', contact: 'email', delayMinutes: 0, urgency: 'high'}],
    }),
  }));
  const audit = {id: 'first-run-rota', actor: 'system:installer', kind: 'first_run.applied', at: now.toISOString(),
    text: 'Prepared the company roster and supplied services. Filled missing high-urgency email rules for known mailboxes.'};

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
      .bind(displayName, owner.id, displayName, token),
    db.prepare(`INSERT INTO oc_members(id,ordinal,data) SELECT json_extract(value,'$.id'), CAST(key AS INTEGER), value
      FROM json_each(?) WHERE ${gate} ON CONFLICT(id) DO UPDATE SET data=json_set(oc_members.data,'$.name',json_extract(excluded.data,'$.name'))`)
      .bind(JSON.stringify(members), token),
    db.prepare(`INSERT OR IGNORE INTO operator_members(operator_id,member_id) SELECT ?,? WHERE ${gate}`).bind(owner.id, owner.id, token),
    db.prepare(`INSERT INTO oc_schedule_records(id,ordinal,data)
      SELECT json_extract(value,'$.id'), COALESCE((SELECT max(ordinal)+1 FROM oc_schedule_records),0)+CAST(key AS INTEGER), value
      FROM json_each(?) WHERE ${gate} AND NOT EXISTS(SELECT 1 FROM oc_schedule_records r
        WHERE json_extract(r.data,'$.kind')='notification-rules' AND json_extract(r.data,'$.member')=json_extract(value,'$.member'))`)
      .bind(JSON.stringify(notifications), token),
    db.prepare(`INSERT INTO oc_services(id,ordinal,data) SELECT json_extract(value,'$.id'),CAST(key AS INTEGER),value
      FROM json_each(?) WHERE ${gate}`).bind(JSON.stringify(services), token),
    db.prepare(`INSERT INTO paging_schedules(id,revision,data) SELECT json_extract(value,'$.id'),1,value
      FROM json_each(?) WHERE ${gate}`).bind(JSON.stringify(rotas.map(({schedule}) => schedule)), token),
    db.prepare(`INSERT INTO paging_policies(service,revision,data) SELECT json_extract(value,'$.service'),1,value
      FROM json_each(?) WHERE ${gate}`).bind(JSON.stringify(policies), token),
    db.prepare(`UPDATE paging_control SET revision=revision+1,write_token=? WHERE id=1 AND ${gate}`).bind(token, token),
    db.prepare(`INSERT INTO oc_audit(id,ordinal,data) SELECT ?,COALESCE((SELECT max(ordinal)+1 FROM oc_audit),0),? WHERE ${gate}`)
      .bind(audit.id, JSON.stringify(audit), token),
  ]);
  if (!claim.meta.changes && await db.prepare(`SELECT 1 WHERE ${untouched}`).bind(owner.id).first())
    throw Error('The installation owner changed during first setup. Retry to use the current owner.');
}
