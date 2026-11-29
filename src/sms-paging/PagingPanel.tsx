import {useState, type ReactNode} from 'react';
import {request} from '../useWorkspace';
import {pagingStatus, type SmsPaging} from './words';

/** Shows the channels for this rota and lets an administrator switch SMS on or off. */
export function PagingPanel({scheduleId, admin, sms, failed, reload, children}: {scheduleId: string; admin: boolean; sms: SmsPaging | null; failed: boolean; reload: () => Promise<void>; children: ReactNode}) {
  const [busy, setBusy] = useState(false), [line, setLine] = useState('');
  const textStatus = sms ? pagingStatus(sms, scheduleId) : null;
  const on = textStatus === 'on';
  const summary = textStatus
    ? `Paging · Email ${sms?.email ? 'on' : 'off'} · Text messages ${textStatus === 'not-configured' ? 'not configured' : textStatus}`
    : 'Paging';
  const act = async (path: string, data: unknown, done: (value: any) => string) => {
    setBusy(true);setLine('');
    try {setLine(done(await request(path, data)));await reload();}
    catch (error: any) {setLine(error?.message ?? 'Not saved.');}
    finally {setBusy(false);}
  };
  return <details className="oc-card oc-paging"><summary>{summary}</summary>
    <section className="scheduling-panel" aria-label="Text-message paging">
      {failed && <p>Paging status could not be read.</p>}
      {textStatus === 'not-configured' && <p>Configure a text-message sender to switch on SMS. See Paging in the docs.</p>}
      {sms?.configured && <>
        <label><input type="checkbox" checked={on} disabled={!admin || busy} onChange={event => void act('/api/paging/sms/schedules', {schedule: scheduleId, enabled: event.target.checked}, value => value.enabled ? 'Text-message paging is on for this rota.' : 'Text-message paging is off for this rota.')}/> Text the on-call person when a high-urgency alert reaches this rota, and the next person if nobody acknowledges</label>
        {!admin && <p className="oc-quiet">Only an administrator can change this.</p>}
        {admin && <p><button type="button" disabled={busy} onClick={() => void act('/api/paging/sms/test', {}, value => value.status === 'sent' ? `Test page sent to the number ending ${value.toHint}.` : `Test page failed: ${value.detail}.`)}>Send me a test page</button></p>}
      </>}
      {line && <p role="status">{line}</p>}
    </section>
    {children}
  </details>;
}
