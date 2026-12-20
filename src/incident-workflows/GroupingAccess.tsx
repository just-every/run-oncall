import type {Member, Service, State} from '../family/response-operations/domain';
import {SponsoredAgents} from '../incident/ChecklistAccess';
import {Form} from '../forms';
import {groupingDecision} from './grouping';

type Props = {state: State; service: Service; member: Member; busy: boolean; send: (command: any) => Promise<any>};
export function GroupingAccess({state, service, member, busy, send}: Props) {
  const current = groupingDecision(state, service.id);
  const choose = (agent: string | null, whole = false) => send({type:'grouping-delegate', service:service.id,
    workspaceRevision:state.revision, agent, ...(whole ? {wholeMerge:true} : {})});
  return <details className="checklist-access">
    <summary>Alert grouping delegation</summary>
    {current && <>
      <p>Alert grouping · {current.checklistAgent} for {state.members.find(row => row.id === current.actor)?.name} · {current.wholeMerge ? 'Whole incident merges allowed' : 'Merges limited to 1–200 alerts'}</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void choose(null)}>Withdraw grouping access</button>
    </>}
    <details>
      <summary>{current ? 'Change grouping agent' : 'Delegate alert grouping'}</summary>
      <p>Choose one agent you sponsor to merge incidents and split alerts within {service.name}. Requires incident read and grouping write permissions. Company policy applies. No paging or notifications.</p>
      <Form busy={busy} label="Authorize grouping" onSubmit={({agent, wholeMerge}) => choose(agent, wholeMerge === 'on')}>
        <label className="field">Grouping agent ID<input name="agent" list="grouping-agents" required maxLength={200} autoComplete="off"/></label>
        <label className="whole-merge"><input type="checkbox" name="wholeMerge"/> Allow whole incident merges, including sources with no alerts or more than 200 alerts</label>
        <p>Otherwise a merge requires 1–200 alerts. A split always requires 1–200 selected alerts.</p>
        <SponsoredAgents id="grouping-agents" state={state} service={service} actor={member} permission="grouping:write"/>
      </Form>
    </details>
  </details>;
}
