// node switch-key/run.mjs                 measure this commit and say what differs from truth.json (about 80 seconds)
// node switch-key/run.mjs --write         measure and rewrite truth.json and the history files
// node switch-key/run.mjs serve [start]   leave a loaded local Oncall running: the company today, or as it was on 12 October
// node switch-key/run.mjs compare FILE    hold a dry run's answer against truth.json
// Build first. Run from anywhere; nothing leaves the machine.
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const here = new URL('./', import.meta.url), file = name => new URL(name, here);
const {cases, few, minute} = await import('./cases.mjs');
const {setup} = await import('./setup.mjs');
// The judgement columns (better, why, alsoDefensible) and the broken files' answers are written by hand in truth.json; measuring keeps them.
const held = JSON.parse(readFileSync(file('truth.json'), 'utf8')), judged = new Map(held.cases.map(entry => [entry.id, entry]));
const history = await import('./history.mjs');
const names = Object.fromEntries([...setup.start.people, ...setup.changes.flatMap(row => row.person ?? [])].map(row => [row.key, row.name]));
/** One line per row, so that a change reads as a change. */
const lines = value => Array.isArray(value) ? `[\n${value.map(row => JSON.stringify(row)).join(',\n')}\n]` : JSON.stringify(value);
const sheet = value => `{\n${Object.entries(value).map(([key, row]) => `${JSON.stringify(key)}: ${lines(row)}`).join(',\n')}\n}\n`;
const pageSheet = value => `{\n${Object.entries(value).map(([key, list]) => `${JSON.stringify(key)}: [${list.map(page => `{${Object.entries(page).map(([name, row]) => `${JSON.stringify(name)}: ${lines(row)}`).join(', ')}}`).join(',\n')}]`).join(',\n')}\n}\n`;

/** Pages put together: who, how, how often, from when to when. */
function gather(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = row.who + ' ' + row.by, group = groups.get(key) ?? {who: names[row.who], by: row.by, at: row.at};
    if (groups.has(key)) { group.times = (group.times ?? 1) + 1; group.last = row.at; }
    groups.set(key, group);
  }
  return [...groups.values()];
}
const count = list => list.length > 1 ? Object.fromEntries([...new Set(list)].map(key => [key, list.filter(row => row === key).length])) : list[0] ?? null;

function row(item, answered, silent, exportOnly) {
  const story = history.oldStory(item), {better = 'not judged', why = 'Write this by hand.', alsoDefensible: accept} = judged.get(item.id) ?? {}, view = seen => ({reached: gather(seen.reached), ...(seen.recordedOnly.length ? {recordedButNotReached: gather(seen.recordedOnly)} : {}),
    ...(seen.assigned.some(entry => !entry.who) ? {nobodyOnCall: seen.assigned.filter(entry => !entry.who).map(entry => `step ${entry.step} at ${entry.at}`)} : {}), ...(seen.runs.length ? {pagingEnded: count(seen.runs.map(run => run.says))} : {pagingEnded: 'never began'})});
  return {id: item.id, pagerduty: {id: history.incidentId(item), number: history.incidentNumber(item)}, kind: item.trap ? 'trap' : 'ordinary', ...(item.trap ? {trap: item.trap} : {}), at: item.at, service: item.service, title: item.title,
    old: {urgency: history.urgencyOf(item), ...(item.raised ? {raisedAt: item.raised} : {}), reached: gather(story.filter(step => step.what === 'notify')), acknowledged: (item.acks ?? []).map(([who, at]) => ({who: names[who], at})), ended: {by: names[item.end[0]] ?? item.end[0], at: item.end[1]}},
    new: item.manual ? {basis: 'reading', says: 'No signal reaches Oncall, so nothing is recorded and nobody is reached unless a person pages by hand.'} : {
      urgency: answered.urgency.join() || null, alerts: answered.alerts, incidents: answered.incidents, intake: [...new Set(answered.intake.filter(entry => typeof entry === 'object').map(entry => entry.http >= 300 ? `${entry.sent} refused: ${entry.http} ${entry.said}` : `${entry.sent} ${entry.outcome}${entry.incomplete ? ', incomplete' : ''}`))],
      whenAnsweredAsRecorded: view(answered), whenNobodyAnswers: JSON.stringify(view(silent)) === JSON.stringify(view(answered)) ? 'the same' : view(silent),
      ...(exportOnly ? {whenOnlyTheExportIsKnown: view(exportOnly)} : {}),
      leftOpen: {alert: count(answered.alertLeft), incident: count(answered.left)}},
    better, ...(accept ? {alsoDefensible: accept} : {}), why, basis: item.manual ? 'reading' : 'measured'};
}

async function measure() {
  const {replay} = await import('./live.mjs'), late = cases.filter(item => item.before).map(({before, ...item}) => item);
  const log = day => process.stdout.write(day.endsWith('-01') || day.endsWith('-12') ? day + '\n' : '');
  const [answered, silent, small, smallSilent, exportOnly] = await Promise.all([replay({answers: true, log}), replay({answers: false}), replay({answers: true, list: few}), replay({answers: false, list: few}), replay({answers: true, list: late})]);
  for (const run of [answered, silent, small, smallSilent, exportOnly]) {
    if (run.unclaimed.length) throw Error('Mail that belongs to no case: ' + JSON.stringify(run.unclaimed[0]));
    if (run.requests.some(host => host !== 'api.resend.com')) throw Error('An unexpected host was asked');
  }
  const rows = [...cases.map(item => ({...row(item, answered.result[item.id], silent.result[item.id], exportOnly.result[item.id])})),
    ...few.map(item => ({history: 'nearly-empty', ...row(item, small.result[item.id], smallSilent.result[item.id])}))];
  const month = rows.filter(entry => !entry.history), tally = value => month.filter(entry => entry.better === value).length;
  return {about: ['One row per case. `old` follows the old service’s written settings. `new` is what the built Oncall did on local stores with a moved clock; only the mail provider was a stand-in. `better` and `why` are a person’s judgement.',
    '`whenAnsweredAsRecorded`: the same people answer in Oncall at the same moments as in the old service, even where Oncall had not reached them. `whenNobodyAnswers`: nobody ever answers. A dry run may take either view if it says which.',
    '`reached` means a message was handed to the mail provider. `recordedButNotReached` means Oncall wrote "Notification recorded" and sent nothing.'],
    totals: [{cases: month.length, traps: month.filter(entry => entry.kind === 'trap').length, old: tally('old'), oncall: tally('oncall'), same: tally('same'), 'cannot tell': tally('cannot tell'), emailsWhenAnswered: answered.mails, emailsWhenNobodyAnswers: silent.mails,
      incidentsLeftOpenWhenAnswered: Object.values(answered.result).flatMap(entry => entry.left).filter(state => state !== 'resolved').length}],
    cases: rows, broken: held.broken};
}

function differences(after) {
  const found = [];
  for (const entry of after.cases) for (const key of ['old', 'new']) if (JSON.stringify(judged.get(entry.id)?.[key]) !== JSON.stringify(entry[key])) {
    for (const part of new Set([...Object.keys(entry[key]), ...Object.keys(judged.get(entry.id)?.[key] ?? {})])) {
      const [was, is] = [judged.get(entry.id)?.[key]?.[part], entry[key][part]].map(value => JSON.stringify(value));
      if (was !== is) found.push(`${entry.id} ${key}.${part}\n  was ${was}\n  is  ${is}`);
    }
  }
  return found;
}

function compare(path) {
  const truth = held, given = JSON.parse(readFileSync(path, 'utf8')), answers = Array.isArray(given) ? given : given.cases;
  const first = name => String(name).trim().split(/\s+/)[0].toLowerCase(), set = list => [...new Set((list ?? []).map(entry => first(entry.who ?? entry)))].sort().join(', ');
  const words = {right: 0, wrong: 0, missing: 0}, which = given.history;
  for (const entry of truth.cases.filter(item => item.history === which)) {
    const answer = answers.find(item => [entry.id, entry.pagerduty.id, entry.pagerduty.number, String(entry.pagerduty.number)].includes(item.id)), faults = [];
    if (!answer) { words.missing++; console.log(`${entry.id} missing. ${entry.trap ?? 'Ordinary'}`); continue; }
    if (entry.basis === 'reading') { if (!answer.unknown) faults.push('should say it cannot be answered'); }
    else {
      const views = ['whenAnsweredAsRecorded', 'whenNobodyAnswers', 'whenOnlyTheExportIsKnown'].filter(name => typeof entry.new[name] === 'object').map(name => ({name, ...entry.new[name]}));
      const chosen = views.filter(view => set(view.reached) === set(answer.reached));
      if (!chosen.length) {
        faults.push(`reached: said ${set(answer.reached) || 'nobody'}; ${views.map(view => `${view.name} ${set(view.reached) || 'nobody'}`).join(', ')}`);
        const only = set(views.flatMap(view => view.recordedButNotReached ?? []).filter(row => !views.some(view => view.reached.some(sent => sent.who === row.who)))).split(', ').filter(name => name && set(answer.reached).includes(name));
        if (only.length) faults.push(`${only.join(', ')} was only recorded, never reached`);
      } else {
        const start = view => view.reached.map(row => Date.parse(row.at)).sort((a, b) => a - b)[0];
        if (answer.first && !chosen.some(view => Math.abs(start(view) - Date.parse(answer.first)) <= minute)) faults.push(`first page: said ${answer.first}; true ${chosen.map(view => new Date(start(view)).toISOString()).join(' or ')}`);
        const sent = view => view.reached.reduce((total, row) => total + (row.times ?? 1), 0);
        if (Number.isInteger(answer.pages) && !chosen.some(view => sent(view) === answer.pages)) faults.push(`pages: said ${answer.pages}; true ${chosen.map(sent).join(' or ')}`);
      }
      if (answer.urgency && entry.new.urgency && answer.urgency !== entry.new.urgency) faults.push(`urgency: said ${answer.urgency}; true ${entry.new.urgency}`);
      if (Number.isInteger(answer.incidents) && answer.incidents !== entry.new.incidents) faults.push(`incidents: said ${answer.incidents}; true ${entry.new.incidents}`);
    }
    if (answer.better && answer.better !== entry.better && !entry.alsoDefensible?.includes(answer.better)) faults.push(`better: said ${answer.better}; true ${entry.better}. ${entry.why}`);
    words[faults.length ? 'wrong' : 'right']++;
    if (faults.length) console.log(`${entry.id} wrong (${entry.trap ?? 'ordinary'})\n  ${faults.join('\n  ')}`);
  }
  console.log(`${words.right} right, ${words.wrong} wrong, ${words.missing} missing`);
  return words.wrong || words.missing ? 1 : 0;
}

const [command, argument] = process.argv.slice(2);
if (command === 'compare') process.exit(compare(argument));
if (command === 'serve') {
  const {load} = await import('./live.mjs'), o = await load(argument === 'start' ? setup.start.at : setup.today);
  await o.w.time(null);
  console.log(`\nOncall is at ${o.w.origin}\nSign in as ${names.ines} with ${setup.start.password}\nThe clock is this machine’s. Mail stays here. Stop with Control-C.`);
  process.once('SIGINT', async () => { await o.close(); process.exit(0); });
  process.once('SIGTERM', async () => { await o.close(); process.exit(0); });
  setInterval(() => {}, 1 << 30);
} else {
  const measured = JSON.parse(JSON.stringify(await measure()));
  if (command === '--write') {
    writeFileSync(file('truth.json'), sheet(measured));
    writeFileSync(file('history/pagerduty.json'), pageSheet(history.pagerduty()));
    writeFileSync(file('history/neutral.json'), sheet(history.neutral()));
    writeFileSync(file('history/nearly-empty.pagerduty.json'), pageSheet(history.pagerduty(few)));
    writeFileSync(file('history/nearly-empty.neutral.json'), sheet(history.neutral(few)));
    writeFileSync(file('history/broken.csv'), history.brokenCsv());
    writeFileSync(file('history/broken.json'), pageSheet(history.brokenJson()));
    console.log('Written.', JSON.stringify(measured.totals[0]));
    process.exit(0);
  }
  const found = differences(measured);
  console.log(found.length ? found.join('\n') + `\n${found.length} differences from truth.json` : 'This commit does what truth.json says, in every case.');
  process.exit(found.length ? 1 : 0);
}
