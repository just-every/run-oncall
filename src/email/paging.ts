import type {Service} from '../family/response-operations/domain';
import type {EmailRule, EmailVersion} from './types';

export type EmailPaging = {urgency: 'high' | 'low' | 'mixed' | 'none'; closesAlerts: boolean; explanation: string};

/** Which urgencies a service can give a severity, at any hour. */
function urgencies(service: Pick<Service, 'urgencyRules'>, severity: NonNullable<EmailRule['severity']>) {
  const rule = service.urgencyRules?.at(-1);
  if (rule?.mode === 'support-hours') return [rule.inside, rule.outside];
  if (rule?.mode === 'high' || rule?.mode === 'low') return [rule.mode];
  return [severity === 'critical' ? 'high' : 'low'];
}

/** What mail to an address does to the people on call, in the words the owner and an agent both read. */
export function emailPaging(version: Pick<EmailVersion, 'mode' | 'fallback' | 'rules'>, service: Pick<Service, 'urgencyRules'>): EmailPaging {
  const triggers = version.rules.filter(rule => rule.action === 'trigger');
  const opened = triggers.flatMap(rule => rule.urgency ? [rule.urgency] : urgencies(service, rule.severity ?? 'warning'));
  if (version.mode !== 'custom' || version.fallback === 'subject') opened.push(...urgencies(service, 'warning'));
  const urgency = !opened.length ? 'none' : opened.every(value => value === 'high') ? 'high' : opened.every(value => value === 'low') ? 'low' : 'mixed';
  const closesAlerts = version.rules.some(rule => rule.action === 'resolve');
  const change = 'To page for it, choose Custom rules under Rules and add a Trigger rule with urgency high.';
  const explanation = {
    none: 'Mail to this address opens no alert and pages nobody: every message is held for review.',
    high: 'Mail to this address opens a high-urgency alert, which can page the people on call for the service.',
    low: `Mail to this address does not page the people on call. It opens a low-urgency alert, which reaches only a person who has a notification rule for low urgency. ${change}`,
    mixed: `Some mail to this address opens a high-urgency alert, which can page the people on call. The rest opens a low-urgency alert, which reaches only a person who has a notification rule for low urgency. ${change}`,
  }[urgency];
  return {urgency, closesAlerts, explanation: closesAlerts || urgency === 'none' ? explanation
    : `${explanation} No rule closes an alert, so an “OK” or “resolved” mail counts as another alarm. Add a Resolve rule for it.`};
}
