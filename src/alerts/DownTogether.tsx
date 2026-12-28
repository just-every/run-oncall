import type {Alert, Incident, State} from '../family/response-operations/domain';
import {worse, type Level} from '../orchestration/level';
import {outageHistory, outageOf, outages, wouldPageTogether, type Down} from '../orchestration/outage';
import {shortTime} from '../reviews/time';

const order = {critical: 2, warning: 1, info: 0};
const link = (alert: Alert) => '/alerts/' + encodeURIComponent(alert.id);

/** The outage this alert is part of, and what one answer does for it. */
export function DownTogether({alert, state, name}: {alert: Alert; state: State; name: (id: string | null) => string}) {
  const outage = outageOf(outageHistory(state), alert), service = state.services.find(row => row.id === alert.service), now = Date.now();
  if (!outage || outage.length < 2) {
    const apart = service && wouldPageTogether(state, service, alert);
    return apart ? <p className="alert-together-hint">{apart.length} alerts of {service.name} opened close together. Each one pages by itself. <a href={'/settings/services/' + encodeURIComponent(service.id)}>Page once for an outage</a></p> : null;
  }
  const incidentOf = (alert: Alert): Incident | undefined => state.incidents.find(row => !row.mergedInto && row.alerts.includes(alert.id));
  const answeredBy = ({alert, ended}: Down) => {
    const incident = incidentOf(alert);
    if (ended !== null) return null;
    if (incident) return incident.state === 'declared' ? null : incident.assignee ?? incident.commander ?? '';
    return alert.coordination?.state === 'acknowledged' ? alert.coordination.assignee ?? '' : null;
  };
  const status = (down: Down) => {
    const by = answeredBy(down);
    return down.ended !== null ? `Over since ${shortTime(new Date(down.ended).toISOString())}` : by === null ? 'Not answered yet' : by ? `Answered · ${name(by)}` : 'Answered';
  };
  const own = outage.find(down => down.alert.id === alert.id)!, waiting = outage.filter(down => down.ended === null && answeredBy(down) === null);
  const others = waiting.filter(down => down !== own), incident = incidentOf(alert);
  const apart = others.filter(down => worse(down.levelAt(now), own.levelAt(now)) || incidentOf(down.alert) && incidentOf(down.alert) !== incident);
  return <section className="alert-together" aria-labelledby="alert-together-heading">
    <h3 id="alert-together-heading">Down together ({outage.filter(down => down.ended === null).length} of {outage.length} still open)</h3>
    <ul>{outage.map(down => <li key={down.alert.id}>
      {down === own ? <strong>{down.title}</strong> : <a href={link(down.alert)}>{down.title}</a>}
      <span>{down.levelAt(now).severity} · {status(down)}</span>
    </li>)}</ul>
    {waiting.includes(own) && others.length > 0 && <p>{others.length === apart.length ? 'Each of these needs its own answer.'
      : apart.length ? `One answer here covers the outage, except ${apart.map(down => `“${down.title}”`).join(', ')}: that needs its own answer.`
      : 'One answer here covers all of them.'}</p>}
  </section>;
}

/** What an incident declared from this alert takes along: the rest of its outage that no incident has yet. */
export function declaredWith(alert: Alert, state: State, severity: Level['severity']): {alerts: string[]; severity: Level['severity']} {
  const others = (outageOf(outages(state), alert) ?? []).filter(down => down.alert.id !== alert.id && down.ended === null && !state.incidents.some(row => row.alerts.includes(down.alert.id)));
  const levels = [severity, ...others.map(down => down.levelAt(Date.now()).severity)];
  return {alerts: [alert.id, ...others.map(down => down.alert.id)], severity: levels.reduce((worst, level) => order[level] > order[worst] ? level : worst)};
}
