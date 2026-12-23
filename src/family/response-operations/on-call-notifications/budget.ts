import type {Bindings} from '../../../auth.server';
import {eligibility, type Claim} from './eligibility';

/** Hourly installation ceilings on billable pages, per channel. A real incident
 * pages its on-call people far below these; they bound what admitted intake can
 * make the installation spend at its mail provider and text relay. */
export const pageBudgets = {email: 500, sms: 100} as const;
export type PageChannel = keyof typeof pageBudgets;
/** Waiting pages leave a fifth of the hour to pages that are due for the first time. */
const ceiling = (channel: PageChannel, claim: Claim) => pageBudgets[channel] * (claim.waiting ? 4 : 5) / 5;

export const hour = (at: number) => Math.floor(at / 3_600_000);

// A conditional row change and its budget trigger are a single transaction.
// An interrupted caller can release by identity without guessing the bucket.
export async function reservePage(db: D1Database, env: Bindings, channel: PageChannel, claim: Claim, bucket: number) {
  const guard = eligibility(env, channel, claim);
  const result = await db.prepare(`UPDATE oc_page_deliveries AS d SET reserved_hour=?
    WHERE id=? AND attempts=? AND status='sending' AND EXISTS (${guard.sql})
    AND (reserved_hour=? OR NOT EXISTS(SELECT 1 FROM oc_page_budget WHERE channel=? AND hour=? AND used>=?)) RETURNING id`)
    .bind(bucket, claim.id, claim.attempt, ...guard.values, bucket, channel, bucket, ceiling(channel, claim)).first<string>('id');
  return result === claim.id;
}

/** An email page may still be owed after an unused start, so only a text is ended with it. */
export async function releaseUnused(db: D1Database, channel: PageChannel, claim: Claim) {
  await db.prepare(`UPDATE oc_page_deliveries SET revoked=max(revoked,?),reserved_hour=NULL
    WHERE id=? AND attempts=? AND status='sending' AND (revoked=0 OR reserved_hour IS NOT NULL)`)
    .bind(Number(channel === 'sms'), claim.id, claim.attempt).run();
}

export const budgetRefusal = (channel: PageChannel) =>
  `Installation ${channel === 'sms' ? 'text' : 'email'} page budget for this hour reached; not sent`;

/** Spent hours are history only; the sweep keeps the current and previous hour. */
export async function expirePageBudgets(db: D1Database, at: number) {
  // Avoid writing an audit transaction when nothing has expired.
  if (!await db.prepare('SELECT 1 FROM oc_page_budget WHERE hour<? LIMIT 1').bind(hour(at) - 1).first()) return;
  await db.prepare('DELETE FROM oc_page_budget WHERE hour<?').bind(hour(at) - 1).run();
}
