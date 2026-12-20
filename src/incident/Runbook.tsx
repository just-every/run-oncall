import {autosaveRequest, useAutosave} from '../app/autosave/useAutosave';
import {SavedState, SaveFeedback} from '../app/autosave/SavedState';
import {request} from '../useWorkspace';
import type {Incident} from '../family/response-operations/domain';
import {refreshAfterWrite} from './refreshAfterWrite';
import {Form} from '../forms';
import {checklistActor, type IncidentProps} from './types';

export function Runbook(props: IncidentProps) {
  const {incident} = props;
  const snapshot = (record: Incident) => ({revision: record.revision, values: Object.fromEntries([
    ...record.runbook.map((step, index) => ['runbook:' + index, step.done]),
    ...(record.template?.checklist ?? []).map(step => ['template:' + step.id, step.done]),
  ]) as Record<string, boolean>});
  const read = async () => {
    const state = await request('/api/state');
    const record = state.incidents.find((item: Incident) => item.id === incident.id);
    if (!record) throw Error('This incident is no longer available.');
    return snapshot(record);
  };
  const save = useAutosave({storageKey: 'incident:' + incident.id + ':runbook', snapshot: snapshot(incident), read, write: async change => {
    const [kind, ...parts] = change.field.split(':');
    const id = parts.join(':');
    const result = await autosaveRequest('/api/command', {type: kind === 'runbook' ? 'runbook' : 'template-check', ...(kind === 'runbook' ? {index: Number(id)} : {item: id}), done: change.to, incident: incident.id, revision: change.revision});
    props.onSaved(result);
    await refreshAfterWrite(props.refresh).catch(() => {});
    return snapshot(result);
  }});
  const steps = [...incident.runbook.map((step, index) => ({...step, key: 'runbook:' + index, editable: props.canEdit, history: [] as {id: string; by: string; at: string}[]})), ...(incident.template?.checklist ?? []).map(step => ({...step, key: 'template:' + step.id, editable: props.canEdit && incident.commander === props.actor.id && incident.state !== 'resolved'}))];
  return <section className="incident-runbook" aria-label="Runbook">
    <div className="right-title"><h3>Runbook</h3><span>{steps.filter(step => save.values[step.key]).length}/{steps.length}</span></div>
    {steps.length ? <ul>{steps.map(step => <li key={step.key}>
      <label><input type="checkbox" aria-label={step.text} checked={save.values[step.key]} disabled={!step.editable} onChange={event => save.change(step.key, event.target.checked, 'choice')} /><span>{step.text}{step.history.length > 0 && <small>Last changed by {checklistActor(props.state, step.history.at(-1)!)}</small>}</span><SavedState state={save.states[step.key]} /></label>
      <SaveFeedback state={save.states[step.key]} retry={() => save.retry(step.key)} useMine={() => save.useMine(step.key)} />
    </li>)}</ul> : <p>No runbook was configured at declaration.</p>}
    {!!incident.template?.checklist.length && !incident.mergedInto && incident.state !== 'resolved' && <ChecklistAccess {...props} />}
  </section>;
}

function ChecklistAccess({state, incident, actor, busy, canEdit, mutate}: IncidentProps) {
  const selected = incident.timeline.find(entry => entry.id === incident.checklistDelegation)?.checklistAgent;
  const agents = new Map<string, string>();
  for (const client of state.apiClients ?? []) {
    if (client.owner === actor.id && client.active && client.permissions.includes('incidents:write') && client.services.includes(incident.service))
      agents.set('oncall-client:' + client.id, client.name);
  }
  for (const entry of state.audit) {
    const agent = entry.metadata?.agent;
    if (agent && !agent.client && agent.sponsor === actor.id && !agent.agent.id.startsWith('erased-'))
      agents.set(agent.agent.id, agent.agent.name);
  }
  return <div className="checklist-access">
    <small>{selected ? `Checklist delegate · ${selected}` : 'Only the lead can change the response checklist.'}</small>
    {canEdit && actor.id === incident.commander && <>
      {selected && <button type="button" className="quiet" disabled={busy}
        onClick={() => void mutate({type:'checklist-delegate', agent:null})}>Withdraw delegation</button>}
      <details><summary>{selected ? 'Change checklist delegate' : 'Delegate checklist updates'}</summary>
        <p>One agent you sponsor can mark response items complete or reopen them on this incident. No steps run automatically.</p>
        <Form busy={busy} label="Delegate updates" onSubmit={({agent}) => mutate({type:'checklist-delegate', agent})}>
          <label className="field">Agent ID<input name="agent" list="checklist-agents" required maxLength={200} autoComplete="off" /></label>
          <datalist id="checklist-agents">{Array.from(agents, ([id, name]) => <option key={id} value={id}>{name}</option>)}</datalist>
        </Form>
      </details>
    </>}
  </div>;
}
