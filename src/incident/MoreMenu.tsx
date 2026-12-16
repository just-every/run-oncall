import {useEffect, useRef} from 'react';
import {ActionSheet} from './more/ActionSheet';

const actionGroups = [
  {label: 'Coordinate', items: [
    ['followups', 'Follow-ups'], ['people', 'People and priority'],
    ['responders', 'Request responders'], ['handoff', 'Handoff draft'],
  ]},
  {label: 'Manage incident', items: [
    ['snooze', 'Snooze'], ['merge', 'Merge related incidents'],
    ['split', 'Split alerts into a new incident'], ['test', 'Send test page'],
  ]},
  {label: 'Investigate', items: [
    ['changes', 'Recent changes'], ['context', 'Service context'],
  ]},
] as const;
type ActionEntry = typeof actionGroups[number]['items'][number];
export const incidentActions = actionGroups.flatMap<ActionEntry>(group => group.items);
export type IncidentAction = ActionEntry[0];
export function MoreMenu({demo, canEdit, choose, close}: {demo: boolean; canEdit: boolean; choose: (action: IncidentAction) => void; close: () => void}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus();}, []);
  const visible = (id: IncidentAction) => (id !== 'test' || demo && canEdit) && (canEdit || !['snooze', 'merge', 'split', 'test'].includes(id));
  return <ActionSheet title="Incident actions" menu close={close}>
    <div ref={menu} role="menu" aria-label="Incident actions" className="incident-action-list" onKeyDown={event => {
      const buttons = Array.from(menu.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : event.key === 'ArrowUp' ? (index + buttons.length - 1) % buttons.length : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
      if (next >= 0) {event.preventDefault(); buttons[next].focus();}
    }}>
      {actionGroups.map(({label, items}) => {
        const actions = items.filter(([id]) => visible(id));
        return actions.length > 0 && <div key={label} role="group" aria-label={label}>
          <span aria-hidden="true">{label}</span>
          {actions.map(([id, title]) => <button type="button" role="menuitem" key={id} onClick={() => choose(id)}>{title}</button>)}
        </div>;
      })}
    </div>
  </ActionSheet>;
}
