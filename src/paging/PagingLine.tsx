import {useEffect, useState} from 'react';
import {request} from '../useWorkspace';
import {shortDate} from '../reviews/time';
import {pagingLine, standingUnknown, type PagingStanding} from './words';

/** The line above every page that says who wakes people. `page` reads it again when somebody moves on. */
export function PagingLine({page}: {page: string}) {
  const [text, setText] = useState('Checking whom Oncall can page…');
  useEffect(() => {
    let live = true;
    request('/api/paging/standing').then(
      (value: PagingStanding) => {if (live) setText(pagingLine(value, at => shortDate(at)));},
      () => {if (live) setText(standingUnknown);},
    );
    return () => {live = false;};
  }, [page]);
  return <div className="authority">{text}</div>;
}
