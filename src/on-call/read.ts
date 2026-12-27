import {scheduleServices, coverage, preview} from '../family/response-operations/schedules';
import {scheduleOutlook, type RoleOutlook} from '../schedule-coverage/now-next';
import type {State} from '../family/response-operations/domain';
import type {PagingArchive} from '../family/response-operations/paging-archive';

const DAY = 86_400_000;
const roles = ['primary', 'backup'] as const;
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export type OnCallMember = {id: string; name: string};
export type OnCallBand = {role: 'primary' | 'backup'; member: OnCallMember | null; from: string; to: string};
export type OnCallRota = {
  id: string; name: string; service: {id: string; name: string}; zone: string; validFrom: string;
  rhythm: {every: number; weekday: string; time: string};
  now: {primary: OnCallMember | null; backup: OnCallMember | null; until: string | null};
  next: {at: string; primary: OnCallMember | null; backup: OnCallMember | null} | null;
  turns: Record<'primary' | 'backup', RoleOutlook & {name?: string}>;
  primaryLayers: number;
  gapEdges: {before: OnCallBand['role'][]; after: OnCallBand['role'][]};
  gaps: {role: 'primary' | 'backup'; from: string; to: string}[];
  week: OnCallBand[];
};
export type OnCall = {at: string; rotas: OnCallRota[]; unrostered: {id: string; name: string}[]};

/** All windows use the same half-open, named-zone resolver as the private ICS feed. */
export function onCall(workspace: State, archive: Pick<PagingArchive, 'schedules'>, at: number): OnCall {
  const member = (id: string | null): OnCallMember | null => {
    const person = workspace.members.find(row => row.id === id);
    return person ? {id: person.id, name: person.name} : null;
  };
  const rotas = archive.schedules.flatMap(schedule => {
    const services=scheduleServices(schedule).map(id=>workspace.services.find(row=>row.id===id));
    const service=services[0];
    if (!service||services.some(s=>!s)) return [];
    const now = coverage(schedule, workspace.members, at);
    const ends = now.windows.flatMap(window => window.end && Date.parse(window.end) > at ? [Date.parse(window.end)] : []);
    const nextAt = ends.length ? Math.min(...ends) : null;
    const next = nextAt === null ? null : coverage(schedule, workspace.members, nextAt);
    const from = at - DAY, to = at + 7 * DAY, weekEnd = at + 6 * DAY;
    const values = preview(schedule, workspace.members, from, to);
    const {turns} = scheduleOutlook(schedule, workspace.members, now, values);
    const named = (turn: RoleOutlook) => turn.next ? {...turn, name: member(turn.next.member)?.name} : turn;
    const week: OnCallBand[] = [];
    for (const role of roles) for (let index = 0; index < values.length; index++) {
      const value = values[index], end = Math.min(to, values[index + 1]?.at ?? to);
      if (value.at < weekEnd) {
        const band = {role, member: member(value[role]), from: new Date(value.at).toISOString(), to: new Date(Math.min(end, weekEnd)).toISOString()};
        const previous = week.at(-1);
        if (previous?.role === role && previous.member?.id === band.member?.id && previous.to === band.from) previous.to = band.to;
        else week.push(band);
      }
    }
    const gaps = week.filter(band => !band.member).map(({role, from, to}) => ({role, from, to}));
    // Keep gap endpoints aligned with the chart. Only mark a clipped edge
    // when the role is also uncovered on the other side of that edge.
    const before = from > Date.UTC(2000, 0, 1) && roles.some(role => !values[0][role])
      ? coverage(schedule, workspace.members, from - 1) : null;
    const after = values.findLast(value => value.at <= weekEnd)!;
    const gapEdges = {
      before: roles.filter(role => !values[0][role] && before?.[role] === null),
      after: roles.filter(role => !after[role] && gaps.some(gap => gap.role === role && Date.parse(gap.to) === weekEnd)),
    };
    const anchor = schedule.primary.anchorLocal;
    return [{id: schedule.id, name: schedule.name, service: {id: service.id, name: services.map(s=>s!.name).join(' · ')}, zone: schedule.timezone, validFrom: schedule.validFrom,
      primaryLayers: schedule.layers?.filter(layer => layer.role === 'primary').length ?? 0,
      turns: {primary: named(turns.primary), backup: named(turns.backup)},
      rhythm: {every: schedule.primary.periodDays, weekday: weekdays[new Date(anchor + 'Z').getUTCDay()], time: anchor.slice(11, 16)},
      now: {primary: member(now.primary), backup: member(now.backup), until: nextAt === null ? null : new Date(nextAt).toISOString()},
      next: next && nextAt !== null ? {at: new Date(nextAt).toISOString(), primary: member(next.primary), backup: member(next.backup)} : null, gapEdges, gaps, week}];
  });
  return {at: new Date(at).toISOString(), rotas, unrostered: workspace.services.filter(service => !archive.schedules.some(schedule=>scheduleServices(schedule).includes(service.id))).map(({id, name}) => ({id, name}))};
}
