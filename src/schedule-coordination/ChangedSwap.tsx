import {useMemo} from 'react';
import {duration} from '../dry-run/report';
import type {Member} from '../family/response-operations/domain';
import {coverageSpans, type Schedule} from '../family/response-operations/schedules';
import type {ScheduleRecord} from './model';

export function ChangedSwap({schedule, members, swap}: {schedule: Schedule; members: Member[]; swap: ScheduleRecord}) {
  const {start, end, substitute, scheduleRevision} = swap.data;
  const role: 'primary' | 'backup' = swap.data.role;
  const shifts = useMemo(() => {
    // Acceptance can arrive before the refreshed rota. Never compare it with the pre-swap revision.
    if (schedule.revision <= scheduleRevision) return [];
    const result: {member: string | null; start: number; end: number}[] = [];
    for (const span of coverageSpans(schedule, members, Date.parse(start), Date.parse(end))) {
      const member = span.coverage[role];
      const previous = result.at(-1);
      if (previous && previous.member === member) previous.end = span.end;
      else result.push({member, start: span.start, end: span.end});
    }
    return result;
  }, [schedule, members, role, start, end, scheduleRevision]);
  if (shifts.every(shift => shift.member === substitute)) return null;

  const date = new Intl.DateTimeFormat(undefined, {timeZone: schedule.timezone, day: 'numeric', month: 'short', year: 'numeric'});
  const first = date.format(Date.parse(start));
  const sameDay = shifts.every(shift => date.format(shift.start) === first && date.format(shift.end) === first);
  const time = (at: number) => <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(undefined, {
    timeZone: schedule.timezone, timeZoneName: 'shortOffset', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    second: at % 60000 ? '2-digit' : undefined, fractionalSecondDigits: at % 1000 ? 3 : undefined,
    day: sameDay ? undefined : 'numeric', month: sameDay ? undefined : 'short', year: sameDay ? undefined : 'numeric',
  })}</time>;
  return <div className="oc-swap-change">
    <h3>Current {role} cover</h3>
    <p className="oc-quiet">{sameDay && first + ' · '}{schedule.timezone}</p>
    {shifts.map(shift => <p key={shift.start}>
      <strong>{shift.member === null ? 'Uncovered for ' + duration(shift.end - shift.start) : members.find(m => m.id === shift.member)?.name ?? 'Erased member'}</strong>
      <span>{time(shift.start)} – {time(shift.end)}</span>
    </p>)}
    <strong>Original swap</strong>
  </div>;
}
