import type {Bindings} from '../auth.server';
import {pagingMailMode} from '../mail.server.mjs';
import {missingOwnerPhone, queuedText, textRelay, unavailableTexts} from './text-relay';
import type {PagingChannels} from './words';

export function pagingInputs(env: Bindings) {
  return {email: Boolean(pagingMailMode(env)), text: Boolean(textRelay(env))};
}

/** The relay currently reports readiness when accepting or refusing a page. Reading health never sends one. */
export async function readPagingChannels(db: D1Database, env: Bindings): Promise<PagingChannels> {
  const email = pagingMailMode(env), relay = textRelay(env);
  if (!relay) return {email, text: 'not-configured'};
  const last = await db.prepare(`SELECT detail FROM oc_page_deliveries
    WHERE id GLOB 'sms:*' AND (detail=? OR detail LIKE ? OR detail=?)
    ORDER BY updated_at DESC, rowid DESC LIMIT 1`)
    .bind(queuedText, missingOwnerPhone + ':%', unavailableTexts).first<string>('detail');
  if (last === unavailableTexts) return {email, text: 'unavailable'};
  if (last?.startsWith(missingOwnerPhone)) return {email, text: 'owner-phone-required', confirmAt: relay.confirmAt};
  return {email, text: last === queuedText ? 'on' : 'unverified'};
}

// Configuration alone says nothing about permission, readiness or past pages.
// In particular, never infer text readiness from another service's last page.
export function pagingConfiguration(env: Bindings) {
  const email = pagingMailMode(env)
  const text = textRelay(env) ? 'owner' : null
  return { paging: email || text ? 'CONFIGURED' : 'OFF', pagingConfiguration: { email, text } }
}
