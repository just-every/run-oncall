import type {Service, State} from '../family/response-operations/domain';
import {togetherChoices} from '../orchestration/outage';
import {autosaveRequest, useAutosave} from '../app/autosave/useAutosave';
import {SavedState, SaveFeedback} from '../app/autosave/SavedState';
import {request} from '../useWorkspace';

const off = 'Off: every alert pages by itself';
export const togetherOptions = <><option value="">{off}</option>{togetherChoices.map(minutes => <option key={minutes} value={minutes}>Within {minutes} minutes of the first</option>)}</>;
export const togetherText = (service: Service) => service.pageTogether ? `Within ${service.pageTogether.minutes} minutes of the first` : off;

export function PageTogether({service, revision, refresh}: {service: Service; revision: number; refresh: () => Promise<void>}) {
  const snapshot = (service: Service | undefined, revision: number) => ({values: {minutes: String(service?.pageTogether?.minutes ?? '')}, revision});
  const number = (value: string) => value ? Number(value) : null;
  const save = useAutosave({storageKey: 'page-together:' + service.id, snapshot: snapshot(service, revision),
    read: async () => {
      const latest: State = await request('/api/state');
      return snapshot(latest.services.find(row => row.id === service.id), latest.revision);
    },
    write: async ({from, to}) => {
      await autosaveRequest('/api/command', {type: 'service', id: service.id, field: 'pageTogether', from: number(from), to: number(to)});
      const latest: State = await request('/api/state');
      void refresh();
      return snapshot(latest.services.find(row => row.id === service.id), latest.revision);
    }});
  return <details><summary>Alerts that page together</summary>
    <p>When several checks of this service fail together, the person on call gets one page that names them all, and one answer stops them all. A worse alert than the one answered pages again.</p>
    <div className="autosave-form">
      <label className="field"><span>One page for alerts that open <SavedState state={save.states.minutes}/></span>
        <select aria-label="One page for alerts that open" value={save.values.minutes} onChange={event => save.change('minutes', event.target.value, 'choice')}>{togetherOptions}</select>
      </label>
      <SaveFeedback state={save.states.minutes} retry={() => save.retry('minutes')} useMine={() => save.useMine('minutes')} format={value => value ? `Within ${value} minutes of the first` : off}/>
    </div>
    <p>A change applies to alerts that open after it.</p>
  </details>;
}
