import type {Bindings} from '../auth.server';
import {unknown} from './deliveries';

export const queuedText = 'Queued via relay';
export const missingOwnerPhone = 'Owner has not confirmed a mobile';
export const unavailableTexts = 'Texts not set up on the platform yet';
const refusedRecipient = 'Relay refused the recipient', refusedText = 'Text relay could not accept this page';
/** How the details of a text begin that the relay will not take however often it is asked. */
export const refusedTexts = [missingOwnerPhone, refusedRecipient, refusedText];

export function textRelay(env: Bindings) {
  if (!env.TEXT_RELAY_URL || !env.MAIL_API_KEY?.trim() || env.RER_DEMO === '1') return null;
  try {
    const url = new URL(env.TEXT_RELAY_URL);
    const local = env.AUTH_LOCAL === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) return null;
    return {url, key: env.MAIL_API_KEY.trim(), confirmAt: new URL('/account', url).href};
  } catch {
    return null;
  }
}

export type TextRelay = NonNullable<ReturnType<typeof textRelay>>;
/** How the detail begins of a text whose answer came too late for a gateway on the way: the relay may have taken it. */
export const lateAnswer = unknown.sms + ': its answer came too late';
/** `later`: the relay answered and did not take the text now. `unknown`: it gave no answer, so the text may have left. */
type TextResult = {status: 'sent' | 'refused' | 'later' | 'unknown'; detail: string; lastFour?: string; ref?: string; at?: number};

function retryTime(value: string | null, now: number) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value);
  const at = seconds ? now + Math.max(1, Number(value)) * 1000 : Date.parse(value);
  if (!seconds) {
    const utc = new Date(at).toUTCString();
    // HTTP-date permits IMF-fixdate and the two obsolete wire formats.
    const day = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][new Date(at).getUTCDay()];
    const legacy = day + ', ' + utc.slice(5,7) + '-' + utc.slice(8,11) + '-' + utc.slice(14);
    const ascii = utc.slice(0,3) + ' ' + utc.slice(8,11) + ' ' + utc.slice(5,7).replace(/^0/, ' ') + utc.slice(16,25) + ' ' + utc.slice(12,16);
    if (![utc, legacy, ascii].includes(value)) return null;
  }
  return Number.isFinite(at) && at <= 8.64e15 ? Math.max(at, now + 1000) : null;
}

/** The relay's own window, from invocation of the request. */
export const relayWindow = 8000;

/** `fetchPage` must bound the request by relayWindow from its own invocation. */
export async function relayText(relay: TextRelay, text: string, fetchPage: typeof fetch): Promise<TextResult> {
  let response: Response;
  try {
    response = await fetchPage(relay.url, {
      method: 'POST',
      headers: {'authorization': 'Bearer ' + relay.key, 'content-type': 'application/json'},
      body: JSON.stringify({text}),
      redirect: 'manual',
    });
  } catch {
    return {status: 'unknown', detail: unknown.sms};
  }
  const body = await response.json().catch(() => null) as {accepted?: boolean; queued?: boolean; to?: string; textId?: string; code?: string} | null;
  if (response.status === 202 && body?.accepted === true && body.queued === true) {
    const hint = typeof body.to === 'string' ? body.to.match(/^(?:…|\.\.\.)(\d{4})$/)?.[1] : undefined;
    const ref = typeof body.textId === 'string' && /^text-[a-z0-9-]{1,64}$/i.test(body.textId) ? body.textId : undefined;
    return {status: 'sent', detail: queuedText, lastFour: hint, ref};
  }
  if (response.ok) return {status: 'unknown', detail: unknown.sms};
  if (response.status === 409 && body?.code === 'business_text_owner_phone_required')
    return {status: 'refused', detail: `${missingOwnerPhone}: add it at ${relay.confirmAt}`};
  if (response.status === 403) return {status: 'refused', detail: refusedRecipient};
  if (response.status === 503 && body?.code === 'managed_text_unavailable') return {status: 'later', detail: unavailableTexts};
  if (response.status === 429) {
    const at = retryTime(response.headers.get('Retry-After'), Date.now());
    return at === null ? {status: 'later', detail: 'The text relay takes no more texts for now (HTTP 429)'} : {status: 'later', detail: `Limited until ${new Date(at).toISOString()}`, at};
  }
  if (response.status === 504 || response.status === 524) return {status: 'unknown', detail: `${lateAnswer} (HTTP ${response.status})`};
  if (response.status === 408 || response.status >= 500) return {status: 'later', detail: `The text relay answered with an error (HTTP ${response.status})`};
  return {status: 'refused', detail: `${refusedText} (HTTP ${response.status})`};
}
