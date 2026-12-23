import type {Alert, Incident} from '../family/response-operations/domain';
import type {IntakeRun} from '../intake/CompatibleTest';
import {request} from '../useWorkspace';
import {shortTime} from '../reviews/time';

/** One press takes the alert and stops the next page. An alert in an incident is answered on that incident. */
export function AcknowledgeAlert({alert, incidents, canEdit, busy, run, name}: {alert: Alert; incidents: Incident[]; canEdit: boolean; busy: boolean; run: IntakeRun; name: (id: string | null) => string}) {
  const incident = incidents.find(row => !row.mergedInto);
  const answered = incident ? incident.state !== 'declared' : alert.coordination?.state === 'acknowledged';
  if (answered) {
    const entry = incident
      ? incident.timeline.findLast(row => row.lifecycle?.to === 'acknowledged' || row.kind === 'bulk-acknowledge')
      : alert.coordination!.history.findLast(row => row.kind === 'bulk-acknowledge');
    const person = entry && ('lifecycle' in entry && entry.lifecycle?.member || entry.actor);
    return <p role="status" className="alert-answered"><strong>Acknowledged{entry && person ? ' by ' + name(person) + ' · ' + shortTime(entry.at) : ''}.</strong> The next person is not paged.</p>;
  }
  if (!canEdit || alert.state !== 'active' || alert.coordination?.state === 'closed') return null;
  const acknowledge = () => incident
    ? run('/api/command', {type: 'transition', incident: incident.id, revision: incident.revision, state: 'acknowledged', summary: 'Acknowledge'}, 'Acknowledged')
    : run(async () => {
      const result = await request('/api/triage/bulk', {operationId: crypto.randomUUID(), action: 'acknowledge', reason: 'Acknowledged on the alert', confirmedCount: 1,
        items: [{id: alert.id, revision: alert.revision ?? 1, kind: 'alert'}]});
      const row = result.results.find((row: {id: string}) => row.id === alert.id);
      if (!row?.ok) throw new Error(row?.error ?? 'This alert was not acknowledged. Try again.');
      return result;
    }, undefined, 'Acknowledged');
  return <div className="alert-acknowledge"><button className="primary" disabled={busy} onClick={() => void acknowledge()}>Acknowledge</button><p>You take this alert and the next person is not paged.</p></div>;
}
