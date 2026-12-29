import type {DueWork, ScheduledContact, WaitingPages} from './types';

// Count retries for current channels separately from unresolved attempts,
// including owner notices. A sending claim can be interrupted before handoff.
async function pageCounts(db: D1Database, now: number, next: number) {
 const {results} = await db.prepare(`SELECT CASE WHEN id GLOB 'email:*' THEN 'email' ELSE 'text' END AS channel,
   COUNT(*) FILTER (WHERE status='retry') AS pending,
   COUNT(*) FILTER (WHERE status='retry' AND next_attempt<=?1) AS dueNow,
   COUNT(*) FILTER (WHERE status='retry' AND next_attempt<=?2) AS dueByNextMinute,
   COUNT(*) FILTER (WHERE status='retry' AND attempts>0) AS withAttempts,
   COUNT(*) FILTER (WHERE status='retry' AND typeof(next_attempt)<>'integer') AS invalid,
   COUNT(*) FILTER (WHERE status='sending') AS sending,
   MIN(created_at) FILTER (WHERE status='retry') AS oldest
   FROM oc_page_deliveries WHERE status IN ('retry','sending') AND (id GLOB 'email:*' OR id GLOB 'sms:*')
   AND (status='sending' OR (alert IS NOT NULL AND revoked=0)) GROUP BY channel`)
  .bind(now, next).all<Omit<WaitingPages,'oldestWaitingAt'> & {channel: string; invalid: number; oldest: number | null}>();
 if (results.some(row => row.invalid)) return null;
 function totals(channel: string): WaitingPages {
  const row = results.find(r => r.channel === channel);
  if (!row) return {pending:0, dueNow:0, dueByNextMinute:0, withAttempts:0, sending:0, oldestWaitingAt:null};
  const {pending, dueNow, dueByNextMinute, withAttempts, sending, oldest} = row;
  return {pending, dueNow, dueByNextMinute, withAttempts, sending, oldestWaitingAt:oldest === null ? null : new Date(oldest).toISOString()};
 }
 return {email:totals('email'), text:totals('text')};
}

// Read only the scheduler's candidate queues. A wake-up can just check an
// answer. Only the real run can recheck rules, consent, grants and limits.
export async function scheduledContact(db: D1Database, now: number, configured: {email:boolean; text:boolean}): Promise<ScheduledContact> {
 const next = (Math.floor(now / 60_000) + 1) * 60_000;
 const times = [new Date(now).toISOString(), new Date(next).toISOString()] as const;
 const [alertChecks, pages, responseEvents] = await Promise.all([
  db.prepare(`SELECT COUNT(*) AS pending, COUNT(*) FILTER (WHERE due_at<=julianday(?1)) AS dueNow,
    COUNT(*) FILTER (WHERE due_at<=julianday(?2)) AS dueByNextMinute FROM oc_on_call_due
    HAVING COUNT(julianday(due_at))=COUNT(*)`)
   .bind(...times).first<DueWork>().catch(() => null),
  pageCounts(db, now, next).catch(() => null),
  db.prepare(`SELECT COUNT(*) AS pending,
    COUNT(*) FILTER (WHERE julianday(json_extract(data,'$.due'))<=julianday(?1)) AS dueNow,
    COUNT(*) FILTER (WHERE julianday(json_extract(data,'$.due'))<=julianday(?2)) AS dueByNextMinute,
    COUNT(*) FILTER (WHERE json_extract(data,'$.attempts')>0) AS withAttempts,
    COUNT(*) FILTER (WHERE json_extract(data,'$.status')='failed') AS retryable
    FROM oc_api_outbox WHERE json_extract(data,'$.status') IN ('queued','failed')
    AND json_extract(data,'$.authorized')=1
    HAVING COUNT(julianday(json_extract(data,'$.due')))=COUNT(*)`)
   .bind(...times).first<NonNullable<ScheduledContact['responseEvents']>>().catch(() => null),
 ]);
 return {nextMinute:times[1], emailConfigured:configured.email, textRelayConfigured:configured.text, alertChecks, pages, responseEvents};
}
