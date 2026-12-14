import {fail, Fault, type State} from '../family/response-operations/domain';
import {runtimeBindings} from '../auth.server';
import {equalSignature, openCredential, sourceCustody} from '../changes/credentials';
import {rejectIntake, type IntakeDependencies} from './credentials';
import {isRecord} from './sanitize';
import type {IntakeSource} from '../intake/model';
import type {IntakeRequest} from './request';
import type {WebhookProvider, MonitoringResult} from './types';
import {webhookEvent} from './webhooks';

export async function sentryKey(c: any, source: IntakeSource) {
  if (!source.active) return '';
  const row = await c.env.DB.prepare('SELECT key_custody FROM oc_intake_credentials WHERE source=?').bind(source.id).first();
  return row?.key_custody ? openCredential(row.key_custody, runtimeBindings(c.env).SESSION_SECRET!, sourceCustody) : '';
}

export async function verifySentry(c: any, deps: IntakeDependencies, state: State, source: IntakeSource, signature: string) {
  if (!equalSignature(c.req.header('sentry-hook-signature') ?? '', signature)) {
    await rejectIntake(c, deps, state, source, 'sentry', 'Invalid Sentry signature');
    fail('Invalid Sentry signature', 401);
  }
}

export async function singleNotification(c: any, deps: IntakeDependencies, provider: WebhookProvider,
  configured: {source: IntakeSource; state: State; key: string}, request: IntakeRequest): Promise<MonitoringResult | null> {
  const {source, state, key} = configured;
  try {
    if (request.incomplete || !/^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? ''))
      fail('A complete JSON notification is required');
    const body = request.payload;
    if (isRecord(body)) {
      if (provider === 'cloudflare' && Object.keys(body).length === 1 &&
          body.text === 'Hello World! This is a test message sent from https://cloudflare.com. If you can see this, your webhook is configured properly.') return null;
      if (provider === 'pingdom' && Number.isSafeInteger(body.check_id) && typeof body.check_type === 'string' && body.description === 'test' &&
          body.long_description === 'This is a test message triggered by a user in My Pingdom') return null;
    }
    const event = await webhookEvent(provider, body, c.req.header('sentry-hook-resource'), key, state, source.id);
    return {events: [event], dropped: 0, truncated: event.truncated, diagnostics: []};
  } catch (error) {
    if (error instanceof Fault) await rejectIntake(c, deps, state, source, provider, error.message);
    throw error;
  }
}
