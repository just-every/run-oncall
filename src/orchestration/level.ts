import type {Alert, Event} from '../family/response-operations/domain.ts';
import type {Urgency} from '../urgency/types.ts';

/** How bad an alert is, in the three measures a source or a rule can raise. */
export type Level = {severity: Event['severity']; urgency: Urgency; priority: NonNullable<Alert['priority']> | null};
const ranks = {info: 0, warning: 1, critical: 2};

/** Why `now` is worse than what a person has already dealt with, or null when it is not. */
export function worse(now: Level, dealt: Level): string | null {
  if (ranks[now.severity] > ranks[dealt.severity]) return `severity ${now.severity} is above ${dealt.severity}`;
  if (now.urgency === 'high' && dealt.urgency === 'low') return 'urgency is now high';
  if (now.priority && (dealt.priority === null ? now.priority === 'P1' : now.priority < dealt.priority)) return `priority ${now.priority} is above ${dealt.priority ?? 'unset'}`;
  return null;
}
/** The worst of several, measure by measure. */
export const worstOf = (levels: Level[]): Level => levels.reduce((a, b) => ({
  severity: ranks[b.severity] > ranks[a.severity] ? b.severity : a.severity,
  urgency: a.urgency === 'high' ? 'high' : b.urgency,
  priority: a.priority === null ? b.priority : b.priority === null || a.priority < b.priority ? a.priority : b.priority,
}));
/** Worst first. */
export const byLevel = (a: Level, b: Level) => ranks[b.severity] - ranks[a.severity] || Number(b.urgency === 'high') - Number(a.urgency === 'high')
  || (a.priority ?? 'P9').localeCompare(b.priority ?? 'P9');
