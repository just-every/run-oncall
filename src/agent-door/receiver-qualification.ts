import type { Bindings } from '../auth.server'
import type { ReceiverQualification } from '../modules/agent-door/index'

// These bindings belong to the running Worker. Missing deployment evidence
// keeps its physical enrollment ineligible, including on a restored database.
export const receiverQualification=(env:Bindings):ReceiverQualification=>({deployment:{
  source_sha:env.RER_DEPLOY_SOURCE??'',fingerprint:env.RER_DEPLOY_FINGERPRINT??'',version_id:env.RER_VERSION?.id??'',
}})
