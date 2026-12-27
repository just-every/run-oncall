import {Link} from '@tanstack/react-router';
import {NextTurn} from './NextTurn';
import type {OnCallRota} from './read';
import {RotaStartTime, RotaTime, zoneName} from './time';
export function RotaRow({rota, asOf}: {rota: OnCallRota; asOf: number}) {
  const rhythm = rota.rhythm.every === 7 ? `${rota.rhythm.weekday}s` : rota.rhythm.every === 1 ? 'Daily' : `Every ${rota.rhythm.every} days`;
  const pattern = rota.primaryLayers ? `${rota.primaryLayers} primary ${rota.primaryLayers === 1 ? 'layer' : 'layers'}` : `${rhythm} ${rota.rhythm.time}`;
  const next = (['primary', 'backup'] as const).map(role => {
    const turn = rota.turns[role];
    return {role, turn, at: turn.gapAt ?? turn.endsAt ?? turn.next?.at ?? Infinity};
  }).sort((a, b) => a.at - b.at);
  const startsLater = asOf < Date.parse(rota.validFrom);
  return <article className="oc-rota-row" data-rota={rota.id}>
    <div className="oc-rota-name"><h2><Link aria-label={rota.service.name + ' · ' + rota.name} to={'/on-call/' + encodeURIComponent(rota.id) as any}>{rota.service.name}</Link></h2><p>{rota.name} · {pattern} · {zoneName(rota.zone)}</p></div>
    <div className="oc-rota-now"><h3>Now</h3><p className={rota.now.primary ? 'oc-on-now' : ''}>Primary · <strong>{rota.now.primary?.name ?? 'Nobody on call'}</strong></p><p>Backup · {rota.now.backup?.name ?? 'Nobody on call'}</p></div>
    <div className="oc-rota-next"><h3>{startsLater ? 'Rota starts' : 'Next'}</h3>
      {startsLater && <p><RotaStartTime at={rota.validFrom} zone={rota.zone} asOf={asOf}/></p>}
      {next.map(({role, turn}) => <NextTurn key={role} role={role} turn={turn}
        holder={rota.now[role]?.id ?? null} name={turn.name} zone={rota.zone}/>)}
    </div>
    <div className="oc-rota-gaps"><h3>Gaps this week</h3>
      {rota.gaps.length ? <ul>{rota.gaps.map(gap => <li key={gap.role + gap.from}>
        {gap.role === 'primary' ? 'Primary' : 'Backup'} · {gap.from === rota.week[0].from && rota.gapEdges.before.includes(gap.role) && 'Started before '}
        <RotaTime at={gap.from} zone={rota.zone}/> – {gap.to === rota.week.at(-1)?.to && rota.gapEdges.after.includes(gap.role) && 'continues past '}
        <RotaTime at={gap.to} zone={rota.zone}/>
      </li>)}</ul> : <p>Covered</p>}
    </div>
  </article>;
}
