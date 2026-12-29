import {shortTime} from '../reviews/time';
import type {DueWork, Readiness, ScheduledContact, UntimedPages} from './types';

function outlook(contact: ScheduledContact) {
 const {emailConfigured, textRelayConfigured, alertChecks, pageRechecks, responseEvents, sendingResponseEvents} = contact;
 const pages = contact.pages ?? contact.partialPages;
 const paging = emailConfigured || textRelayConfigured;
 const possible: string[] = [];
 if (emailConfigured && pages?.email.dueByNextMinute) possible.push('email pages');
 if (textRelayConfigured && pages?.text.dueByNextMinute) possible.push('owner texts');
 if (responseEvents?.dueByNextMinute) possible.push('response events');
 const summary: string[] = [];
 if (pageRechecks) {
  summary.push(`${pageRechecks} ${pageRechecks === 1 ? 'alert' : 'alerts'} may be checked again after a failed or skipped page.`);
  summary.push(paging ? 'The next run could page another responder early.' : 'Paging is off.');
 }
 if (possible.length) summary.push(`The next run may try ${new Intl.ListFormat('en').format(possible)}.`);
 if (!pages || !alertChecks || pageRechecks == null || !responseEvents || sendingResponseEvents == null) summary.push('Some queues are unknown.');
 if (pages?.email.dueNow === null) summary.push('Email retry timing is unknown.');
 if (pages?.text.dueNow === null) summary.push('Text retry timing is unknown.');
 if (paging && alertChecks?.dueByNextMinute) summary.push('Due alert checks could start pages.');
 if (pages?.email.sending || pages?.text.sending) summary.push('A page or owner notice is unresolved. Interrupted pages can return to the queue.');
 if (sendingResponseEvents) summary.push('A response event is unresolved.');
 if (emailConfigured && textRelayConfigured && pages?.email.pending) summary.push('Waiting mail could trigger a text to the owner.');
 if (summary.length) return summary.join(' ');
 if (pages?.email.dueByNextMinute || pages?.text.dueByNextMinute) return 'The pages due are on disabled channels. No response events are due.';
 return 'No waiting pages or response events are due by the next minute.';
}

function Sending({count}: {count?: number | null}) {
 return count ? <> · {count} marked sending, outcome unknown</> : null;
}

type ListedWork = (DueWork | UntimedPages) & {withAttempts?: number; sending?: number; retryable?: number};
function Work({work}: {work: ListedWork | null}) {
 if (!work) return <strong>Unknown</strong>;
 const {pending, dueNow, dueByNextMinute, withAttempts, sending, retryable} = work;
 return <>
  {retryable === undefined ? `${pending} waiting` : `${pending - retryable} queued · ${retryable} retryable`}
  {pending > 0 && <> · {dueNow === null ? <strong>Retry timing unknown</strong> : <>
    <strong>{dueNow} due now</strong>
    {dueByNextMinute > dueNow && <> · {dueByNextMinute - dueNow} more by the next minute</>}
    {pending > dueByNextMinute && <> · {pending - dueByNextMinute} later</>}
   </>}
   {withAttempts !== undefined && <> · {withAttempts} with prior attempts</>}
  </>}
  <Sending count={sending}/>
 </>;
}

export function ScheduledContactPanel({report, admin}: {report: Readiness; admin: boolean}) {
 const {emailConfigured, textRelayConfigured, alertChecks, pageRechecks, responseEvents, sendingResponseEvents, nextMinute} = report.scheduledContact;
 const pages = report.scheduledContact.pages ?? report.scheduledContact.partialPages;
 return <section className="panel padded readiness-scheduled" aria-labelledby="scheduled-title">
  <h2 id="scheduled-title">Next scheduled run</h2>
  <p><strong>{outlook(report.scheduledContact)}</strong> After an upgrade, the first run can pick up retries from the same store even if startup made no attempts.</p>
  <p>Work due through <time dateTime={nextMinute}>{shortTime(nextMinute)}</time>. The actual run time is unknown. New work or a late run can change the result.</p>
  <dl>
   <div><dt>Email pages · {emailConfigured ? 'Configured' : 'Off'}</dt><dd><Work work={pages?.email ?? null}/>{!emailConfigured && !!pages?.email.pending && '. No email attempts while off.'}</dd></div>
   <div><dt>Owner texts · {textRelayConfigured ? 'Relay configured' : 'Off'}</dt><dd><Work work={pages?.text ?? null}/>{!textRelayConfigured && !!pages?.text.pending && '. No text attempts while off.'}</dd></div>
   <div><dt>Authorized response events</dt><dd><Work work={responseEvents}/><Sending count={sendingResponseEvents}/>. Approved recipients can receive events even with paging off.</dd></div>
   <div><dt>Scheduled alert checks</dt><dd><Work work={alertChecks}/>.{' '}
    {pageRechecks == null ? <strong>Rechecks after failed or skipped pages are unknown. </strong>
     : !!pageRechecks && 'The same alert can be checked again before its scheduled time. '}
    A check can start pages or owner notices through configured channels, or just check for an answer.</dd></div>
  </dl>
  <p>Turning off email leaves owner texts unchanged. The run can skip due work after checking rules, permissions and limits. An attempt can fail. Sender acceptance cannot confirm delivery to a person.</p>
  <p>Open an alert in <a href="/alerts">Alerts</a> to check its page log. {admin ? <>Review response events in <a href="/settings/integrations#response-api">Integrations → Outbox</a>.</> : 'Ask an administrator to review individual response events.'}</p>
 </section>;
}
