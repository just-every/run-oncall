/** Hourly installation ceilings on billable pages, per channel. A real incident
 * pages its on-call people far below these; they bound what admitted intake can
 * make the installation spend at its mail provider and text relay. */
export const pageBudgets = {email: 500, sms: 100} as const;
export type PageChannel = keyof typeof pageBudgets;

const hour = (at: number) => Math.floor(at / 3_600_000);

/** Reserve one page against the channel's budget for this hour. False: the budget refuses it. */
export async function reservePage(db: D1Database, channel: PageChannel, at: number) {
  const reserved = await db.prepare(`INSERT INTO oc_page_budget(channel,hour,used) VALUES(?,?,1)
    ON CONFLICT(channel,hour) DO UPDATE SET used=used+1 WHERE used<? RETURNING used`)
    .bind(channel, hour(at), pageBudgets[channel]).first<{used: number}>();
  return reserved !== null;
}

export const budgetRefusal = (channel: PageChannel) =>
  `Installation ${channel === 'sms' ? 'text' : 'email'} page budget for this hour reached; not sent`;

/** Spent hours are history only; the sweep keeps the current and previous hour. */
export async function expirePageBudgets(db: D1Database, at: number) {
  // Avoid writing an audit transaction when nothing has expired.
  if (!await db.prepare('SELECT 1 FROM oc_page_budget WHERE hour<? LIMIT 1').bind(hour(at) - 1).first()) return;
  await db.prepare('DELETE FROM oc_page_budget WHERE hour<?').bind(hour(at) - 1).run();
}
