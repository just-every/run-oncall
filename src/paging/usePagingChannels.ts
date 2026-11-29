import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import type {PagingChannels} from './words';

export function usePagingChannels() {
  const [channels, setChannels] = useState<PagingChannels | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    request('/api/paging/channels').then(
      (value: PagingChannels) => {if (live) setChannels(value);},
      () => {if (live) setFailed(true);},
    );
    return () => {live = false;};
  }, []);
  return {channels, failed};
}
