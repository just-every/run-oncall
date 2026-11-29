export type Delivery = {
  id: string; alert: string | null; step: number | null; schedule: string | null; member: string | null; toHint: string | null;
  status: 'sending' | 'sent' | 'retry' | 'failed' | 'skipped'; attempts: number; nextAttempt: number;
  providerRef: string | null; detail: string | null; createdAt: number; updatedAt: number;
};
export const deliveryColumns = 'id,alert,step,schedule,member,to_hint AS toHint,status,attempts,next_attempt AS nextAttempt,provider_ref AS providerRef,detail,created_at AS createdAt,updated_at AS updatedAt';
