// Give the saved histories to a built Oncall's dry run and compare what it says with truth.json.
//   node switch-key/compare.mjs REPO OUT [KEY]
// KEY is this folder (three histories) or this folder's eight/ (eight new cases). Each history goes in twice, on a
// Worker of its own: as an import the owner applied, and as events an agent supplies. OUT receives the full answers.
import {spawn} from 'node:child_process';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {importHistory, loadSetting, openOncall} from './load.mjs';
import {supplied} from './convert.mjs';

const self = fileURLToPath(import.meta.url), [repo, out, key = dirname(self), name, kind] = process.argv.slice(2);
if (!repo || !out) throw Error('Usage: node compare.mjs REPO OUT [KEY]');
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const period = {from: '2026-10-12T04:00:00Z', to: '2026-11-12T05:00:00Z'};

if (!name) {
  await mkdir(out, {recursive: true});
  const histories = (await readdir(key)).filter(one => /^history-\d+$/.test(one)).sort();
  if (!histories.length) throw Error('Write the histories first: node make-histories.mjs, or node eight/make-eight.mjs');
  // One route after the other, so that no more than three Workers run at once.
  for (const route of ['supplied', 'import']) await Promise.all(histories.map(history => new Promise(done =>
    spawn(process.execPath, ['--no-warnings', self, resolve(repo), resolve(out), resolve(key), history, route], {stdio: ['ignore', 'inherit', 'ignore']}).on('exit', code => {if (code) process.exitCode = 1; done();}))));
} else {
  const truth = (await read(join(key, 'truth.json'))).histories[name].events, file = join(key, name, 'pagerduty.json');
  const w = await openOncall(repo), lines = [];
  await loadSetting(w, await read(join(key, 'setting.json')));
  await w.time(Date.now());
  let args = {};
  if (kind === 'import') await importHistory(w, await readFile(join(key, name, 'pagerduty-importable.json')).then(() => join(key, name, 'pagerduty-importable.json'), () => file));
  else {
    await w.tool('services.list', {});
    const tool = (await w.worker.mcp('tools/list', {})).body.result.tools.find(one => one.name === 'oncall.history.dry_run');
    args = {events: supplied(await read(file), Object.keys(tool.inputSchema.properties.events.items.properties))};
  }
  const sent = w.sent.length, answer = await w.tool('history.dry_run', {...period, ...args, idempotency_key: `compare-${name}-${kind}`});
  const data = answer.result?.structuredContent?.data ?? answer.result?.structuredContent;
  if (!data?.url) throw Error(JSON.stringify(answer.result ?? answer.body).slice(0, 800));
  const saved = await w.http('/api/move-in/dry-runs/' + data.url.split('/').at(-1)), used = new Set(), tally = {};
  await writeFile(join(out, `${name}-${kind}.json`), JSON.stringify({answer: data, all: saved.all}) + '\n');
  for (const row of truth) {
    const got = saved.all.find((one, i) => !used.has(i) && Date.parse(one.at) === Date.parse(row.at) && used.add(i)), said = got ? got.better ?? 'unknown' : 'unknown';
    const count = tally[row.verdict] ??= {right: 0, wrong: 0};
    if (said === row.verdict) count.right++;
    else {count.wrong++; lines.push(`   ${row.id} ${row.title}: truth ${row.verdict}, said ${said}${got?.note ? ` (${got.note})` : ''}`);}
  }
  const right = Object.values(tally).reduce((sum, one) => sum + one.right, 0);
  console.log([`${name}, ${kind}: right ${right} of ${truth.length} ${JSON.stringify(tally)}, messages sent ${w.sent.length - sent}`, `   ${data.headline}`, ...lines].join('\n'));
  await w.close();
  process.exit(0);
}
