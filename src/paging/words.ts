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
    case 'not-configured': return 'Text paging is off. Set the platform relay URL to use it.';
  }
}

export function pagingChannels(state: PagingChannels) {
  const email = state.email === 'owner' ? 'Email paging is on for the installation owner.'
    : state.email === 'team' ? 'Business email paging requires a verified owner or a confirmed team contact who opted in.'
    : state.email === 'any' ? 'Email paging is on for on-call recipients.' : 'Email paging is off.';
  return `${email} ${textPagingLine(state.text)}`;
}

export function coverageReason(state: PagingChannels) {
  return `${pagingChannels(state)} Web and storage health cannot prove delivery. There is no independent standby. Keep your existing pager until live drills pass.`;
}
