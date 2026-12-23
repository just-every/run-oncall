import { CHUNK_BYTES } from '../modules/import-kit/src/door/uploads'
import { ToolRefusal, type ToolDefinition } from '../modules/agent-door/index'
import { DOOR_LIMITS } from '../move-in/door'

const id = (description: string) => ({type:'string',minLength:1,maxLength:256,description})
const sha256 = (description: string) => ({type:'string',pattern:'^[a-f0-9]{64}$',description})
const count = (minimum: number, description: string) => ({type:'integer',minimum,description})

/** What each action's input holds. The upload doors in import-kit check the same fields. */
const actions: Record<string, {needs:string[]; may?:string[]; does:string}> = {
  uploads:{needs:['name','bundleSha256','totalBytes','totalChunks','index','chunkSha256','base64'],may:['uploadId'],
    does:`Sends one chunk of the saved file. Cut the file into chunks of ${CHUNK_BYTES} bytes (the last may be shorter) and call once for each. Leave uploadId out for the first chunk, then send the uploadId it returned with every other chunk. Send only uploadId to read which chunks have arrived. Ready when complete is true.`},
  plan:{needs:['uploadId'],may:['catchup'],does:'Reads the complete upload and returns planId, fingerprint and what would come in. Writes nothing to the workspace.'},
  apply:{needs:['planId','reviewedFingerprint'],does:'Brings the reviewed file in, paused. Repeat the same input, with a new idempotency_key, until job.state is completed.'},
  reconcile:{needs:['planId'],may:['reviewedFingerprint'],does:'Checks the finished import against the file. Go on when ok is true.'},
  'account-preview':{needs:['planId','reviewedFingerprint'],may:['peopleLinks','workspaceFingerprint'],does:'Shows the people, records and differences the workspace would get, and returns workspaceFingerprint and peopleLinks.'},
  'account-adopt':{needs:['planId','reviewedFingerprint','workspaceFingerprint'],may:['peopleLinks'],does:'Publishes the previewed account in the workspace. Send the workspaceFingerprint and peopleLinks the preview returned.'},
  undo:{needs:['planId'],may:['reviewedFingerprint'],does:'Takes a paused import back, under a company policy that uses the effect catalogue.'},
}
const takes = (action: string) => {
  const {needs,may=[]} = actions[action]
  return needs.join(', ')+(may.length ? ` (may also take ${may.join(', ')})` : '')
}

export const importInputSchema: ToolDefinition['inputSchema'] = {type:'object', properties:{
  action:{type:'string',enum:['uploads','plan','account-preview','apply','reconcile','account-adopt','undo'],
    description:'One step of the move. In order: uploads, plan, apply, reconcile, account-preview, account-adopt. undo takes a paused import back.'},
  input:{type:'object',
    description:Object.entries(actions).map(([action,{does}]) => `${action} takes ${takes(action)}. ${does}`).join('\n'),
    properties:{
      uploadId:id('Returned by the first uploads call. Leave it out of that call.'),
      name:id('File name, such as account.json. The same in every chunk.'),
      bundleSha256:sha256('SHA-256 of the whole file’s bytes, in lower-case hex. The same in every chunk.'),
      totalBytes:count(1,`Size of the whole file in bytes, at most ${DOOR_LIMITS.maxBytes}. The same in every chunk.`),
      totalChunks:count(1,`totalBytes divided by ${CHUNK_BYTES}, rounded up. The same in every chunk.`),
      index:count(0,'Which chunk this is, counting from 0.'),
      chunkSha256:sha256('SHA-256 of this chunk’s bytes before base64, in lower-case hex. With one chunk it equals bundleSha256.'),
      base64:{type:'string',description:'This chunk’s bytes in standard base64 with padding and no line breaks.'},
      catchup:{type:'boolean',description:'true when this file updates an earlier completed import. Leave it out for a first move.'},
      planId:id('Returned by plan.'),
      reviewedFingerprint:sha256('The fingerprint returned by plan.'),
      workspaceFingerprint:sha256('Returned by account-preview.'),
      peopleLinks:{type:'object',additionalProperties:{type:'string'},
        description:'PagerDuty user ID to existing Oncall member ID, such as {"PABC123":"member-id"}. Send {} to link nobody. Left out of a preview, Oncall proposes links by verified mailbox. account-adopt takes the links its preview returned.'},
    }, additionalProperties:false},
}, required:['action','input'], additionalProperties:false}

/** Names what this action still needs, before anything is held, uploaded or written. */
export function inputReason(action: string, input: Record<string,unknown>): string | undefined {
  const {needs,may=[]} = actions[action], given = Object.keys(input)
  if (action==='uploads' && given.length===1 && given[0]==='uploadId') return
  const missing = needs.filter(key => input[key]===undefined), other = given.filter(key => !needs.includes(key) && !may.includes(key))
  if (missing.length || other.length) return [missing.length && `${action} is missing ${missing.join(', ')}`, other.length && `${action} does not take ${other.join(', ')}`,
    `It takes ${takes(action)}`].filter(Boolean).join('. ')+'.'
}

const plainId = 'Use 1 to 256 characters, with no space at either end and no line breaks'
const reasons: Record<string,string> = {
  invalid_name:`The name cannot be used. ${plainId}.`,
  invalid_upload_id:`The uploadId cannot be used. ${plainId}.`,
  invalid_plan_id:`The planId cannot be used. ${plainId}.`,
  quota_or_chunk_limit:`index counts from 0 to totalChunks − 1, and totalBytes is at most ${DOOR_LIMITS.maxBytes}.`,
  invalid_chunk_layout:`totalChunks must be totalBytes divided by ${CHUNK_BYTES}, rounded up.`,
  invalid_chunk:`One chunk holds at most ${CHUNK_BYTES} bytes before base64. Cut the file into chunks of that size.`,
  chunk_hash_or_size_mismatch:`This chunk does not match its description. Every chunk but the last holds exactly ${CHUNK_BYTES} bytes. chunkSha256 is the hash of those bytes, not of the base64 text. base64 is standard, with padding and no line breaks.`,
  bundle_hash_mismatch:'The chunks do not make the file bundleSha256 describes. Hash the whole file’s bytes and upload it again, starting without an uploadId.',
  upload_not_found:'There is no upload with this uploadId. Use the one uploads returned, or upload the file again starting without an uploadId.',
  upload_incomplete:'Some chunks have not arrived. Call uploads with only the uploadId to read which ones were received, then send the others.',
  plan_not_found:'There is no plan with this planId. Use the planId that plan returned.',
  review_fingerprint_mismatch:'reviewedFingerprint must be the fingerprint plan returned with this planId.',
  import_not_completed:'The import is not finished. Repeat apply until job.state is completed, then reconcile.',
  catchup_requires_baseline:'There is no completed import to catch up with. Leave catchup out.',
}

/** A sentence for a refusal the import door answers with a bare code. */
export function doorReason(action: string, code: string, details?: {reason?:unknown}): string {
  if (typeof details?.reason==='string') return details.reason
  if (action==='uploads' && code==='import_door_conflict')
    return 'This uploadId already holds another file, or other bytes for this index. Send the same name, bundleSha256, totalBytes and totalChunks with every chunk, or upload again starting without an uploadId.'
  return reasons[code] ?? code
}
export const doorRefusal = (action: string, code: string, details?: {reason?:unknown}) => new ToolRefusal(code,code,{reason:doorReason(action,code,details)})
