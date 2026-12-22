import type { Entry, Incident, State } from '../family/response-operations/domain.ts';
import type { IncidentRelations } from '../incident-workflows/types-relations.ts';

export type Mark = { entry: Entry; from: string | null; to: string; kind: 'structured' | 'legacy-derived'; evidence?: string };
/** Who recorded an acknowledgment. With an agent, member is the responder it named: null when that person was erased or never recorded. */
export type Acknowledger = { by: 'person' | 'agent' | 'unknown'; agent: string | null; member: string | null; name: string | null };

const states = ['declared', 'acknowledged', 'mitigating', 'recovered', 'resolved'];
const unknown: Acknowledger = { by: 'unknown', agent: null, member: null, name: null };

/** The state changes an incident's timeline records, including entries older than structured ones. */
export function marks(incident: Incident): Mark[] {
  return incident.timeline.flatMap((entry): Mark[] => {
    if (entry.lifecycle) return [{entry, ...entry.lifecycle, kind: 'structured'}];
    if (entry.kind === 'declared') return [{entry, from: null, to: 'declared', kind: 'legacy-derived'}];
    if (entry.kind === 'bulk-resolve') return [{entry, from: null, to: 'resolved', kind: 'legacy-derived'}];
    if (entry.kind === 'bulk-acknowledge') return [{entry, from: 'declared', to: 'acknowledged', kind: 'legacy-derived'}];
    const match = entry.kind === 'transition' && /^(\w+) → (\w+): /u.exec(entry.text);
    return match && states.includes(match[1]) && states.includes(match[2])
      ? [{entry, from: match[1], to: match[2], kind: 'legacy-derived'}] : [];
  });
}
export const acknowledgements = (incident: Incident) => marks(incident).filter(mark => mark.to === 'acknowledged').map(mark => mark.entry);

export function memberName(state: State, id: string | null) {
  const member = state.members.find(row => row.id === id);
  return member?.erased ? 'Erased member' : member?.name ?? null;
}

/** Read from the entry itself. An incident split from an acknowledged one was acknowledged on its source, not by whoever split it. */
export function acknowledger(state: State, entry: Entry, incident?: Incident & IncidentRelations, seen = new Set<string>()): Acknowledger {
  if (entry.kind === 'split') {
    const source = state.incidents.find(row => row.id === incident?.splitFrom?.incident);
    const earlier = source && !seen.has(source.id) && acknowledgements(source).findLast(row => Date.parse(row.at) <= Date.parse(entry.at));
    return earlier ? acknowledger(state, earlier, source, seen.add(source.id)) : unknown;
  }
  const label = entry.metadata?.agent?.label, client = state.apiClients?.find(row => row.id === entry.actor), named = entry.lifecycle?.member;
  if (label || client || named !== undefined || entry.actor.startsWith('api-'))
    return { by: 'agent', agent: label ?? client?.name ?? null, member: named ?? null, name: named === null ? 'Erased member' : memberName(state, named ?? null) };
  return state.members.some(row => row.id === entry.actor)
    ? { by: 'person', agent: null, member: entry.actor, name: memberName(state, entry.actor) } : unknown;
}

/** One sentence for a person reading the report. */
export function acknowledgedText({ by, agent, name }: Acknowledger) {
  if (by === 'person') return `Acknowledged by ${name}.`;
  if (by === 'unknown') return 'The record does not say who acknowledged.';
  return `Acknowledged by an agent${agent ? `, ${agent}` : ''}. ${name ? `Named responder: ${name}.` : 'The record does not name a responder.'}`;
}
