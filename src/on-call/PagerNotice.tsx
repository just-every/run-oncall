import {pagingChannels, type PagingChannels} from '../paging/words';

export function PagerNotice({channels, failed}: {channels: PagingChannels | null; failed?: boolean}) {
  if (failed) return <p>Paging status could not be read.</p>;
  if (!channels) return null;
  return <p data-paging-lead>{pagingChannels(channels)}{channels.confirmAt && <> <a href={channels.confirmAt}>Confirm the owner’s mobile</a>.</>} Keep your existing pager.</p>;
}
