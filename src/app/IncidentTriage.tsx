import {useNavigate} from '@tanstack/react-router';
import {FailureLine,useActionFailure} from './FailureLine';
import { Tooltip } from './Tooltip';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { request } from '../useWorkspace';
import type { Member, State } from '../family/response-operations/domain';
import { BulkResults, type BulkDisplay, type BulkSelection } from './BulkResults';
import { queryFields, type SavedView, type TriageItem, type TriageQuery } from '../family/response-operations/triage';
import { TriageFilters } from './TriageFilters';
import { IncidentBulkActions } from './IncidentBulkActions';
import { IncidentMeta } from './IncidentMeta';
import './triage.css';

const readQuery = (): TriageQuery => typeof location === 'undefined' ? {} : Object.fromEntries(queryFields.flatMap(key => new URLSearchParams(location.search).has('triage_' + key) ? [[key, new URLSearchParams(location.search).get('triage_' + key)!]] : []));
export function IncidentTriage({state, actor, current, select, children, busy, run, onUpdated}: {onUpdated?: (revision:number)=>void; state: State; actor: Member; current?: string; select: (id: string) => void; children: ReactNode; busy: boolean; run: (path: string | (() => Promise<any>), data?: any, message?: any) => Promise<any>}) {
  const navigate=useNavigate();
  const failures=useActionFailure();
  const [query, setQuery] = useState<TriageQuery>(readQuery);
  const [page, setPage] = useState<{items: TriageItem[]; total: number; nextCursor: string | null; workspaceRevision: number; query: string} | null>(null);
  const continuationScope = useRef<symbol | null>(null);
  const shown = useRef(page);
  const [views, setViews] = useState<SavedView[]>([]);
  const [selection, setSelection] = useState<BulkSelection[]>([]);
  const [clearedBulk, setClearedBulk] = useState<BulkDisplay | null>(null);
  function committed(result: BulkDisplay) {
    // Receipts advance only revisions written by this operation. A separate
    // workspace refresh must never bless somebody else's changes as selected.
    setAllMatching(false);
    if (result.action === 'merge' && result.results.some(row => row.ok) || result.items.length > 500) {
      setSelection([]);
      setClearedBulk(result);
      return;
    }
    setSelection(selected => selected.map(item => {
      const base = result.items.find(base => base.id === item.id);
      const saved = result.results.find(row => row.id === item.id && row.ok && !row.step);
      return base?.revision === item.revision && saved?.revision ? {...item, revision: saved.revision} : item;
    }));
  }
  const selectedItem = (item: TriageItem): BulkSelection => {
    const service = state.services.find(service => service.id === item.service);
    return {id: item.id, revision: item.revision, kind: item.kind, title: item.title, context: service ? `${service.name} · ${service.environment}` : 'Integration unrouted queue'};
  };
  const [allMatching, setAllMatching] = useState(false);
  const [selectionRevision, setSelectionRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [viewName, setViewName] = useState('');
  const params = new URLSearchParams(Object.fromEntries(Object.entries(query).filter(([, value]) => value))).toString();
  // A workspace save completes before its separate triage read. Keep the old
  // rows visible, but do not let a new selection capture their stale revisions.
  const refreshing = loading || page?.query !== params || page.workspaceRevision < state.revision;
  useLayoutEffect(() => {
    // Invalidate outstanding continuations when the displayed cursor, query or
    // workspace changes, before the new first-page effect can start.
    continuationScope.current = Symbol();
    shown.current = page;
    return () => {continuationScope.current = null;};
  }, [params, state.revision, page]);
  function applyQuery(next: TriageQuery) {
    const url = new URL(location.href);
    for (const key of queryFields) { url.searchParams.delete('triage_' + key); if (next[key]) url.searchParams.set('triage_' + key, next[key]!); }
    history.pushState(null, '', url);
    setQuery(next); setSelection([]); setAllMatching(false);
  }
  useEffect(() => { const pop = () => {setQuery(readQuery()); setSelection([]); setAllMatching(false);}; window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);
  useEffect(() => {
    let live = true;
    request('/api/triage/views').then(v => {if (live) setViews(v.views);}).catch(e => {if (live) failures.show(e,{read:true,target:null});});
    // The workspace read caught up to rows this query already shows: re-reading
    // them would only disable selection while the same rows come back.
    if (shown.current?.query === params && shown.current.workspaceRevision >= state.revision) {setLoading(false); return () => {live = false;};}
    failures.clear(); setLoading(true);
    request('/api/triage?' + params).then(v => {if (live) {setPage({...v, query: params});onUpdated?.(v.workspaceRevision);}}).catch(e => {if (live) {failures.show(e,{read:true,target:null});onUpdated?.(state.revision);}}).finally(() => {if (live) setLoading(false);});
    return () => {live = false;};
  }, [params, state.revision]);
  async function loadMore() {
    const scope = continuationScope.current;
    const cursor = page?.nextCursor;
    if (!scope || !page || !cursor || refreshing) return;
    setLoading(true);
    try {
      const next = await request('/api/triage?' + params + '&cursor=' + encodeURIComponent(cursor));
      if (continuationScope.current === scope && next.workspaceRevision === page.workspaceRevision) {
        setPage({...next, query: params, items: [...page.items, ...next.items]});
      }
    } catch (e) {
      if (continuationScope.current === scope) failures.show(e,{read:true,target:null});
    } finally {
      if (continuationScope.current === scope) setLoading(false);
    }
  }
  async function selectMatching() {
    failures.clear(); setLoading(true);
    try {
      let next = await request('/api/triage?' + params + '&limit=100');
      if (next.total > 1000) throw Error('Narrow the filters to at most 1,000 incidents');
      const items: TriageItem[] = [...next.items], revision = next.workspaceRevision;
      while (next.nextCursor) { next = await request('/api/triage?' + params + '&limit=100&cursor=' + encodeURIComponent(next.nextCursor)); items.push(...next.items); }
      setSelection(items.map(selectedItem)); setSelectionRevision(revision); setAllMatching(true);
    } catch (e) {failures.show(e,{read:true,target:null});} finally {setLoading(false);}
  }
  return <section className="panel incidents" aria-label="Incident triage">
    {children}
    <TriageFilters query={query} services={state.services} members={state.members} change={(key, value) => applyQuery({...query, [key]: value || undefined})} />
    <details className="saved-views"><summary>Saved views</summary>
      {views.map(v => <div className="saved-view" key={v.id}><button onClick={() => applyQuery(v.query)}>{v.name}</button><Tooltip label={`Delete view ${v.name}`}><button aria-label={`Delete view ${v.name}`} disabled={busy} onClick={async () => {const result = await run('/api/triage/views', {remove: v.id}); if (result) setViews(result.views);}}>×</button></Tooltip></div>)}
      {!views.length && <p>No saved views yet.</p>}
      <form onSubmit={async e => {e.preventDefault(); const result = await run('/api/triage/views', {name: viewName, query}, 'View saved'); if (result) {setViews(result.views); setViewName('');}}}><label>View name<input value={viewName} required maxLength={100} onChange={e => setViewName(e.target.value)} /></label><button disabled={busy}>Save current view</button></form>
    </details>
    <div className="triage-count" role="status">{loading ? 'Loading incidents…' : `${page?.total ?? 0} matching ${query.kind==='alerts'?'alert-only items':'incidents'}`}</div>
    <FailureLine failure={failures.failure} />
    {(state.triage??[]).some(row=>row.kind==='bulk'&&row.workflow&&row.actor===actor.id)&&<details className="triage-bulk"><summary>Recorded coordination workflows</summary><p>Explicitly resume up to two ordered coordination steps. No timer or sender runs. Completed and refused steps are retained and never repeated.</p><ul tabIndex={0} aria-label="Recorded workflow progress">{(state.triage??[]).filter(row=>row.kind==='bulk'&&row.workflow&&row.actor===actor.id).map(row=>row.kind==='bulk'&&row.workflow&&<li key={row.id}><strong>{row.results.length===(row.workflow.items.length*(row.rule?3:row.workflow.action==='orchestrate'?2:1))?'Complete':'Pending'} · {row.workflow.action==='orchestrate'?'recorded declaration and notification':'recorded reassignment'}</strong><p>{row.results.length} of {(row.workflow.items.length*(row.rule?3:row.workflow.action==='orchestrate'?2:1))} processed · {row.results.filter(result=>!result.ok).length} refused</p><p style={{overflowWrap:'anywhere'}}>Operation {row.id}</p>{row.rule&&<p>Rule v{row.rule.policyVersion} · approved workflow v{row.rule.workflowVersion} · {row.rule.state==='running'?'Execution uncertain until its lease is cleared':row.rule.state} · non-automatic · texts nobody</p>}{row.rule?.state==='running'&&<button disabled={busy} onClick={()=>run('/api/triage/workflows/'+encodeURIComponent(row.id)+'/clear-expired',{approve:true,revision:row.rule!.revision},'Expired workflow lease cleared; explicit resume required')}>Clear expired workflow</button>}{row.results.filter(result=>!result.ok).map(result=><p key={result.id}>{result.error}</p>)}{row.results.length<(row.workflow.items.length*(row.rule?3:row.workflow.action==='orchestrate'?2:1))&&<button disabled={busy||actor.role==='viewer'} onClick={()=>run('/api/triage/workflows/'+encodeURIComponent(row.id)+'/resume',{approve:true,...(row.rule?{revision:row.rule.revision}:{})},'Recorded workflow advanced; inspect retained outcomes')}>{row.workflow.action==='orchestrate'?'Resume recorded workflow':'Resume recorded reassignment'}</button>}</li>)}</ul></details>}
    {selection.length > 0 && <IncidentBulkActions items={selection} allMatching={allMatching} count={selection.length} total={page?.total ?? 0} refreshing={refreshing} selectPage={() => {setSelection((page?.items ?? []).slice(0, 500).map(selectedItem)); setAllMatching(false);}} selectMatching={selectMatching} query={query} workspaceRevision={selectionRevision} members={state.members} incidents={state.incidents.filter(i=>!i.mergedInto&&i.state!=='resolved')} busy={busy || refreshing} canEdit={actor.role !== "viewer"} run={run} committed={committed} clear={() => {setSelection([]); setAllMatching(false);}} />}
    {!selection.length && clearedBulk && <section className="triage-bulk" aria-label="Bulk incident actions">
      <p>{clearedBulk.action === 'merge' ? 'Selection cleared after merging.' : 'Selection cleared after this bulk action.'} Select incidents again for another bulk action.</p>
      <BulkResults result={clearedBulk} />
      <button className="quiet" disabled={busy} onClick={() => setClearedBulk(null)}>Dismiss results</button>
    </section>}
    {page?.items.map(i => <div className="triage-item" key={i.id} data-triage-id={i.id}>
      {actor.role !== 'viewer' && <label className="triage-check"><input type="checkbox" aria-label={`Select ${i.title}`} checked={selection.some(s => s.id === i.id)} disabled={busy || refreshing || selection.length >= 500 && !selection.some(s => s.id === i.id)} onChange={e => {setAllMatching(false); setSelection(old => e.target.checked ? [...old, selectedItem(i)].slice(0, 500) : old.filter(s => s.id !== i.id));}} /></label>}
      <button className={`incident ${current === i.id ? 'current' : ''}`} onClick={() => {if(i.kind==='alert')void navigate({to:'/alerts/'+encodeURIComponent(i.id),resetScroll:false} as any);else select(i.id);}}>
        <h3>{i.kind==='alert'&&'Alert-only: '}{i.title}</h3>
        <IncidentMeta incident={i} state={state} triageStatus={i.triageStatus} />
      </button>
    </div>)}
    {page?.total === 0 && state.incidents.length > 0 && <p>No incidents match these filters.</p>}
    {page?.nextCursor && <button disabled={refreshing} onClick={loadMore}>Load more incidents</button>}
  </section>;
}
