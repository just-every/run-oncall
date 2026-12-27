import {coverage, coverageSpans, resolveLocal, wallCrossings, type Coverage, type CoverageMember, type Schedule} from '../family/response-operations/schedules';
import {localParts} from './layers';

const roles = ['primary', 'backup'] as const;
type Role = typeof roles[number];
const day = 86_400_000;
const supportedUntil = Date.UTC(2101, 0, 1);

/** The next staffed turn and any loss of coverage before it. A rota end
 * and a bounded search without a result are distinct from a hand-over. */
export type RoleOutlook = {
  gapAt?: number;
  next?: {at: number; member: string; layer?: string};
  endsAt?: number;
  limitedUntil?: number;
};

const windowFor = (value: Coverage, role: Role) => value.windows.find(window => window.role === role)!;
const winner = (value: Coverage, role: Role) => windowFor(value, role).decisions?.findIndex(d => d.state === 'winner') ?? -1;

function turnClock(schedule: Schedule, role: Role, value: Coverage) {
  const index = winner(value, role);
  // Decisions are in role-layer order, even when layer names repeat.
  const layer = index < 0 ? undefined : schedule.layers?.filter(l => l.role === role)[index];
  const rotation = layer?.rotation ?? schedule[role];
  const zone = layer?.rotationTimezone ?? layer?.timezone ?? schedule.timezone;
  const p = localParts(zone, value.at);
  const local = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  return {rotation, zone, local};
}

// The resolver also cuts windows at other layers' thresholds and, for backup,
// potential primary conflicts. With an unchanged holder, only a new winning
// assignment or a real turn of that assignment starts another shift.
function startsTurn(schedule: Schedule, role: Role, before: Coverage, after: Coverage) {
  const previous = windowFor(before, role), current = windowFor(after, role);
  if (!previous.end || Date.parse(previous.end) !== after.at) return false;
  if (previous.origin !== current.origin) return true;
  if (current.origin === 'override') {
    return schedule.overrides.some(o => o.role === role && Date.parse(o.start) === after.at);
  }
  const index = winner(after, role);
  if (index !== winner(before, role)) return true;
  const {rotation, zone, local} = turnClock(schedule, role, after);
  const elapsed = Date.parse(local + 'Z') - Date.parse(rotation.anchorLocal + 'Z');
  return elapsed % (rotation.periodDays * day) === 0 && resolveLocal(local, zone, rotation.ambiguity) === after.at;
}

/** Read the same resolved boundaries for the list and the per-role summary.
 * The list already has a week's preview and doesn't need the separate search
 * for a different holder. Never change the immediate boundary API. */
export function scheduleOutlook(schedule: Schedule, members: CoverageMember[], now: Coverage, preview?: Coverage[]) {
  const upcoming: Record<Role, Coverage | null> = {primary: null, backup: null};
  const handover: Record<Role, Coverage | null> = {primary: null, backup: null};
  const turns: Record<Role, RoleOutlook> = {primary: {}, backup: {}};
  const eligible = new Set(members.filter(m => m.active && ['admin', 'responder'].includes(m.role)).map(m => m.id));
  const possible: Role[] = [], canChange: Role[] = [];
  for (const role of roles) {
    const layers = schedule.layers?.filter(l => l.role === role) ?? [];
    const slots = layers.length ? layers.flatMap(l => l.rotation.members) : schedule[role].members;
    const covers = schedule.overrides.filter(o => o.role === role && Date.parse(o.end) > now.at).flatMap(o => o.member ? [o.member] : []);
    const candidates = [...slots, ...covers].filter(id => eligible.has(id));
    if (candidates.length) possible.push(role);
    if (!preview && now[role] && candidates.some(id => id !== now[role])) canChange.push(role);
  }
  const until = Math.min(supportedUntil, schedule.validUntil ? Date.parse(schedule.validUntil) : Infinity);
  const through = Math.min(now.at + 366 * day, until);
  // Keep the first-coverage search half-open. A current 366-day turn
  // can end exactly at its limit, or later if that local clock went back.
  function turnEnd(role: Role) {
    if (!now[role] || through === until || windowFor(now, role).origin === 'override') return through;
    const {rotation, zone, local} = turnClock(schedule, role, now);
    if (rotation.periodDays < 366) return through;
    const wall = Date.parse(local + 'Z') + rotation.periodDays * day;
    return Math.min(until, Math.max(through, ...wallCrossings(wall, zone)) + 1);
  }
  const end = {primary: turnEnd('primary'), backup: turnEnd('backup')};
  const displayEnd = Math.max(end.primary, end.backup);
  const changeBy = Math.min(through, now.at + 90 * day);
  let current = now, values = preview ?? [], index = 0;
  while (true) {
    const ends = current.windows.flatMap(w => w.end && Date.parse(w.end) > current.at ? [Date.parse(w.end)] : []);
    const boundary = Math.min(...ends);
    if (boundary >= displayEnd) break;
    const needHandover = boundary < changeBy && canChange.some(role => !handover[role]);
    if (!needHandover && possible.every(role => turns[role].next)) break;

    // A batch reuses the resolver for every cut. Start only at a real window
    // end so the artificial end of a batch can never become a hand-over.
    while (index < values.length && values[index].at < boundary) index++;
    if (values[index]?.at !== boundary) {
      values = coverageSpans(schedule, members, boundary, Math.min(displayEnd, boundary + 7 * day)).map(s => s.coverage);
      index = 0;
    }
    const before = current;
    current = values[index++];
    for (const role of possible) {
      const holder = current[role], turn = turns[role];
      if (boundary < through && !upcoming[role] && holder) upcoming[role] = current;
      if (needHandover && now[role] && !handover[role] && holder && holder !== now[role]) handover[role] = current;
      if (turn.next || boundary >= (turn.gapAt ? through : end[role])) continue;
      if (!holder) {
        if (now[role]) turn.gapAt ??= boundary;
      } else if (holder !== before[role] || startsTurn(schedule, role, before, current)) {
        const layer = windowFor(current, role).decisions?.find(d => d.state === 'winner');
        turn.next = {at: boundary, member: holder, ...(layer && {layer: layer.name})};
      }
    }
  }
  for (const role of possible) {
    const turn = turns[role];
    if (turn.next) continue;
    if (now[role] && !turn.gapAt && schedule.validUntil && end[role] === until) turn.endsAt = until;
    else if (through < until) turn.limitedUntil = through;
  }
  return {turns, upcoming, handover, searchThrough: new Date(through).toISOString(), limited: possible.filter(role => !upcoming[role] && through < until)};
}

export function scheduleNowNext(schedule: Schedule, members: CoverageMember[], at: number) {
  const now = coverage(schedule, members, at);
  const next = Object.fromEntries(now.windows.map(window => {
    const end = window.end ? Date.parse(window.end) : Infinity;
    return [window.role, end < supportedUntil ? coverage(schedule, members, end) : null];
  }));
  return {now, next, ...scheduleOutlook(schedule, members, now)};
}
