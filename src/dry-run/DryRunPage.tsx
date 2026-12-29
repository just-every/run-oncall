import {useEffect, useState} from 'react';
import type {DryRunCase, DryRunReport} from './report';
import {dryRunPath} from './address';
import './dry-run.css';

type Request = (path: string, data?: unknown) => Promise<any>;
const verdict = {old: 'Old service did better', new: 'Oncall did better', same: 'The same', none: 'Nobody can tell'};
const label = (better: DryRunCase['better']) => verdict[better ?? 'none'];
// The reader's own clock, with its zone named: a period can hold a clock change.
const format = new Intl.DateTimeFormat('en-GB', {weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'});
const dates = new Intl.DateTimeFormat('en-GB', {day: 'numeric', month: 'long', year: 'numeric'});
const moment = (at: string) => format.format(new Date(at));
const period = ({from, to}: {from: string; to: string}) => `${dates.format(new Date(from))} to ${dates.format(new Date(Date.parse(to) - 1))}`;

function useRead<T>(request: Request, path: string) {
  const [value, setValue] = useState<T | null>(null), [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setValue(null); setError('');
    request(path).then(read => {if (current) setValue(read);}, failure => {if (current) setError((failure as Error).message);});
    return () => {current = false;};
  }, [path]);
  return {value, error};
}

/** Saved answers, so the owner finds them where the move is planned. */
export function DryRunLinks({request}: {request: Request}) {
  const {value, error} = useRead<{id: string; from: string; to: string; cases: number; ran_at: string}[]>(request, '/api/move-in/dry-runs');
  if (error) return <p role="alert">{error}</p>;
  if (!value?.length) return null;
  return <section className="scheduling-panel dry-run-links" aria-labelledby="dry-runs"><h2 id="dry-runs">Dry runs</h2>
    <p>What Oncall would have done with your old pager’s events. Nobody was paged.</p>
    <ul>{value.map(run => <li key={run.id}><a href={dryRunPath(run.id)}>{period(run)}</a> <span>{run.cases} {run.cases === 1 ? 'event' : 'events'}, run {moment(run.ran_at)}</span></li>)}</ul>
  </section>;
}

export function DryRunPage({id, request}: {id: string; request: Request}) {
  const {value: report, error} = useRead<DryRunReport>(request, '/api/move-in/dry-runs/' + encodeURIComponent(id));
  const [only, setOnly] = useState<'all' | keyof typeof verdict>('all');
  // Cases arrive after the browser resolves the fragment. Follow it once the target exists,
  // so a direct link both scrolls to the case and highlights it without adding a history entry.
  useEffect(() => {
    if (report && location.hash && document.getElementById(location.hash.slice(1))) location.replace(location.hash);
  }, [report]);
  if (error) return <section className="scheduling-panel"><h2>Dry run</h2><p role="alert">{error}</p><p><a href="/settings/move-in">Back to Move in</a></p></section>;
  if (!report) return <p role="status">Reading the dry run…</p>;
  const shown = report.all.filter(row => only === 'all' || (row.better ?? 'none') === only);
  const choices = (['old', 'new', 'same', 'none'] as const).map(key => ({key, count: report.all.filter(row => (row.better ?? 'none') === key).length})).filter(row => row.count);
  return <div className="dry-run">
    <section className="scheduling-panel" aria-labelledby="dry-run-title">
      <p className="dry-run-period">Dry run, {period(report.period)}</p>
      <h2 id="dry-run-title">{report.headline}</h2>
      <p>A replay of {report.source === 'import' ? 'the PagerDuty history you imported' : 'the events your agent supplied'} on {moment(report.ran_at)}. Nobody was paged and nothing in Oncall changed.</p>
    </section>
    {report.measures.length > 0 && <section className="scheduling-panel" aria-labelledby="dry-run-measures"><h2 id="dry-run-measures">Side by side</h2>
      <table><thead><tr><th scope="col">Measure</th><th scope="col">Old service</th><th scope="col">Oncall plan</th></tr></thead>
        <tbody>{report.measures.map(row => <tr key={row.label}><th scope="row">{row.label}</th>
          <td className={row.better === 'old' ? 'dry-run-ahead' : undefined}>{row.old ?? 'Not known'}</td><td className={row.better === 'new' ? 'dry-run-ahead' : undefined}>{row.new ?? 'Not known'}</td></tr>)}</tbody></table>
    </section>}
    <section className="scheduling-panel" aria-labelledby="dry-run-limits"><h2 id="dry-run-limits">What this cannot show</h2>
      <ul>{report.not_compared.map(text => <li key={text}>{text}</li>)}</ul></section>
    {report.all.length > 0 && <section className="scheduling-panel" aria-labelledby="dry-run-cases"><h2 id="dry-run-cases">Every event</h2>
      <label className="scheduling-field">Show<select value={only} onChange={event => setOnly(event.target.value as typeof only)}>
        <option value="all">All {report.all.length}</option>{choices.map(({key, count}) => <option key={key} value={key}>{verdict[key]} ({count})</option>)}</select></label>
      <ol className="dry-run-cases">{shown.map(row => <li key={row.n} id={`case-${row.n}`} data-better={row.better ?? 'none'}>
        <div className="dry-run-case-heading"><h3>{row.n}. {row.title}</h3><strong>{label(row.better)}</strong></div>
        <p className="dry-run-period"><time dateTime={row.at}>{moment(row.at)}</time> · {row.service} · {row.urgency} urgency</p>
        <dl><div><dt>Old service</dt><dd>{row.old}</dd></div><div><dt>Oncall plan</dt><dd>{row.new}</dd></div></dl>
        {row.note && <p>{row.note}</p>}
      </li>)}</ol></section>}
    <p><a href="/settings/move-in">Back to Move in</a></p>
  </div>;
}
