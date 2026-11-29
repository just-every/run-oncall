import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {RunPage} from './run-pages';
import {shortTime} from '../reviews/time';

const words = (page: RunPage) => ({
  sent: 'Sent', sending: 'Sending', retry: `Will retry (attempt ${page.attempts} of 3 failed)`,
  failed: `Failed: ${page.detail}`, skipped: page.detail?.startsWith('owner-only mail:') ? page.detail : `Not sent: ${page.detail}`,
})[page.status];
/** One log line per page Oncall sent, tried or could not send for this alert. */
export function PageLog({alert, step, names}: {alert: string; step: number; names: Record<string, string>}) {
  const [pages, setPages] = useState<RunPage[]>([]);
  useEffect(() => {
    let live = true;
    request('/api/on-call/notifications?alert=' + encodeURIComponent(alert)).then(value => {
      if (!live) return;
      const receipts = value.runs[0]?.pages ?? [];
      setPages(receipts);
    }, () => {});
    return () => {live = false;};
  }, [alert, step]);
  if (!pages.length) return null;
  return <ul className="alert-page-log" aria-label="Page delivery log">
    {[...pages].reverse().map(page => <li key={page.id}>{page.channel === 'email' ? 'Email page' : 'Text-message page'} · step {page.step} · {page.member ? names[page.member] ?? 'Responder' : 'Nobody'}{page.toHint && ` · text ending ${page.toHint}`} · {words(page)} · <time dateTime={new Date(page.updatedAt).toISOString()}>{shortTime(new Date(page.updatedAt).toISOString())}</time></li>)}
  </ul>;
}
