import type {Bindings} from '../../../auth.server';
import {byLevel} from '../../../orchestration/level';
import type {Outage} from '../../../orchestration/outage';
import type {State} from '../domain';
import {pageChannel, type DuePage} from './model';
import type {Outcome} from './settle';
import {choose, queues, sentFor, togetherDetail, waitedDetail} from './together';
import {holdPages, skipPages} from './waiting';

export type Isolated = (work: () => Promise<void>) => Promise<void>;
/** A page to send in this sweep: claimed for the first time, or one that waits since an earlier sweep. */
export type Attempt = {id: string; page: DuePage; waiting?: {next: number; tries: number; busy: boolean; gentle: boolean}; send: (tell: boolean) => Promise<Outcome>};
type Channel = 'email' | 'text';
/** What a sweep hears from the mail service and from the text relay. One that was not asked is missing. */
type Heard = Partial<Record<Channel, 'answered' | 'silent'>>;
type Share = {outage: Outage | null; attempts: Attempt[]};

const minute = 60_000, probes = 50;
const channelOf = ({page}: Attempt): Channel => pageChannel(page.record.contact) ?? 'email';
const address = ({record}: DuePage) => JSON.stringify([record.contact?.type, record.contact?.id]);

/** The page that speaks for all that one person waits for: the worst alert, then the latest step, then the one that was
 * tried before, so that a mail service that drops doubles can. A text that is only repeated every half hour comes last:
 * an alert that is new to the person does not wait for its turn. */
function first(outage: Outage | null, attempts: Attempt[], at: number) {
  const level = ({alert}: DuePage) => outage?.find(down => down.alert.id === alert.id)?.levelAt(at);
  return [...attempts].sort(({page: a, waiting: x}, {page: b, waiting: y}) => {
    const left = level(a), right = level(b);
    return Number(x?.gentle ?? false) - Number(y?.gentle ?? false) || (left && right ? byLevel(left, right) : 0) || b.record.step - a.record.step || (y?.tries ?? 0) - (x?.tries ?? 0)
      || a.run.startedAt.localeCompare(b.run.startedAt) || a.alert.id.localeCompare(b.alert.id) || b.record.dueAt.localeCompare(a.record.dueAt);
  });
}

/** Everything one person is owed for one outage, or for one alert, in turn: each message waits for the result of the one
 * before it, so a page that failed never spares the next one. People do not wait for each other. */
async function dispatch(db: D1Database, env: Bindings, {outage, attempts}: Share, at: number, isolated: Isolated): Promise<Heard> {
  const heard: Heard = {};
  let sent = outage ? await sentFor(db, outage) : [];
  const known: Attempt[] = [], done = new Set<string>();
  const ask = async (attempt: Attempt) => {
    const choice = outage ? choose(outage, attempt.page, sent, at) : {send: 'page'}, channel = channelOf(attempt);
    if (choice.send === 'nothing') return 'known';
    let outcome: Outcome = {came: 'stopped'};
    await isolated(async () => {outcome = await attempt.send(choice.send === 'tell');});
    const {came} = outcome as Outcome;
    if (came === 'sent' || came === 'refused') heard[channel] = 'answered';
    else if (came === 'silent') heard[channel] ??= 'silent';
    if (outage) sent = await sentFor(db, outage);
    return came === 'sent' && choice.send === 'page' ? 'paged' : outcome as Outcome;
  };
  for (const attempt of attempts) {
    const to = address(attempt.page);
    if (done.has(to)) continue;
    const own = attempts.filter(({page}) => address(page) === to), waited = own.some(row => row.waiting);
    // What waited goes out as one page, on the clock of the page that leads it.
    const list = waited ? first(outage, own, at) : own.slice(own.indexOf(attempt), own.indexOf(attempt) + 1);
    if (waited) done.add(to);
    for (const [index, next] of list.entries()) {
      const rest = waited ? list.slice(index + 1) : attempts.slice(attempts.indexOf(attempt) + 1).filter(({page}) => address(page) === to);
      const busy = own.some(row => row.waiting?.busy);
      if (busy || next.waiting && next.waiting.next > at) {
        await holdPages(env, list.slice(index).filter(row => !row.waiting), busy ? at + minute / 3 : next.waiting!.next);
        break;
      }
      const result = await ask(next);
      if (result === 'known') known.push(next);
      else if (result === 'paged') {
        if (waited) {await skipPages(db, rest, waitedDetail[channelOf(next)]); break;}
      } else if (result.came === 'silent' || result.came === 'busy') {
        // Asked once in each sweep. The rest for this person wait as well, so an answer in between cannot send them side by side.
        await holdPages(env, rest, result.came === 'silent' ? result.others ?? result.until : at + minute / 3);
        done.add(to);
        break;
      }
    }
  }
  await skipPages(db, known, togetherDetail);
  return heard;
}

/** Sends what is due. While the mail service is silent only one waiting page asks it each minute, so an outage is not met
 * with every page; as soon as it answers the others follow. The longest waiting goes first, so no address holds up the
 * rest. The text relay is asked in the same way, after the mails, so that a text knows whom a mail has just told. */
export async function dispatchPages(db: D1Database, env: Bindings, state: State, attempts: Attempt[], at: number, isolated: Isolated) {
  const shares = queues(state, attempts, at).flatMap(({outage, attempts}) =>
    [...new Set(attempts.map(({page}) => page.record.member))].map((member): Share => ({outage, attempts: attempts.filter(({page}) => page.record.member === member)})));
  const send = async (share: Share) => {
    let heard: Heard = {};
    await isolated(async () => {heard = await dispatch(db, env, share, at, isolated);});
    return heard as Heard;
  };
  const since = ({attempts}: Share) => Math.min(...attempts.map(({waiting}) => waiting!.next));
  const fresh = shares.filter(({attempts}) => attempts.some(({waiting}) => !waiting)), first = await Promise.all(fresh.map(send));
  const resume = async (channel: Channel) => {
    const waiting = shares.filter(share => !fresh.includes(share)).map(({outage, attempts}) => ({outage, attempts: attempts.filter(attempt => channelOf(attempt) === channel)}))
      .filter(share => share.attempts.length && since(share) <= at).sort((a, b) => since(a) - since(b)).slice(0, probes);
    if (first.some(heard => heard[channel] === 'answered')) return void await Promise.all(waiting.map(send));
    for (let next = 0; next < waiting.length; next++) {
      const heard = (await send(waiting[next]))[channel];
      if (heard === 'silent') return;
      if (heard === 'answered') return void await Promise.all(waiting.slice(next + 1).map(send));
    }
  };
  await resume('email');
  await resume('text');
}
