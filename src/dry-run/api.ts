import {fail} from '../family/response-operations/domain';
import {currentMoveInAdmin} from '../move-in/pagerduty-oauth';

/** Saved dry runs name people and quote the old service, so only a signed-in administrator reads them. */
export function installDryRuns(api: any) {
  api.get('/api/move-in/dry-runs', async (c: any) => {
    await currentMoveInAdmin(c);
    const rows = await c.env.DB.prepare(`SELECT id,json_extract(report,'$.ran_at') AS ran_at,json_extract(report,'$.period.from') AS "from",json_extract(report,'$.period.to') AS "to",json_extract(report,'$.cases') AS cases
      FROM oc_dry_runs ORDER BY created_at DESC,rowid DESC`).all();
    return c.json(rows.results);
  });
  api.get('/api/move-in/dry-runs/:id', async (c: any) => {
    await currentMoveInAdmin(c);
    const report = await c.env.DB.prepare('SELECT report FROM oc_dry_runs WHERE id=?').bind(c.req.param('id')).first('report');
    if (!report) fail('This dry run is no longer saved. Ask your agent to run it again.', 404);
    return c.json(JSON.parse(report));
  });
}
