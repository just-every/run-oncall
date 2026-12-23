import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import './unreachable.css';

type Person = {member: string; name: string; onRota: boolean; reason: string};
/** Names everyone an alert may need tonight whose rules cannot send, before the night they are needed. */
export function UnreachableNotice({revision, onTeam}: {revision: number; onTeam?: boolean}) {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    let live = true;
    request('/api/paging/unreachable').then(value => {if (live) setPeople(value.people);}, () => {});
    return () => {live = false;};
  }, [revision]);
  if (!people.length) return null;
  return <section className="unreachable-people" aria-label="People who cannot be paged"><p><strong>{people.length === 1 ? 'One person cannot be paged' : people.length + ' people cannot be paged'}</strong></p>
    <ul>{people.map(person => <li key={person.member}>{person.name}{person.onRota && ', on a rota'}: {person.reason}.</li>)}</ul>
    <p>{onTeam ? 'Mend their rules below' : <>Mend it under <a href="/settings/team">Settings → Team</a></>}, or <a href="/docs/paging">set up paging</a>.</p></section>;
}
