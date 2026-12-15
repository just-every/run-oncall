import { policyExecutionAccess } from './policy-access'
import type { Bindings } from '../auth.server'
import { type ToolContext, type ToolDefinition } from '../modules/agent-door/index'
import { policyId, policyIndex, policyInput, policyOutput, policyTarget, policyVersion, type Policy, type TargetReplacement } from '../paused-escalation/model'
import { createPausedPolicy, readPausedPolicy, removePausedPolicy, replacePausedTarget } from '../paused-escalation/store'
import { nativeAccess, nativeAudit } from './native'

const readScope = 'policies:read'
const writeScope = 'policies:write'
const input = (properties: ToolDefinition['inputSchema']['properties'], required: string[]) =>
  ({type: 'object' as const, properties, required, additionalProperties: false})

export function pausedPolicyTools(env: Bindings): ToolDefinition[] {
  const base = {clauses: ['OC-027', 'OC-038'], untrusted: true}
  const classify = (scope: string, risk: 'standard' | 'destructive') => async (_args: Record<string, unknown>, ctx: ToolContext) => {
    await nativeAccess(env, ctx, scope, undefined, true)
    return [{class: risk, facts: {measure: 1}}]
  }
  return [{
    ...base, scope: writeScope, name: 'oncall.policies.create_paused', title: 'Create a paused escalation policy',
    description: 'Save ordered levels, user or schedule targets, per-level delays in minutes and repeat count. Use a stable policy ID. The record has no service route and cannot start paging.',
    readOnly: false, classes: ['standard'], classify: classify(writeScope, 'standard'),
    inputSchema: input({policy: policyInput}, ['policy']), outputSchema: policyOutput,
    summary: args => {
      const policy = args.policy as Policy
      return {target: {id: policy.id, name: policy.name}, items: ['Save a paused escalation policy', JSON.stringify(policy)]}
    },
    run: async (args, ctx) => {
      const access = await policyExecutionAccess(env, ctx, writeScope), policy = args.policy as Policy
      nativeAudit(env, ctx, 'paused-escalation.create', policy.id)
      return {result: await createPausedPolicy(env.DB, access, policy)}
    },
  }, {
    ...base, scope: readScope, name: 'oncall.policies.read_paused', title: 'Read a paused escalation policy',
    description: 'Read the current paused policy by ID with its exact ordered levels, targets, delays, repeat count and version.',
    readOnly: true, classes: ['standard'], classify: classify(readScope, 'standard'),
    inputSchema: input({id: policyId}, ['id']), outputSchema: policyOutput,
    run: async (args, ctx) => {
      const {guard} = await policyExecutionAccess(env, ctx, readScope)
      return {result: await readPausedPolicy(env.DB, guard, args.id as string)}
    },
  }, {
    ...base, scope: writeScope, name: 'oncall.policies.replace_paused_target', title: 'Replace one paused escalation target',
    description: 'Replace the target at a zero-based level and target index. Requires the current paused policy version and original native sponsor.',
    readOnly: false, classes: ['standard'], classify: classify(writeScope, 'standard'),
    inputSchema: input({id: policyId, version: policyVersion, levelIndex: policyIndex, targetIndex: policyIndex, target: policyTarget},
      ['id', 'version', 'levelIndex', 'targetIndex', 'target']), outputSchema: policyOutput,
    summary: args => {
      const {id, version, levelIndex, targetIndex, target} = args as TargetReplacement
      return {target: {id}, items: [
        `In paused policy ${id}, replace level ${levelIndex + 1}, target ${targetIndex + 1} with ${target.kind} ${target.id}.`,
        'Policy version ' + version,
      ]}
    },
    run: async (args, ctx) => {
      const access = await policyExecutionAccess(env, ctx, writeScope)
      const change = args as TargetReplacement
      nativeAudit(env, ctx, 'paused-escalation.replace-target', change.id)
      return {result: await replacePausedTarget(env.DB, access, change)}
    },
  }, {
    ...base, scope: writeScope, name: 'oncall.policies.remove_paused', title: 'Remove a paused escalation policy',
    description: 'Put back a paused policy created by the current native sponsor. Requires the exact version from readback.',
    readOnly: false, classes: ['destructive'], classify: classify(writeScope, 'destructive'),
    inputSchema: input({id: policyId, version: policyVersion}, ['id', 'version']),
    outputSchema: input({id: policyId, removed: {const: true}}, ['id', 'removed']),
    summary: args => ({target: {id: args.id as string}, items: ['Remove the exact paused escalation policy version ' + args.version]}),
    run: async (args, ctx) => {
      const access = await policyExecutionAccess(env, ctx, writeScope), id = args.id as string
      nativeAudit(env, ctx, 'paused-escalation.remove', id)
      return {result: await removePausedPolicy(env.DB, access, id, args.version as string)}
    },
  }]
}
