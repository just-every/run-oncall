/** GET /api/paging/sms retains its SMS fields and includes the installation's email scope. */
export type SmsPaging = {configured: boolean; schedules: Record<string, boolean>; email: 'owner' | 'any' | null};
export type PagingSender = 'none' | 'email' | 'sms' | 'email-and-sms';
/** SMS status. Off means an SMS sender is configured but the switch is off. */
export type PagingStatus = 'on' | 'off' | 'not-configured';

/** One rota's status when a rota is named, otherwise the installation's: on when any rota has paging on. */
export function pagingStatus(sms: SmsPaging, rota?: string): PagingStatus {
  if (!sms.configured) return 'not-configured';
  return (rota === undefined ? Object.values(sms.schedules).some(Boolean) : !!sms.schedules[rota]) ? 'on' : 'off';
}
export function pagingSender(state: SmsPaging): PagingSender {
  if (state.email) return state.configured ? 'email-and-sms' : 'email';
  return state.configured ? 'sms' : 'none';
}

export function pagingEnabled(state: SmsPaging, rota?: string): boolean {
  return Boolean(state.email) || pagingStatus(state, rota) === 'on';
}

const rotasOn = (sms: SmsPaging) => Object.values(sms.schedules).filter(Boolean).length;
const rotas = (count: number) => count === 1 ? '1 rota' : `${count} rotas`;

function emailPagingLine(email: SmsPaging['email']) {
  if (email === 'owner') return 'Email paging is on for the installation owner only. It follows matching email notification rules.';
  if (email === 'any') return 'Email paging is on for on-call recipients with matching email notification rules.';
  return 'Email paging is off.';
}

function textPagingLine(sms: SmsPaging, rota?: string) {
  const status = pagingStatus(sms, rota);
  if (status === 'on') return `Paging is on by SMS for ${rota === undefined ? rotas(rotasOn(sms)) : 'this rota'}.`;
  if (status === 'off') return rota === undefined
    ? 'Text-message paging is off. An SMS sender is configured, but no rota has paging switched on.'
    : 'Text-message paging is off for this rota.';
  return 'This installation has no text-message sender.';
}

export function pagingChannels(sms: SmsPaging) {
  return `${textPagingLine(sms)} ${emailPagingLine(sms.email)}`;
}

/** The lead line on the On call, rota and contact screens. */
export function pagingLead(sms: SmsPaging, rota?: string) {
  const text = textPagingLine(sms, rota);
  const smsBehavior = pagingStatus(sms, rota) === 'on'
    ? ' Oncall texts the on-call person for high-urgency alerts and follows the escalation policy if nobody acknowledges.'
    : '';
  const pagerUse = pagingEnabled(sms, rota) ? 'for phone calls and push alerts' : 'to wake people';
  return `${text}${smsBehavior} ${emailPagingLine(sms.email)} Keep your existing pager ${pagerUse}.`;
}

/** Configuration does not establish end-to-end pager coverage. */
export function coverageReason(sms: SmsPaging) {
  return `${pagingChannels(sms)} Web and storage health cannot prove delivery. There is no independent standby. Keep your existing pager until live drills pass.`;
}
