import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {RunPage} from './run-pages';
import {isUnknown} from './deliveries';
import {shortTime} from '../reviews/time';
import {told} from '../family/response-operations/on-call-notifications/together';

function pageTime(at: number) {
  const date = new Date(at);
  if (!Number.isFinite(at) || !Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{shortTime(at)}</time>;
}

function PageOutcome({page}: {page: RunPage}) {
  if (page.confirmAt) return <>Owner has not confirmed a mobile. <a href={page.confirmAt}>Confirm it in Account</a>.</>;
  if (page.status === 'retry') {
    const next = pageTime(page.nextAttempt);
    return <>{isUnknown(page.detail) ? 'No confirmation. The page may already have arrived' : page.detail ?? 'Waiting'}.
      {page.attempts ? ' Retry' : ' First attempt'} possible {next ? <>from {next}</> : '(time unknown)'} if the channel is configured and the page is still eligible</>;
  }
  if (page.status === 'failed' && isUnknown(page.detail)) return <>{page.detail}. Retries stopped. The page may already have arrived</>;
  if (told.includes(page.detail) || page.detail?.startsWith('owner-only mail:')) return <>{page.detail}</>;
  return ({
    sent: page.detail ?? 'Accepted by the sender', sending: 'Marked sending, outcome unknown', failed: page.detail ? `Failed: ${page.detail}` : 'Failed',
    skipped: page.detail ? `Not sent: ${page.detail}` : 'Skipped',
  })[page.status];
}

/** One log line per page Oncall sent, tried or could not send for this alert, after the people no page has reached. */
export function PageLog({alert, revision, names}: {alert: string; revision?: number; names: Record<string, string>}) {
  const [view, setView] = useState<{alert: string; running: boolean; pages: RunPage[]; nobodyReached: string | null} | null>();
  useEffect(() => {
    let live = true;
    request('/api/on-call/notifications?alert=' + encodeURIComponent(alert)).then(value => {
      if (live) setView({alert, running: value.runs[0]?.state === 'running', pages: value.runs[0]?.pages ?? [], nobodyReached: value.runs[0]?.nobodyReached ?? null});
    }, () => {if (live) setView(null);});
    return () => {live = false;};
  }, [alert, revision]);
  if (view === null) return <p role="alert">The page log could not be read. Attempts and outcomes are unknown.</p>;
  if (view?.alert !== alert) return null;
  const who = (pages: RunPage[]) => [...new Set(pages.map(page => names[page.member ?? ''] ?? 'Responder'))].join(', ');
  const waits = (page: RunPage) => page.status === 'retry';
  const reached = new Set(view.pages.filter(page => page.status === 'sent' || told.includes(page.detail)).map(page => page.member));
  const unreached = view.pages.filter(page => !reached.has(page.member));
  const waiting = unreached.filter(waits), missed = view.running ? unreached.filter(page => !waiting.some(row => row.member === page.member)) : [];
  return <>
    {view.nobodyReached && <p className="alert-run-outcome" role="status"><strong>{waiting.length ? 'The escalation ended. A waiting page may still be tried.' : view.nobodyReached}</strong></p>}
    {waiting.length > 0 && <p className="alert-run-outcome" role="status"><strong>Page waiting for {who(waiting)}.</strong> Delivery is unconfirmed. Reach them another way.</p>}
    {missed.length > 0 && <p className="alert-run-outcome" role="status"><strong>No confirmed handoff for {who(missed)}.</strong> The list below says why.</p>}
    {view.pages.length > 0 && <ul className="alert-page-log" aria-label="Page delivery log">
      {view.pages.map(page => <li key={page.id}>
        {page.channel === 'email' ? 'Email page' : 'Text-message page'} · step {page.step} · {page.member ? names[page.member] ?? 'Responder' : 'Nobody'}
        {page.toHint && ` · text ending ${page.toHint}`}
        {page.status !== 'sending' && <> · {page.attempts} recorded {page.attempts === 1 ? 'attempt' : 'attempts'}</>}
        {' · '}<PageOutcome page={page}/> · Updated {pageTime(page.updatedAt) ?? 'time unknown'}
      </li>)}
    </ul>}
    {reached.size > 0 && <p>Sender acceptance does not confirm delivery or acknowledgment.</p>}
  </>;
}
