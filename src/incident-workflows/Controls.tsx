import {isPageAlert} from '../manual-pages/page-alert';
import {alertDisplay} from '../alerts/alert-display';
import {shortTime} from '../reviews/time';
import {InlineConfirm} from '../app/autosave/InlineConfirm';
import {failureMessage} from '../app/FailureLine';
import { useState } from 'react';
import { Field, Form } from '../forms';
import type { Incident, Member, State } from '../family/response-operations/domain';
import { incidentAssignee } from '../family/response-operations/incident-controls';
import {completionLabel, followupActor} from '../reviews/display';
import {checklistActor, timelineText} from '../incident/types';
import './workflows.css';

type Props = { state: State; incident: Incident; member: Member; send: (command: any) => Promise<any>; view?: 'merge' | 'split' | 'context' };
const time = shortTime;

export function IncidentWorkflows({ state, incident, member, send, view }: Props) {
  const [busy, setBusy] = useState(false);
  const [pendingCheck, setPendingCheck] = useState<{ id: string; done: boolean } | null>(null);
  const [confirm, setConfirm] = useState<any>(null);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<{kind: 'merge' | 'split'; incidents: {id: string; title: string}[]; count: number} | null>(null);
  const [sources, setSources] = useState<{ id: string; revision: number }[]>([]);
  const [alerts, setAlerts] = useState<string[]>([]);
  const editable = member.active && !member.machine && member.role !== 'viewer' && !incident.mergedInto && incident.state !== 'resolved';
  const name = (id: string | null | undefined) => state.members.find(m => m.id === id)?.name ?? (id ? 'Erased member' : 'Unassigned');
  const service = (id: string | null) => state.services.find(s => s.id === id)?.name ?? 'Unavailable service';
  async function save(command: any) {
    setBusy(true);
    setError('');
    try {
      const result = await send(command);
      return result;
    } catch (cause) {
      setError(failureMessage(cause));
      return null;
    } finally { setBusy(false); }
  }
  const retained: Incident[] = [];
  const seen = new Set([incident.id]);
  const visit = (parent: Incident) => {
    for (const id of parent.mergedSources ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const source = state.incidents.find(i => i.id === id);
      if (source) { retained.push(source); visit(source); }
    }
  };
  visit(incident);
  const candidates = state.incidents.filter(i => i.id !== incident.id && !i.mergedInto && i.state !== 'resolved');
  const attached = state.alerts.filter(a => incident.alerts.includes(a.id) && !isPageAlert(a));

  return <section className="response-controls incident-workflows" aria-label="Incident workflows">
    {!view && <h3>Incident workflows</h3>}
    {outcome && <p role="status" aria-atomic="true">
      {outcome.kind === 'split' ? `Moved ${outcome.count} alert ${outcome.count === 1 ? 'group' : 'groups'} to ` : 'Merged '}
      {outcome.incidents.map((item, index) => <span key={item.id}>{index > 0 && ', '}<a href={`/incidents/${encodeURIComponent(item.id)}`}>{item.title}</a></span>)}
      {outcome.kind === 'merge' && ' into this incident.'}
    </p>}
    {(!view || view === 'context') && incident.splitFrom && <p>Split from <a href={`/incidents/${encodeURIComponent(incident.splitFrom.incident)}`}>{state.incidents.find(item => item.id === incident.splitFrom?.incident)?.title ?? 'Original incident'}</a> by {name(incident.splitFrom.by)} · {time(incident.splitFrom.at)}. {incident.splitFrom.reason}</p>}
    {!view && incident.template && <section aria-label="Incident template snapshot">
      <h4>Response template · version {incident.template.version}</h4>
      <p>{incident.template.severityWording[incident.severity as 'critical' | 'warning' | 'info']} · {incident.template.incidentType ?? 'No incident type selected'}</p>
      <p>{incident.template.impactPrompt}</p>
      {incident.template.checklist.length > 0 && <ul className="checklist workflow-checklist">
        {incident.template.checklist.map(item => <li key={item.id}>
          <label className="workflow-choice"><input type="checkbox" checked={pendingCheck?.id === item.id ? pendingCheck.done : item.done} disabled={busy || !editable || incident.commander !== member.id}
            onChange={e => {
              const done = e.target.checked;
              setPendingCheck({ id: item.id, done });
              void save({ type: 'template-check', incident: incident.id, revision: incident.revision, item: item.id, done })
                .finally(() => setPendingCheck(null));
            }} />
            <span>{item.text}{item.history.length > 0 && <small>Last changed by {checklistActor(state, item.history.at(-1)!)} · {time(item.history.at(-1)!.at)}</small>}</span>
          </label>
        </li>)}
      </ul>}
      {pendingCheck && <p role="status">Saving checklist change…</p>}
      {incident.template.checklist.length > 0 && incident.commander !== member.id && <p className="workflow-help">The current commander or their designated agent can update this checklist.</p>}
      <p className="workflow-help">Copied at declaration from {service(incident.template.service)}. Later template versions apply to new incidents.</p>
    </section>}
    {editable && !outcome && (!view || view === 'merge' || view === 'split') && <>
      {(!view || view === 'merge') && <details open={!!view || undefined}>
        <summary>Merge related incidents into this incident</summary>
        <p>This incident keeps its response roles. Source incidents retain their history and become aliases here.</p>
        {candidates.length ? <Form busy={busy} disabled={!!confirm} label="Review merge" onSubmit={async data => {
          if (!sources.length) { setError('Select at least one related incident to merge.'); return null; }
          setConfirm({type: 'merge-incidents', incident: incident.id, revision: incident.revision, sources: structuredClone(sources), reason: data.reason});
          return null;
        }}>
          <fieldset className="workflow-options"><legend>Related incidents</legend>
            {candidates.map(candidate => {
              const selected = sources.find(s => s.id === candidate.id);
              return <label className="workflow-choice" key={candidate.id}>
                <input type="checkbox" checked={!!selected} onChange={e => setSources(current => e.target.checked
                  ? [...current, { id: candidate.id, revision: candidate.revision }]
                  : current.filter(s => s.id !== candidate.id))} />
                <span>{candidate.title}<small>{service(candidate.service)} · {candidate.state}</small>
                  {selected && selected.revision !== candidate.revision && <small>Changed since selection. Deselect and review before selecting again.</small>}</span>
              </label>;
            })}
          </fieldset>
          <Field name="reason" label="Reason for merging" type="textarea" />
        </Form> : <p>No other open incidents are available to merge.</p>}
      </details>}
      {(!view || view === 'split') && <details open={!!view || undefined}>
        <summary>Split unrelated alerts into a new incident</summary>
        <p>Selected alert groups move to a new incident. Their source and generation stay attached to each alert.</p>
        {attached.length ? <Form busy={busy} disabled={!!confirm} label="Review split" onSubmit={async data => {
          if (!alerts.length) { setError('Select at least one alert group to split.'); return null; }
          setConfirm({type: 'split-incident', incident: incident.id, revision: incident.revision, alerts: [...alerts], title: data.title, summary: data.summary, reason: data.reason});
          return null;
        }}>
          <fieldset className="workflow-options"><legend>Alert groups</legend>
            {attached.map(alert => <label className="workflow-choice" key={alert.id}>
              <input type="checkbox" checked={alerts.includes(alert.id)} onChange={e => setAlerts(current => e.target.checked ? [...current, alert.id] : current.filter(id => id !== alert.id))} />
              <span>{alertDisplay(alert,state).title}<small>{service(alert.service)} · {alert.environment}{!view && <> · {alert.source} · generation {alert.generation}</>} · {alert.state}</small></span>
            </label>)}
          </fieldset>
          <Field name="title" label="New incident title" />
          <Field name="summary" label="New incident impact summary" type="textarea" />
          <Field name="reason" label="Reason for splitting" type="textarea" />
        </Form> : <p>No attached alerts are available to split.</p>}
      </details>}
    </>}
    {confirm && <InlineConfirm action={confirm.type === 'merge-incidents' ? 'Merge selected incidents' : 'Split selected alerts'} keep="Keep incidents as they are" busy={busy} onCancel={() => setConfirm(null)} onConfirm={async () => {
      const result = await save(confirm);
      if (result) {
        setOutcome(confirm.type === 'split-incident'
          ? {kind: 'split', count: confirm.alerts.length, incidents: [{id: result.id, title: result.title}]}
          : {kind: 'merge', count: confirm.sources.length, incidents: confirm.sources.map((source: {id: string}) => ({id: source.id, title: state.incidents.find(item => item.id === source.id)?.title ?? 'Related incident'}))});
        setConfirm(null);setSources([]);setAlerts([]);
      }
    }}>{confirm.type === 'merge-incidents' ? 'Merge the selected incidents and retain their history?' : 'Move these alerts into the new incident?'}</InlineConfirm>}
    {error && <p role="alert">{error}</p>}
    {(!view || view === 'context') && retained.length > 0 && <section aria-label="Retained merged incidents">
      <h4>Retained source incidents</h4>
      {retained.map(source => <details key={source.id}>
        <summary>{source.title} · {service(source.service)}</summary>
        <p>{source.state}</p>
        {source.mergedInto && <p>Merged by {name(source.mergedInto.by)} · {time(source.mergedInto.at)}. {source.mergedInto.reason}</p>}
        <dl className="response-roles">
          <div><dt>Source assignee</dt><dd>{name(incidentAssignee(source))}</dd></div>
          <div><dt>Source commander</dt><dd>{name(source.commander)}</dd></div>
          <div><dt>Source scribe</dt><dd>{name(source.scribe)}</dd></div>
          <div><dt>Source communications</dt><dd>{name(source.communications)}</dd></div>
        </dl>
        <h4>Source runbook</h4>
        {source.runbook.length ? <ul className="workflow-history">{source.runbook.map((item, index) => <li key={index}>{item.done ? 'Done' : 'Open'} · {item.text}</li>)}</ul> : <p>No source runbook steps.</p>}
        {source.template && <><h4>Source template · version {source.template.version}</h4><p>{source.template.incidentType ?? 'No incident type selected'} · {source.template.impactPrompt}</p>
          <ul className="workflow-history">{source.template.checklist.map(item => <li key={item.id}>{item.done ? 'Done' : 'Open'} · {item.text}
            {item.history.map(change => <small key={change.id}>{change.done ? 'Completed' : 'Reopened'} by {checklistActor(state, change)} · {time(change.at)}</small>)}
          </li>)}</ul></>}
        <h4>Source follow-ups</h4>
        {source.actions.length ? <ul className="workflow-history">{source.actions.map(action => <li key={action.id}>{action.done ? 'Done' : 'Open'} · {action.title}
          <small>{name(action.owner)} · {action.priority ?? 'P2'} · {completionLabel(action.completionPolicy)} · due {time(action.due)}</small>
          {action.evidence && <p>{action.evidence}</p>}
          {action.submission && <small>Submitted by {followupActor(source, action, action.submission, name)} · {time(action.submission.at)} · {action.submission.evidence}</small>}
          {action.accepted && <small>{action.completionPolicy === 'human-review' ? 'Accepted' : 'Completed with evidence'} by {followupActor(source, action, action.accepted, name)} · {time(action.accepted.at)}</small>}
          {!action.done && member.active && member.role!=='viewer' && <>
            <Form busy={busy} label={`Submit evidence for ${action.title}`} onSubmit={data=>save({...data,type:'complete',incident:source.id,revision:source.revision,action:action.id})}><Field name="evidence" label={`Completion evidence for ${action.title}`} type="url" /></Form>
            {action.completionPolicy==='human-review'&&action.submission&&<Form busy={busy} label={`Accept completion of ${action.title}`} onSubmit={data=>save({...data,type:'accept-action',incident:source.id,revision:source.revision,action:action.id})}><Field name="reason" label={`Acceptance reason for ${action.title}`} type="textarea" /></Form>}
          </>}

        </li>)}</ul> : <p>No source follow-ups.</p>}
        <h4>Source evidence and decisions</h4>
        <ol className="events">{source.timeline.map(entry => <li className="event" key={entry.id}>
          <span className="event-symbol" aria-hidden />
          <div><div className="event-line"><strong>{entry.kind}</strong><time dateTime={entry.at}>{time(entry.at)}</time></div>
            <p>{timelineText(entry, state)}</p><small>{entry.metadata?.agent?.label ?? name(entry.actor)}</small>
            {entry.lifecycle?.member !== undefined && <small>Named responder: <strong>{entry.lifecycle.member === null ? 'Erased member' : name(entry.lifecycle.member)}</strong></small>}
          </div>
        </li>)}</ol>
      </details>)}
    </section>}
  </section>;
}
