import {authorityEnded} from '../manual-pages/page-authority';
import {directGoneText, tellingText} from '../family/response-operations/on-call-notifications/model';
import {told} from '../family/response-operations/on-call-notifications/together';
import {checkAnswerAt} from '../orchestration/outage';

// An active direct escalation always starts a run for an unassigned alert, even with no rules.
// If it already existed but no run started, it was paused. Enabling it later starts no old alerts.
// An assigned responder can page independently of that policy.
const noRun = `json_extract(a.data,'$.onCall') IS NULL AND (
  json_extract(a.data,'$.owner') IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM oc_schedule_records p, json_each(p.data,'$.data.services') service
    WHERE json_extract(p.data,'$.kind')='direct-escalation' AND service.value=json_extract(a.data,'$.service')
      AND json_extract(p.data,'$.at')<=json_extract(a.data,'$.urgencyHistory[#-1].at')))`;

// An empty last step can retain a long answer window. Respect that window if a page could
// still leave (including a delayed rule from an earlier step), or somebody may have heard.
// A saved next level, repeat or named responder has its own turn before we decide.
const emptyLastStep = `json_extract(a.data,'$.onCall.state')='running'
  AND json_extract(a.data,'$.onCall.outcome')<>?6
  AND json_extract(a.data,'$.onCall.step')=CASE json_extract(a.data,'$.onCall.policy.secondStep')
    WHEN 'direct' THEN json_array_length(a.data,'$.onCall.policy.waits')*(1+json_extract(a.data,'$.onCall.policy.repeatCount'))
    WHEN 'none' THEN 1
    ELSE 2+(json_extract(a.data,'$.onCall.policy.thirdStep') IS NOT NULL) END
  AND NOT EXISTS(SELECT 1 FROM json_each(a.data,'$.onCall.records') r
    WHERE json_extract(r.value,'$.contact.type') IN ('email','sms')
      AND (json_extract(r.value,'$.state')='pending' OR json_extract(r.value,'$.outcome') LIKE '%wait ended'))
  AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries d WHERE d.alert=a.id
    AND (d.status IN ('sending','sent','retry') OR d.detail IN (SELECT value FROM json_each(?5))))`;

const wait = 3 * 60_000;

/** Somebody holds or lowers this problem for now: whichever of its alerts they did it on, it covers them all. */
const quiet = (more = '') => `EXISTS(SELECT 1 FROM oc_alerts same, json_each(same.data,'$.quiet') q
  WHERE json_extract(same.data,'$.source') IS json_extract(a.data,'$.source') AND json_extract(same.data,'$.service') IS json_extract(a.data,'$.service')
    AND json_extract(same.data,'$.environment') IS json_extract(a.data,'$.environment') AND json_extract(same.data,'$.key') IS json_extract(a.data,'$.key')
    AND json_type(q.value,'$.ended')='null' AND julianday(json_extract(q.value,'$.until'))>julianday(?3)${more})`;

/** What a monitor outside Oncall must know, because no page can tell it: whether pages leave, and whether an alert is left alone.
 *
 * Late: a due page left for three minutes means the minute job has stopped, and one that was not taken for as long means that
 * the mail or text service has. A page whose person was told of the alert in the same step by another message waits for nobody,
 * and neither does the check of an answer that somebody gave.
 * Unanswered: everybody an urgent alert was to page has had their time, or its imported escalation was paused or changed
 * meanwhile, and nobody took it. With no matching rule, sender or assignee there can be an obligation but no
 * run at all. Give it three minutes from the urgency decision. Repeated signals must not restart the clock.
 * A stopped run is different from an absent one: keep deliberate stops quiet. */
export async function pageHealth(db: D1Database, now: number) {
  const before = now - wait;
  const row = await db.prepare(`SELECT
    EXISTS(SELECT 1 FROM oc_on_call_due WHERE due_at<=julianday(?1) AND due_at<>julianday(?4))
      OR EXISTS(SELECT 1 FROM oc_page_deliveries d JOIN oc_alerts a ON a.id=d.alert WHERE d.status='retry' AND d.revoked=0 AND d.created_at<=?2
        AND json_extract(a.data,'$.onCall.state') IN ('running','completed')
        AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries other WHERE other.alert=d.alert AND other.member=d.member AND other.step=d.step
          AND (other.status='sent' OR other.detail IN (SELECT value FROM json_each(?5))))
        AND NOT ${quiet(" AND json_extract(q.value,'$.mode')='hold'")}) AS late,
    EXISTS(SELECT 1 FROM oc_alerts a WHERE json_extract(a.data,'$.obligation.state')='recorded'
      AND json_extract(a.data,'$.state')='active' AND json_extract(a.data,'$.suppressed')=0
      AND COALESCE(json_extract(a.data,'$.urgency'),json_extract(a.data,'$.obligation.urgency'))='high'
      AND (
        (json_extract(a.data,'$.onCall.urgency')='high' AND json_extract(a.data,'$.onCall.outcome')<>?6
          AND (json_extract(a.data,'$.onCall.state')='completed' OR json_extract(a.data,'$.onCall.outcome')=?7))
        OR (((${noRun}) OR (${emptyLastStep}))
          AND julianday(COALESCE(json_extract(a.data,'$.onCall.startedAt'),json_extract(a.data,'$.urgencyHistory[#-1].at'),
            (SELECT json_extract(e.data,'$.acceptedAt') FROM oc_events e WHERE e.id=json_extract(a.data,'$.events[0]'))))<=julianday(?1))
      )
      AND COALESCE(json_extract(a.data,'$.coordination.state'),'') NOT IN ('acknowledged','closed')
      AND NOT EXISTS(SELECT 1 FROM oc_incidents i, json_each(i.data,'$.alerts') held
        WHERE held.value=a.id AND json_extract(i.data,'$.state')<>'declared')
      AND NOT EXISTS(SELECT 1 FROM oc_page_deliveries stopped WHERE stopped.alert=a.id AND stopped.detail=?8)
      AND NOT ${quiet()}) AS unanswered`)
    .bind(new Date(before).toISOString(), before, new Date(now).toISOString(), checkAnswerAt, JSON.stringify(told), tellingText, directGoneText, authorityEnded).first<{late: number; unanswered: number}>();
  return {pagesLate: !!row!.late, pagesUnanswered: !!row!.unanswered};
}
