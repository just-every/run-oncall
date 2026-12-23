import {useLocation} from '@tanstack/react-router';
import { MoveIn } from '../move-in/MoveIn';
import { request } from "../useWorkspace";
import { useWorkspaceContext } from "../app/shell/WorkspaceContext";
import {DryRunLinks, DryRunPage} from '../dry-run/DryRunPage';
import {openDryRun} from '../dry-run/address';
export function MoveInSection() {
  const {page, admin, w} = useWorkspaceContext(), {pathname} = useLocation();
  const run = openDryRun(pathname);
  if (page === "move-in" && run) return <DryRunPage id={run} request={request} />;
  return <>
        {page === "move-in" && <MoveIn admin={admin} connect={w.pagerdutyConnect} request={request} />}
        {page === "move-in" && admin && <DryRunLinks request={request} />}
  </>;
}
