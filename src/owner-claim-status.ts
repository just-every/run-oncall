import { verifyRerGrant } from './modules/import-kit/src/door/index'
import { ownerClaimStatusResponse } from './base/owner-claim-status'
import { ownerClaimConfig, type Bindings } from './auth.server'
import { IMPORT_DOOR_KEY } from './move-in/door-key'
import { importsAllowed } from './move-in/import-switch'

/** POST /api/rer/owner-claim-status: Run Edit Run's app.verify_owner read of this installation's native owner,
 * answered by Base's shared handler (src/base/owner-claim-status.ts) under the deploy's Business trust. An unpaired
 * deploy (no RER_OWNER_CLAIM_PUBLIC_KEYS) answers 404; the import switch it reports is the one the move-in door asks. */
export async function ownerClaimStatus(request: Request, env: Bindings) {
  return ownerClaimStatusResponse(request, { trust: () => ownerClaimConfig(env), verify: verifyRerGrant,
    db: env.DB, doorKey: IMPORT_DOOR_KEY, importDoor: { sql: await importsAllowed(env) }, deployment: env })
}
