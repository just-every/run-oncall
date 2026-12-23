// What a careful agent would send, following the tool's own field descriptions and nothing else.
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;
export function supplied(file, fields) {
  const pages = (name) => (file[name] ?? []).flatMap(page => page?.[name] ?? [page]).filter(row => row && typeof row === 'object');
  const more = new Set((file.log_entries ?? []).filter(page => page?.more).flatMap(page => (page.log_entries ?? []).map(row => row?.incident?.id)));
  const incidents = new Map(); for (const row of pages('incidents')) incidents.set(row.id, row);
  const seen = new Set(), logs = pages('log_entries').filter(row => time(row.created_at) && !seen.has(row.id) && seen.add(row.id)).map(row => ({...row, t: time(row.created_at)})).sort((a, b) => a.t.localeCompare(b.t));
  return [...incidents.values()].flatMap(row => {
    const log = logs.filter(entry => entry.incident?.id === row.id), of = type => log.filter(entry => entry.type === type + '_log_entry');
    const at = time(row.created_at) ?? of('trigger')[0]?.t, service = row.service?.id;
    if (!at || !service) return [];
    const ack = of('acknowledge')[0], end = of('resolve').at(-1), ended = end?.t ?? (row.status === 'resolved' ? time(row.last_status_change_at) : null);
    const early = ack && ack.t < at, person = end?.agent?.type === 'user_reference', timeout = end?.channel?.type === 'timeout';
    const told = of('notify').length ? of('notify').map(entry => ({at: entry.t, ...(entry.user?.summary ? {to: entry.user.summary} : {})}))
      : log.filter(entry => /^(assign|escalate)_/.test(entry.type)).flatMap(entry => (entry.assignees ?? []).map(who => ({at: entry.t, ...(who.summary ? {to: who.summary} : {})})));
    const lapsed = ack && !early && of('unacknowledge').find(entry => entry.t >= ack.t && [...of('acknowledge'), ...of('resolve')].some(later => later.t >= entry.t && later.agent?.type === 'user_reference' && later.agent.id !== ack.agent?.id));
    const incomplete = !log.length || early || more.has(row.id) || !ack && (row.status === 'acknowledged' || row.status === 'resolved' && !end);
    const event = {at, service, title: row.title ?? '(no title)', urgency: row.urgency === 'low' ? 'low' : 'high', ...(row.incident_key ? {key: row.incident_key} : {}),
      ...(ack && !early ? {acknowledged_at: ack.t, ...(ack.agent?.summary ? {acknowledged_by: ack.agent.summary} : {})} : {}),
      ...(ended ? {resolved_at: ended} : {}), ...(ended && (person || timeout) ? {closed_by: person ? 'person' : 'timeout'} : ended ? {closed_by: 'monitor'} : {}),
      ...(!ack && person && end.agent.summary && fields.includes('closed_by') ? {acknowledged_at: end.t, acknowledged_by: end.agent.summary} : {}),
      ...(told.length ? {asked: told} : {}), ...(of('notify').length ? {pages: of('notify').length} : {}), ...(log.length ? {escalations: of('escalate').length} : {}),
      ...(lapsed ? {asked_again_at: lapsed.t} : {}), ...(incomplete ? {incomplete: true} : {})};
    return [Object.fromEntries(Object.entries(event).filter(([name]) => fields.includes(name)))];
  });
}
