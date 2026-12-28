import type {Alert, Incident, State} from '../family/response-operations/domain';
import {worse, type Level} from '../orchestration/level';
import {outageHistory, outageOf, outages, wouldPageTogether, type Down} from '../orchestration/outage';
import {shortTime} from '../reviews/time';
import type {AlertAnswerState} from './AlertAnswer';

const order = {critical: 2, warning: 1, info: 0};
const link = (alert: Alert) => '/alerts/' + encodeURIComponent(alert.id);

/** The outage this alert is part of, and what one answer does for it. */
export function DownTogether({alert, state, action, name}: {alert: Alert; state: State; action: AlertAnswerState; name: (id: string | null) => string}) {
  const outage = outageOf(outageHistory(state), alert), service = state.services.find(row => row.id === alert.service), now = Date.now();
  if (!outage) {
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
  const own = outage.find(down => down.alert.id === alert.id)!;
  const waiting = (down: Down) => down.ended === null && answeredBy(down) === null;
  const otherWaiting = (down: Down) => down.alert.id !== alert.id && waiting(down);
  // A repeat can shift the paging window. An answer can include alerts outside this history, or leave some out.
  const incident = action?.kind === 'incident' ? action.incident : undefined;
  const live = action?.kind === 'alert' && waiting(own) ? outageOf(outages(state), alert) : undefined;
  const peers = live?.filter(otherWaiting) ?? [];
  const showHistory = outage.length > 1, showAdvice = live && (peers.length > 0 || outage.some(otherWaiting));
  if (!showHistory && !showAdvice && !(incident && incident.alerts.length > 1)) return null;
  const covered = peers.filter(down => !incidentOf(down.alert) && !worse(down.levelAt(now), own.levelAt(now)));
  const coveredIds = new Set(covered.map(down => down.alert.id));
  const coversAll = coveredIds.size === outage.length - 1 && outage.every(down => down === own || coveredIds.has(down.alert.id));
  return <section className="alert-together" aria-labelledby="alert-together-heading">
    <h3 id="alert-together-heading">Down together{showHistory && <> ({outage.filter(down => down.ended === null).length} of {outage.length} still open)</>}</h3>
    {showHistory && <ul aria-label="Outage history">{outage.map(down => <li key={down.alert.id}>
      {down === own ? <strong>{down.title}</strong> : <a href={link(down.alert)}>{down.title}</a>}
      <span>{down.levelAt(now).severity} · {status(down)}</span>
    </li>)}</ul>}
    {incident ? <p>
      Answering here acknowledges the incident <a href={'/incidents/' + encodeURIComponent(incident.id)}>“{incident.title}”</a> ({incident.alerts.length} linked {incident.alerts.length === 1 ? 'alert' : 'alerts'}).
    </p> : showAdvice && <p>
      {!covered.length ? 'Answering here covers only this alert.'
        : coversAll ? 'One answer here covers all of them.'
        : <>Answering here also covers {covered.map((down, index) => <span key={down.alert.id}>{index > 0 && ', '}<a href={link(down.alert)}>“{down.title}”</a></span>)}.</>}
    </p>}
  </section>;
}

/** What an incident declared from this alert takes along: the rest of its outage that no incident has yet. */
export function declaredWith(alert: Alert, state: State, severity: Level['severity']): {alerts: string[]; severity: Level['severity']} {
  const others = (outageOf(outages(state), alert) ?? []).filter(down => down.alert.id !== alert.id && down.ended === null && !state.incidents.some(row => row.alerts.includes(down.alert.id)));
  const levels = [severity, ...others.map(down => down.levelAt(Date.now()).severity)];
  return {alerts: [alert.id, ...others.map(down => down.alert.id)], severity: levels.reduce((worst, level) => order[level] > order[worst] ? level : worst)};
}
