import {shortTime} from '../reviews/time';
import type {DueWork, Readiness, ScheduledContact} from './types';

function outlook(contact: ScheduledContact, eventSending: number | undefined) {
 const {emailConfigured, textRelayConfigured, pages, alertChecks, responseEvents} = contact;
 const possible: string[] = [];
 if (emailConfigured && pages?.email.dueByNextMinute) possible.push('email pages');
 if (textRelayConfigured && pages?.text.dueByNextMinute) possible.push('owner texts');
 if (responseEvents?.dueByNextMinute) possible.push('response events');
 const summary: string[] = [];
 if (possible.length) summary.push(`The next run may try ${new Intl.ListFormat('en').format(possible)}.`);
 if (!pages || !alertChecks || !responseEvents || eventSending === undefined) summary.push('Some queues are unknown.');
 if ((emailConfigured || textRelayConfigured) && alertChecks?.dueByNextMinute) summary.push('Due alert checks could start pages.');
 if (pages?.email.sending || pages?.text.sending) summary.push('A page or owner notice is unresolved. Interrupted pages can return to the queue.');
 if (eventSending) summary.push('A response event is unresolved.');
 if (emailConfigured && textRelayConfigured && pages?.email.pending) summary.push('Waiting mail could trigger a text to the owner.');
 if (summary.length) return summary.join(' ');
 if (pages?.email.dueByNextMinute || pages?.text.dueByNextMinute) return 'The pages due are on disabled channels. No response events are due.';
 return 'No waiting pages or response events are due by the next minute.';
}

function Work({work}: {work: (DueWork & {withAttempts?: number; sending?: number; retryable?: number}) | null}) {
 if (!work) return <strong>Unknown</strong>;
 const {pending, dueNow, dueByNextMinute, withAttempts, sending, retryable} = work;
 return <>
  {retryable === undefined ? `${pending} waiting` : `${pending - retryable} queued · ${retryable} retryable`}
  {pending > 0 && <> · <strong>{dueNow} due now</strong>
   {dueByNextMinute > dueNow && <> · {dueByNextMinute - dueNow} more by the next minute</>}
   {pending > dueByNextMinute && <> · {pending - dueByNextMinute} later</>}
   {withAttempts !== undefined && <> · {withAttempts} with prior attempts</>}
  </>}
  {!!sending && <> · {sending} marked sending, outcome unknown</>}
 </>;
}

export function ScheduledContactPanel({report, admin}: {report: Readiness; admin: boolean}) {
 const {emailConfigured, textRelayConfigured, pages, alertChecks, responseEvents, nextMinute} = report.scheduledContact;
 const sending = report.signals.find(row => row.id === 'delivery')?.values.sending;
 const eventSending = typeof sending === 'number' ? sending : undefined;
 return <section className="panel padded readiness-scheduled" aria-labelledby="scheduled-title">
  <h2 id="scheduled-title">Next scheduled run</h2>
  <p><strong>{outlook(report.scheduledContact, eventSending)}</strong> After an upgrade, the first run can pick up retries from the same store even if startup made no attempts.</p>
  <p>Work due through <time dateTime={nextMinute}>{shortTime(nextMinute)}</time>. The actual run time is unknown. New work or a late run can change the result.</p>
  <dl>
   <div><dt>Email pages · {emailConfigured ? 'Configured' : 'Off'}</dt><dd><Work work={pages?.email ?? null}/>{!emailConfigured && !!pages?.email.pending && '. No email attempts while off.'}</dd></div>
   <div><dt>Owner texts · {textRelayConfigured ? 'Relay configured' : 'Off'}</dt><dd><Work work={pages?.text ?? null}/>{!textRelayConfigured && !!pages?.text.pending && '. No text attempts while off.'}</dd></div>
   <div><dt>Authorized response events</dt><dd><Work work={responseEvents && {...responseEvents, sending:eventSending}}/>. Approved recipients can receive events even with paging off.</dd></div>
   <div><dt>Alert checks</dt><dd><Work work={alertChecks}/>. A check can start pages or owner notices through configured channels, or just check for an answer. A failed page can bring the next step forward.</dd></div>
  </dl>
  <p>Turning off email leaves owner texts unchanged. The run can skip due work after checking rules, permissions and limits. An attempt can fail. Sender acceptance cannot confirm delivery to a person.</p>
  <p>Open an alert in <a href="/alerts">Alerts</a> to check its page log. {admin ? <>Review response events in <a href="/settings/integrations#response-api">Integrations → Outbox</a>.</> : 'Ask an administrator to review individual response events.'}</p>
 </section>;
}
