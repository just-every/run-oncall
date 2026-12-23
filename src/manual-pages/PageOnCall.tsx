import {useState} from 'react';
import type {IncidentProps} from '../incident/types';
import {PageLog} from '../paging/PageLog';
import {isPageAlert} from './page-alert';

/** Ask Oncall to page the person on call, and see what became of that request. */
export function PageOnCall({incident, state, canEdit, busy, command}: Pick<IncidentProps, 'incident' | 'state' | 'canEdit' | 'busy' | 'command'>) {
  const [answer, setAnswer] = useState('');
  const page = state.alerts.findLast(alert => isPageAlert(alert) && incident.alerts.includes(alert.id));
  const names = Object.fromEntries(state.members.map(member => [member.id, member.name]));
  const waiting = canEdit && incident.state === 'declared' && !incident.mergedInto, run = page?.onCall;
  if (!waiting && !page) return null;
  const paged = [...new Set((run?.records ?? []).filter(record => record.step === run!.step).flatMap(record => record.member ? [names[record.member] ?? 'a responder'] : []))].join(', ');
  return <section className="incident-page-on-call" aria-label="Page on call">
    {waiting && run?.state !== 'running' && <button disabled={busy} onClick={async () => {
      setAnswer('');
      const result = await command({type: 'page', incident: incident.id});
      if (result) setAnswer(result.message);
    }}>Page who is on call</button>}
    {answer ? <p role="status">{answer}</p> : run && <p role="status">{run.state === 'running'
      ? `Paging ${paged || 'the person on call'}. Acknowledge to stop it.`
      : waiting ? `Nobody has acknowledged yet, and Oncall sends no more messages for this page. ${run.outcome}.`
        : `Page ended · ${run.outcome}.`}</p>}
    {page && <PageLog alert={page.id} revision={page.revision} names={names} />}
  </section>;
}
