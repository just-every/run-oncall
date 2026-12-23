import type {Bindings} from '../../../auth.server';
import {ownerAddress} from '../../../mail.server.mjs';
import type {PageChannel} from './budget';
import {boundary} from './direct';
import {telling, type DuePage} from './model';
import {currentRecord, handedOver} from './epoch';
import {pageAuthority} from '../../../manual-pages/page-authority';

/** `waiting` marks an email page that did not go out at its time. It stays owed after its step, until somebody answers. */
export type Claim = {id: string; page: DuePage; attempt: number; waiting?: boolean};

export function stepEnd({run, record}: DuePage) {
  return Date.parse(record.step === 1 && run.policy.secondStep !== 'direct' ? run.secondStepAt : run.endsAt);
}

export function inWindow({page, attempt, waiting}: Claim, now: number) {
  const {run, record} = page, policy = run.policy, direct = policy.secondStep === 'direct';
  const from = direct ? boundary(run.startedAt, policy, record.step - 1)
    : Date.parse(record.step === 1 ? run.startedAt : run.secondStepAt);
  const due = Date.parse(record.dueAt), recorded = Date.parse(record.recordedAt ?? ''), end = stepEnd(page);
  // A record from before an urgency raise belongs to a closed epoch and is never claimed again.
  // Somebody who became first on call later is paged then, also after the step has ended.
  if (!currentRecord(run, record)) return false;
  if (waiting) return due <= recorded && recorded <= now;
  if (!(from <= due && due <= recorded && (recorded < end || handedOver(run, record)) && recorded <= now)) return false;
  // A late rota sweep collects previously due *first* pages before it advances.
  if (!direct && attempt === 1) return true;
  return run.state === 'running' && run.step === record.step && now < end
    && (!direct || end === boundary(run.startedAt, policy, record.step));
}

export const activeOwner = `SELECT m.member_id FROM oa_operators o JOIN operator_members m ON m.operator_id=o.id
  JOIN oc_members w ON w.id=m.member_id WHERE o.email=? AND o.role='owner' AND o.status='active'
  AND json_extract(w.data,'$.active')=1 AND COALESCE(json_extract(w.data,'$.erased'),0)=0`;

// Also used inside both retry transitions. Never infer permission from the
// snapshot that produced the claim, a due index entry, or a numeric step alone.
export function eligibility(env: Bindings, channel: PageChannel, claim: Claim) {
  const {page: {alert, run, record}, attempt, waiting} = claim;
  const direct = run.policy.secondStep === 'direct' ? run.policy : null;
  const current = !waiting && (direct || attempt === 2), authority = pageAuthority(alert);
  const sql = `SELECT 1 FROM oc_alerts a JOIN oc_members m ON m.id=d.member, json_each(a.data,'$.onCall.records') r
    WHERE a.id=d.alert AND d.alert=? AND d.member=? AND d.step=? AND d.revoked=0
      AND json_extract(a.data,'$.generation') IS ? AND json_extract(a.data,'$.service')=?
      AND json_extract(a.data,'$.state')='active' AND json_extract(a.data,'$.onCall.state') IN ('running','completed')
      AND json_extract(a.data,'$.onCall.id')=? AND json_extract(a.data,'$.onCall.startedAt')=?
      AND json_extract(a.data,'$.onCall.policy')=? AND json_extract(a.data,'$.onCall.urgency')=?
      AND json_extract(a.data,'$.onCall.secondStepAt')=? AND json_extract(a.data,'$.onCall.endsAt')=?
      AND r.value=? AND json_extract(r.value,'$.state')='recorded' AND json_extract(r.value,'$.contact.type')=?
      AND COALESCE(json_extract(a.data,'$.coordination.state'),'') NOT IN (${telling(run) ? "'closed'" : "'acknowledged','closed'"})
      AND NOT EXISTS(SELECT 1 FROM oc_incidents i, json_each(i.data,'$.alerts') linked
        WHERE linked.value=a.id AND json_extract(i.data,'$.state')${telling(run) ? "='resolved'" : "<>'declared'"})
      AND json_extract(m.data,'$.active')=1 AND COALESCE(json_extract(m.data,'$.erased'),0)=0
      ${authority ? 'AND ' + authority.sql : ''}
      ${current ? "AND json_extract(a.data,'$.onCall.state')='running' AND json_extract(a.data,'$.onCall.step')=d.step" : ''}
      ${channel === 'sms' ? `AND d.member IN (${activeOwner})` : "AND json_extract(m.data,'$.role')<>'stakeholder'"}
      ${direct ? `AND COALESCE(json_extract(m.data,'$.machine'),0)=0 AND json_extract(m.data,'$.role') IN ('admin','responder')
        AND EXISTS (SELECT 1 FROM oc_schedule_records p, json_each(p.data,'$.data.services') service
          WHERE p.id=? AND json_extract(p.data,'$.kind')='direct-escalation' AND json_extract(p.data,'$.active')=1
            AND json_extract(p.data,'$.revision')=? AND service.value=?
            ${channel === 'sms' ? "AND COALESCE(json_extract(p.data,'$.data.texting'),1)=1" : ''})` : ''}
      ${direct && channel === 'sms' ? `AND EXISTS (SELECT 1 FROM oc_schedule_records n,
        json_each(n.data,'$.data.rules') rule, json_each(n.data,'$.data.contacts') contact
        WHERE json_extract(n.data,'$.kind')='notification-rules' AND json_extract(n.data,'$.member')=m.id
          AND json_extract(n.data,'$.active')=1 AND COALESCE(json_extract(rule.value,'$.enabled'),1)=1
          AND json_extract(rule.value,'$.id')=? AND json_extract(rule.value,'$.urgency')=?
          AND json_extract(rule.value,'$.contact')=? AND json_extract(contact.value,'$.id')=?
          AND json_extract(contact.value,'$.type')='sms')` : ''}`;
  const values: (string | number | null)[] = [alert.id, record.member, record.step, alert.generation ?? null, run.policy.service,
    run.id, run.startedAt, JSON.stringify(run.policy), run.urgency, run.secondStepAt, run.endsAt, JSON.stringify(record), channel,
    ...(authority?.values ?? []),
    ...(channel === 'sms' ? [ownerAddress(env) ?? ''] : []),
    ...(direct ? [direct.id, direct.revision, direct.service] : []),
    ...(direct && channel === 'sms' ? [record.rule?.id ?? '', run.urgency, record.rule?.contact ?? '', record.contact?.id ?? ''] : [])];
  return {sql, values};
}

export async function eligible(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim) {
  const guard = eligibility(env, channel, claim);
  return !!await db.prepare(`SELECT 1 FROM oc_page_deliveries d
    WHERE d.id=? AND d.status='sending' AND d.attempts=? AND EXISTS (${guard.sql})`)
    .bind(claim.id, claim.attempt, ...guard.values).first();
}
