import {untoldPages} from '../family/response-operations/on-call-notifications/waiting';
import type {DueWork, ScheduledContact, UntimedPages, WaitingPages} from './types';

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
 function totals(channel: string): WaitingPages | UntimedPages {
  const row = results.find(r => r.channel === channel);
  if (!row) return {pending:0, dueNow:0, dueByNextMinute:0, withAttempts:0, sending:0, oldestWaitingAt:null};
  const {pending, dueNow, dueByNextMinute, withAttempts, sending, oldest} = row;
  const counts = {pending, withAttempts, sending, oldestWaitingAt:oldest === null ? null : new Date(oldest).toISOString()};
  return row.invalid ? {...counts, dueNow:null, dueByNextMinute:null} : {...counts, dueNow, dueByNextMinute};
 }
 const email = totals('email'), text = totals('text');
 // Keep the complete pair null for existing readers. Unknown timing on one
 // channel does not erase the other channel or a known sending claim.
 return email.dueNow === null || text.dueNow === null ? {pages:null, partialPages:{email, text}} : {pages:{email, text}};
}

// Both counts must see the same row state. The two indexed selections share
// one SQLite statement, even if a claim changes queued to sending mid-report.
async function eventCounts(db: D1Database, now: string, next: string) {
 const row = await db.prepare(`SELECT COUNT(*) AS pending,
    COUNT(*) FILTER (WHERE julianday(json_extract(data,'$.due'))<=julianday(?1)) AS dueNow,
    COUNT(*) FILTER (WHERE julianday(json_extract(data,'$.due'))<=julianday(?2)) AS dueByNextMinute,
    COUNT(*) FILTER (WHERE json_extract(data,'$.attempts')>0) AS withAttempts,
    COUNT(*) FILTER (WHERE json_extract(data,'$.status')='failed') AS retryable,
    COUNT(*) FILTER (WHERE julianday(json_extract(data,'$.due')) IS NULL) AS invalid,
    (SELECT COUNT(*) FROM oc_api_outbox WHERE json_extract(data,'$.status')='sending') AS sendingResponseEvents
    FROM oc_api_outbox WHERE json_extract(data,'$.status') IN ('queued','failed')
    AND json_extract(data,'$.authorized')=1`)
  .bind(now, next).first<NonNullable<ScheduledContact['responseEvents']> & {invalid:number; sendingResponseEvents:number}>();
 if (!row) return {responseEvents:null, sendingResponseEvents:null};
 const {invalid, sendingResponseEvents, ...counts} = row;
 return {responseEvents:invalid ? null : counts, sendingResponseEvents};
}

// Read only the scheduler's candidate queues. A wake-up can just check an
// answer. Only the real run can recheck rules, consent, grants and limits.
export async function scheduledContact(db: D1Database, now: number, configured: {email:boolean; text:boolean}): Promise<ScheduledContact> {
 const next = (Math.floor(now / 60_000) + 1) * 60_000;
 const times = [new Date(now).toISOString(), new Date(next).toISOString()] as const;
 const [alertChecks, pageRechecks, pages, events] = await Promise.all([
  db.prepare(`SELECT COUNT(*) AS pending, COUNT(*) FILTER (WHERE due_at<=julianday(?1)) AS dueNow,
    COUNT(*) FILTER (WHERE due_at<=julianday(?2)) AS dueByNextMinute FROM oc_on_call_due
    HAVING COUNT(julianday(due_at))=COUNT(*)`)
   .bind(...times).first<DueWork>().catch(() => null),
  // These alerts can be checked before their saved deadline. Several failed
  // records can name one alert, which can also have an ordinary due check.
  untoldPages(db, next).then(rows => new Set(rows.map(row => row.alert)).size).catch(() => null),
  pageCounts(db, now, next).catch(() => ({pages:null})),
  eventCounts(db, ...times).catch(() => ({responseEvents:null, sendingResponseEvents:null})),
 ]);
 return {nextMinute:times[1], emailConfigured:configured.email, textRelayConfigured:configured.text, alertChecks, pageRechecks, ...pages, ...events};
}
