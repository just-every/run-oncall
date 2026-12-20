import type { Entry, Incident } from '../family/response-operations/domain.ts';

export type CommandPeriod = { entry: Entry; member?: string | null; first: boolean };

// Assignment descriptions can repeat. Keep the event identity and the actual
// assigned member. Older role records have only the role prefix, no member ID.
export const assignsCommand = (entry: Entry) => entry.kind === 'assign-role' &&
  (entry.commander !== undefined || entry.text.startsWith('commander: '));

export function commandHistory(incident: Incident) {
  let seen = false;
  let current: CommandPeriod | undefined;
  const losses = new Set(incident.deadlines?.filter(d => d.kind !== 'initial-acknowledgment')
    .map(d => 'deadline-fired:' + d.id));
  return (entry: Entry) => {
    if (assignsCommand(entry)) {
      current = entry.commander === null ? undefined : {entry, member: entry.commander, first: !seen};
      seen = true;
    } else if (entry.kind === 'deadline-fired' && losses.has(entry.id) || entry.lifecycle?.to === 'resolved') {
      current = undefined;
      seen = true;
    } else if (entry.lifecycle?.to === 'acknowledged' && entry.kind !== 'split') {
      // Acknowledging for an assigned lead changes the assignee, not command.
      current ??= {entry, member: entry.lifecycle.member === undefined ? entry.actor : entry.lifecycle.member, first: !seen};
      seen = true;
    } else if (!entry.lifecycle && (entry.kind === 'transition' || entry.kind === 'bulk-acknowledge')) {
      // Legacy lifecycle events cannot prove that a later return is first command.
      seen = true;
    }
    return current;
  };
}

export function currentCommand(incident: Incident) {
  const advance = commandHistory(incident);
  let command;
  for (const entry of incident.timeline) command = advance(entry);
  return command;
}

// A later command period needs a deliberate new choice made during that
// period. Event IDs distinguish repeated assignments even at identical times.
export function coversCommand(decision: Entry, command?: CommandPeriod) {
  return !!command && (command.member === undefined || command.member === decision.actor) &&
    (command.first || decision.checklistCommands?.includes(command.entry.id));
}
