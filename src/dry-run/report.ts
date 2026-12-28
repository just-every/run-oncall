import type {State} from '../family/response-operations/domain';
import type {OldEvent, Period} from './events';
import type {PlannedPage, Replayed} from './replay';

type Better = 'old' | 'new' | 'same' | null;
export type Example = {at: string; title: string; old: string; new: string; better: Better; note?: string; url?: string};
export type DryRunAnswer = {
  basis: 'replay' | 'side_by_side'; period: Period; ran_at: string; cases: number; headline: string;
  measures: {label: string; old: string | null; new: string | null; better: Better}[];
  examples: Example[]; not_compared: string[]; url?: string;
};
export type Outcome = 'paged' | 'joined' | 'held' | 'late' | 'nobody' | 'no-service';
export type DryRunCase = Example & {n: number; service: string; urgency: 'high' | 'low'; outcome: Outcome};
export type DryRunReport = DryRunAnswer & {source: 'supplied' | 'import'; all: DryRunCase[]; comparison?: ReturnType<typeof compare>};
/** Whether this installation could send one planned page today, and why not. */
export type Sendable = (page: PlannedPage) => {ok: boolean; reason: string};

const minute = 60_000;
export function duration(ms: number) {
  // An acknowledgement just before a page must not round up to the page's time.
  if (ms < minute) return `${ms / 1000} s`;
  const minutes = Math.floor(ms / minute), hours = Math.floor(minutes / 60);
  return [hours >= 24 && `${Math.floor(hours / 24)} d`, hours % 24 && `${hours % 24} h`,
    minutes % 60 && `${minutes % 60} min`, ms % minute && `${ms % minute / 1000} s`].filter(Boolean).join(' ');
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const listed = (items: string[]) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length ? sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2 : null;
};

function oldText(event: OldEvent) {
  const at = Date.parse(event.at), after = (time: string) => duration(Date.parse(time) - at);
  return [
    event.acknowledged_at ? `${event.acknowledged_by ?? 'Somebody'} acknowledged it after ${after(event.acknowledged_at)}.` : event.incomplete ? 'Its record is incomplete, and names no usable acknowledgement.' : 'No acknowledgement was recorded.',
    event.resolved_at ? `${event.closed_by === 'timeout' ? 'It gave up' : 'It was over'} after ${after(event.resolved_at)}.` : 'No end was recorded.',
    event.pages === undefined ? '' : `${plural(event.pages, 'message')} sent${event.escalations ? `, passed on ${plural(event.escalations, 'time')}` : ''}.`,
    event.asked?.length ? `It last asked after ${after(event.asked.at(-1)!.at)}.` : '',
  ].filter(Boolean).join(' ');
}

/** An answer this soon after a message is taken as the answer to it. Half an hour is the longest an
 * on-call person is commonly given before the next is asked. Later than that, no message explains it. */
const answersWithin = 30 * minute;
/** Asking the same person this much later is worth telling an owner. Less is lost in how often each service looks. */
const noticeable = 5 * minute;
const plain = (name: string) => name.trim().toLowerCase();

/** Somebody answered when nobody was waiting on a page Oncall had sent. Which service did better then depends
 * on whether the old one had asked again since, which only the times of its messages can show. */
function afterSilence(event: OldEvent, pages: PlannedPage[], nameOf: (id: string) => string): {better: Better; note: string} | null {
  const at = Date.parse(event.at), answer = Date.parse(event.acknowledged_at!), until = Math.max(...pages.filter(page => page.at <= answer).map(page => page.until));
  if (!Number.isFinite(until) || answer <= until) return null;
  const silent = `Oncall would have stopped asking after ${duration(until - at)}, before this was answered.`;
  if (!event.asked) return {better: null, note: `${silent} The history does not say when the old service sent its messages, so nobody can tell whether it was still asking.`};
  const last = event.asked.length ? Date.parse(event.asked.at(-1)!.at) : null;
  if (last === null || last <= until) return {better: 'same', note: `${silent} The old service had not asked again either.`};
  if (answer - last > answersWithin) return {better: 'same', note: `${silent} The old service went on until ${duration(last - at)}, but the answer came long after that too.`};
  // Somebody who answered the first time they were asked would not have needed asking again, had Oncall asked them sooner.
  const by = event.acknowledged_by, theirs = by ? event.asked.filter(row => row.to && plain(row.to) === plain(by)).map(row => Date.parse(row.at)) : [], now = by ? pages.find(page => plain(nameOf(page.member)) === plain(by)) : undefined;
  if (now && theirs.length && theirs.at(-1)! - theirs[0] <= noticeable && theirs[0] - now.at >= noticeable) return {better: 'new', note: `${silent} But it would have asked ${by} ${duration(theirs[0] - now.at)} sooner, and the old service got its answer when it first asked them.`};
  return {better: 'old', note: `${silent} The old service asked again after ${duration(last - at)} and got the answer.`};
}

/** Nobody answered, so whoever asked for longer got nothing for it. */
function unanswered(event: OldEvent, pages: PlannedPage[]): {better: Better; note?: string} {
  if (event.incomplete) return {better: null, note: 'The old service’s record of this event is incomplete, so nobody can tell whether, when or by whom it was answered.'};
  if (!event.asked && event.pages === undefined) return {better: null, note: 'The history records neither an answer nor a message, so it does not say what the old service did.'};
  const at = Date.parse(event.at), last = event.asked?.length ? Date.parse(event.asked.at(-1)!.at) : null;
  return {better: 'same', ...(last !== null && pages.length && last > pages.at(-1)!.until ?{note: `Nobody answered. The old service went on asking until ${duration(last - at)}, Oncall until ${duration(pages.at(-1)!.at - at)}.`} : {})};
}

type Who = {better: Better; reached: boolean; note?: string};
/** Compare names on pages projected by the answer time. A match cannot prove delivery. */
function whoAnswered(event: OldEvent, pages: {name: string; at: number}[], member: (name: string) => boolean): Who {
  const reached = pages.map(page => page.name), by = event.acknowledged_by, has = (names: string[], name: string) => names.some(row => plain(row) === plain(name));
  const asked = event.asked?.flatMap(row => row.to ? [row.to] : []) ?? [], named = !!event.asked && asked.length === event.asked.length, others = listed([...new Set(reached)]);
  if (!by) return named && asked.length && asked.every(name => has(reached, name)) ? {better: 'same', reached: false}
    : {better: null, reached: false, note: `The history does not name who answered, so nobody can tell whether Oncall had asked them.`};
  if (has(reached, by)) {
    // Both had asked them. It matters who did so first only when a person would notice, and when the answer followed.
    const old = event.asked?.find(row => row.to && plain(row.to) === plain(by)), now = pages.find(page => plain(page.name) === plain(by))!.at, before = old ? now - Date.parse(old.at) : 0;
    if (Math.abs(before) < noticeable || Date.parse(event.acknowledged_at!) - Math.max(now, now - before) > answersWithin) return {better: 'same', reached: true};
    return {better: before > 0 ? 'old' : 'new', reached: true, note: `${before > 0 ? 'The old service had asked' : 'Oncall would have asked'} ${by} ${duration(Math.abs(before))} sooner.`};
  }
  if (named && !has(asked, by)) return {better: 'same', reached: false, note: `${by} answered without having been asked by either service.`};
  if (!member(by)) return {better: 'same', reached: false, note: `${by} is not in Oncall today. By then Oncall had asked ${others}, who is on call now.`};
  if (!has(asked, by)) return {better: null, reached: false, note: `Oncall had asked ${others} by then, and not ${by}. The history does not say whom the old service had asked.`};
  // Whoever left the old service unanswered is taken to do the same here. Nobody can say that of somebody it never asked.
  return reached.every(name => has(asked, name))
    ? {better: 'old', reached: false, note: `The old service had asked ${by}, who answered. By then Oncall had only asked ${others}, who had not answered the old service.`}
    : {better: null, reached: false, note: `Oncall had asked ${others} by then, and not ${by}, who answered. Nobody can tell whether ${others} would have answered.`};
}

/** Oncall would have told nobody at all. Only an old service known to have asked nobody either did no better. */
function neverTold(event: OldEvent): Better {
  if (!event.acknowledged_at && (event.incomplete || event.urgency === 'low')) return unanswered(event, []).better;
  return (event.asked?.length ?? event.pages) === 0 ? 'same' : 'old';
}

type Judged = {row: Replayed; outcome: Outcome; pages: PlannedPage[]; first: PlannedPage | null; text: string; note?: string; better: Better; samePerson: boolean;
  stoppedBy?: 'acknowledgement' | 'resolution'};

function judgeReplay(workspace: State, rows: Replayed[], sendable: Sendable) {
  const nameOf = (id: string | null) => workspace.members.find(row => row.id === id)?.name ?? 'Nobody';
  const same = (left: string | undefined, right: string) => !!left && left.trim().toLowerCase() === right.trim().toLowerCase();
  const reasonText = ({member, text}: {member: string | null; text: string}) => (member ? `${nameOf(member)}: ${text}` : text).replace(/[.\s]+$/, '');
  const caseLink = (index: number) => `case ${index + 1}`;

  const judged: Judged[] = [];
  const judge = (row: Replayed, index: number): Judged => {
    const {event} = row, at = Date.parse(event.at), answered = !!event.acknowledged_at;
    const pages = row.pages.filter(page => sendable(page).ok), first = pages[0] ?? null;
    const told = {row, pages, first, samePerson: false};
    if (row.admission === 'no-service') return {...told, outcome: 'no-service', better: 'old', text: 'Oncall has no service for this event, so it would not have arrived.', note: `Add a service for “${event.service_name ?? event.service}” before switching.`};
    if (row.held) {
      const earlier = row.held.first !== null && row.held.first !== index ? rows[row.held.first] : null, known = !!earlier?.pages.some(page => sendable(page).ok);
      return {...told, outcome: 'held', better: row.held.flapping ? known ? answered ? null : 'new' : neverTold(event) : answered ? neverTold(event) : unanswered(event, []).better,
        text: row.held.flapping ? `Left silent as a flapping repeat${earlier ? ` of ${caseLink(row.held.first!)}` : ''}.` : 'Left silent by a rule on this service.',
        note: row.held.flapping ? answered ? known ? 'Somebody did answer this repeat in the old service.' : 'Nobody had been paged about it, and somebody did answer it in the old service.' : undefined : `The rule says: ${row.held.reason}`};
    }
    if (row.sharedCase !== null && rows[row.sharedCase].pages.some(page => sendable(page).ok))
      return {...told, outcome: 'joined', better: 'new', text: `Shares the page for ${caseLink(row.sharedCase)} because both belong to the same outage.`};
    if (row.admission === 'joined') {
      const joined = `Joined ${caseLink(row.alertCase!)}, `;
      if (row.joined === 'answered') return {...told, outcome: 'joined', better: first ? 'new' : null, text: `${joined}which somebody had already answered, so it would have started no pages of its own.`};
      if (row.joined === 'asking' && row.stoppedBeforePage)
        return {...told, outcome: 'joined', better: null, text: `${joined}which stopped before its first page. This repeat started no pages of its own.`};
      if (row.joined === 'asking' && pages.some(page => page.until > at)) {
        const late = answered ? afterSilence(event, pages, nameOf) : null;
        return {...told, outcome: 'joined', better: late ? late.better : 'new', text: `${joined}for which Oncall was still asking, so it would have started no pages of its own.`, ...(late ? {note: late.note} : {})};
      }
      return {...told, outcome: 'nobody', better: neverTold(event),
        text: `${joined}${row.leftOpen ? 'which the old service had closed at its own time limit and which the monitor had never cleared' : first ? 'which was still open with every step used up' : 'which was still open and had reached nobody'}, so nobody would have been told of this one.`,
        ...(row.leftOpen ? {note: 'Had the monitor sent its clear after that, this would have paged as a new problem. The history does not show such a clear.'} : {})};
    }
    if (!first) {
      const refused = row.pages.map(page => ({member: page.member, text: sendable(page).reason}));
      if (!refused.length && row.stoppedBeforePage) {
        const {by: stoppedBy, tick, index: stoppingCase} = row.stoppedBeforePage;
        const where = stoppingCase === index ? '' : ` on ${caseLink(stoppingCase)}`;
        const verdict = answered ? {better: neverTold(event)} : unanswered(event, []);
        return {...told, ...verdict, outcome: 'late', stoppedBy,
          text: `No Oncall page. The old ${stoppedBy}${where} stopped this replay before the first scheduled page at ${new Date(tick).toISOString()}.`};
      }
      const why = [...new Set([...refused, ...row.reasons].map(reasonText))];
      return {...told, outcome: 'nobody', better: neverTold(event), text: `Nobody would have been paged. ${why.length ? why.join('. ') : 'No rule was due'}.`};
    }
    const who = answered ? whoAnswered(event, pages.filter(page => page.at <= Date.parse(event.acknowledged_at!)).map(page => ({name: nameOf(page.member), at: page.at})),
      name => workspace.members.some(person => person.active && same(name, person.name))) : null;
    const steps = [...new Set(pages.map(page => page.step))].map(step => pages.filter(page => page.step === step));
    const sentence = (step: PlannedPage[], lead: string) => {
      const people = [...new Set(step.map(page => page.member))].map(member => `${nameOf(member)} by ${listed([...new Set(step.filter(page => page.member === member).map(page => page.channel))])}`);
      return `${lead} ${listed(people)} after ${duration(step[0].at - at)}`;
    };
    const failed = row.pages.filter(page => !sendable(page).ok && !pages.some(sent => sent.step === page.step && sent.member === page.member)).map(page => reasonText({member: page.member, text: sendable(page).reason}));
    const skipped = row.reasons.map(reasonText), problems = [...new Set([...failed, ...skipped])];
    const late = answered ? afterSilence(event, pages, nameOf) : unanswered(event, pages);
    // An answer long after both had stopped was prompted by neither. Any other depends on who had been asked.
    const decided = late && (late.better !== 'same' || !answered || !event.asked?.length || Date.parse(event.acknowledged_at!) - Date.parse(event.asked.at(-1)!.at) > answersWithin) ? late : who!;
    const notes = [
      ...(late?.note ? [late.note] : []), ...(decided !== late && decided.note ? [decided.note] : []),
      ...(problems.length ? [`Not every step would work. ${problems.join('. ')}.`] : []),
    ];
    return {...told, outcome: 'paged', samePerson: !!who?.reached, better: decided.better,
      text: `${sentence(steps[0], 'Pages')}${steps.length > 1 ? `, then ${steps.slice(1, 3).map(step => sentence(step, '').trim()).join(', then ')}${steps.length > 3 ? ` and ${steps.length - 3} more steps` : ''}` : ''}.${row.incident ? ' Opens an incident.' : ''}`,
      ...(notes.length ? {note: notes.join(' ')} : {})};
  };
  // A repeat is judged by the case it joined, which always comes before it.
  rows.forEach((row, index) => {
    const verdict = judge(row, index), again = row.event.asked_again_at;
    if (!again || verdict.better === 'old') {judged.push(verdict); return;}
    // Oncall never asks again after an answer, so whatever the first answer was worth, the second would not have come.
    const note = `The first answer ran out after ${duration(Date.parse(again) - Date.parse(row.event.at))}. The old service asked again and somebody else took it up. Oncall asks nobody again once somebody has answered.`;
    judged.push({...verdict, better: verdict.better === null ? null : 'old', note: [verdict.note, note].filter(Boolean).join(' ')});
  });
  return judged;
}

/** With no sender configured the replay describes the plan alone. Only the saved tool supplies a URL. */
export function dryRunReport(workspace: State, rows: Replayed[], {period, ranAt, url, source, unreadable, channels, sendable, alternative}:
  {period: Period; ranAt: string; url?: string; source: DryRunReport['source']; unreadable: number; channels: {email: boolean; text: boolean}; sendable: Sendable; alternative?: Replayed[]}): DryRunReport {
  const judged = judgeReplay(workspace, rows, sendable), sending = channels.email || channels.text;
  const all = judged.map(({row: {event, service}, outcome, text, note, better}, index): DryRunCase => ({n: index + 1, at: event.at, title: event.title,
    service: workspace.services.find(row => row.id === service)?.name ?? event.service_name ?? event.service, urgency: event.urgency, outcome, old: oldText(event), new: text, better, ...(note ? {note} : {}), ...(url ? {url: `${url}#case-${index + 1}`} : {})}));
  return {basis: 'replay', period, ran_at: ranAt, cases: rows.length, headline: headline(judged, sending), measures: rows.length ? measures(judged) : [],
    examples: examples(judged, all), not_compared: limits(rows, sending, unreadable), ...(url ? {url} : {}), source, all,
    ...(alternative ? {comparison: compare(judged, judgeReplay(workspace, alternative, sendable), channels)} : {})};
}

const count = (rows: Judged[], ...outcomes: Outcome[]) => rows.filter(row => outcomes.includes(row.outcome)).length;
const missed = (rows: Judged[]) => rows.filter(row => row.better === 'old');
// Entering a step and having a sendable page at that step are separate outcomes.
const escalated = (row: Replayed) => row.admission === 'opened' && row.escalatedAt !== null;

// Compare the same cohort, including events with no old message count. A repeat owns no pages of its own.
function compare(history: Judged[], alternative: Judged[], channels: {email: boolean; text: boolean}) {
  const configured = channels.email || channels.text;
  const pageTime = (page?: PlannedPage) => page ? new Date(page.at).toISOString() : null;
  const project = ({row, outcome, stoppedBy, pages, text}: Judged) => {
    const own = outcome === 'paged' ? pages : [];
    return {outcome, stopped_by: stoppedBy ?? null, pages: own.length, configured_pages: configured ? own.length : 0,
      first_page_at: pageTime(own[0]), first_escalated_page_at: pageTime(own.find(page => page.step > 1)),
      escalated: escalated(row), plan: text};
  };
  const pairs = history.map((before, index) => {
    const {event} = before.row, replay = project(before), after = project(alternative[index]);
    return {n: index + 1, at: event.at, title: event.title, service: event.service,
      old_pages: event.pages ?? null, old_escalations: event.escalations ?? null,
      acknowledged_at: event.acknowledged_at ?? null, resolved_at: event.resolved_at ?? null, closed_by: event.closed_by ?? null,
      replay, alternative: after, delta: {pages: after.pages - replay.pages, escalated: Number(after.escalated) - Number(replay.escalated)}};
  });
  const difference = (measure: (row: ReturnType<typeof project>) => number | boolean) => {
    const total = (side: 'replay' | 'alternative') => pairs.reduce((sum, pair) => sum + Number(measure(pair[side])), 0);
    const replay = total('replay'), after = total('alternative');
    return {replay, alternative: after, delta: after - replay};
  };
  const outcome = (name: Outcome) => difference(row => row.outcome === name);
  const changed = ({replay, alternative, delta}: typeof pairs[number]) => replay.outcome !== alternative.outcome ||
    replay.stopped_by !== alternative.stopped_by || replay.plan !== alternative.plan || delta.pages !== 0 || delta.escalated !== 0;
  return {
    assumption: 'without_acknowledgements', projection: configured ? 'configured' : 'rules_only', channels,
    limit: 'Only the alternative omits old acknowledgements. Monitor clears and manual closes still stop pages. No messages were sent. These projections cannot establish delivery, a human response or recovery.',
    outcomes: {paged: outcome('paged'), joined: outcome('joined'), held: outcome('held'), late: outcome('late'), nobody: outcome('nobody'), 'no-service': outcome('no-service')},
    acknowledged_before_page: difference(row => row.stopped_by === 'acknowledgement'),
    resolved_before_page: difference(row => row.stopped_by === 'resolution'),
    pages: difference(row => row.pages), configured_pages: difference(row => row.configured_pages), escalated: difference(row => row.escalated),
    examples: pairs.sort((a, b) => Number(changed(b)) - Number(changed(a))).slice(0, 12),
  };
}

function headline(rows: Judged[], sending: boolean) {
  if (!rows.length) return 'There is nothing to compare: the old service recorded no events in this period.';
  const quiet = count(rows, 'joined', 'held'), paged = count(rows, 'paged'), nobody = count(rows, 'nobody', 'no-service');
  const answered = rows.filter(row => row.stoppedBy === 'acknowledgement').length, resolved = rows.filter(row => row.stoppedBy === 'resolution').length;
  const verdicts = {old: missed(rows).length, new: rows.filter(row => row.better === 'new').length, unknown: rows.filter(row => row.better === null).length};
  // The examples cannot show every event, so the headline must count what they leave out.
  const judged = [`The old service did better on ${verdicts.old || 'none'}`, `Oncall on ${verdicts.new || 'none'}`, ...(verdicts.unknown ? [`and for ${verdicts.unknown} nobody can tell`] : [])];
  const parts = [...(paged ? [`paged somebody for ${paged}`] : []), ...(quiet ? [`kept ${quiet} quiet as repeats or by rule`] : []),
    ...(answered ? [`sent no page for ${answered} already acknowledged in the old service`] : []), ...(resolved ? [`sent no page for ${resolved} already resolved`] : []),
    ...(nobody ? [`reached nobody for ${nobody}`] : [])];
  return `${sending ? '' : 'Oncall has no sender set up yet, so this is its plan: '}${sending ? 'Of' : 'of'} ${plural(rows.length, 'event')}, Oncall would have ${listed(parts)}. ${verdicts.unknown ? judged.join(', ') : listed(judged)}.`;
}

function measures(rows: Judged[]): DryRunAnswer['measures'] {
  const since = (row: Judged, time: number) => time - Date.parse(row.row.event.at);
  const paged = rows.filter(row => row.outcome === 'paged'), answers = rows.filter(row => row.row.event.acknowledged_at), named = answers.filter(row => row.row.event.acknowledged_by);
  const lost = count(answers, 'late', 'held', 'nobody', 'no-service'), unmatched = count(rows, 'no-service');
  const separate = rows.filter(row => row.row.admission === 'opened' && row.outcome !== 'held' && row.outcome !== 'joined').length;
  // Both sides count the same events: the ones whose old numbers are known, or all of them when none is.
  const known = (field: 'pages' | 'escalations') => {
    const having = rows.filter(row => row.row.event[field] !== undefined), some = having.length > 0;
    return {some, rows: some ? having : rows, of: some && having.length < rows.length ? `, in the ${plural(having.length, 'event')} with a count` : ''};
  };
  const pages = known('pages'), steps = known('escalations');
  const time = (value: number | null) => value === null ? null : duration(value);
  const newPages = pages.rows.filter(row => row.outcome === 'paged').reduce((total, row) => total + row.pages.length, 0), sentBefore = pages.rows.reduce((total, row) => total + (row.row.event.pages ?? 0), 0);
  // Fewer messages are a gain only when every event is known to have gone at least as well.
  const nothingLost = rows.every(row => row.better === 'new' || row.better === 'same'), worse = missed(rows).length, gained = rows.filter(row => row.better === 'new').length;
  return [
    {label: 'Events it did better on than the other', old: String(worse), new: String(gained), better: worse > gained ? 'old' : gained > worse ? 'new' : 'same'},
    {label: 'Events somebody answered that Oncall would not have paged for in time', old: null, new: String(lost), better: null},
    {label: 'Separate problems', old: String(rows.length), new: String(separate), better: nothingLost && !unmatched ? separate < rows.length ? 'new' : 'same' : null},
    {label: 'Median time to the first page', old: null, new: time(median(paged.map(row => since(row, row.first!.at)))), better: null},
    {label: 'Median time to an answer', old: time(median(answers.map(row => since(row, Date.parse(row.row.event.acknowledged_at!))))), new: null, better: null},
    {label: 'Events passed to the next step' + steps.of, old: steps.some ? String(steps.rows.filter(({row}) => row.event.escalations).length) : null, new: String(steps.rows.filter(({row}) => escalated(row)).length), better: null},
    {label: 'Messages sent' + pages.of, old: pages.some ? String(sentBefore) : null, new: String(newPages), better: pages.some && nothingLost ? newPages < sentBefore ? 'new' : newPages === sentBefore ? 'same' : 'old' : null},
    {label: 'Answered by someone with a projected page by then', old: null, new: `${named.filter(row => row.samePerson).length} of ${named.length}`, better: null},
  ];
}

/** The worst first: what the old service handled and Oncall would have missed. None of those gives way to a gain or an ordinary case. */
function examples(rows: Judged[], all: DryRunCase[]): Example[] {
  const weight = ({row: {event}}: Judged) => (event.acknowledged_at ? 0 : 1) + (event.urgency === 'high' ? 0 : 2);
  const order = rows.map((row, index) => ({row, index})).sort((a, b) => weight(a.row) - weight(b.row) || a.index - b.index);
  const of = (better: Better) => order.filter(item => item.row.better === better);
  const chosen = [...of('old'), ...of('new').slice(0, 2), ...of(null).slice(0, 2), ...of('same').slice(0, 1)].slice(0, 12);
  const more = [...of(null), ...of('new'), ...of('same')].filter(item => !chosen.includes(item)).slice(0, 12 - chosen.length);
  return [...chosen, ...more].map(({index}) => {
    const {at, title, old, new: now, better, note, url} = all[index];
    return {at, title, old, new: now, better, ...(note ? {note} : {}), ...(url ? {url} : {})};
  });
}

function limits(rows: Replayed[], sending: boolean, unreadable: number) {
  const left = unreadable ? [`${plural(unreadable, 'imported incident')} could not be replayed, because the file does not say when ${unreadable === 1 ? 'it' : 'each'} began or which service it was about. What Oncall would have done with ${unreadable === 1 ? 'it' : 'them'} is not known.`] : [];
  if (!rows.length) return [...left, 'No events were given or imported for this period, so nothing about either service was compared.'];
  const events = rows.map(row => row.event), loose = events.filter(event => event.key === undefined).length, plain = events.filter(event => event.severity === undefined).length;
  return [
    sending ? 'Delivery is not proved: each person’s saved rules and consent were checked, but no mail or text provider was asked.' : 'Oncall has no mail or text sender set up, so who could really receive a page was not checked.',
    'People are assumed to answer and fix things exactly when they did in the old service, even where Oncall would send mail and the old service rang their phone. So this cannot show whether they would have been faster or slower, or slept through it.',
    'Today’s rota, rules and escalation were used for the whole period, so it does not show who was really on call on those days.',
    'Quiet times set on single alerts, sending limits, retries and outages of either service are left out.',
    ...left,
    ...(plain || loose ? [[...(plain ? [`${plural(plain, 'event')} came without a severity; high urgency was replayed as critical and low urgency as a warning.`] : []),
      ...(loose ? [`${plural(loose, 'event')} came without a key that marks repeats, so Oncall treated ${loose === 1 ? 'it' : 'each'} as its own problem.`] : [])].join(' ')] : []),
  ];
}
