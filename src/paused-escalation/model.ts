const id = {type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9][A-Za-z0-9:_.-]*$'}
const name = {type: 'string', minLength: 1, maxLength: 200, pattern: '^[^\\s\\x00-\\x1f\\x7f](?:[^\\x00-\\x1f\\x7f]*[^\\s\\x00-\\x1f\\x7f])?$'}
const kinds = ['user', 'schedule', 'pagerduty_user', 'pagerduty_schedule', 'pagerduty_schedule_v3'] as const
export const policyTarget = {
  type: 'object', properties: {kind: {type: 'string', enum: [...kinds]}, id},
  required: ['kind', 'id'], additionalProperties: false,
}
const level = {
  type: 'object', properties: {
    delayMinutes: {type: 'integer', minimum: 0, maximum: 1440},
    targets: {type: 'array', items: policyTarget, minItems: 1, maxItems: 20, uniqueItems: true},
  },
  required: ['delayMinutes', 'targets'], additionalProperties: false,
}
const fields = {
  id, name,
  levels: {type: 'array', items: level, minItems: 1, maxItems: 20},
  repeatCount: {type: 'integer', minimum: 0, maximum: 9},
}
export const policyInput = {type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false}
export const policyId = id
export const policyVersion = {type: 'string', format: 'uuid'}
export const policyIndex = {type: 'integer', minimum: 0, maximum: 19}
export const policyOutput = {
  type: 'object', properties: {...fields, version: policyVersion, status: {const: 'paused'}},
  required: [...Object.keys(fields), 'version', 'status'], additionalProperties: false,
}
export type Policy = {
  id: string
  name: string
  levels: {delayMinutes: number; targets: {kind: typeof kinds[number]; id: string}[]}[]
  repeatCount: number
}
export type TargetReplacement = {
  id: string
  version: string
  levelIndex: number
  targetIndex: number
  target: Policy['levels'][number]['targets'][number]
}
