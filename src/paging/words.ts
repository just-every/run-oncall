export type PagingChannels = {
  email: 'owner' | 'team' | 'any' | null;
  text: 'on' | 'owner-phone-required' | 'unavailable' | 'unverified' | 'not-configured';
  confirmAt?: string;
};
export type PagingSender = 'none' | 'email' | 'sms' | 'email-and-sms';

export function pagingSender(state: PagingChannels): PagingSender {
  if (state.email) return state.text === 'on' ? 'email-and-sms' : 'email';
  return state.text === 'on' ? 'sms' : 'none';
}
export const pagingEnabled = (state: PagingChannels) => pagingSender(state) !== 'none';

export function textPagingLine(text: PagingChannels['text']) {
  switch (text) {
    case 'on': return 'Texts are on via the relay for the installation owner.';
    case 'owner-phone-required': return 'The owner has not confirmed a mobile.';
    case 'unavailable': return 'Texts are not set up on the platform yet.';
    case 'unverified': return 'Text relay is configured. Waiting for the first page result.';
    case 'not-configured': return 'Text paging is off.';
  }
}

export function pagingChannels(state: PagingChannels) {
  const email = state.email === 'owner' ? 'Email paging is on for the installation owner.'
    : state.email === 'team' ? 'Business email paging requires a verified owner or a confirmed team contact who opted in.'
    : state.email === 'any' ? 'Email paging is on for on-call recipients.' : 'Email paging is off.';
  return `${email} ${textPagingLine(state.text)}`;
}

/** Who hears that mail has stopped working. Said beforehand, because nobody can be told by mail then. */
export function mailSilence(state: PagingChannels) {
  if (!state.email) return '';
  switch (state.text) {
    case 'on': return ' If mail stops working, the owner is told by text.';
    case 'unverified': return ' If mail stops working, the owner is told by text. No text has been accepted here yet.';
    default: return ' If mail stops working, nobody is told, because no text can reach the owner. Pages wait and the alert page says so.';
  }
}

/** For each service: how Oncall reaches the people on call now, and when somebody it paged last answered under the present escalation. */
export type PagingStanding = {services: {name: string; by: ('email' | 'text')[]; answered: string | null}[]};
export const standingUnknown = 'Oncall could not read whom it can page. Keep your other pager.';

const few = (rows: {name: string}[]) => rows.slice(0, 3).map(row => row.name).join(', ') + (rows.length > 3 ? ` and ${rows.length - 3} more` : '');
/** Who wakes people here: what this installation can send now and what has been tried, never what is merely switched on. */
export function pagingLine({services}: PagingStanding, date = (at: string) => at.slice(0, 10)) {
  const reached = services.filter(row => row.by.length);
  if (!reached.length) return 'Oncall cannot page anybody yet. Keep your other pager: it wakes people, and Oncall records who is on call.';
  const by = ['email', 'text'].filter(channel => reached.some(row => row.by.some(used => used === channel))).join(' and ');
  const missing = services.filter(row => !row.by.length), untried = reached.filter(row => !row.answered), open = missing.length + untried.length;
  const start = `Oncall pages people by ${by}. It does not phone.`;
  if (!open) return `${start} Somebody answered a page for every service, the longest ago on ${date(reached.map(row => row.answered!).sort()[0])}.`;
  return [start, open === services.length ? 'Keep your other pager.' : `Keep your other pager for ${open} of ${services.length} services.`,
    ...missing.length ? [`Nobody is paged for: ${few(missing)}.`] : [], ...untried.length ? [`No page answered yet for: ${few(untried)}.`] : []].join(' ');
}

export function coverageReason(state: PagingChannels, line: string) {
  return `${pagingChannels(state)}${mailSilence(state)} ${line} Web and storage health cannot prove delivery. There is no independent standby.`;
}
