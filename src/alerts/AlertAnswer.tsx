import {useRef} from 'react';
import {request} from '../useWorkspace';
import type {Alert, Entry, Incident} from '../family/response-operations/domain';
import {firstAnswer} from '../family/response-operations/on-call-notifications/answer';
import type {IntakeRun} from '../intake/CompatibleTest';
import {shortTime} from '../reviews/time';

export type AlertAnswerState = {kind: 'answered'; answer: Entry} | {kind: 'incident'; incident: Incident} | {kind: 'alert'} | null;

/** The button and Down together must describe the same action. */
export function alertAnswer(alert: Alert, incidents: Incident[], canEdit: boolean): AlertAnswerState {
  const answer = firstAnswer(alert, incidents);
  if (answer) return {kind: 'answered', answer};
  const waiting = incidents.find(incident => incident.state === 'declared' && !incident.mergedInto);
  if (!canEdit || alert.state !== 'active' || (incidents.length ? !waiting : alert.coordination?.state === 'closed')) return null;
  return waiting ? {kind: 'incident', incident: waiting} : {kind: 'alert'};
}

/** The answer a page asks for, on the page its link opens. */
export function AlertAnswer({alert, action, name, busy, run}: {alert: Alert; action: AlertAnswerState; name: (id: string | null) => string; busy: boolean; run: IntakeRun}) {
  // A retry after a lost response must repeat the same operation.
  const operation = useRef({key: '', id: ''});
  if (!action) return null;
  if (action.kind === 'answered') {
    const {answer} = action;
    return <p className="alert-answer" role="status">Acknowledged by {name(answer.actor)} · <time dateTime={answer.at}>{shortTime(answer.at)}</time>. The next person is not paged.</p>;
  }
  const waiting = action.kind === 'incident' ? action.incident : undefined;
  const acknowledge = () => {
    if (waiting) return run('/api/command', {type: 'transition', incident: waiting.id, revision: waiting.revision, state: 'acknowledged', summary: 'Acknowledge'}, 'Acknowledged');
    const revision = alert.revision ?? 1, key = alert.id + ':' + revision;
    if (operation.current.key !== key) operation.current = {key, id: crypto.randomUUID()};
    return run(async () => {
      const response = await request('/api/triage/bulk', {operationId: operation.current.id, action: 'acknowledge', items: [{id: alert.id, revision, kind: 'alert'}], confirmedCount: 1, reason: 'Acknowledged from the alert'});
      const refused = response.results.find((row: {ok: boolean}) => !row.ok);
      if (refused) throw new Error(refused.error);
      return response;
    }, undefined, 'Acknowledged');
  };
  return <p className="alert-answer"><button className="primary" disabled={busy} onClick={acknowledge}>Acknowledge</button><span>Tells everyone you have it and stops further pages.</span></p>;
}
