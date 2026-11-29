import {useCallback, useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {SmsPaging} from './words';

/** Reads the installation's email scope and SMS switches from GET /api/paging/sms. */
export function useSmsPaging() {
  const [sms, setSms] = useState<SmsPaging | null>(null), [failed, setFailed] = useState(false);
  const reload = useCallback(() => request('/api/paging/sms').then((value: SmsPaging) => {setSms(value);setFailed(false);}, () => setFailed(true)), []);
  useEffect(() => {void reload();}, [reload]);
  return {sms, failed, reload};
}
