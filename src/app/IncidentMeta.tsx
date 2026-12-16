import {incidentStateLabel, severityLabel, urgencyLabel} from '../reviews/display';
import {browserZone, shortTime} from '../reviews/time';
import type {Incident, State} from '../family/response-operations/domain';
import {incidentAssignee, incidentUrgency} from '../family/response-operations/incident-controls';
import type {TriageStatus} from '../family/response-operations/triage';

/** Keep the localized calendar date together while allowing the clock and zone to wrap. */
export function IncidentTime({at}: {at: string}) {
  const value = shortTime(at);
  const zone = value.lastIndexOf(' ' + browserZone() + ' ');
  if (zone < 0) return <time dateTime={at}>{value}</time>;
  return <time dateTime={at}>
    <span>{value.slice(0, zone)}</span>{' '}<span>{value.slice(zone + 1)}</span>
  </time>;
}

// Keep low urgency visible alongside status; compact the optional response details.
export function IncidentMeta({incident: i, state, triageStatus}: {incident: Incident; state: State; triageStatus?: TriageStatus}) {
  const assignee = state.members.find(m => m.id === incidentAssignee(i))?.name;
  const open = i.actions.filter(a => !a.done).length;
  const extras = [
    assignee,
    i.priority,
    open ? `${open} open follow-up${open === 1 ? '' : 's'}` : '',
  ].filter((value): value is string => !!value);
  return <p className="incident-meta">
    <span>{state.services.find(v => v.id === i.service)?.name}</span>
    <span className={`sev-${i.severity}`}>{severityLabel(i.severity)}</span>
    <span className={i.state === 'resolved' ? 'state-resolved' : undefined}>{triageStatus === 'snoozed' ? 'Snoozed' : triageStatus === 'triggered' ? 'Triggered' : incidentStateLabel(i.state)}</span>
    {incidentUrgency(i) !== 'high' && <span>{urgencyLabel(incidentUrgency(i))} urgency</span>}
    <IncidentTime at={i.createdAt}/>
    {extras.length > 0 && <span title={extras.join(' · ')}>{extras[0]}{extras.length > 1 && ` +${extras.length - 1}`}</span>}
  </p>;
}
