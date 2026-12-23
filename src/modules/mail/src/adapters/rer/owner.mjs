import { createMailSender } from '../../sender.mjs';
import { MailValidationError } from '../../core/errors.mjs';
import { parseAddress, validateConfig } from '../../core/validation.mjs';
import { requestProvider, sendResult } from '../../core/transport.mjs';

// Business paging asks about one exact mailbox. The relay credential selects
// the Business. This does not widen the owner-only authentication adapter.
export async function checkBusinessEmail(config, to) {
  return await businessEmailAnswer(config, to) === true;
}

/** true or false is the Business's answer. null means it gave none: no connection, a limit or a fault on its side. */
export async function businessEmailAnswer(config, to) {
  try {
    validateConfig(config);
    if (config.provider !== 'rer' || parseAddress(to).email.toLowerCase() !== to) return false;
    const response = await requestProvider(new URL('reach', config.relayUrl), {
      method: 'POST', redirect: 'error',
      headers: {Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json'},
      body: JSON.stringify({to}),
    }, {timeoutMilliseconds: 5000});
    if (!response || response.status === 429 || response.status >= 500) return null;
    if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) return false;
    // JSON.parse keeps the last duplicate field. The one-boolean reply
    // cannot contain a comma, even when the field name uses JSON escapes.
    const raw = await response.text().catch(() => null);
    if (raw === null) return null;
    if (raw.includes(',')) return false;
    let body;
    try { body = JSON.parse(raw); } catch { return null; } // broken off half way
    return body?.reachable === true && Object.keys(body).length === 1;
  } catch { return false; }
}

/** Owner-only Business relay. The owner and relay URL come from trusted deployment settings. */
export function createOwnerRelaySender({ ownerEmail, relayUrl, apiKey }, dependencies) {
  return {
    async send(message) {
      let result, detail;
      try {
        const owner = parseAddress(ownerEmail).email.toLowerCase();
        const { to } = message;
        if (!Array.isArray(to) || to.length !== 1 || parseAddress(to[0]).email.toLowerCase() !== owner) {
          result = sendResult('rer', 'rejected', null, 'rer_owner_recipient_required');
        } else {
          const sender = createMailSender({ provider: 'rer', mode: 'production', relayUrl, apiKey }, dependencies);
          // Only the trusted mailbox can reach the transport, even if the caller changes its array.
          result = await sender.send({ ...message, to: [owner] });
        }
      } catch (error) {
        if (error instanceof MailValidationError && error.code === 'unsupported_provider_setting') {
          detail = error.message;
          result = sendResult('rer', 'rejected', null, error.code);
        } else {
          result = sendResult('rer', 'rejected', null, 'invalid_owner_relay_input');
        }
      }
      if (result.status !== 'accepted') console.warn('Owner mail relay failed', result.code, ...(detail ? [detail] : []));
      return result;
    },
  };
}
