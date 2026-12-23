import {useState} from 'react';
import {Field, Form} from '../forms';
import {evidenceAlert, reportedRecovery} from '../response-policy/reported-recovery';
import {latestRecovery} from '../response-policy/receipts';
import type {Alert, State} from '../family/response-operations/domain';
import {memberName, shortTime, type IncidentProps} from './types';

const labels: Record<string, string> = {acknowledged: 'Acknowledge', mitigating: 'Mark mitigating', recovered: 'Mark recovered', resolved: 'Resolve'};
const allowed: Record<string, string[]> = {declared: ['acknowledged'], acknowledged: ['mitigating', 'recovered'], mitigating: ['recovered'], recovered: ['resolved', 'mitigating'], resolved: []};
/** Who reported the recovery and when, with the alert that holds it. */
export function ReportedRecovery({alert, state}: {alert: Alert; state: State}) {
  const event = latestRecovery(state, [alert])!;
  return <p>Recovery reported by {memberName(state, 'source:' + event.source).replace(/^Source: /, '')} at {shortTime(event.acceptedAt)}. <a className="incident-evidence-link" href={'/alerts/' + encodeURIComponent(alert.id)}>See the recovered alert</a></p>;
}
export function NextStep({incident, state, canEdit, busy, mutate}: IncidentProps) {
  const [asking, setAsking] = useState('');
  const [other, setOther] = useState(false);
  const report = ['acknowledged', 'mitigating'].includes(incident.state) ? reportedRecovery(state, incident) : undefined;
  // Every monitored alert says it is over, so confirming that comes first.
  const steps = report ? [...allowed[incident.state]].reverse() : allowed[incident.state];
  const retained = evidenceAlert(state, incident);
  if (!canEdit || !steps.length) return retained ? <ReportedRecovery alert={retained} state={state} />
    : incident.recovery ? <p><a className="incident-evidence-link" href={incident.recovery} target="_blank" rel="noreferrer">Recovery evidence</a></p> : null;
  const act = async (next: string) => {
    setOther(false);
    if (next === 'recovered' && !report || next === 'resolved') {setAsking(next); return;}
    if (await mutate({type: 'transition', state: next, summary: next === 'recovered' ? 'Recovery confirmed' : labels[next]})) setAsking('');
  };
  return <section className="incident-next" aria-label="Next step">
    {report && <ReportedRecovery alert={report.alert} state={state} />}
    {!asking && <div className="incident-step-buttons"><button className="primary" disabled={busy} onClick={() => act(steps[0])}>{labels[steps[0]]}</button>
      {steps.length > 1 && <button aria-expanded={other} onClick={() => setOther(!other)}>Other steps ▾</button>}
    </div>}
    {other && <div className="incident-other-steps">{steps.slice(1).map(step => <button key={step} disabled={busy} onClick={() => act(step)}>{labels[step]}</button>)}</div>}
    {asking && <div className="incident-step-confirm"><Form busy={busy} label={labels[asking]} onSubmit={async data => {
      const result = await mutate({...data, type: 'transition', state: asking, summary: asking === 'resolved' ? data.summary : 'Recovery evidenced'});
      if (result) setAsking('');
      return result;
    }}>
      {asking === 'resolved' && <Field name="summary" label="Resolution summary" type="textarea" />}
      {asking === 'recovered' ? <Field name="evidence" label="Recovery evidence URL" type="url" required={!report} value={incident.recovery} />
        : retained ? <ReportedRecovery alert={retained} state={state} />
        : <label className="field"><span>Recovery evidence URL</span><input name="evidence" type="url" value={incident.recovery} readOnly required /></label>}
    </Form><button className="quiet" onClick={() => setAsking('')}>Keep current state</button></div>}
  </section>;
}
