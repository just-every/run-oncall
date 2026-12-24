import {tellingText} from '../family/response-operations/on-call-notifications/model';

const wait = 3 * 60_000;

/** What a monitor outside Oncall must know, because no page can tell it: whether pages leave, and whether an alert is left alone. */
export async function pageHealth(db: D1Database, now: number) {
  const before = now - wait;
  const row = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM oc_on_call_due WHERE due_at<=julianday(?))
      OR EXISTS(SELECT 1 FROM oc_page_deliveries WHERE id GLOB 'email:*' AND status='retry' AND revoked=0 AND created_at<=?) AS late,
    EXISTS(SELECT 1 FROM oc_alerts a WHERE json_extract(a.data,'$.obligation.state')='recorded'
      AND json_extract(a.data,'$.state')='active' AND json_extract(a.data,'$.suppressed')=0
      AND json_extract(a.data,'$.onCall.state')='completed' AND json_extract(a.data,'$.onCall.urgency')='high' AND json_extract(a.data,'$.onCall.outcome')<>?
      AND COALESCE(json_extract(a.data,'$.coordination.state'),'') NOT IN ('acknowledged','closed')
      AND NOT EXISTS(SELECT 1 FROM oc_incidents i, json_each(i.data,'$.alerts') held
        WHERE held.value=a.id AND json_extract(i.data,'$.state')<>'declared')) AS unanswered`)
    .bind(new Date(before).toISOString(), before, tellingText).first<{late: number; unanswered: number}>();
  // A due page left for three minutes means the minute job has stopped. One that mail has not taken for as long means mail has.
  // Unanswered means everybody an urgent alert was to page has had their time, and nobody took it.
  return {pagesLate: !!row!.late, pagesUnanswered: !!row!.unanswered};
}
