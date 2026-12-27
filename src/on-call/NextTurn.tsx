import type {RoleOutlook} from '../schedule-coverage/now-next';
import {RotaTime} from './time';

type Props = {turn: RoleOutlook; holder: string | null; name?: string; zone: string; role?: 'primary' | 'backup'};

export function NextTurn({turn, holder, name, zone, role}: Props) {
  const {next, gapAt, endsAt, limitedUntil} = turn;
  const time = (at: number) => <RotaTime at={new Date(at).toISOString()} zone={zone} summary={!role}/>;
  const continues = !gapAt && holder === next?.member;
  const title = endsAt ? 'Rota ends' : gapAt ? 'Coverage gap' : next ? name :
    limitedUntil ? 'No shift found yet' : 'No upcoming shift';
  function following() {
    if (endsAt) return time(endsAt);
    if (gapAt && next) return <>Coverage resumes with {name} on {time(next.at)}</>;
    if (next) return <>{!holder ? 'Next coverage window' : continues ? 'Next turn' : 'Hand-over'} {time(next.at)}</>;
    if (limitedUntil) {
      if (gapAt && gapAt >= limitedUntil) return 'No return found within the search window.';
      const missing = gapAt ? 'return found' : holder ? 'new turn' : 'coverage scheduled';
      return <>No {missing} before {time(limitedUntil)}</>;
    }
    return gapAt ? 'No further coverage scheduled.' : <>No coverage scheduled · {zone}</>;
  }
  const timing = <>{gapAt && <>Gap starts {time(gapAt)}<br/></>}{following()}</>;
  if (role) return <p><strong>{role === 'primary' ? 'Primary' : 'Backup'}</strong> · {title}{continues && ' continues'}<br/>{timing}</p>;
  return <>
    <p className="next">Next: {title}</p>
    {continues ? <p className="scheduling-rule">Same person continues.</p> :
      !gapAt && next?.layer && <p className="scheduling-rule">{next.layer} covers the next turn.</p>}
    <p className="handoff"><span>{timing}</span></p>
  </>;
}
