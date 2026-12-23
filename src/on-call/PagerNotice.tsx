import {pagingChannels, type PagingChannels} from '../paging/words';

/** What is switched on. Whether that is enough to let the other pager go stands in the line above every page. */
export function PagerNotice({channels, failed}: {channels: PagingChannels | null; failed?: boolean}) {
  if (failed) return <p>Paging status could not be read.</p>;
  if (!channels) return null;
  // A copy on someone's own computer has no sender, whatever setup was told.
  if (!channels.email && channels.text === 'not-configured' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname))
    return <p data-paging-lead>Nobody is paged from this copy. It runs on your own computer and sends no mail. To page people, <a href="/docs/getting-started#host-for-your-team">host Oncall for your team</a>.</p>;
  return <p data-paging-lead>{pagingChannels(channels)}{!channels.email && <> <a href="/docs/paging">Set up paging</a>.</>}{channels.confirmAt && <> <a href={channels.confirmAt}>Confirm the owner’s mobile</a>.</>}</p>;
}
