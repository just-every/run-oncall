import type {Incident, Member, Service, State} from '../family/response-operations/domain';
import {Form} from '../forms';
import {acceptsStanding, checklistDecision, standingDecision} from '../incident-workflows/checklist-standing';
import {memberName} from './types';

type Props = {
  state: State;
  service: Service;
  actor: Member;
  incident?: Incident;
  busy: boolean;
  submit: (input: any) => Promise<any>;
};

export function SponsoredAgents({state, service, actor, permission, id}: Pick<Props,'state'|'service'|'actor'> & {
  permission: 'templates:write' | 'incidents:write' | 'grouping:write'; id: string;
}) {
  const agents = new Map<string, string>();
  for (const client of state.apiClients ?? []) {
    if (client.owner === actor.id && client.active && client.permissions.includes(permission) && (permission !== 'grouping:write' || client.permissions.includes('incidents:read')) && client.services.includes(service.id))
      agents.set('oncall-client:' + client.id, client.name);
  }
  for (const entry of state.audit) {
    const agent = entry.metadata?.agent;
    if (agent && !agent.client && agent.sponsor === actor.id && !agent.agent.id.startsWith('erased-'))
      agents.set(agent.agent.id, agent.agent.name);
  }
  return <datalist id={id}>{Array.from(agents, ([value, name]) => <option key={value} value={value}>{name}</option>)}</datalist>;
}

export function ChecklistAccess({state, service, actor, incident, busy, submit}: Props) {
  const current = incident && checklistDecision(state, incident);
  const standing = standingDecision(state, service, actor.id);
  const canChoose = incident ? actor.id === incident.commander && ['responder', 'admin'].includes(actor.role) : actor.role === 'admin';
  const canApply = !incident || acceptsStanding(state, incident);
  const continuing = (agent: string | null) => submit({type:'checklist-standing', service:service.id, workspaceRevision:state.revision, agent});
  const local = (agent: string | null) => submit({type:'checklist-delegate', agent});
  return <div className="checklist-access">
    {incident && <small>{current
      ? `Checklist delegate · ${current.checklistAgent} for ${memberName(state, current.actor)} · ${current.checklistService ? 'Continuing' : 'This incident only'}`
      : 'Only the lead can change this response checklist.'}</small>}
    {incident && canChoose && current && <button type="button" className="quiet" disabled={busy}
      onClick={() => void local(null)}>{standing ? 'Withdraw for this incident' : 'Withdraw delegation'}</button>}
    {standing && (!incident || canChoose) && <>
      <p>Your continuing delegate for {service.name} is {standing.checklistAgent}.</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void continuing(null)}>Withdraw continuing delegation</button>
    </>}
    {canChoose && <details key={incident?.id ?? service.id}>
      <summary>{incident ? current ? 'Change checklist delegate' : 'Delegate checklist updates' : 'Choose a continuing delegate'}</summary>
      <p>One agent you sponsor can complete or reopen items while its access and company policy allow it. No steps run automatically. Follow-up acceptance stays separate.</p>
      <p>Continuing delegation covers open checklists you lead for {service.name} and new incidents where you take first command. Changing leads ends access on that incident. Incident choices take priority.</p>
      {!canApply && <p>A continuing choice will leave this checklist unchanged.</p>}
      <Form busy={busy} label="Delegate updates" onSubmit={({agent, scope}) => incident && scope !== 'standing' ? local(agent) : continuing(agent)}>
        {incident && <label className="field">Applies to<select name="scope">
          <option value="incident">This incident only</option>
          <option value="standing">Continue when I lead {service.name}</option>
        </select></label>}
        <label className="field">Agent ID<input name="agent" list="checklist-agents" required maxLength={200} autoComplete="off" /></label>
        <SponsoredAgents id="checklist-agents" state={state} service={service} actor={actor} permission="incidents:write"/>
      </Form>
    </details>}
  </div>;
}
