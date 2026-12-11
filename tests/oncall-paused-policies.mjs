import assert from 'node:assert/strict'
import {randomBytes, randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {agentRuntime} from './agent-door-runtime.mjs'
import {completeSavedImport, previewSavedFile} from '../scripts/move-pagerduty.mjs'
import {saveEmptySchedule, retarget} from './paused-policy-target.mjs'

const createTool = 'oncall.policies.create_paused'
const readTool = 'oncall.policies.read_paused'
const removeTool = 'oncall.policies.remove_paused'
const errorCode = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body?.error?.data?.code

export async function pausedPolicies(predecessor) {
  const candidate = resolve('dist')
  const started = Date.now()
  const runtime = await agentRuntime({
    clock: started,
    ...(predecessor ? {buildRoot: join(predecessor, 'dist'), migrations: join(predecessor, 'migrations/core')} : {}),
    deployment: {
      MAIL_PROVIDER: 'rer', MAIL_RECIPIENTS: 'owner', MAIL_API_KEY: randomBytes(32).toString('hex'),
      MAIL_FROM: 'Oncall <oncall@example.invalid>', MAIL_RELAY_URL: 'https://relay.example.invalid/api/managed-mail/send',
    },
  })
  const {adopt, http, mcp, tool} = runtime
  const manager = {scope: 'policies:read policies:write'}
  const mutation = (name, args, key = randomUUID()) => tool(name, {...args, idempotency_key: key}, manager)
  const create = (policy, key) => mutation(createTool, {policy}, key)
  const read = id => tool(readTool, {id}, manager)
  const saved = answer => {
    assert.equal(answer.status, 200)
    assert.equal(errorCode(answer), undefined, JSON.stringify(answer.body.error ?? answer.result?._meta?.['com.runeditrun/error']))
    assert.ok(answer.result?.structuredContent)
    return answer.result.structuredContent
  }
  const json = async (path, body, status = 200) => {
    const response = await http(path, body)
    assert.equal(response.status, status, path)
    return response.json()
  }
  const inspect = async () => {
    const workspace = await json('/api/state'), paging = await json('/api/paging/state')
    const records = ['oc_on_call_due', 'oc_pending_incident_deadlines', 'oc_page_deliveries', 'oc_api_outbox', 'move_in_objects']
    const values = await runtime.db.batch(records.map(table => runtime.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')))
    return {workspace, paging, ...Object.fromEntries(values.map(({results}, index) => [records[index], results]))}
  }
  try {
    assert.equal((await adopt()).status, 200)
    const state = await json('/api/state')
    const responder = state.members.find(member => member.role === 'responder')
    const existing = await json('/api/paging/policies', {
      service: 'agent-service', scheduleId: 'agent-schedule', revision: 0,
      primaryWaitSeconds: 120, backupWaitSeconds: 180, retrySeconds: 10, maxAttempts: 1,
    })
    const source = await readFile('tests/fixtures/pagerduty.json')
    const shifts = await readFile('tests/fixtures/pagerduty-schedules-v3.json')
    const [shiftDetail, shiftList] = JSON.parse(shifts).schedules_v3
    const shiftTarget = {kind: 'pagerduty_schedule_v3', id: shiftDetail.schedule.id}
    const importDoor = async (action, input) => saved(await tool('oncall.imports.pagerduty',
      {action, input, idempotency_key: randomUUID()}, {scope: 'imports:write'}))
    const plan = await previewSavedFile(importDoor, source, 'synthetic-pagerduty.json')
    await completeSavedImport(importDoor, plan)
    assert.equal((await importDoor('reconcile', {planId: plan.planId})).ok, true)
    const inbound = Object.fromEntries(['agent-service', 'agent-foreign-service'].map(id => [id, randomBytes(32).toString('hex')]))
    for (const [service, key] of Object.entries(inbound)) {
      await json('/api/intake/sources', {id: service, name: 'Fixture ' + service, provider: 'pagerduty', service, key, revision: 0}, 201)
    }
    const before = await inspect()
    const imported = kind => {
      const row = before.move_in_objects.find(row => row.kind === kind)
      assert.ok(row, 'The ordinary import should leave a completed paused ' + kind)
      return JSON.parse(row.data).sourceId
    }
    const policies = [
      {
        id: 'agent-foreign-service', name: 'Birch checkout escalation', repeatCount: 2,
        levels: [
          {delayMinutes: 5, targets: [{kind: 'schedule', id: 'agent-schedule'}, {kind: 'user', id: responder.id}]},
          {delayMinutes: 13, targets: [{kind: 'pagerduty_user', id: imported('user')}]},
          {delayMinutes: 29, targets: [{kind: 'pagerduty_schedule', id: imported('schedule')}]},
        ],
      },
      {
        id: 'night-watch', name: 'Birch overnight escalation', repeatCount: 0,
        levels: [
          {delayMinutes: 0, targets: [shiftTarget, {kind: 'pagerduty_user', id: imported('user')}]},
          {delayMinutes: 8, targets: [{kind: 'user', id: responder.id}, {kind: 'schedule', id: 'agent-schedule'}]},
        ],
      },
    ]
    const discover = async () => (await mcp('tools/list', {}, manager)).result.tools.map(tool => tool.name)
    if (predecessor) {
      assert.ok(!(await discover()).includes(createTool), 'Signed predecessor has no paused authoring door')
      assert.equal((await create(policies[0])).status, 400)
      await runtime.applyMigration('migrations/core/0185_paused_escalation_policies.sql')
      await runtime.useBuild(candidate)
      assert.deepEqual(await inspect(), before, 'Held records survive the forward migration')
    }
    assert.ok((await discover()).includes(createTool))
    const policy = policies[1]
    const shiftPlan = await previewSavedFile(importDoor, shifts, 'synthetic-schedule-v3.json')
    assert.equal(shiftPlan.items.find(row => row.id === shiftDetail.schedule.id).effects.length, 1)
    assert.ok(shiftPlan.items.find(row => row.id === shiftList.schedules[0].id).rejection)
    assert.equal(errorCode(await create(policy)), 'unsupported_target', 'Preview alone grants no target mapping')
    assert.equal(errorCode(await read(policy.id)), 'not_found')
    await completeSavedImport(importDoor, shiftPlan)
    assert.equal((await importDoor('reconcile', {planId: shiftPlan.planId})).ok, true)
    assert.deepEqual((await json('/api/paging/state')).schedules, before.paging.schedules)

    const rota = await saveEmptySchedule(tool, saved, started)
    const withWrongTarget = target => ({...policy, levels: [{delayMinutes: 10, targets: [target]}]})
    assert.equal(errorCode(await create(withWrongTarget({...shiftTarget, id: shiftList.schedules[0].id}))), 'unsupported_target')
    assert.equal(errorCode(await create(withWrongTarget({...shiftTarget, kind: 'schedule'}))), 'unsupported_target')
    console.log(new Date().toISOString() + ' reconciled completed shift-based schedule target. Preview, list reference and native-rotation lookup refused.')
    assert.equal(errorCode(await tool(createTool, {policy: policies[0], idempotency_key: randomUUID()},
      {scope: 'policies:read'})), 'insufficient_scope')
    const viewer = before.workspace.members.find(member => member.role === 'viewer')
    const viewerBusiness = randomUUID(), email = 'fixture-policy-viewer@example.invalid'
    await runtime.settings([{id: viewerBusiness, email, name: viewer.name, role: 'member', invite: 1}], 2)
    assert.equal((await http('/api/rer/people-link', {businessId: viewerBusiness, memberId: viewer.id, revision: 2})).status, 303)
    assert.equal(errorCode(await tool(createTool, {policy: policies[0], idempotency_key: randomUUID()},
      {...manager, sub: viewerBusiness, email, act: {sub: randomUUID(), name: 'Synthetic viewer'}})), 'native_authority_required')

    const otherAdmin = await json('/api/members', {
      name: 'Synthetic second paused-policy sponsor', role: 'admin', password: randomBytes(32).toString('hex'),
    }, 201)
    const otherBusiness = randomUUID(), otherEmail = 'fixture-policy-other-sponsor@example.invalid'
    await runtime.settings([{id: otherBusiness, email: otherEmail, name: otherAdmin.name, role: 'admin', invite: 1}], 3)
    assert.equal((await http('/api/rer/people-link', {
      businessId: otherBusiness, memberId: otherAdmin.id, revision: 3,
    })).status, 303)
    const otherManager = {
      ...manager, sub: otherBusiness, email: otherEmail,
      act: {sub: randomUUID(), name: 'Synthetic second sponsor assistant'},
    }
    const beforeAuthoring = await inspect()

    const key = randomUUID()
    const lost = await runtime.discardToolResponse(createTool, {policy: policies[0], idempotency_key: key}, manager)
    assert.equal(lost.status, 200)
    assert.equal(lost.bodyRead, false)
    const first = saved(await create(policies[0], key))
    assert.deepEqual(saved(await read(policies[0].id)), first)
    assert.deepEqual(saved(await create(policies[0])), first)
    const second = (await Promise.all([create(policies[1]), create(policies[1])])).map(saved)
    assert.deepEqual(second[0], second[1], 'Concurrent requests retain one identity')
    assert.equal(errorCode(await create({...policies[0], repeatCount: 3}, key)), 'idempotency_conflict')
    assert.equal(errorCode(await create({...policies[0], repeatCount: 3})), 'revision_conflict')

    const base = {...policies[0], id: 'invalid-policy'}
    const unknown = {delayMinutes: 7, targets: [{kind: 'schedule', id: 'missing-rota'}]}
    const unsupported = await create({...base, levels: [...base.levels, unknown]})
    assert.equal(errorCode(unsupported), 'unsupported_target')
    for (const malformed of [
      {...base, levels: [...base.levels, {...unknown, targets: [{kind: 'team', id: 'another'}]}]},
      {...base, levels: [...base.levels, {...unknown, targets: []}]},
      {...base, levels: [...base.levels, {...unknown, delayMinutes: -1}]},
      {...base, repeatCount: 1.5},
      {...base, service: 'agent-service'},
    ]) assert.equal(errorCode(await create(malformed)), 'invalid_arguments')
    assert.equal(errorCode(await read(base.id)), 'not_found')

    assert.equal((await adopt(undefined, {paused: true})).status, 200)
    assert.equal(errorCode(await create({...base, id: 'while-paused'})), 'agents_paused')
    assert.equal((await adopt()).status, 200)
    await runtime.restart()
    for (const [index, policy] of policies.entries()) {
      const {version, status, ...definition} = saved(await read(policy.id))
      assert.equal(status, 'paused')
      assert.equal(version, index === 0 ? first.version : second[0].version)
      assert.deepEqual(definition, policy)
      console.log(JSON.stringify({at: new Date().toISOString(), status, ...definition}))
    }
    assert.deepEqual(await inspect(), beforeAuthoring, 'Authoring leaves routing, schedules, members, journals, queues and deliveries alone')

    const currentSecond = await retarget({runtime, first, second: second[0], rota, active: existing.service,
      manager, otherManager, read, saved, errorCode})
    assert.deepEqual(await inspect(), beforeAuthoring, 'Retargeting preserves native routing, schedules, queues and delivery records')

    const trigger = service => json('/v2/enqueue', {
      routing_key: inbound[service], event_action: 'trigger', dedup_key: 'fixture-' + service,
      payload: {summary: 'Synthetic checkout timeout', source: 'fixture-monitor', severity: 'critical'},
    }, 202)
    await trigger('agent-foreign-service')
    const alert = async service => (await json('/api/state')).alerts.find(row => row.key === 'fixture-' + service)
    assert.equal((await alert('agent-foreign-service')).onCall, undefined, 'A same-ID service cannot route to the paused policy')
    await runtime.time(started + 35 * 60000)
    const cron = await runtime.http('/cdn-cgi/local/scheduled')
    assert.equal(cron.status, 200)
    await cron.body?.cancel()
    assert.equal((await alert('agent-foreign-service')).onCall, undefined)
    const afterCron = await inspect()
    for (const queue of ['oc_on_call_due', 'oc_pending_incident_deadlines', 'oc_page_deliveries', 'oc_api_outbox'])
      assert.deepEqual(afterCron[queue], beforeAuthoring[queue], queue)
    assert.deepEqual(await runtime.outboundRequests(), [])
    await runtime.time(started)
    await trigger('agent-service')
    assert.equal((await alert('agent-service')).onCall?.policy.revision, existing.revision, 'Ordinary intake still selects the original active policy')
    console.log(new Date().toISOString() + ' zero dispatch, due rows, page deliveries and outbound requests after ordinary intake and cron. Existing service policy still selected.')

    if (predecessor) {
      const held = await inspect()
      await runtime.useBuild(join(predecessor, 'dist'))
      assert.ok(!(await discover()).includes(createTool))
      assert.deepEqual(await inspect(), held, 'Signed put-back uses the same forward-migrated D1 and keeps held native state')
      await runtime.useBuild(candidate)
      assert.deepEqual(saved(await read(policies[0].id)), first, 'Roll-forward recovers authored paused records')
    }
    assert.equal(errorCode(await mutation(removeTool, {id: first.id, version: randomUUID()})), 'revision_conflict')
    const putBackKey = randomUUID()
    for (let attempt = 0; attempt < 2; attempt++)
      assert.deepEqual(saved(await mutation(removeTool, {id: first.id, version: first.version}, putBackKey)), {id: first.id, removed: true})
    assert.equal(errorCode(await read(first.id)), 'not_found')
    assert.deepEqual(saved(await read(second[0].id)), currentSecond)
    assert.deepEqual(saved(await mutation(removeTool, {id: second[0].id, version: currentSecond.version})), {id: second[0].id, removed: true})
    assert.equal(errorCode(await read(second[0].id)), 'not_found')
    assert.deepEqual((await json('/api/paging/state')).policies, beforeAuthoring.paging.policies)
    console.log(new Date().toISOString() + ' exact-version put-back removed both authored records; legacy policies retained.')
  } finally {
    await runtime.close()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await pausedPolicies(process.argv[2])
