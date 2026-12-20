import { useState } from 'react';
import { Form } from '../forms';
import { OneTimeSecret } from '../integrations/OneTimeSecret';
import { privateKey, type IntegrationProps } from '../integrations/catalog';

export const permissionAreas = [ ['incidents', 'Incidents', true], ['services', 'Services', true], ['templates', 'Incident templates', true], ['schedules', 'Rotas', true], ['actions', 'Follow-ups', true], ['analytics', 'Response numbers', false], ['integrations', 'Integrations', false], ['responders', 'Responders', false] ] as const;
export function ClientCreate({ state, busy, run, onDone }: Pick<IntegrationProps, 'state' | 'busy' | 'run'> & {onDone?:()=>void}) {
  const [name, setName] = useState(''), [service, setService] = useState(state.services[0]?.id ?? '');
  const [grouping, setGrouping] = useState(false);
  const [grants, setGrants] = useState<Record<string, string>>({ incidents: 'read' }), [created, setCreated] = useState(''),[error,setError]=useState('');
  if (created) return <OneTimeSecret value={created} onDone={() => { setCreated(''); setName(''); setGrouping(false); onDone?.(); }} />;
  if (!state.services.length) return <p><a href="/settings/services">Add a service first</a></p>;
  return <Form busy={busy} label="Create client" onSubmit={async () => {
    const key = privateKey(), permissions = permissionAreas.flatMap(([area]) => grants[area] ? [area + ':read', ...(grants[area] === 'write' ? [area + ':write'] : [])] : []);
    if (grouping) {
      if (!permissions.includes('incidents:read')) permissions.push('incidents:read');
      permissions.push('grouping:write');
    }
    if(!permissions.length){setError('Choose at least one permission.');return false;}setError('');
    if (await run('/api/automation/clients', { name, services: [service], permissions, key }, 'Client created')) setCreated(key);
    return false;
  }}>
    {error&&<p role="alert">{error}</p>}<label className="field">Name<input aria-label="Name" autoFocus required maxLength={100} value={name} onChange={e => setName(e.target.value)} /></label>
    {state.services.length > 1 ? <label className="field">Service<select aria-label="Service" value={service} onChange={e => setService(e.target.value)}>{state.services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label> : <p>{state.services[0].name}</p>}
    <fieldset><legend>Permissions</legend>{permissionAreas.map(([area, label, writable]) => <label className="field" key={area}>{label}<select aria-label={label} value={grants[area] ?? ''} onChange={e => setGrants({ ...grants, [area]: e.target.value })}><option value="">No access</option><option value="read">Read</option>{writable && <option value="write">Read and change</option>}</select></label>)}
      <label><input type="checkbox" checked={grouping} onChange={event => setGrouping(event.target.checked)}/> Correct alert grouping through MCP (includes incident read access and needs separate service delegation)</label>
    </fieldset>
  </Form>;
}
