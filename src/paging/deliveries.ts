export type Delivery = {
  id: string; alert: string | null; step: number | null; schedule: string | null; member: string | null; toHint: string | null;
  status: 'sending' | 'sent' | 'retry' | 'failed' | 'skipped'; attempts: number; nextAttempt: number;
  providerRef: string | null; detail: string | null; createdAt: number; updatedAt: number;
};
/** What one page is called wherever it is reported. Accepted means the sender took it, never that it arrived. */
export const handoffOf = (status: Delivery['status'], uncertain: boolean) => status === 'sent' ? 'accepted' : status === 'failed' && uncertain ? 'unknown' : status;
export const deliveryColumns = 'id,alert,step,schedule,member,to_hint AS toHint,status,attempts,next_attempt AS nextAttempt,provider_ref AS providerRef,detail,created_at AS createdAt,updated_at AS updatedAt';
