import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {RunPage} from './run-pages';
import {isUnknown} from './deliveries';
import {shortTime} from '../reviews/time';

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

/** One log line per page Oncall sent, tried or could not send for this alert. */
export function PageLog({alert, revision, names}: {alert: string; revision?: number; names: Record<string, string>}) {
  const [view, setView] = useState<{alert: string; pages: RunPage[]; nobodyReached: string | null}>();
  useEffect(() => {
    let live = true;
    request('/api/on-call/notifications?alert=' + encodeURIComponent(alert)).then(value => {
      if (live) setView({alert, pages: value.runs[0]?.pages ?? [], nobodyReached: value.runs[0]?.nobodyReached ?? null});
    }, () => {});
    return () => {live = false;};
  }, [alert, revision]);
  if (view?.alert !== alert) return null;
  return <>{view.nobodyReached && <p className="alert-run-outcome"><strong>{view.nobodyReached}</strong></p>}
  {view.pages.length > 0 && <ul className="alert-page-log" aria-label="Page delivery log">
    {view.pages.map(page => <li key={page.id}>{page.channel === 'email' ? 'Email page' : 'Text-message page'} · step {page.step} · {page.member ? names[page.member] ?? 'Responder' : 'Nobody'}{page.toHint && ` · text ending ${page.toHint}`} · <PageOutcome page={page}/> · <time dateTime={new Date(page.updatedAt).toISOString()}>{shortTime(new Date(page.updatedAt).toISOString())}</time></li>)}
  </ul>}</>;
}
