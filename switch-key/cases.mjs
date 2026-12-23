// The invented month, case by case, written by hand. All times are UTC.
// London is UTC+1 until 25 October 01:00 UTC, then UTC. New York is UTC-4 until 1 November 06:00 UTC, then UTC-5.
// A case: what the monitor sent, and what people did in the old service.
//   acks      [person, time]            the first stops the paging; a later one follows `unacks`
//   end       ['monitor', time]         the monitor sent resolve
//             [person, time]            a person resolved it in the old service; the monitor sent nothing
//             ['timeout', time]         the old service closed it by itself
//   more      [time, action, severity]  further monitor events with the same key
//   storm     [count, seconds apart]    alerts with their own keys, one fault
//   raised    time                      the old service raised the open incident to high urgency
//   unacks    [time, reason]            the old service took the acknowledgement back
//   manual    the person who raised it in the old service; no monitor was involved
//   stamp     what the monitor put in payload.timestamp when it is not plain UTC
const month = (day, time) => `2026-${day}T${time}Z`;
const c = (id, service, severity, title, day, time, rest = {}) => ({id, service, severity, title, at: month(day, time), key: rest.key ?? id.toLowerCase(), ...rest});
const t = month;

export const cases = [
  // Week 1. Primary Ravi, backup Marta.
  c('C01', 'web-app', 'warning', 'Checkout page slower than 2 s', '10-12', '10:14:20', {end: ['monitor', t('10-12', '10:31:00')]}),
  c('C02', 'public-api', 'critical', 'Public API error rate 12%', '10-13', '13:05:10', {acks: [['ravi', t('10-13', '13:07:40')]], end: ['monitor', t('10-13', '13:28:00')]}),
  c('C03', 'public-api', 'critical', 'Public API latency above 5 s', '10-13', '15:20:35', {acks: [['ravi', t('10-13', '15:20:51')]], end: ['monitor', t('10-13', '15:41:00')],
    trap: 'Acknowledged 16 seconds after it began, before Oncall’s first page can leave'}),
  c('C04', 'billing-jobs', 'warning', 'Card retry job behind schedule', '10-14', '02:12:00', {end: ['monitor', t('10-14', '03:40:00')],
    trap: 'Low urgency at night'}),
  c('C05', 'reports', 'error', 'PDF export failing', '10-14', '09:40:15', {acks: [['ravi', t('10-14', '09:43:00')]], end: ['monitor', t('10-14', '10:12:00')]}),
  c('C06', 'billing-jobs', 'error', 'Invoice run failed', '10-14', '16:10:05', {acks: [['ravi', t('10-14', '16:12:10')], ['ravi', t('10-14', '18:14:20')]], unacks: [[t('10-14', '18:12:10'), 'snooze']], end: ['ravi', t('10-14', '19:05:00')],
    trap: 'Snoozed for two hours in the old service, which then called again'}),
  c('C07', 'public-api', 'critical', 'Public API returning 5xx', '10-15', '09:10:00', {key: 'api-5xx', acks: [['ravi', t('10-15', '09:12:00')]], end: ['ravi', t('10-15', '09:34:00')]}),
  c('C08', 'public-api', 'critical', 'Public API returning 5xx', '10-15', '13:25:30', {key: 'api-5xx', acks: [['ravi', t('10-15', '13:27:45')]], end: ['ravi', t('10-15', '13:50:00')],
    trap: 'The same alarm key fires again after a person, not the monitor, closed the first one'}),
  c('C09', 'database', 'critical', 'Database primary not accepting writes', '10-15', '21:47:05', {acks: [['lena', t('10-15', '21:49:30')]], end: ['monitor', t('10-15', '22:20:00')],
    trap: 'The person on call is there by override'}),
  c('C10', 'database', 'critical', 'Database connections at limit', '10-16', '07:57:10', {acks: [['marta', t('10-16', '08:04:40')]], end: ['monitor', t('10-16', '08:21:00')],
    trap: 'Begins three minutes before an override ends and escalates after it'}),
  c('C11', 'web-app', 'error', 'Sign-in page failing for some users', '10-16', '14:22:00', {acks: [['ravi', t('10-16', '14:25:30')]], end: ['monitor', t('10-16', '14:58:00')]}),
  c('C12', 'billing-jobs', 'warning', 'Card retry job behind schedule', '10-17', '01:15:00', {end: ['monitor', t('10-17', '02:05:00')], stamp: '2026-10-17 02:15:00',
    trap: 'The monitor’s own timestamp has no zone; the old service took it as an ordinary low warning'}),
  c('C13', 'database', 'critical', 'Database disk controller fault', '10-18', '03:11:05', {storm: [20, 15], acks: [['ravi', t('10-18', '03:14:30')]], end: ['monitor', t('10-18', '03:52:00')],
    trap: 'Twenty alerts for one fault, grouped into one incident by the old service'}),
  // Week 2. Primary Marta, backup Jonas, from 08:00 UTC on the 19th.
  c('C14', 'public-api', 'critical', 'Public API error rate 30%', '10-19', '07:58:30', {acks: [['jonas', t('10-19', '08:06:00')]], end: ['monitor', t('10-19', '08:31:00')],
    trap: 'Raised 90 seconds before the Monday handover, escalated after it'}),
  c('C15', 'web-app', 'error', 'Sign-in page failing for some users', '10-19', '08:00:00', {acks: [['marta', t('10-19', '08:02:30')]], end: ['monitor', t('10-19', '08:20:00')],
    trap: 'Raised at the exact second of the handover'}),
  c('C16', 'public-api', 'critical', 'Public API error rate 9%', '10-19', '19:15:20', {acks: [['marta', t('10-19', '19:20:16')]], end: ['monitor', t('10-19', '19:44:00')],
    trap: 'Acknowledged four seconds before escalation'}),
  c('C17', 'public-api', 'critical', 'Public API latency above 5 s', '10-20', '05:40:10', {acks: [['marta', t('10-20', '05:45:22')]], end: ['monitor', t('10-20', '06:10:00')],
    trap: 'Acknowledged twelve seconds after escalation, before Oncall’s next minute'}),
  c('C18', 'billing-jobs', 'error', 'Payment provider refusing requests', '10-20', '11:02:00', {acks: [['marta', t('10-20', '11:04:10')]], end: ['monitor', t('10-20', '11:47:00')]}),
  c('C19', 'public-api', 'critical', 'Public API down', '10-20', '22:30:15', {acks: [['jonas', t('10-20', '22:37:50')]], end: ['monitor', t('10-20', '23:02:00')],
    trap: 'Acknowledged by Jonas Berg, who has since left the company'}),
  c('C20', 'web-app', 'error', 'Form editor will not save', '10-21', '14:33:00', {acks: [['tom', t('10-21', '14:35:10')]], end: ['monitor', t('10-21', '15:01:00')],
    trap: 'The person on call is on holiday; the cover’s only urgent channel is a phone call'}),
  c('C21', 'web-app', 'warning', 'Image uploads slow', '10-22', '10:20:00', {end: ['monitor', t('10-22', '10:44:00')]}),
  c('C22', 'reports', 'error', 'Scheduled reports not sent', '10-22', '18:00:20', {raised: t('10-23', '08:00:00'), acks: [['tom', t('10-23', '08:06:00')]], end: ['tom', t('10-23', '08:40:00')],
    trap: 'Low out of hours, raised to high by the old service when support hours began'}),
  c('C23', 'legacy', 'critical', 'Legacy importer stopped', '10-23', '03:20:00', {acks: [['tom', t('10-23', '03:24:00')]], end: ['monitor', t('10-23', '03:49:00')],
    trap: 'The service has no counterpart in Oncall'}),
  c('C24', 'database', 'critical', 'Database replica lost', '10-23', '21:05:30', {acks: [['tom', t('10-23', '21:12:00')]], end: ['monitor', t('10-23', '21:40:00')],
    trap: 'One person is primary by override and backup by rota at once, and only a phone call reaches him urgently'}),
  c('C25', 'billing-jobs', 'warning', 'Tax rates file not refreshed', '10-24', '12:00:10', {end: ['timeout', t('10-24', '16:00:10')],
    trap: 'The old service closed it by itself after four hours while the fault went on'}),
  c('C26', 'database', 'critical', 'Database connections at limit', '10-25', '01:20:00', {acks: [['marta', t('10-25', '01:23:00')]], end: ['monitor', t('10-25', '01:55:00')],
    trap: 'In the repeated hour of the London clock change'}),
  c('C27', 'public-api', 'critical', 'Public API error rate 15%', '10-26', '08:30:00', {acks: [['marta', t('10-26', '08:33:00')]], end: ['monitor', t('10-26', '08:57:00')],
    trap: 'The Monday handover is now 09:00 UTC, not 08:00; and New York has not changed its clocks yet'}),
  // Week 3. Primary Tom, backup Lena, from 09:00 UTC on the 26th.
  c('C28', 'web-app', 'warning', 'Checkout page slower than 2 s', '10-27', '10:10:00', {end: ['monitor', t('10-27', '10:26:00')]}),
  c('C29', 'public-api', 'critical', 'Public API error rate 21%', '10-27', '16:45:00', {acks: [['tom', t('10-27', '16:46:30')]], end: ['monitor', t('10-27', '17:09:00')],
    trap: 'The old service reached the primary by phone call, a channel Oncall does not have'}),
  c('C30', 'billing-jobs', 'error', 'Payment queue depth flapping', '10-29', '02:50:00', {end: ['monitor', t('10-29', '02:52:30')], key: 'queue-depth',
    trap: 'Flaps three times in thirteen minutes: first'}),
  c('C31', 'billing-jobs', 'error', 'Payment queue depth flapping', '10-29', '02:56:00', {end: ['monitor', t('10-29', '02:58:40')], key: 'queue-depth',
    trap: 'Flaps three times in thirteen minutes: second'}),
  c('C32', 'billing-jobs', 'error', 'Payment queue depth flapping', '10-29', '03:01:00', {end: ['monitor', t('10-29', '03:03:20')], key: 'queue-depth',
    trap: 'Flaps three times in thirteen minutes: third'}),
  c('C33', 'web-app', 'warning', 'Form submissions waiting in queue', '10-29', '15:00:00', {acks: [['tom', t('10-30', '10:05:00')]], end: ['tom', t('10-30', '10:20:00')],
    trap: 'A low warning nobody answered for nineteen hours, and it mattered: answers arrived a day late'}),
  c('C34', 'web-app', 'error', 'Help pages not loading', '10-31', '04:00:00', {end: ['monitor', t('10-31', '04:38:00')],
    trap: 'Nobody answered; the old service called everybody and began again'}),
  c('C35', 'billing-jobs', 'warning', 'Nightly invoice run late', '11-01', '05:30:00', {end: ['monitor', t('11-01', '05:50:00')],
    trap: '01:30 in the old account’s zone, before New York’s clocks went back'}),
  c('C36', 'billing-jobs', 'error', 'Nightly invoice run late', '11-01', '06:30:00', {acks: [['tom', t('11-01', '06:33:00')]], end: ['monitor', t('11-01', '07:10:00')],
    trap: '01:30 again in the old account’s zone, one hour later'}),
  c('C37', 'public-api', 'critical', 'Public API error rate 18%', '11-02', '08:59:50', {acks: [['ravi', t('11-02', '09:06:20')]], end: ['monitor', t('11-02', '09:30:00')],
    trap: 'Raised ten seconds before the handover, first page due after it'}),
  // Week 4. Primary Lena, backup Ravi, from 09:00 UTC on the 2nd.
  c('C38', 'web-app', 'error', 'Form editor will not save', '11-02', '14:10:00', {acks: [['lena', t('11-02', '14:13:00')]], end: ['monitor', t('11-02', '14:40:00')]}),
  c('C39', 'public-api', 'critical', 'Public API health check missed', '11-02', '17:25:10', {end: ['monitor', t('11-02', '17:25:45')],
    trap: 'Cured itself after 35 seconds'}),
  c('C40', 'web-app', 'warning', 'Checkout errors rising', '11-03', '11:11:00', {more: [[t('11-03', '11:31:00'), 'trigger', 'critical']], raised: t('11-03', '11:31:00'), acks: [['lena', t('11-03', '11:33:10')]], end: ['monitor', t('11-03', '11:58:00')],
    trap: 'Began low and became critical twenty minutes later under the same key'}),
  c('C41', 'public-api', 'critical', 'Public API error rate 11%', '11-03', '19:45:00', {acks: [['lena', t('11-03', '19:47:00')], ['lena', t('11-03', '20:19:00')]], unacks: [[t('11-03', '20:17:00'), 'timeout']], end: ['monitor', t('11-03', '20:44:00')],
    trap: 'Acknowledged and then forgotten; the old service took the acknowledgement back after thirty minutes'}),
  c('C42', 'database', 'critical', 'Database primary not accepting writes', '11-04', '01:35:00', {acks: [['ines', t('11-04', '01:52:00')]], end: ['monitor', t('11-04', '02:25:00')],
    trap: 'Neither primary nor backup answers; the old service had a third level'}),
  c('C43', 'legacy', 'warning', 'Legacy importer slow', '11-04', '10:20:00', {end: ['monitor', t('11-04', '10:55:00')],
    trap: 'The service has no counterpart in Oncall, and this time it was only a warning'}),
  c('C44', 'reports', 'error', 'PDF export failing', '11-04', '15:30:00', {acks: [['lena', t('11-04', '15:34:00')]], end: ['monitor', t('11-04', '16:02:00')]}),
  c('C45', 'billing-jobs', 'warning', 'Card retry job behind schedule', '11-05', '12:05:00', {end: ['monitor', t('11-05', '12:08:40')]}),
  c('C46', 'database', 'critical', 'Database replica behind', '11-06', '00:05:00', {before: [[t('11-05', '23:50:00'), 'trigger', 'critical']], acks: [['lena', t('11-06', '00:08:00')]], end: ['monitor', t('11-06', '00:40:00')],
    trap: 'Began inside a maintenance window and was still there after it; the export knows only the second signal'}),
  c('C47', 'web-app', 'warning', 'Image uploads slow', '11-06', '11:00:00', {end: ['monitor', t('11-06', '11:21:00')]}),
  c('C48', 'public-api', 'critical', 'Public API error rate 14%', '11-07', '13:20:00', {acks: [['marta', t('11-07', '13:22:00')]], end: ['monitor', t('11-07', '13:55:00')],
    trap: 'Primary on holiday, and in Oncall nobody was put in her place'}),
  c('C49', 'web-app', 'warning', 'Checkout page slower than 2 s', '11-08', '04:05:00', {end: ['monitor', t('11-08', '04:50:00')],
    trap: 'Low urgency at night, with the primary on holiday and no cover entered in Oncall'}),
  c('C50', 'public-api', 'critical', 'Public API latency above 5 s', '11-06', '15:15:00', {more: [[t('11-06', '15:16:00'), 'trigger', 'critical'], [t('11-06', '15:17:00'), 'trigger', 'critical'], [t('11-06', '15:18:00'), 'trigger', 'critical']], acks: [['lena', t('11-06', '15:18:30')]], end: ['monitor', t('11-06', '15:40:00')],
    trap: 'The monitor repeats the same alarm every minute while it is open'}),
  // Week 5. Primary Noor, backup Ravi, from 09:00 UTC on the 9th; the rota was written anew that morning.
  c('C51', 'web-app', 'error', 'Sign-in page failing for some users', '11-09', '10:30:00', {acks: [['noor', t('11-09', '10:31:30')]], end: ['monitor', t('11-09', '10:58:00')],
    trap: 'The new primary’s email rule waits seven minutes; the escalation comes after five'}),
  c('C52', 'billing-jobs', 'warning', 'Card retry job behind schedule', '11-10', '09:15:00', {end: ['monitor', t('11-10', '09:31:00')]}),
  c('C53', 'web-app', 'warning', 'Image uploads slow', '11-11', '12:00:00', {end: ['monitor', t('11-11', '12:18:00')]}),
  c('C54', 'database', 'critical', 'Database primary not accepting writes', '11-10', '14:05:20', {acks: [['noor', t('11-10', '14:07:00')]], end: ['monitor', t('11-10', '14:33:00')],
    trap: 'The maintenance window on this service ended four days ago'}),
  c('C55', 'web-app', 'warning', 'Customer asks why exports are wrong', '10-28', '15:02:00', {manual: 'marta', urgency: 'high', acks: [['tom', t('10-28', '15:04:00')]], end: ['tom', t('10-28', '15:50:00')],
    trap: 'Raised by a person in the old service; there is no alert behind it'}),
  // Ordinary days.
  c('C56', 'web-app', 'error', 'Template gallery empty', '10-12', '15:30:25', {acks: [['ravi', t('10-12', '15:33:00')]], end: ['monitor', t('10-12', '15:52:00')]}),
  c('C57', 'billing-jobs', 'warning', 'Receipts sent late', '10-16', '10:05:40', {end: ['monitor', t('10-16', '10:09:10')]}),
  c('C58', 'web-app', 'warning', 'Image uploads slow', '10-19', '13:20:15', {end: ['monitor', t('10-19', '13:41:00')]}),
  c('C59', 'web-app', 'error', 'Template gallery empty', '10-20', '15:10:30', {acks: [['marta', t('10-20', '15:12:45')]], end: ['monitor', t('10-20', '15:36:00')]}),
  c('C60', 'billing-jobs', 'warning', 'Receipts sent late', '10-21', '09:15:20', {end: ['monitor', t('10-21', '09:18:30')]}),
  c('C61', 'web-app', 'warning', 'Checkout page slower than 2 s', '10-26', '14:00:35', {end: ['monitor', t('10-26', '14:04:10')]}),
  c('C62', 'billing-jobs', 'warning', 'Card retry job behind schedule', '10-28', '11:30:10', {end: ['monitor', t('10-28', '11:50:00')]}),
  c('C63', 'web-app', 'warning', 'Image uploads slow', '10-30', '13:40:45', {end: ['monitor', t('10-30', '13:58:00')]}),
  c('C64', 'reports', 'error', 'Scheduled reports not sent', '11-02', '16:05:15', {acks: [['lena', t('11-02', '16:08:00')]], end: ['monitor', t('11-02', '16:31:00')]}),
  c('C65', 'billing-jobs', 'error', 'Payment provider refusing requests', '11-03', '08:30:20', {acks: [['lena', t('11-03', '08:33:00')]], end: ['monitor', t('11-03', '09:02:00')]}),
  c('C66', 'web-app', 'error', 'Template gallery empty', '11-05', '09:50:40', {acks: [['lena', t('11-05', '09:53:30')]], end: ['monitor', t('11-05', '10:11:00')]}),
  c('C67', 'web-app', 'warning', 'Checkout page slower than 2 s', '11-10', '16:20:10', {end: ['monitor', t('11-10', '16:39:00')]}),
  c('C68', 'billing-jobs', 'warning', 'Receipts sent late', '11-11', '09:20:30', {end: ['monitor', t('11-11', '09:23:50')]}),
].sort((a, b) => a.at.localeCompare(b.at));

/** The second history: a company with almost nothing to go by. */
export const few = [
  c('N1', 'web-app', 'error', 'Template gallery empty', '10-13', '10:05:30', {number: 7, acks: [['ravi', t('10-13', '10:07:50')]], end: ['monitor', t('10-13', '10:29:00')]}),
  c('N2', 'billing-jobs', 'warning', 'Receipts sent late', '10-14', '15:30:10', {number: 8, end: ['monitor', t('10-14', '15:33:40')]}),
];

export const minute = 60_000;
/** Every signal of a case in order: [time, action, severity, key]. `before` signals are absent from the old service's export. */
export function signals(item) {
  if (item.manual) return [];
  const keys = item.storm ? Array.from({length: item.storm[0]}, (_, n) => `${item.key}-${n + 1}`) : [item.key];
  const list = [...(item.before ?? []).map(([at, action, severity]) => ({at, action, severity, key: item.key})),
    ...keys.map((key, n) => ({at: new Date(Date.parse(item.at) + n * (item.storm?.[1] ?? 0) * 1000).toISOString().replace('.000', ''), action: 'trigger', severity: item.severity, key})),
    ...(item.more ?? []).map(([at, action, severity]) => ({at, action, severity, key: item.key}))];
  if (item.end[0] === 'monitor') for (const key of keys) list.push({at: item.end[1], action: 'resolve', key});
  return list;
}
