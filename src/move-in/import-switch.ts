import type { Bindings } from '../auth.server'
import { importsClosed, importState, importSwitch } from '../modules/owner-claim/import-switch.mjs'
import { IMPORT_DOOR_KEY } from './door-key'

// The signed Business link opens imports, and the owner turns them off and on. Without a link the owner opts in first.
const unpaired = { sql: `EXISTS(SELECT 1 FROM ik_door_settings WHERE installation_id='${IMPORT_DOOR_KEY}' AND enabled=1)` }
/** What reads, checks or takes back an import already made. Neither the owner's "off" nor a pause closes these. */
const afterImport = ['status', 'reconcile', 'undo', 'discard', 'account-preview']
/** Whether this step brings records in. */
export const bringsRecords = (action: unknown) => !afterImport.includes(String(action))

/** The switch for one step, as SQL without parameters, for a guard inside the caller's own write. */
export async function importsAllowed(env: Bindings, action?: unknown): Promise<string> {
  // Every saved door counts: this installation has one, and naming none keeps the rule free of parameters.
  const { open, undo } = await importSwitch(env.DB, { setting: env.RER_IMPORT_DOOR, unpaired })
  return `(${action === undefined || bringsRecords(action) ? open.sql : undo.sql})=1`
}
export const importsOpen = async (env: Bindings, action?: unknown) =>
  !!await env.DB.prepare('SELECT 1 WHERE ' + await importsAllowed(env, action)).first()

export const currentImportState = (env: Bindings) => importState(env.DB, { key: IMPORT_DOOR_KEY, setting: env.RER_IMPORT_DOOR })
/** Null, or why this linked installation takes no records now, for Oncall's own import screens. */
export const importsRefused = (env: Bindings) =>
  importsClosed(env.DB, { key: IMPORT_DOOR_KEY, setting: env.RER_IMPORT_DOOR, app: 'Oncall', origin: env.AUTH_ORIGIN })
