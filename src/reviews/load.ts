import type { State } from '../family/response-operations/domain.ts';
import { coverageSpans, scheduleServices, type Schedule } from '../family/response-operations/schedules.ts';
import type { ResponseReport } from './report.ts';
import type { AlertNoise } from './noise.ts';

export type Scheduling = {revision: number; schedules: Schedule[]};
type Interval = [number, number];
const DAY_SECONDS = 86_400;

function seconds(intervals: Interval[]): number {
  let total = 0, end = -Infinity;
  for (const [start, stop] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (stop > end) { total += stop - Math.max(start, end); end = stop; }
  }
  return total / 1000;
}
const ratio = (value: number, total: number) => total > 0 ? value / total : null;
function slot<T>(map: Map<string, T>, key: string, make: () => T): T {
  if (!map.has(key)) map.set(key, make());
  return map.get(key)!;
}

/** Scheduled coverage per responder and service from current schedules, and acknowledgement load normalised by it. */
export function coverageLoad(state: State, scheduling: Scheduling, report: ResponseReport) {
  const from = Date.parse(report.cohort.from), observed = Date.parse(report.generatedAt);
  const through = Math.max(from, Math.min(Date.parse(report.cohort.to), observed));
  const selected = report.cohort.service;
  const serviceIdsInView = new Set(state.services.map(s => s.id));
  const schedules = scheduling.schedules.filter(s => selected === null || scheduleServices(s).includes(selected))
    .sort((a, b) => a.id.localeCompare(b.id));
  const held = new Map<string, {primary: Interval[]; backup: Interval[]}>();
  const covered = new Map<string, {schedules: Schedule[]; primary: Interval[]}>();
  for (const schedule of schedules) {
    // A shared shift covers each listed service in the report, but the responder holds it only once.
    const ids = selected === null ? scheduleServices(schedule).filter(id => id === schedule.service || serviceIdsInView.has(id)) : [selected];
    const services = ids.map(id => slot(covered, id, () => ({schedules: [], primary: []})));
    for (const service of services) service.schedules.push(schedule);
    for (const span of coverageSpans(schedule, state.members, from, through)) {
      const interval: Interval = [span.start, span.end];
      for (const window of span.coverage.windows)
        if (window.member !== null) slot(held, window.member, () => ({primary: [], backup: []}))[window.role].push(interval);
      if (span.coverage.primary !== null) for (const service of services) service.primary.push(interval);
    }
  }
  // An incident declared in this period may be acknowledged after its end.
  const scheduledAt = (member: string, service: string, at: number) => covered.get(service)?.schedules.some(s =>
    coverageSpans(s, state.members, at, at + 1).some(span => span.coverage.primary === member || span.coverage.backup === member)) ?? false;
  let unknownAcknowledgements = report.cohort.erased;
  const acknowledgements = report.incidents.flatMap(({service, mtta}) => {
    if (!mtta.acknowledgedBy) return [];
    const at = Date.parse(mtta.sourceAt ?? '');
    // A retained entry can postdate a replay's observation. It cannot supply load at that instant.
    if (at > observed) {
      unknownAcknowledgements++;
      return [];
    }
    const {by, member} = mtta.acknowledgedBy;
    return [{by, member, service, scheduled: member !== null && mtta.status === 'measured' ? scheduledAt(member, service, at) : null}];
  });
  const byAgent = (rows: typeof acknowledgements) => rows.filter(a => a.by === 'agent').length;
  const totalPrimary = [...held.values()].reduce((sum, h) => sum + seconds(h.primary), 0);
  const people = [...new Set([...held.keys(), ...acknowledgements.flatMap(a => a.member ?? [])])];
  const responders = people.map(id => {
    const member = state.members.find(m => m.id === id), mine = acknowledgements.filter(a => a.member === id);
    const primarySeconds = seconds(held.get(id)?.primary ?? []), backupSeconds = seconds(held.get(id)?.backup ?? []);
    const acknowledgementShare = ratio(mine.length, acknowledgements.length), primaryShare = ratio(primarySeconds, totalPrimary);
    return {member: id, name: member?.name ?? null, current: !!member?.active, primarySeconds, backupSeconds,
      acknowledgements: mine.length, acknowledgedByAgent: byAgent(mine), outsideCoverage: mine.filter(a => a.scheduled === false).length,
      unknownTime: mine.filter(a => a.scheduled === null).length,
      per24PrimaryHours: ratio(mine.length, primarySeconds / DAY_SECONDS), acknowledgementShare, primaryShare,
      loadToCoverage: acknowledgementShare === null || !primaryShare ? null : acknowledgementShare / primaryShare};
  }).sort((a, b) => (a.name ?? a.member).localeCompare(b.name ?? b.member) || a.member.localeCompare(b.member));
  const range = (through - from) / 1000;
  const serviceIds = [...new Set([...covered.keys(), ...report.incidents.map(i => i.service)])].sort();
  const services = serviceIds.map(id => {
    const coverage = covered.get(id), primarySeconds = coverage ? seconds(coverage.primary) : null;
    const incidents = report.incidents.filter(i => i.service === id).length;
    return {service: id, name: state.services.find(s => s.id === id)?.name ?? null, schedules: coverage?.schedules.length ?? 0,
      incidents, acknowledgements: acknowledgements.filter(a => a.service === id).length,
      primarySeconds, uncoveredPrimarySeconds: primarySeconds === null ? null : range - primarySeconds,
      per24PrimaryHours: primarySeconds === null ? null : ratio(incidents, primarySeconds / DAY_SECONDS)};
  });
  return {schedulingRevision: scheduling.revision, from: new Date(from).toISOString(), through: new Date(through).toISOString(),
    schedules: schedules.map(s => ({id: s.id, name: s.name, service: selected ?? s.service, revision: s.revision, timezone: s.timezone})),
    acknowledged: acknowledgements.length, acknowledgedByAgent: byAgent(acknowledgements), unnamedAcknowledgements: acknowledgements.filter(a => a.member === null).length,
    unacknowledged: report.incidents.length - acknowledgements.length - unknownAcknowledgements, unknownAcknowledgements, responders, services,
    basis: [
      'Scheduled hours come from the current revision of each schedule (its rotations and overrides) and current membership, over the cohort range up to the observation time. They are scheduled hours, not worked hours.',
      'Earlier schedule revisions are not retained, so a schedule change recomputes past scheduled hours; the schedule revisions used are listed. A slot held by a member who is now inactive or not a responder counts as uncovered.',
      'Erased cases and first acknowledgements dated after the observation have unknown acknowledgement state at that time. Neither contributes to responder load or shares.',
      'The first explicit acknowledgement counts with the incident’s declaration period, even when recorded after that period. Outside coverage checks primary and backup duty for that service at the time of acknowledgement.',
      'An agent’s acknowledgement counts for the responder it named and also as by an agent. Acknowledgements without a named responder and incidents without an acknowledgement stay unattributed.',
      'Responder rates count first acknowledgements per 24 scheduled primary hours. Service rates count incidents declared per 24 hours with primary coverage. Neither rate is available without primary hours.',
      'Load to coverage divides the share of acknowledgements by the share of primary hours. A value of 1 means load in proportion to coverage. A shared shift counts for each service it covers. Overlapping hours count once per service and once per responder in each role.',
      'Teams are not modelled yet, so load is broken out by responder and by service.',
    ]};
}
export type CoverageLoad = ReturnType<typeof coverageLoad>;
export type ProjectedReport = ResponseReport & {load: CoverageLoad; noise: AlertNoise};
