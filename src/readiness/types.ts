import type {PagingSender} from '../paging/words';

export type SignalState = 'ok' | 'degraded' | 'failing' | 'unavailable';
export type Signal = {
 id: string; name: string; state: SignalState; observedAt: string;
 ageSeconds: number | null; values: Record<string, string | number | boolean | null>; reason: string;
};
export type MatrixState = 'working-here' | 'off' | 'not-built' | 'unproven-live';
export type MatrixRow = {
 id: string; area: string; state: MatrixState;
 evidence: {kind: 'maintained-journey' | 'dated-owner-evidence' | 'none'; reference: string | null};
 observation: {state: 'available' | 'unavailable'; configured: number | null; active: number | null; lastAcceptedAt: string | null} | null;
 limitation: string;
};
export type HostingChecks = {
 identity: {state: 'healthy' | 'unbound' | 'unavailable' | 'not-applicable'; detail: string};
 owner: {state: 'signed-in' | 'owner-session-required' | 'not-applicable'; detail: string};
 removal: {state: 'not-done' | 'not-applicable'; detail: string};
};
export type InstallationDependency = {
 id: string; name: string; clauses: string[]; state: MatrixState;
 completion: 'not-done' | 'guidance-only' | 'confirmed' | 'changed-since' | 'not-applicable' | 'unknown' | 'by-check';
 checks?: HostingChecks;
 signInConfirmedAt?: string;
 signInConfirmedSender?: string;
 matrix: {id: string; state: MatrixState}[];
 fieldProof: {id: string; state: 'passed' | 'not run'; date: string | null}[];
 requirement: string;
};
export type InstallationChecklist = {
 country: 'US'; reviewedOn: string; items: InstallationDependency[];
};
export type DueWork = {
 pending: number; dueNow: number; dueByNextMinute: number;
};
export type WaitingPages = DueWork & {
 withAttempts: number; sending: number; oldestWaitingAt: string | null;
};
export type UntimedPages = Omit<WaitingPages, 'dueNow' | 'dueByNextMinute'> & {
 dueNow: null; dueByNextMinute: null;
};
export type ScheduledContact = {
 nextMinute: string;
 emailConfigured: boolean; textRelayConfigured: boolean;
 alertChecks: DueWork | null;
 pageRechecks: number | null;
 pages: {email: WaitingPages; text: WaitingPages} | null;
 partialPages?: {email: WaitingPages | UntimedPages; text: WaitingPages | UntimedPages};
 responseEvents: (DueWork & {withAttempts: number; retryable: number}) | null;
 sendingResponseEvents: number | null;
};
export type Readiness = {
 observedAt: string; complete: boolean;
 release: {package: string; version: string; deployment: {sourceSha: string | null; fingerprint: string | null; versionId: string | null}};
 matrix: MatrixRow[]; signals: Signal[]; installation: InstallationChecklist;
 scheduledContact: ScheduledContact;
 pagerCoverage: {state: 'unproven'; paging: 'on' | 'off' | 'unknown'; sender: PagingSender | null; reason: string};
};
