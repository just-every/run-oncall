import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {resolve, join} from 'node:path'
import {autonomousPolicy} from '../src/modules/agent-door/conformance/crypto.mjs'

export async function saveEmptySchedule(tool, saved, from) {
  const scope = {scope: 'schedules:read schedules:write'}
  const id = 'birch-overnight-rota'
  const rotation = {anchorLocal: '2026-01-01T00:00', periodDays: 1, members: [], ambiguity: 'earlier'}
  const schedule = {id, name: 'Birch overnight support', service: 'agent-service', revision: 0,
    timezone: 'UTC', validFrom: '2026-01-01T00:00:00Z', validUntil: null,
    primary: rotation, backup: rotation, overrides: []}
  const created = saved(await tool('oncall.schedules.create', {schedule, idempotency_key: randomUUID()}, scope))
  const read = async id => saved(await tool('oncall.schedules.read', {id}, scope)).schedules[0]
  const coverage = async id => saved(await tool('oncall.schedules.coverage', {id, from, to: from + 3600000}, scope))
  assert.deepEqual(await read(id), created.schedule)
  const before = await coverage(id)
  assert.equal(before.paging, 'OFF')
  assert.ok(before.coverage.length && before.coverage.every(row => row.primary === null && row.backup === null))
  return {id, read, coverage, before, schedule: created.schedule}
}

export async function retarget({runtime, first, second, rota, active, manager, otherManager, read, saved, errorCode}) {
  const name = 'oncall.policies.replace_paused_target'
  const standard = autonomousPolicy()
  standard.rules.push({id: 'block-removal', class: 'destructive', do: 'blocked'})
  assert.equal((await runtime.adopt(standard)).status, 200)
  const remove = await runtime.tool('oncall.policies.remove_paused', {
    id: second.id, version: second.version, idempotency_key: randomUUID(),
  }, manager)
  assert.equal(errorCode(remove), 'policy_blocked')

  const before = saved(await read(second.id))
  const position = {id: before.id, version: before.version, levelIndex: 0, targetIndex: 0}
  const target = {kind: 'schedule', id: rota.id}
  const replace = (args, key = randomUUID(), sponsor = manager) =>
    runtime.tool(name, {...position, target, ...args, idempotency_key: key}, sponsor)
  const keys = [randomUUID(), randomUUID()]
  const attempts = await Promise.all(keys.map(key => replace({}, key)))
  const winner = attempts.findIndex(answer => !errorCode(answer))
  assert.ok(winner >= 0)
  assert.equal(errorCode(attempts[1 - winner]), 'revision_conflict')
  assert.deepEqual(attempts[winner].decision.classes.map(row => row.class), ['standard'])
  const updated = saved(attempts[winner])
  const expected = structuredClone(before)
  expected.levels[0].targets[0] = target
  assert.notEqual(updated.version, before.version)
  assert.deepEqual(updated, {...expected, version: updated.version})
  assert.deepEqual(saved(await replace({}, keys[winner])), updated)

  const current = {version: updated.version}
  assert.equal(errorCode(await replace({targetIndex: 1})), 'revision_conflict')
  for (const [change, code] of [
    [{levelIndex: 3}, 'invalid_arguments'], [{targetIndex: 2}, 'invalid_arguments'],
    [{target: {...target, id: 'missing-rota'}}, 'unsupported_target'],
    [{target: before.levels[0].targets[1]}, 'invalid_arguments'], [{id: active}, 'not_found'],
  ]) assert.equal(errorCode(await replace({...current, ...change})), code)
  assert.equal(errorCode(await replace(current, randomUUID(), {scope: 'policies:read'})), 'insufficient_scope')
  assert.equal(errorCode(await replace(current, randomUUID(), otherManager)), 'native_authority_required')
  assert.equal((await replace(current, randomUUID(), {...manager, business: 'unpaired-fixture'})).status, 401)

  const fresh = saved(await read(second.id))
  assert.deepEqual(fresh, updated)
  assert.deepEqual(saved(await read(first.id)), first)
  const nativeId = fresh.levels[0].targets[0].id
  assert.deepEqual(await rota.read(nativeId), rota.schedule)
  assert.deepEqual(await rota.coverage(nativeId), rota.before)
  console.log(new Date().toISOString(), 'Two paused policies verified. One competing replacement succeeded, one conflicted. Fresh native coverage matched. Active policy, foreign tenant and other sponsor refused.')

  if (process.env.ONCALL_RETARGET_PREDECESSOR) {
    await runtime.useBuild(join(resolve(process.env.ONCALL_RETARGET_PREDECESSOR), 'dist'))
    assert.deepEqual(saved(await read(second.id)), updated)
    assert.deepEqual(saved(await read(first.id)), first)
    await runtime.useBuild(resolve('dist'))
    assert.deepEqual(saved(await read(second.id)), updated)
    console.log(new Date().toISOString(), 'Signed predecessor source build read both paused policies on the same D1. Roll-forward retained the new revision.')
  }
  assert.equal((await runtime.adopt()).status, 200)
  return updated
}
