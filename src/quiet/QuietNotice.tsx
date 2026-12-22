import {useState} from 'react';
import {request} from '../useWorkspace';
import {InlineConfirm} from '../app/autosave/InlineConfirm';
import type {Alert, State} from '../family/response-operations/domain';
import {shortTime} from '../reviews/time';
import {liveQuiet} from './model';

/** Says on the alert itself that nobody will be paged, who decided that and when it ends. */
export function QuietNotice({alert, state, canEdit, onSaved}: {alert: Alert; state: State; canEdit: boolean; onSaved: (alert: Alert) => void}) {
  const [ending, setEnding] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const quiet = liveQuiet(state, alert, Date.now());
  if (!quiet) return null;
  const agent = state.audit?.find(row => row.id === quiet.id)?.metadata?.agent;
  const end = async (reason?: string) => {
    setBusy(true); setError('');
    try { onSaved(await request('/api/alerts/' + encodeURIComponent(alert.id) + '/end-quiet', {reason})); setEnding(false); return true; }
    catch (cause) { setError((cause as Error).message); return false; }
    finally { setBusy(false); }
  };
  return <section aria-label="Quiet time"><h3>{quiet.mode === 'hold' ? 'Pages held' : 'Lowered to low urgency'}</h3>
    <p>Until {shortTime(quiet.until)} · {agent ? `${agent.agent.name} for ${agent.for.name}` : state.members.find(row => row.id === quiet.by)?.name ?? 'An agent'}</p>
    <p>{quiet.reason}</p><p className="muted">Events are still recorded. A worse alert still pages.</p>
    {canEdit && !ending && <button type="button" onClick={() => setEnding(true)}>Let it page again</button>}
    {ending && <InlineConfirm action="Let it page again" reasonRequired busy={busy} onConfirm={end} onCancel={() => setEnding(false)}>End the quiet time now? If nobody has answered this alert, paging starts again.</InlineConfirm>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
