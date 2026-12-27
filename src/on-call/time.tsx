import {Tooltip} from '../app/Tooltip';
import {viewerZone} from './rota-steps/draft';
import {shortTime} from '../reviews/time';
export {shortTime} from '../reviews/time';
// Keep the summary on a 24-hour clock and the list in the viewer's
// locale. Two edges of a short gap can fall in the same calendar minute.
function clockLabel(at: string, zone: string, summary = false) {
  const instant = new Date(at);
  const precise = instant.getTime() % 60_000 !== 0;
  if (!summary && !precise) return shortTime(at, zone);
  const local = instant.toLocaleString(summary ? 'en-GB' : [], {
    timeZone: zone, weekday: summary ? 'short' : undefined, day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: summary ? 'h23' : undefined,
    second: precise ? '2-digit' : undefined, fractionalSecondDigits: instant.getMilliseconds() ? 3 : undefined,
  });
  const offset = new Intl.DateTimeFormat('en-GB', {timeZone: zone, timeZoneName: 'shortOffset'})
    .formatToParts(instant).find(part => part.type === 'timeZoneName')!.value;
  return `${local} ${zone} (${offset})`;
}
export function RotaTime({at, zone, summary = false}: {at: string; zone: string; summary?: boolean}) {
  const own = viewerZone(), label = clockLabel(at, zone, summary);
  return summary || own === zone ? <time dateTime={at}>{label}</time> :
    <Tooltip label={clockLabel(at, own)}><time tabIndex={0} dateTime={at}>{label}</time></Tooltip>;
}
export function RotaStartTime({at, zone, asOf}: {at: string; zone: string; asOf: number}) {
  const minutes = (Date.parse(at) - asOf) / 60_000;
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] as const :
    minutes < 1440 ? [minutes / 60, 'hour'] as const : [minutes / 1440, 'day'] as const;
  const lead = minutes < 1 ? 'in less than a minute' : new Intl.RelativeTimeFormat('en').format(Math.round(count), unit);
  return <><RotaTime at={at} zone={zone}/>{minutes > 0 && minutes < 7 * 1440 && ` (${lead})`}</>;
}
export function zoneName(zone: string) {return zone;}
