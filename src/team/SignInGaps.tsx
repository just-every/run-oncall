import {useEffect, useState} from 'react';
import type {SignInGap} from '../family/response-operations/on-call-notifications/sign-in-gaps';
import {failureMessage} from '../app/FailureLine';
import {request} from '../useWorkspace';

/** For administrators: who a page would wake who then cannot get in to answer it. `revision` re-reads after a change to the workspace. */
export function SignInGaps({revision}: {revision: number}) {
  const [people, setPeople] = useState<SignInGap[]>([]), [error, setError] = useState(''), [busy, setBusy] = useState(false), [reads, setReads] = useState(0);
  useEffect(() => {
    let live = true;
    request('/api/paging/sign-in-gaps').then((value: {people: SignInGap[]}) => {if (live) {setPeople(value.people);setError('');}},
      cause => {if (live) setError('Who can be paged but cannot sign in could not be read. ' + failureMessage(cause));});
    return () => {live = false;};
  }, [revision, reads]);
  const ask = async ({member, confirm}: SignInGap) => {
    setBusy(true);setError('');
    try {await request('/api/members/' + encodeURIComponent(member) + '/request-email-choice', {rule: confirm!.rule, revision: confirm!.revision});}
    catch (cause) {setError(failureMessage(cause));}
    finally {setBusy(false);setReads(value => value + 1);}
  };
  if (!people.length && !error) return null;
  return <section className="panel padded" aria-label="Paged but cannot sign in">
    {people.length > 0 && <><h2>Paged but cannot sign in</h2>
      <p>A page reaches these people, but they have no way to open Oncall and answer it. Fix this before their first shift.</p>
      <ul className="review-work-list">{people.map(person => <li key={person.member}><strong>{person.name}</strong>
        {person.confirm && <p>{person.confirm.asked ? 'Asked to confirm their mailbox. Once they do, their page mails sign them in.' : 'Ask them to confirm their mailbox: their page mails then sign them in.'}</p>}
        {person.confirm && !person.confirm.asked && <button type="button" disabled={busy} onClick={() => void ask(person)}>Ask {person.name} to confirm</button>}
        <p>{person.confirm ? 'Or set' : 'Set'} a password for them in <a href="/settings/team">Settings → Team</a>, under Member actions → Reset password.</p>
      </li>)}</ul></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
