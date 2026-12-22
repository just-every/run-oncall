// One working week of an invented company, run by an agent through the emitted Worker's agent door.
// Build first, then: node tests/working-week.mjs   (about 15 seconds; TRACE=<file> keeps every call and answer)
// All people, addresses and numbers are synthetic. The only substitute is the mail edge, kept as a ledger.
//
// Larkfield Bookings, 18 to 22 January 2027, America/New_York (UTC-5). Hand-over is Wednesday 09:00.
// Primary Marcus until Wednesday, then Priya. Backup Priya until Wednesday, then Dana. Theo is next.
//   Mon      Martin Luther King Jr. Day. Theo volunteered as primary for the whole day.
//   Tue      Dana takes Marcus's Tuesday night. Marcus takes Dana's Thursday night backup.
//   Wed      02:13 bookings fail. Dana sleeps through, Priya answers. Quiet hand-over at 09:00. Review at 15:00.
//   Thu      Priya is sick from 08:00 for a day, Theo covers. 14:05 and 14:07 two alerts, one cause.
//   All week Search index lag flaps seven times and clears itself.
//   Fri      16:00 the agent reports to the owner.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'
import {randomBytes, randomUUID} from 'node:crypto'
import {agentRuntime} from './agent-door-runtime.mjs'

const zone = 'America/New_York', minute = 60_000
const et = (day, time) => Date.parse(`2027-01-${day}T${time}:00-05:00`)
const iso = at => new Date(at).toISOString()
const local = at => new Intl.DateTimeFormat('en-GB', {timeZone:zone, weekday:'short', hour:'2-digit', minute:'2-digit'}).format(new Date(at))
const night = at => { const hour = Number(new Intl.DateTimeFormat('en-GB', {timeZone:zone, hour:'2-digit'}).format(new Date(at))); return hour >= 22 || hour < 7 }
const trace = [], ledger = []
let now = et(15, '10:00')
const w = await agentRuntime({clock:now, pagingRecorder:{
  bindings:{MAIL_PROVIDER:'resend', MAIL_RECIPIENTS:'any', MAIL_API_KEY:randomBytes(16).toString('hex'), MAIL_FROM:'Oncall <oncall@example.test>'},
  async fetch(request) {
    const {to} = await request.json()
    ledger.push({at:iso(now), member:[to].flat()[0].split('@')[0]})
    return Response.json({id:'receipt-' + ledger.length})
  }}})

// The agent.
async function ask(name, args = {}, refusal) {
  const reply = await w.tool(name, args), error = reply.result?._meta?.['com.runeditrun/error'] ?? reply.body?.error
  const value = reply.result?.isError === false ? reply.result.structuredContent : undefined
  trace.push({at:iso(now), agent:name, args, answer:value ?? error})
  console.log(local(now), 'agent ', name, value ? '' : 'refused ' + JSON.stringify(error))
  if (refusal) assert.equal(error?.code, refusal, name)
  else assert.ok(value, name + ' ' + JSON.stringify(error))
  return value
}
const act = (name, args, refusal) => ask(name, {...args, idempotency_key:randomUUID()}, refusal)
const incident = async id => (await ask('oncall.incidents.read', {id})).data[0]
const change = async (id, name, args) => act(name, {incident:id, revision:(await incident(id)).revision, ...args})
const active = async service => (await ask('oncall.alerts.list', {service, state:'active'})).data.alerts
// A rota belongs to one service, so every cover is written once per service.
async function cover(id, role, start, end, member) {
  for (const service of ['booking', 'search']) {
    const {schedules:[rota]} = await ask('oncall.schedules.read', {service})
    await act('oncall.schedules.override', {id:rota.id, revision:rota.revision, override:{id, role, start:iso(start), end:iso(end), member}})
  }
}
// The owner's part: steps the product keeps for a signed-in administrator.
async function owner(path, body) {
  const response = await w.http(path, body), value = await response.json()
  if (body) { console.log(local(now), 'owner ', path, body.type ?? ''); trace.push({at:iso(now), owner:path}) }
  assert.ok(response.ok, path + ' ' + JSON.stringify(value))
  return value
}
// Time passes and the scheduled job runs. Business renews its short-lived signed policy by itself, which this stands in for.
async function to(at) {
  now = at
  await w.time(at)
  assert.equal((await w.renewPolicy()).status, 200)
  const response = await w.request(w.origin + '/cdn-cgi/local/scheduled')
  assert.equal(response.status, 200)
  await response.text()
}
const each = async (from, until) => { for (let at = from; at <= until; at += minute) await to(at) }

try {
  assert.equal((await w.adopt()).status, 200)
  const alex = (await owner('/api/workspace')).member

  console.log('\nFriday 15 January: set-up and holiday cover')
  for (const [id, name] of [['marcus', 'Marcus Webb'], ['priya', 'Priya Nair'], ['dana', 'Dana Okafor'], ['theo', 'Theo Lindqvist']])
    await act('oncall.responders.create', {id, name, email:id + '@larkfield.example.invalid', revision:0,
      agreement:{confirmed:true, evidence:name + ' agreed at the team meeting on 14 January 2027'}})
  const side = members => ({anchorLocal:'2027-01-13T09:00', periodDays:7, members, ambiguity:'earlier'})
  for (const [id, name] of [['booking', 'Booking API'], ['search', 'Search index']]) {
    await act('oncall.services.create', {id, name, environment:'production', owner:alex.id, runbook:['Check the dashboard', 'Roll back the last release'], pager:'', revision:0})
    await act('oncall.schedules.create', {schedule:{id:id + '-rota', name:name + ' rota', service:id, revision:0, timezone:zone, validFrom:iso(et(13, '09:00')), validUntil:null,
      primary:side(['marcus', 'priya', 'dana', 'theo']), backup:side(['priya', 'dana', 'theo', 'marcus']), overrides:[]}})
    await act('oncall.policies.save_rota', {service:id, scheduleId:id + '-rota', revision:0, secondStep:'backup', primaryWaitSeconds:300, backupWaitSeconds:300, retrySeconds:60, maxAttempts:3})
  }
  const {now:expected} = await ask('oncall.policies.read_rota', {service:'booking'})
  assert.deepEqual(expected.alerts[0].people.map(row => [row.member, row.channel, row.afterSeconds, row.paged]), [['marcus', 'email', 0, true], ['priya', 'email', 300, true]])
  const key = randomBytes(32).toString('hex')
  await owner('/api/sources', {id:'monitor', key, scopes:['booking', 'search']})
  await cover('mlk-day', 'primary', et(18, '00:00'), et(19, '00:00'), 'theo')

  // The monitor's part.
  let sent = 0
  async function signal(service, alert, generation, intent, title) {
    const response = await w.request(w.origin + '/api/ingress/monitor', {method:'POST', headers:{'Content-Type':'application/json', Authorization:'Bearer ' + key},
      body:JSON.stringify({source:'monitor', eventId:'event-' + ++sent, service, environment:'production', key:alert, generation, intent, severity:'critical', title, observedAt:iso(now), evidence:''})})
    assert.equal(response.status, 201, await response.text())
    console.log(local(now), 'monitor', intent, title)
  }
  let laps = 0
  async function flap(day, start, end) {
    const generation = 'lag-' + ++laps
    await to(et(day, start))
    await signal('search', 'index-lag', generation, 'trigger', 'Search index lag above 30 seconds')
    await each(et(day, start) + minute, et(day, end))
    await signal('search', 'index-lag', generation, 'recover', 'Search index lag back under 30 seconds')
  }

  console.log('\nMonday 18 January: public holiday')
  await flap(18, '11:20', '11:24')
  await flap(18, '16:05', '16:09')

  console.log('\nTuesday 19 January: a swap')
  await flap(19, '03:40', '03:45')
  await to(et(19, '10:00'))
  await cover('swap-tuesday-night', 'primary', et(19, '18:00'), et(20, '09:00'), 'dana')
  await cover('swap-thursday-night', 'backup', et(21, '18:00'), et(22, '09:00'), 'marcus')
  await flap(19, '14:30', '14:34')

  console.log('\nWednesday 20 January: a night alert the primary misses')
  await to(et(20, '02:13'))
  await signal('booking', 'api-errors', 'errors-1', 'trigger', 'Booking API failing 38% of requests')
  await to(et(20, '02:14'))
  const [failing] = await active('booking')
  const worst = (await act('oncall.incidents.declare', {service:'booking', title:'Booking API errors', summary:'38% of booking requests fail since 02:13', severity:'critical', alerts:[failing.id]})).id
  await each(et(20, '02:15'), et(20, '02:21'))
  // Person: Priya writes to the agent at 02:21 "I have it". Dana slept through.
  await change(worst, 'oncall.incidents.acknowledge', {member:'priya', summary:'Priya replied at 02:21: I have it'})
  await to(et(20, '02:34'))
  await change(worst, 'oncall.incidents.update', {change:'transition', state:'mitigating', summary:'Priya is rolling back release 418'})
  await to(et(20, '02:58'))
  await signal('booking', 'api-errors', 'errors-1', 'recover', 'Booking API errors back to normal')
  await change(worst, 'oncall.incidents.update', {change:'transition', state:'recovered', summary:'Errors under 0.1% since 02:57', evidence:'https://dash.larkfield.example.invalid/booking'})
  await to(et(20, '03:10'))
  await change(worst, 'oncall.incidents.resolve', {summary:'Release 418 rolled back, bookings normal'})

  console.log('\nWednesday 09:00: quiet hand-over')
  await to(et(20, '09:00'))
  const {coverage:[onDuty]} = await ask('oncall.schedules.coverage', {id:'booking-rota', from:now, to:et(27, '09:00')})
  assert.deepEqual([onDuty.primary, onDuty.backup], ['priya', 'dana'])
  assert.deepEqual([...await active('booking'), ...await active('search')], [])

  console.log('\nWednesday 15:00: review of the worst incident')
  await to(et(20, '15:00'))
  const {data:material} = await ask('oncall.reviews.read', {id:worst})
  await act('oncall.reviews.update', {incident:worst, revision:material.incidentRevision, materialWorkspaceRevision:material.workspaceRevision, accept:true,
    text:'The rollback worked. The primary slept through an email page.', rootCause:'Release 418 exhausted the database pool', impact:'38% of booking requests failed for 45 minutes'})
  for (const [title, person, due, priority] of [['Load-test the pool before each release', 'priya', '2027-01-29', 'P1'],
    ['Give night pages a sound that wakes people', 'dana', '2027-01-25', 'P2'], ['Lower search lag to low urgency', 'theo', '2027-01-26', 'P2']])
    await change(worst, 'oncall.actions.create', {title, owner:person, due, priority})

  console.log('\nThursday 21 January: a sick day, then two alerts with one cause')
  await flap(21, '04:12', '04:16')
  await to(et(21, '07:30'))
  await cover('priya-sick', 'primary', et(21, '08:00'), et(22, '08:00'), 'theo')
  await to(et(21, '14:05'))
  await signal('booking', 'db-pool', 'pool-1', 'trigger', 'Database connections exhausted')
  await to(et(21, '14:06'))
  const [pool] = await active('booking')
  const cause = (await act('oncall.incidents.declare', {service:'booking', title:'Database pool exhausted', summary:'No free connections since 14:05', severity:'critical', alerts:[pool.id]})).id
  await to(et(21, '14:07'))
  await signal('booking', 'checkout-errors', 'checkout-1', 'trigger', 'Checkout error rate 12%')
  await to(et(21, '14:08'))
  const checkout = (await active('booking')).find(row => row.id !== pool.id)
  const declared = {service:'booking', title:'Checkout errors', summary:'Likely the full pool', severity:'critical'}
  await act('oncall.incidents.declare', {...declared, alerts:[pool.id, checkout.id]}, 'revision_conflict')
  const symptom = (await act('oncall.incidents.declare', {...declared, alerts:[checkout.id]})).id
  await each(et(21, '14:09'), et(21, '14:11'))
  // Person: Theo writes at 14:11 "same thing, I have both".
  for (const id of [cause, symptom]) await change(id, 'oncall.incidents.acknowledge', {member:'theo', summary:'Theo replied at 14:11: same thing, I have both'})
  async function merge(refusal) {
    const grouping = id => ask('oncall.incidents.grouping', {service:'booking', incident:id})
    const keep = await grouping(cause), from = await grouping(symptom)
    return act('oncall.incidents.merge', {service:'booking', delegation:keep.delegation ?? 'none', incident:keep.incident.id, revision:keep.incident.revision,
      source:from.incident, alerts:from.alerts, reason:'Same cause: the database pool was full'}, refusal)
  }
  await merge('native_authority_required')
  // The administrator designates the grouping agent for a service. This is the company's own policy.
  await owner('/api/command', {type:'grouping-delegate', service:'booking', agent:w.context.agentId, workspaceRevision:(await owner('/api/state')).revision})
  await merge()
  await to(et(21, '14:47'))
  await signal('booking', 'db-pool', 'pool-1', 'recover', 'Database connections normal')
  await signal('booking', 'checkout-errors', 'checkout-1', 'recover', 'Checkout errors back to normal')
  await change(cause, 'oncall.incidents.update', {change:'transition', state:'recovered', summary:'Pool restarted', evidence:'https://dash.larkfield.example.invalid/pool'})
  await to(et(21, '14:52'))
  await change(cause, 'oncall.incidents.resolve', {summary:'Pool restarted, both alerts clear'})
  await flap(21, '22:30', '22:34')

  console.log('\nFriday 22 January: the report')
  await flap(22, '13:00', '13:04')
  await to(et(22, '16:00'))
  const period = {from:iso(et(18, '00:00')), to:iso(et(22, '16:00'))}
  const {data:week} = await ask('oncall.analytics.read', {view:'pages', ...period})
  const {data:response} = await ask('oncall.analytics.read', {view:'response', ...period})
  const {data:followups} = await ask('oncall.actions.list')
  const pages = week.alerts.flatMap(row => row.pages.map(page => ({...page, alert:row})))
  const woken = pages.filter(page => night(page.at)), noise = week.repeats[0]
  console.log('\nAlex, on-call for 18 to 22 January.')
  console.log(`${week.totals.pages} pages for ${week.totals.alerts} alerts, ${woken.length} of them between 22:00 and 07:00.`)
  for (const person of week.people) {
    const nights = woken.filter(page => page.member === person.member)
    console.log(`- ${person.name}: ${person.pages} pages, ${nights.length} at night${nights.length ? ' (' + nights.map(page => local(page.at)).join('; ') + ')' : ''}. Answered ${person.answered}; an agent recorded ${person.answeredByAgent} for them.`)
  }
  console.log('How fast:')
  for (const row of week.alerts.filter(row => row.answered)) console.log(`- ${local(row.startedAt)} ${row.title}: ${row.answered.by === 'agent' ? row.answered.agent + ', an agent, for ' : ''}${row.answered.name} after ${row.answered.seconds / 60} min.`)
  console.log(`Noise: ${noise.title}, ${noise.alerts} alerts and ${noise.pages} pages, ${noise.unanswered} that nobody answered.`)
  console.log('Next week:')
  for (const row of followups) console.log(`- ${row.priority} ${row.title}. ${week.people.find(person => person.member === row.owner).name}, due ${row.due}.`)

  // The report against the mail edge and the week above, neither of which it was built from.
  assert.deepEqual(pages.map(page => [page.at, page.member]).sort(), ledger.map(page => [page.at, page.member]).sort())
  // The agent recorded every acknowledgment, so no person answered in Oncall. The report still says for whom.
  assert.deepEqual(week.people.map(row => [row.member, row.pages, row.answered, row.answeredByAgent]), [['theo', 5, 0, 2], ['priya', 4, 0, 1], ['dana', 2, 0, 0], ['marcus', 2, 0, 0]])
  assert.deepEqual([week.totals.answered, week.totals.answeredByAgent, ...week.alerts.flatMap(row => row.answered?.by ?? [])], [3, 3, 'agent', 'agent', 'agent'])
  assert.deepEqual(woken.map(page => page.member), ['marcus', 'priya', 'dana', 'priya', 'priya', 'theo'])
  assert.deepEqual(week.alerts.filter(row => row.answered).map(row => [row.key, row.answered.member, row.answered.seconds]),
    [['api-errors', 'priya', 480], ['db-pool', 'theo', 360], ['checkout-errors', 'theo', 240]])
  assert.deepEqual([noise.key, noise.alerts, noise.pages, noise.unanswered], ['index-lag', 7, 8, 7])
  const load = Object.fromEntries(response.load.responders.map(row => [row.member, row.acknowledgements]))
  assert.deepEqual([load.priya, load.theo, load[w.context.agentId], response.load.acknowledgedByAgent], [1, 2, undefined, 3])
  assert.equal(followups.length, 3)
  console.log('\nPASS the week ran and the report matches the mail edge')
} finally {
  if (process.env.TRACE) writeFileSync(process.env.TRACE, JSON.stringify({trace, ledger}, null, 1))
  await w.close()
}
