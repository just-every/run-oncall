// Normal and incumbent keys share one source identity. Both must retire in
// the same workspace transaction, including on the signed-in admin path.
export function retireKeys(db:D1Database,source:string,token:string) {
  return ['oc_intake_credentials','oc_incumbent_credentials','oc_receiver_stages'].map(table=>
    db.prepare('DELETE FROM '+table+' WHERE source=? AND EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?)')
      .bind(source,token))
}
