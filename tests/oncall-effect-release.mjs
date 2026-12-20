import {createHash,randomUUID} from 'node:crypto'

// Test release custody is provisioned separately from the two signed public
// doors. Each exact scope has an independently withdrawable enrollment.
const sha=value=>createHash('sha256').update(value).digest('hex')
export const fixtureDeployment={RER_DEPLOY_SOURCE:sha('oncall-test-version').slice(0,40),
  RER_DEPLOY_FINGERPRINT:sha('oncall-test-worker'),RER_VERSION:{id:randomUUID()}}
export async function localRelease(w,coordination=false,additional=[]) {
  const bindings=new Map()
  const owner=await w.db.prepare("SELECT claim_id FROM oa_bootstrap WHERE singleton=1").first('claim_id')
  const imports=['uploads','plan','apply','reconcile','account-preview','undo'].map(action=>'imports.pagerduty.'+action+'.paused')
  const modes=coordination ? [
    ['incidents:read',['incidents.list','incidents.read','reviews.read','resources.read.incident','resources.read.review']],
    ['incidents:write',['incidents.declare.internal','incidents.update.internal','incidents.acknowledge.internal',
      'notes.add.internal','incidents.resolve.internal','reviews.update.internal']],
    ['services:read',['services.list','services.read']],
    ['responders:read',['responders.list']],
    ['actions:read',['actions.read','actions.list','resources.read.action']],
    ['actions:write',['actions.create.internal','actions.submit.internal']],
  ] : [
    ['incidents:read',['incidents.list']],
    ['drills:read drills:write',['drills.inspect.suppressed','drills.prepare.suppressed','drills.enable.suppressed','drills.retire.unused','drills.acknowledge.suppressed']],
    ['incidents:write',['incidents.resolve.internal']],
    ['imports:write',imports],
    ['access:write imports:write',imports],
  ]
  modes.push(...additional)
  for (const [scope,names] of modes) {
    const statement={id:randomUUID(),source_sha:fixtureDeployment.RER_DEPLOY_SOURCE,fingerprint:fixtureDeployment.RER_DEPLOY_FINGERPRINT,
      version_id:fixtureDeployment.RER_VERSION.id,deployment_id:randomUUID(),account_id:'fixture-account',script:'oncall-fixture',
      native_owner_id:owner,pair_generation:randomUUID(),consent_sha256:sha(w.context.consent),artifact_sha256:sha('artifact'),
      config_sha256:sha('config'),graph_sha256:sha('graph'),qualification_sha256:sha(scope),effects:names.map(name=>({surface:'oncall.'+name,classes:['own-tool-work']}))}
    await w.db.prepare('INSERT INTO agent_door_receiver_qualifications(id,business_id,installation_id,seed,scope,statement_json) VALUES(?,?,?,?,?,?)')
      .bind(statement.id,w.context.business,w.context.signer.installationId,'oncall',scope,JSON.stringify(statement)).run()
    bindings.set(scope,statement)
  }
  const authority={epoch:bindings.size,bindings:[...bindings.values()].map(row=>row.id)}
  return {authority,claim(name){
    const scope=coordination ? modes.find(([,names])=>names.includes(name)||names.includes(name+'.internal'))[0] :
      name.startsWith('drills.')?'drills:read drills:write':name==='incidents.list'?'incidents:read':
      name==='imports.pagerduty'?'imports:write':name==='account-adopt'?'access:write imports:write':'incidents:write'
    return {scope,receiver:{...bindings.get(scope),binding_epoch:authority.epoch}}
  },async withdraw(scope){
    await w.db.prepare("UPDATE agent_door_receiver_qualifications SET withdrawn_at=? WHERE id=?")
      .bind(new Date(w.context.now()).toISOString(),bindings.get(scope).id).run()
  }}
}
