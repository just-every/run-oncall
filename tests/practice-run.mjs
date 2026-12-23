// The practice run in docs/agents.md, as an agent on the emitted Worker's agent door. It wakes nobody.
// Then one critical alert, to check that the reach answer named exactly the person and time the mail edge saw.
// Build first, then: node tests/practice-run.mjs   (TRACE=<file> keeps every call and answer)
// All people, addresses and keys are synthetic. The only substitute is the mail edge, kept as a ledger.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {agentRuntime} from './agent-door-runtime.mjs'

const start = Date.parse('2027-01-18T15:00:00Z'), minute = 60_000, trace = [], ledger = [], relay = 'https://relay.example.test/api/managed-mail/'
let now = start
async function scenario(bindings, run) {
  now = start; ledger.length = 0
  const w = await agentRuntime({clock:now, pagingRecorder:{bindings, async fetch(request) {
    const {to} = await request.json()
    if (request.url === relay + 'reach') return Response.json({reachable:true})
    ledger.push({at:now, to:[to].flat()[0]})
    return request.url === relay + 'send' ? Response.json({accepted:true, queued:true, messageId:`<${ledger.length}@relay.example.test>`}, {status:202}) : Response.json({id:'receipt-' + ledger.length})
  }}})
  const ask = async (name, args = {}, refusal) => {
    const reply = await w.tool(name, args), error = reply.result?._meta?.['com.runeditrun/error'] ?? reply.body?.error
    const value = reply.result?.isError === false ? reply.result.structuredContent : undefined
    trace.push({at:new Date(now).toISOString(), name, args, answer:value ?? error})
    if (refusal) assert.equal(error?.code, refusal, name)
    else assert.ok(value, name + ' ' + JSON.stringify(error))
    return value
  }
  const act = (name, args, refusal) => ask(name, {...args, idempotency_key:randomUUID()}, refusal)
  // Time passes and the scheduled job runs.
  const to = async at => {
    now = at; await w.time(at)
    assert.equal((await w.renewPolicy()).status, 200)
    const response = await w.request(w.origin + '/cdn-cgi/local/scheduled')
    assert.equal(response.status, 200); await response.text()
  }
  try {
    assert.equal((await w.adopt()).status, 200)
    const owner = (await (await w.http('/api/workspace')).json()).member
    await act('oncall.services.create', {id:'booking', name:'Booking API', environment:'production', owner:owner.id, runbook:['Check the dashboard'], pager:'', revision:0})
    await run({w, ask, act, to, owner})
  } finally { await w.close() }
}
const reach = (read, severity) => read.now.alerts.find(row => row.severity === severity)

try {
  await scenario({MAIL_PROVIDER:'resend', MAIL_RECIPIENTS:'any', MAIL_API_KEY:randomBytes(16).toString('hex'), MAIL_FROM:'Oncall <oncall@example.test>'}, async ({w, ask, act, to}) => {
    const rota = {service:'booking'}
    await ask('oncall.policies.read_rota', {service:'nope'}, 'not_found')
    assert.equal(reach(await ask('oncall.policies.read_rota', rota), 'critical').outcome, 'nobody_assigned', 'A service without a rota pages nobody')

    await act('oncall.responders.create', {id:'tom', name:'Tom Reed', email:'tom@example.invalid', revision:0, agreement:{confirmed:true, evidence:'Tom agreed on 17 January 2027'}})
    const side = {anchorLocal:'2027-01-13T09:00', periodDays:7, members:['tom'], ambiguity:'earlier'}
    await act('oncall.schedules.create', {schedule:{id:'booking-rota', name:'Booking rota', service:'booking', revision:0, timezone:'Europe/London', validFrom:'2027-01-13T09:00:00.000Z', validUntil:null,
      primary:side, backup:side, overrides:[]}})

    // 1. A rota alone can page. The answer says whom, how and for which severity.
    const before = await ask('oncall.policies.read_rota', rota)
    assert.deepEqual([before.policy, before.levels, before.paging, before.now.escalation, before.now.onCall[0].primary], [null, [], 'CONFIGURED', 'none', {member:'tom', name:'Tom Reed'}])
    assert.deepEqual([reach(before, 'critical').outcome, reach(before, 'critical').urgency, reach(before, 'critical').people], ['pages', 'high',
      [{step:1, role:'primary', member:'tom', name:'Tom Reed', channel:'email', afterSeconds:0, paged:true}]])
    assert.deepEqual([reach(before, 'warning').outcome, reach(before, 'warning').people.some(person => person.paged)], ['not_sendable', false])

    // 2. The sender.
    const key = randomBytes(32).toString('hex')
    const {endpoint} = await act('oncall.integrations.create_source', {id:'practice', service:'booking', credential:{sha256:createHash('sha256').update(key).digest('hex')}, revision:0})
    const send = async (event, status = 201) => {
      const response = await w.request(endpoint, {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + key},
        body:JSON.stringify({source:'practice', service:'booking', environment:'production', key:'practice', observedAt:new Date(now).toISOString(), evidence:'', ...event})})
      assert.equal(response.status, status, await response.text())
    }
    // 3. The warning and its alert.
    await send({eventId:'practice-1:trigger', generation:'practice-1', intent:'trigger', severity:'warning', title:'Practice: please ignore'})
    await to(start + minute)
    const [alert] = (await ask('oncall.alerts.list', {service:'booking', state:'active'})).data.alerts
    // 4. The incident.
    const {id} = await act('oncall.incidents.declare', {service:'booking', title:'Practice: please ignore', summary:'A practice run. Nothing is wrong.', severity:'warning', alerts:[alert.id]})
    const incident = async () => (await ask('oncall.incidents.read', {id})).data[0]
    const change = async (name, args) => act(name, {incident:id, revision:(await incident()).revision, ...args})
    await to(start + 2 * minute)
    await change('oncall.incidents.acknowledge', {member:'tom', summary:'Practice: acknowledged by the agent'})
    await to(start + 3 * minute)
    // 5. Recovery and resolution.
    await send({eventId:'practice-1:recover', generation:'practice-1', intent:'recover', severity:'warning', title:'Practice: please ignore'})
    await change('oncall.incidents.update', {change:'transition', state:'recovered', summary:'Practice: recovered', evidence:'https://example.invalid/practice'})
    await change('oncall.incidents.resolve', {summary:'Practice run finished'})
    // 6. What it leaves.
    assert.deepEqual((await act('oncall.integrations.revoke_source', {id:'practice'})).openAlerts, [])
    await send({eventId:'practice-2:trigger', generation:'practice-2', intent:'trigger', severity:'critical', title:'Practice: refused'}, 401)
    await to(start + 20 * minute)
    assert.deepEqual((await ask('oncall.alerts.list', {service:'booking', state:'active'})).data.alerts, [])
    assert.equal((await incident()).state, 'resolved')
    assert.deepEqual(ledger, [], 'The practice run wakes nobody')

    // The reports say that an agent acknowledged, and for whom.
    const period = {service:'booking', from:new Date(start - minute).toISOString(), to:new Date(now).toISOString()}
    const {data:pages} = await ask('oncall.analytics.read', {view:'pages', ...period}), {answered} = pages.alerts[0]
    assert.deepEqual([answered.by, answered.agent.length > 0, answered.member, answered.name, answered.seconds], ['agent', true, 'tom', 'Tom Reed', 120])
    assert.deepEqual([pages.totals.answered, pages.totals.answeredByAgent, pages.people.map(row => [row.member, row.answered, row.answeredByAgent])], [1, 1, [['tom', 0, 1]]])
    const {data:response} = await ask('oncall.analytics.read', {view:'response', ...period}), by = response.incidents[0].mtta.acknowledgedBy
    assert.deepEqual([by.by, by.agent, by.member, response.aggregates.mtta.byAgent, response.load.acknowledgedByAgent], ['agent', answered.agent, 'tom', 1, 1])

    // The answer against what really happens: a real alert on the same rota, still with no escalation saved.
    const real = randomBytes(32).toString('hex')
    const opened = await act('oncall.integrations.create_source', {id:'real', service:'booking', credential:{sha256:createHash('sha256').update(real).digest('hex')}, revision:0})
    const posted = await w.request(opened.endpoint, {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + real},
      body:JSON.stringify({source:'real', eventId:'down', service:'booking', environment:'production', key:'down', generation:'down-1', intent:'trigger', severity:'critical', title:'Booking API down', observedAt:new Date(now).toISOString(), evidence:''})})
    assert.equal(posted.status, 201, await posted.text())
    const sentAt = now
    for (let at = now + minute; at <= sentAt + 15 * minute; at += minute) await to(at)
    assert.deepEqual(ledger, [{at:sentAt + minute, to:'tom@example.invalid'}], 'One page, to the person named, on the next scheduled minute')
  })

  // The first person has only a text rule, and texts go to the owner alone. Their page is refused, so the answer names the next person at once, and so it happens.
  await scenario({MAIL_PROVIDER:'rer', MAIL_RECIPIENTS:'owner', MAIL_API_KEY:randomBytes(32).toString('hex'), MAIL_FROM:'Oncall <oncall@example.test>', MAIL_RELAY_URL:relay + 'send', TEXT_RELAY_URL:relay + 'text'}, async ({w, ask, act, to, owner}) => {
    const address = w.context.person.email, side = member => ({anchorLocal:'2027-01-13T09:00', periodDays:7, members:[member], ambiguity:'earlier'})
    await act('oncall.responders.create', {id:'tom', name:'Tom Reed', email:'tom@example.invalid', revision:0, agreement:{confirmed:true, evidence:'Tom agreed on 17 January 2027'}})
    for (const [member, revision, type, to] of [[owner.id, 0, 'email', address], ['tom', 1, 'sms', '']]) {
      const saved = await w.http('/api/members/' + member + '/notification-rules', {revision, contacts:[{id:'c', type, label:'Work', address:to, countryCode:null}], rules:[{id:'page', contact:'c', urgency:'high', delayMinutes:0}]})
      assert.equal(saved.status, 200, await saved.text())
    }
    await act('oncall.schedules.create', {schedule:{id:'booking-rota', name:'Booking rota', service:'booking', revision:0, timezone:'Europe/London', validFrom:'2027-01-13T09:00:00.000Z', validUntil:null,
      primary:side('tom'), backup:side(owner.id), overrides:[]}})
    await act('oncall.policies.save_rota', {service:'booking', scheduleId:'booking-rota', revision:0, secondStep:'backup', primaryWaitSeconds:900, backupWaitSeconds:300, retrySeconds:60, maxAttempts:3, acceptUnreachable:['tom']})
    const {message, people} = reach(await ask('oncall.policies.read_rota', {service:'booking'}), 'critical')
    assert.deepEqual(people.map(row => [row.member, row.paged, row.afterSeconds < 5]), [['tom', false, true], [owner.id, true, true]])
    assert.match(message, /pages .+ \(backup\) by email at once, until someone acknowledges\. Not paged: Tom Reed \(primary\)/)
    const key = randomBytes(32).toString('hex'), {endpoint} = await act('oncall.integrations.create_source', {id:'real', service:'booking', credential:{sha256:createHash('sha256').update(key).digest('hex')}, revision:0})
    const posted = await w.request(endpoint, {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + key},
      body:JSON.stringify({source:'real', eventId:'down', service:'booking', environment:'production', key:'down', generation:'down-1', intent:'trigger', severity:'critical', title:'Booking API down', observedAt:new Date(now).toISOString(), evidence:''})})
    assert.equal(posted.status, 201, await posted.text())
    const sentAt = now
    for (let at = now + minute; at <= sentAt + 25 * minute; at += minute) await to(at)
    assert.deepEqual(ledger, [{at:sentAt + 2 * minute, to:address}], 'The next person is mailed in the minute after the refusal')
  })

  // The same service on an installation with no sender: the rota names Alex, and nobody can be paged.
  await scenario({}, async ({ask, act, owner}) => {
    const side = {anchorLocal:'2027-01-13T09:00', periodDays:7, members:[owner.id], ambiguity:'earlier'}
    await act('oncall.schedules.create', {schedule:{id:'booking-rota', name:'Booking rota', service:'booking', revision:0, timezone:'Europe/London', validFrom:'2027-01-13T09:00:00.000Z', validUntil:null,
      primary:side, backup:side, overrides:[]}})
    const off = await ask('oncall.policies.read_rota', {service:'booking'})
    assert.deepEqual([off.paging, off.now.onCall[0].primary.member, ...off.now.alerts.map(row => row.outcome)], ['OFF', owner.id, 'not_sendable', 'not_sendable', 'not_sendable'])
  })
  console.log('PASS the practice run woke nobody, and the reach answer matched the mail edge')
} finally {
  if (process.env.TRACE) writeFileSync(process.env.TRACE, JSON.stringify(trace, null, 1))
}
