import type { Incident, State } from '../family/response-operations/domain.ts';

/** A merged or split record never widens a service-account's original service grant.
 * Lineage runs both ways: a retained merge source is visible only while the
 * incident it now forwards to is, since both timelines name each other. */
export function incidentWithinServices(state:State,incident:Incident,services:string[],strict = false):boolean {
 const seen=new Set<string>();
 const scoped = strict ? new Map(state.alerts.map(alert => [alert.id, alert.service])) : null;
 const visit=(row:Incident):boolean=>{
  if(seen.has(row.id))return true;seen.add(row.id);
  if (!services.includes(row.service)) return false;
  if (scoped) {
    const retained = [...row.alerts, ...(row.splitFrom?.alerts ?? []), ...(row.sourceRecoveryHistory ?? []).flatMap(marker => marker.alerts)];
    if (retained.some(id => scoped.get(id) !== row.service)) return false;
  } else if (row.alerts.some(id => {
    const service = state.alerts.find(alert => alert.id === id)?.service;
    return service != null && !services.includes(service);
  })) return false;
  const related=[...(row.mergedSources??[]),...(row.mergedInto?[row.mergedInto.target]:[]),...(row.splitFrom?[row.splitFrom.incident]:[])];
  return related.every(id=>{const source=state.incidents.find(i=>i.id===id);return !!source&&visit(source);});
 };
 return visit(incident);
}
