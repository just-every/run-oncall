import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {RunPage} from './run-pages';
import {isUnknown} from './deliveries';
import {shortTime} from '../reviews/time';
import {told} from '../family/response-operations/on-call-notifications/together';

function PageOutcome({page}: {page: RunPage}) {
  if (page.confirmAt) return <>Owner has not confirmed a mobile. <a href={page.confirmAt}>Confirm it in Account</a>.</>;
  if (page.status === 'retry' && !page.attempts) return <>Not sent yet: {page.detail}</>;
  const next = new Date(page.nextAttempt).toISOString(), time = <time dateTime={next}>{shortTime(next)}</time>;
  if (page.status === 'retry' && page.channel === 'email') return <>{isUnknown(page.detail) ? 'The mail service did not confirm this page, so it may not have arrived' : page.detail}. Sent again from {time} until somebody answers this alert</>;
  if (page.status === 'retry') return <>Limited until {time}. One retry scheduled.</>;
  return ({
    sent: page.detail ?? 'Sent', sending: 'Sending', failed: `Failed: ${page.detail}`,
    skipped: page.detail?.startsWith('owner-only mail:') ? page.detail : `Not sent: ${page.detail}`,
  })[page.status];
}

/** One log line per page Oncall sent, tried or could not send for this alert, after the people no page has reached. */
export function PageLog({alert, revision, names}: {alert: string; revision?: number; names: Record<string, string>}) {
  const [view, setView] = useState<{alert: string; running: boolean; pages: RunPage[]; nobodyReached: string | null}>();
  useEffect(() => {
    let live = true;
    request('/api/on-call/notifications?alert=' + encodeURIComponent(alert)).then(value => {
      if (live) setView({alert, running: value.runs[0]?.state === 'running', pages: value.runs[0]?.pages ?? [], nobodyReached: value.runs[0]?.nobodyReached ?? null});
    }, () => {});
    return () => {live = false;};
  }, [alert, revision]);
  if (view?.alert !== alert) return null;
  const who = (pages: RunPage[]) => [...new Set(pages.map(page => names[page.member ?? ''] ?? 'Responder'))].join(', ');
  const waits = (page: RunPage) => page.status === 'retry' && page.channel === 'email';
  const reached = new Set(view.pages.filter(page => ['sent', 'sending'].includes(page.status) || page.status === 'retry' && !waits(page) || told.includes(page.detail)).map(page => page.member));
  const unreached = view.pages.filter(page => !reached.has(page.member));
  const waiting = unreached.filter(waits), missed = view.running ? unreached.filter(page => !waiting.some(row => row.member === page.member)) : [];
  return <>
    {view.nobodyReached && <p className="alert-run-outcome" role="status"><strong>{view.nobodyReached}</strong></p>}
    {waiting.length > 0 && <p className="alert-run-outcome" role="status"><strong>Not paged yet: {who(waiting)}.</strong> {!view.nobodyReached && 'The mail service has not taken their page. Oncall tries again and sends it once it does. '}Until then, reach them another way.</p>}
    {missed.length > 0 && <p className="alert-run-outcome" role="status"><strong>Not paged: {who(missed)}.</strong> The list below says why.</p>}
    {view.pages.length > 0 && <ul className="alert-page-log" aria-label="Page delivery log">
      {view.pages.map(page => <li key={page.id}>{page.channel === 'email' ? 'Email page' : 'Text-message page'} · step {page.step} · {page.member ? names[page.member] ?? 'Responder' : 'Nobody'}{page.toHint && ` · text ending ${page.toHint}`} · <PageOutcome page={page}/> · <time dateTime={new Date(page.updatedAt).toISOString()}>{shortTime(new Date(page.updatedAt).toISOString())}</time></li>)}
    </ul>}
  </>;
}
