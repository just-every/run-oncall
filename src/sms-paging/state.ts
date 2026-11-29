import type {Bindings} from '../auth.server';
import {pagingMailMode} from '../mail.server.mjs';
import {senderConfigured} from './twilio';
import type {SmsPaging} from './words';

/**
 * Paging channels configured on the Worker and the rotas an administrator switched on for SMS.
 * Readiness and GET /api/paging/sms share this state.
 */
export async function smsPaging(db: D1Database, env: Bindings): Promise<SmsPaging> {
  const rows = await db.prepare('SELECT schedule,enabled FROM oc_paging_schedules').all<{schedule: string; enabled: number}>();
  return {configured: senderConfigured(env), schedules: Object.fromEntries(rows.results.map(row => [row.schedule, row.enabled === 1])), email: pagingMailMode(env)};
}
