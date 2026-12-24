import {isPageAlert} from '../manual-pages/page-alert';
import {Link} from '@tanstack/react-router';
import {personEndedAt, replaced} from '../ended-by-person';
import {alertDisplay} from '../alerts/alert-display';
import type {State} from '../family/response-operations/domain';

/** Whose an open alert or incident is: the person who answered, or the one it was given to and who has not yet. */
function Whose({state, member, answered}: {state: State; member: string | null | undefined; answered: boolean}) {
  const name = state.members.find(row => row.id === member)?.name;
  return <> · {answered ? name ? `${name} has it` : 'Answered' : name ? `${name}, not answered yet` : 'Nobody has it yet'}</>;
}
export function OpenLine({state}: {state: State}) {
  const open = state.incidents.filter(incident => incident.state !== 'resolved' && !incident.mergedInto).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const active = state.alerts.filter(alert => alert.state === 'active' && !isPageAlert(alert) && !replaced(state, alert));
  // An alert that belongs to an incident is that incident's. One that a rule holds asks nobody.
  const alone = active.filter(alert => !alert.suppressed && personEndedAt(state, alert) === null && !state.incidents.some(incident => !incident.mergedInto && incident.alerts.includes(alert.id))).reverse();
  return <>
    {open.length > 0 && <section className="oc-open-line" aria-label="Open incidents">
      <strong>Open incidents</strong>
      <div>
        {open.slice(0, 3).map((incident, index) => <p key={incident.id}>
          <Link to={'/incidents/' + encodeURIComponent(incident.id) as any}>{incident.title}</Link>
          <Whose state={state} member={incident.assignee ?? incident.commander} answered={incident.state !== 'declared'}/>
          {index === 0 && <> · <Link to="/alerts">{active.length} active {active.length === 1 ? 'alert' : 'alerts'}</Link></>}
        </p>)}
        {open.length > 3 && <Link to="/incidents" search={{triage_status:'open'} as any} aria-label={`${open.length-3} more open incidents`}>{open.length - 3} more</Link>}
      </div>
    </section>}
    {alone.length > 0 && <section className="oc-open-line" aria-label="Open alerts">
      <strong>Open alerts</strong>
      <div>
        {alone.slice(0, 3).map(alert => <p key={alert.id}>
          <Link to={'/alerts/' + encodeURIComponent(alert.id) as any}>{alertDisplay(alert, state).title}</Link>
          <Whose state={state} member={alert.coordination ? alert.coordination.assignee : alert.owner} answered={alert.coordination?.state === 'acknowledged'}/>
        </p>)}
        {alone.length > 3 && <Link to="/alerts" aria-label={`${alone.length-3} more open alerts`}>{alone.length - 3} more</Link>}
      </div>
    </section>}
  </>;
}
