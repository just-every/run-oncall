import {IncidentWorkflows} from '../../incident-workflows/Controls';
import {evidenceAlert} from '../../response-policy/reported-recovery';
import {ReportedRecovery} from '../NextStep';
import {memberName, shortTime, type IncidentProps} from '../types';

export function ServiceContext(props: IncidentProps) {
  const {incident, state} = props;
  const service = state.services.find(service => service.id === incident.service);
  const retained = evidenceAlert(state, incident);
  return <section aria-label="Service context">
    <p>{service?.name} · {service?.environment}</p>
    <p>Owner: {memberName(state, service?.owner)}</p>
    {service?.pager ? <p><a href={service.pager} target="_blank" rel="noreferrer">Open existing pager →</a></p> : <p>No existing pager link configured.</p>}
    {incident.template && <section aria-label="Incident template snapshot"><h3>Response template · version {incident.template.version}</h3><p>{incident.template.severityWording[incident.severity as 'critical' | 'warning' | 'info']} · {incident.template.incidentType ?? 'General incident'}</p><p>{incident.template.impactPrompt}</p></section>}
    {incident.automaticDeclaration && <p>Automatic declaration · service response policy</p>}
    {incident.sourceRecovery && <section aria-label="Source recovery">
      {incident.state !== 'resolved' && <strong>all alerts recovered — awaiting resolution</strong>}
      <p>Source recovery recorded {shortTime(incident.sourceRecovery.at)}.</p>
      <p>Commander reminder: {memberName(state, incident.sourceRecovery.reminder.commander)} · {incident.sourceRecovery.reminder.state} · non-automatic.</p>
      {incident.state !== 'resolved' && <p>The reported recovery counts as evidence unless the alert fails again. Mark the incident recovered, then resolve it with a summary.</p>}
    </section>}
    {retained ? <ReportedRecovery alert={retained} state={state} /> : incident.recovery && <p><a href={incident.recovery} target="_blank" rel="noreferrer">Recovery attestation →</a></p>}
    <IncidentWorkflows state={state} incident={incident} member={props.actor} send={props.command} view="context" />
  </section>;
}
