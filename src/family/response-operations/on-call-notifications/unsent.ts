import type {Contact} from './rules.ts';

/** Why a contact cannot be reached here, and what would change that. */
export const cannotCall = 'Oncall cannot make phone calls; add an email rule';
export const noMailSender = 'no mail sender is connected; an administrator connects one as the paging guide says';
export const noTextSender = 'no text sender is connected; add an email rule, or connect one as the paging guide says';

const mark = 'Not sent: ';
/** The outcome of a due rule that nothing here could send. Null when a sender takes it. */
export function unsentOutcome(contact:Contact|null,channels:{email:boolean;text:boolean}) {
  const why = contact?.type==='phone' ? cannotCall : contact?.type==='email'&&!channels.email ? noMailSender
    : contact?.type==='sms'&&!channels.text ? noTextSender : null;
  return why&&mark+why+'.';
}
/** Runs from before this was written down said "recorded" for a phone too. */
export const recordOutcome = (record:{contact:Contact|null;state:string;outcome:string}) =>
  record.state==='recorded'&&record.contact?.type==='phone' ? mark+cannotCall+'.' : record.outcome;
export const isUnsent = (record:Parameters<typeof recordOutcome>[0]) => record.state==='recorded'&&recordOutcome(record).startsWith(mark);
