// Run after building the Worker. All network exits terminate here or on loopback.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {ownerDoor} from './worker.mjs'
import {agentRuntime} from './agent-door-runtime.mjs'
import {incidentReader} from './incident-page-reader.mjs'
import {directAccount} from './direct-escalation.mjs'

// These names only match requests intercepted by Miniflare's outboundService.
const unrestricted = 'https://api.resend.com/emails'
const relay = 'https://relay.example.invalid/api/managed-mail/send'
const reach = new URL('reach', relay).href
const textRelay = new URL('text', relay).href
let texts = 0, backupReach
const permitted = new Set(['alex@example.invalid'])
let stopped=false, uncertain=false, unavailable=false, checks=0, choiceLink, invitations=0
const key = randomUUID(), intake = randomUUID()
const addresses = ['alex@example.invalid', 'tori@example.invalid']
const start = Date.now()
const receivers = new Map(), receipts = []
const senders = {
  any:{MAIL_PROVIDER:'resend', MAIL_RECIPIENTS:'any', MAIL_API_KEY:key},
  owner:{MAIL_PROVIDER:'rer', MAIL_RECIPIENTS:'owner', MAIL_RELAY_URL:relay, MAIL_API_KEY:key},
  off:{MAIL_PROVIDER:'none'},
  text:{MAIL_PROVIDER:'none', TEXT_RELAY_URL:textRelay, MAIL_API_KEY:key},
}
senders.both = {...senders.owner, TEXT_RELAY_URL:textRelay}
let sender = senders.any, worker, textAccepted = true, ownerTexts = 0
const business = () => sender === senders.owner || sender === senders.both

// Forward the submitted body according to its actual "to", never the expected
// order. No credentials or caller-supplied URLs reach either listener.
async function listen(address) {
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const {to, text} = JSON.parse(body)
    const {status, accepted} = server.next ?? (Array.isArray(to)
      ? {status:200, accepted:true} : {status:202, accepted:true})
    delete server.next
    const messageId = accepted ? '<receipt-' + receipts.length + '@example.invalid>' : null
    receipts.push({address, to:[to].flat(), text, status, messageId, page:req.headers['idempotency-key']})
    if (status === 429) res.setHeader('Retry-After', '10')
    res.writeHead(status, {'Content-Type':'application/json'})
    res.end(JSON.stringify(!accepted ? {} : Array.isArray(to) ? {id:messageId} : {messageId}))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  receivers.set(address, server)
}

async function edge(request) {
  if (sender === senders.both && request.url === textRelay) {
    ownerTexts++
    return textAccepted ? Response.json({accepted:true, queued:true, to:'…5189', textId:'text-private'}, {status:202})
      : Response.json({code:'business_text_owner_phone_required'}, {status:409})
  }
  if (sender === senders.text && request.url === textRelay) {
    assert.equal(request.headers.get('authorization'), 'Bearer '+key)
    assert.equal(request.method, 'POST')
    assert.deepEqual(Object.keys(await request.json()), ['text'])
    if (++texts === 1) return Response.json({code:'managed_text_limited'}, {status:429, headers:{'Retry-After':'10'}})
    return Response.json({accepted:true, queued:true, to:'…5189', textId:'text-private'}, {status:202})
  }
  if (business() && request.url===reach && request.method==='POST' && request.headers.get('authorization')==='Bearer '+key) {
    checks++
    const body=await request.json()
    assert.deepEqual(Object.keys(body),['to'])
    if (backupReach && body.to === addresses[1]) {
      backupReach.entered.resolve()
      await backupReach.resume.promise
    }
    if(stopped)return Response.json({error:'private refusal'}, {status:401})
    if(unavailable)return new Response('busy', {status:503})
    if(uncertain)return Response.json({reachable:'true'})
    return Response.json({reachable:permitted.has(body.to)})
  }
  const expected = business() ? relay : unrestricted
  if (sender === senders.off || request.url !== expected || request.method !== 'POST' ||
      request.headers.get('authorization') !== 'Bearer ' + key) return new Response(null, {status:403})
  const body = await request.text()
  const {to, cc, bcc} = JSON.parse(body)
  if(business()) {
    assert.ok(!stopped && !uncertain && permitted.has(to))
    const mail=JSON.parse(body)
    if(mail.text.includes('/email-choice#')){
      assert.equal(to,addresses[1])
      choiceLink=new URL(mail.text.split('\n').at(-1))
      invitations++
      return Response.json({messageId:'<choice@example.invalid>'},{status:202})
    }
  }
  const destinations = [to].flat()
  const receiver = receivers.get(destinations[0])
  if (!receiver || destinations.length !== 1 || cc || bcc) return new Response(null, {status:403})
  const headers = {'content-type':'application/json'}
  if (sender === senders.any) headers['idempotency-key'] = request.headers.get('idempotency-key')
  return fetch('http://127.0.0.1:' + receiver.address().port, {
    method:'POST', body, headers, redirect:'error', signal:AbortSignal.timeout(5000),
  })
}

const ok = (response, expected = 200) => {
  assert.equal(response.status, expected, response.value?.error)
  return response.value
}

async function setup(w) {
  const {cookie} = w
  assert.equal((await w.adopt()).status, 200)
  const api = async (path, data, status) => ok(await w.request('/api/' + path, data, cookie), status)
  const owner = (await api('session')).member.id
  const members = [owner, 'pagerduty:PU1']
  const service = 'pagerduty:PS0'
  const door = ownerDoor(w, cookie)
  // One service, one level with two people, one extra pass after four minutes.
  const source = directAccount(1)
  source.users.users.length = 2
  source.users.users[0].email = addresses[0]
  source.services.services.length = 1
  const policy = source.escalation_policies.escalation_policy
  policy.services.length = 1
  policy.escalation_rules = [{id:'group', escalation_delay_in_minutes:4,
    targets:source.users.users.map(({id}) => ({id, type:'user_reference'}))}]
  const plan = ok(await door.preview('pagerduty', Buffer.from(JSON.stringify(source))))
  const review = {planId:plan.planId, reviewedFingerprint:plan.fingerprint, peopleLinks:{PU0:owner}}
  const {workspaceFingerprint} = ok(await door.call('pagerduty', 'account-preview', review))
  ok(await door.apply('pagerduty', plan))
  assert.ok(ok(await door.call('pagerduty', 'reconcile', {planId:plan.planId})).ok)
  const [row] = ok(await door.call('pagerduty', 'account-adopt', {...review, workspaceFingerprint})).directPolicies
  assert.equal(row.active, false)
  assert.deepEqual(row.data.levels[0].targets.map(t => t.member), members)
  const change = (active, revision) => api('schedule-coordination', {action:'direct-escalation',
    id:row.id, revision, active, strategies:active ? ['assign_to_everyone'] : []})
  await api('response/services/' + service, {baseVersion:0, defaultMode:'incident',
    recoveredNotice:'silent', rules:[], reason:'Two responders'}, 201)
  await api('sources', {id:'monitor', key:intake, scopes:[service]})
  return {api, owner, members, service, change, row}
}

async function exercise(w) {
  const {api, owner, members, service, change, row} = await setup(w)
  const trigger = async (name, status = 201, intent = 'trigger') => ok(await w.request('/api/ingress/monitor', {
    source:'monitor', eventId:intent==='trigger'?name:name+':'+intent, service, environment:'PagerDuty', key:name, generation:name,
    intent, title:name, severity:'critical', observedAt:new Date(start).toISOString(), evidence:'',
  }, '', {authorization:'Bearer ' + intake}), status)
  const tick = async () => {
    const response = await fetch(w.origin + '/cdn-cgi/local/scheduled')
    assert.equal(response.status, 200)
    await response.body?.cancel()
  }
  const inspect = async name => {
    const {alerts, incidents} = await api('state')
    const matching = alerts.filter(a => a.key === name)
    assert.equal(matching.length, 1)
    const alert = matching[0]
    const linked = incidents.filter(i => i.alerts.includes(alert.id))
    assert.equal(linked.length, 1)
    const incident = linked[0]
    const {runs} = await api('on-call/notifications?incident=' + encodeURIComponent(incident.id))
    return {alert, incident, runs}
  }
  const save = i => api('members/' + members[i] + '/notification-rules', {revision:0,
    contacts:[{id:'work', type:'email', label:'Work', address:addresses[i], countryCode:null}],
    rules:[{id:'now', contact:'work', urgency:'high', delayMinutes:0}]})
  const ack = async (name, status = 'answered') => {
    const {incident} = await inspect(name)
    assert.equal(incident.state, 'declared')
    assert.equal(incident.commander, null)
    await api('command', {type:'transition', incident:incident.id, revision:incident.revision,
      state:'acknowledged', summary:'Taking responsibility'})
    const after = await inspect(name)
    assert.equal(after.incident.state, 'acknowledged')
    assert.equal(after.incident.commander, owner)
    assert.equal(after.runs[0].status, status)
  }
  let now = start
  const advance = async seconds => {
    now += seconds * 1000
    await w.time(now)
    await tick()
  }
  const channels = async mode => {
    const health = ok(await w.request('/health'))
    assert.equal(health.storage, 'available')
    const settings = await api('paging/channels')
    assert.deepEqual(settings, {email:mode === 'off' ? null : mode === 'owner' ? 'team' : mode, text:'not-configured'})
    assert.deepEqual(health.pagingChannels, settings)
  }
  const configure = async mode => {
    sender = senders[mode]
    await w.restart()
    await w.time(now)
    await channels(mode)
  }
  // Compare the incident log to independent receiver observations. A skipped
  // destination has a reason but no attempt. A failed attempt still hit the edge.
  const checked = new Set()
  // People do not wait for each other, so only each person's own order is compared.
  const check = async (name, expected) => {
    const {alert, incident, runs} = await inspect(name)
    assert.equal(runs.length, 1)
    const [run] = runs
    assert.equal(run.alert, alert.id)
    assert.equal(run.incident, incident.id)
    const calls = receipts.filter(r => r.text.endsWith('/alerts/' + alert.id))
    assert.deepEqual(run.pages.map(p => [p.step, members.indexOf(p.member), p.status, p.attempts]),
      expected.map(([step, i, status, attempts = status === 'skipped' ? 0 : 1]) => [step, i, status, attempts]))
    const attempted = run.pages.filter(p => p.attempts)
    // Every try is one request with the page's own delivery ID. Only the last can hold the receipt.
    const tries = attempted.flatMap(p => Array.from({length:p.attempts}, (_, n) => {
      const address = addresses[members.indexOf(p.member)]
      return [address, [address], n + 1 === p.attempts ? p.providerRef : null, p.id]
    }))
    const inOrder = rows => [...rows].sort((a, b) => a[0].localeCompare(b[0]))
    const requests = inOrder(calls.map(r => [r.address, r.to, r.messageId, r.page]))
    assert.deepEqual(requests.map(r => r.slice(0, 3)), inOrder(tries).map(r => r.slice(0, 3)))
    if (sender === senders.any) assert.deepEqual(requests.map(r => r[3]), inOrder(tries).map(r => r[3]))
    for (const p of attempted) assert.equal(Boolean(p.providerRef), p.status === 'sent')
    for (const call of calls) checked.add(call)
    assert.equal((await w.outboundRequests()).length, receipts.length + checks + invitations + ownerTexts, 'unexpected egress')
    return run
  }

  const reader = incidentReader(w, inspect, () => [...addresses, key, intake, choiceLink?.hash.slice(1), 'private refusal', 'receipt-'])
  const primary = [1, 0, 'sent'], both = [primary, [1, 1, 'sent']]
  await channels('any')
  const {address:monitor} = await api('readiness/monitor/show', {}), unanswered = async () => (await (await fetch(monitor)).json()).pagesUnanswered
  await trigger('Paused')
  await tick()
  assert.deepEqual((await inspect('Paused')).runs, [])
  assert.deepEqual(receipts, [])
  await advance(240)
  assert.equal(await unanswered(), false, 'The direct escalation was paused before this alert arrived')
  assert.equal((await w.renewPolicy()).status, 200)
  const enabled = (await change(true, row.revision)).record
  assert.equal(enabled.data.levels[0].strategy, 'assign_to_everyone')
  await trigger('Empty')
  await tick()
  const empty = await check('Empty', [])
  assert.deepEqual(empty.records.map(r => r.person.id), members)
  for (const r of empty.records) assert.match(r.outcome, /No high-urgency notification rule/)
  await advance(60)
  assert.equal((await inspect('Empty')).runs[0].step, 2, 'A level that can tell nobody does not keep its four minutes')
  await ack('Empty')
  console.log('PASS paused policy has no run, enabled policy without rules has two reasons and zero requests')

  await save(0)
  await trigger('Missing')
  await tick()
  const missing = await check('Missing', [primary])
  assert.match(missing.records.find(r => r.person.id === members[1]).outcome, /No high-urgency notification rule/)
  await reader.check('Missing', 'any', {accepted:1})
  await ack('Missing')
  console.log('PASS one enabled rule reaches one receiver even with two people on the policy')

  // Both contacts and rules deliberately share member-local IDs.
  await save(1)
  const before = receipts.length
  const first = await trigger('Together')
  assert.deepEqual(await trigger('Together', 200), {...first, duplicate:true})
  const pending = await inspect('Together')
  assert.deepEqual(pending.alert.events, [first.id])
  assert.equal(pending.incident.automaticDeclaration.event, first.id)
  assert.deepEqual(pending.incident.alerts, [pending.alert.id])
  assert.deepEqual(pending.incident.responders, members)
  assert.equal(pending.runs.length, 1)
  assert.deepEqual(pending.runs[0].records.map(r => [r.person.id, r.contact.address, r.state, r.dueAt]),
    members.map((id, i) => [id, addresses[i], 'pending', first.acceptedAt]))
  assert.deepEqual(pending.runs[0].pages, [])
  assert.equal(receipts.length, before, 'intake sent nothing inline')
  await reader.check('Together', 'any', {})
  await Promise.all([tick(), tick()])
  const together = await check('Together', both)
  assert.deepEqual(receipts.slice(-2).map(r => r.status), [200, 200])
  assert.equal(new Set(together.pages.map(p => p.id)).size, 2)
  assert.equal(new Set(together.pages.map(p => p.providerRef)).size, 2)
  const togetherEvidence = await reader.check('Together', 'any', {accepted:2})
  await w.restart()
  await w.time(now)
  assert.deepEqual(await reader.check('Together', 'any', {accepted:2}), togetherEvidence)
  assert.deepEqual(await trigger('Together', 200), {...first, duplicate:true})
  await tick()
  assert.deepEqual(await check('Together', both), together)
  await ack('Together')
  await advance(240)
  assert.equal((await w.renewPolicy()).status, 200)
  const answered = await check('Together', both)
  assert.equal(answered.status, 'answered')
  assert.deepEqual(answered.pages, together.pages)
  console.log('PASS one alert reached both receivers once through replay, overlapping ticks and restart. Acknowledgment stopped repeat')

  // An HTTP 200 without the expected receipt ID may have left. The page is sent again with the same delivery ID.
  receivers.get(addresses[1]).next = {status:200, accepted:false}
  await trigger('Incomplete')
  await tick()
  await check('Incomplete', [primary, [1, 1, 'retry']])
  assert.deepEqual(receipts.slice(-2).map(r => r.status), [200, 200])
  await reader.check('Incomplete', 'any', {accepted:1, retry:1})
  await advance(60)
  await check('Incomplete', [primary, [1, 1, 'sent', 2]])
  assert.equal((await w.renewPolicy()).status, 200)
  await reader.check('Incomplete', 'any', {accepted:2})
  await ack('Incomplete')
  console.log('PASS two HTTP 200 responses with only one valid receipt send the other page again, under the same delivery ID')

  // A mail service in trouble is asked again the next minute, and an answer to the alert ends that.
  receivers.get(addresses[1]).next = {status:503, accepted:false}
  await trigger('Answered while waiting')
  await tick()
  await check('Answered while waiting', [primary, [1, 1, 'retry']])
  await ack('Answered while waiting')
  await advance(60)
  await check('Answered while waiting', [primary, [1, 1, 'failed']])
  assert.equal((await w.renewPolicy()).status, 200)
  await reader.check('Answered while waiting', 'any', {accepted:1, unknown:1})
  console.log('PASS an acknowledgment ends a page that waits to be sent again')

  receivers.get(addresses[0]).next = {status:429, accepted:false}
  await trigger('Limited')
  await tick()
  const partial = [[1, 0, 'retry'], [1, 1, 'sent']], again = [[1, 0, 'sent', 2], [1, 1, 'sent']]
  await check('Limited', partial)
  assert.deepEqual(receipts.slice(-2).map(r => r.status), [429, 200])
  await advance(10)
  await check('Limited', partial)
  await advance(50)
  await check('Limited', again)
  await advance(179) // One second before the extra pass.
  await check('Limited', again)
  await advance(1)
  await tick()
  await check('Limited', [...again, [2, 0, 'sent'], [2, 1, 'sent']])
  assert.equal((await w.renewPolicy()).status, 200)
  await reader.check('Limited', 'any', {accepted:4}, 2)
  await ack('Limited')
  console.log('PASS first receiver returned 429, second accepted. No email retry at 10s, one at 60s. New policy pass at 240s reached both')

  await configure('off')
  await reader.check('Together', null, {accepted:2})
  await trigger('Off')
  await tick()
  const off = await check('Off', [])
  assert.equal(off.sender, 'none')
  assert.deepEqual(off.records.map(r => r.contact.address), addresses)
  await reader.check('Off', null, {})
  await ack('Off')
  console.log('PASS healthy storage with no sender records both contacts and sends nothing')

  await configure('owner')
  await trigger('Restricted')
  await tick()
  const restricted = await check('Restricted', [primary, [1, 1, 'skipped']])
  assert.ok(restricted.pages[1].detail)
  await reader.check('Restricted', 'team', {accepted:1, skipped:1})
  await ack('Restricted')
  const choicePath='members/'+members[1]+'/request-email-choice'
  const requestChoice = (status=202) => api(choicePath,{revision:1,rule:'now'},status)
  await requestChoice(409)
  assert.equal(invitations,0)
  permitted.add(addresses[1])
  assert.deepEqual(await requestChoice(),{requested:true})
  const token=choiceLink.hash.slice(1)
  assert.equal(choiceLink.origin,w.origin)
  const choose=(choice,secret=token)=>w.request(choiceLink.pathname,{choice,token:secret})
  const landing=await fetch(choiceLink)
  assert.equal(landing.status,200)
  assert.ok(!(await landing.text()).includes(token))
  await trigger('Before consent')
  await tick()
  await check('Before consent',[primary,[1,1,'skipped']])
  await ack('Before consent')
  assert.equal((await choose('on',randomUUID())).status,409)
  permitted.delete(addresses[1])
  assert.equal((await choose('on')).status,409)
  permitted.add(addresses[1])
  assert.deepEqual((await Promise.all([choose('on'),choose('on')])).map(r=>r.status).sort(),[200,409])
  assert.equal((await choose('on')).status,409)
  await w.restart()
  await w.time(now)
  await trigger('Business')
  await tick()
  const business=await check('Business',both)
  assert.equal(new Set(business.pages.map(p=>p.providerRef)).size,2)
  assert.deepEqual(receipts.slice(-2).map(r=>r.status),[202,202])
  const accepted = await reader.check('Business', 'team', {accepted:2})
  await reader.authority('Business')
  await ack('Business')
  await configure('owner')
  assert.deepEqual(await reader.check('Business', 'team', {accepted:2}), accepted)
  await reader.check('Restricted', 'team', {accepted:1, skipped:1})
  receivers.get(addresses[1]).next={status:202,accepted:false}
  await trigger('Missing Business receipt')
  await tick()
  await check('Missing Business receipt',[primary,[1,1,'retry']])
  await reader.check('Missing Business receipt','team',{accepted:1,retry:1})
  await advance(60)
  await check('Missing Business receipt',[primary,[1,1,'sent',2]])
  assert.equal((await w.renewPolicy()).status,200)
  await ack('Missing Business receipt')
  console.log('PASS stock Business accepted distinct receipts for one incident')
  // The relay can still refuse a message after a positive preflight.
  receivers.get(addresses[1]).next={status:403,accepted:false}
  await trigger('Final refusal')
  await tick()
  const refusal=await check('Final refusal',[primary,[1,1,'failed']])
  assert.match(refusal.pages[1].detail,/^Refused by the mail service \(HTTP 403\)/)
  await advance(60)
  await check('Final refusal',[primary,[1,1,'failed']])
  assert.equal((await w.renewPolicy()).status,200)
  await reader.check('Final refusal','team',{accepted:1,failed:1})
  await ack('Final refusal')
  // No answer is not a refusal: the page waits, goes out once when the relay is back, and an acknowledgment ends the wait.
  unavailable=true
  await trigger('Outage')
  await trigger('Answered during outage')
  await tick()
  const waiting=[[1,0,'retry',0],[1,1,'retry',0]]
  const held=await check('Outage',waiting)
  assert.match(held.pages[0].detail,/did not answer\. Asked again each minute/)
  await advance(60)
  await check('Outage',waiting)
  await ack('Answered during outage')
  unavailable=false
  await advance(60)
  await check('Outage',both)
  const ended=await check('Answered during outage',[[1,0,'failed',0],[1,1,'failed',0]])
  assert.ok(ended.pages.every(p=>p.detail.endsWith('Stopped before retry')))
  await advance(60)
  await check('Outage',both)
  await ack('Outage')
  // Whoever waits through the next pass of the same alert gets one mail, not one for each pass.
  unavailable=true
  await trigger('Two passes')
  await tick()
  await advance(240)
  await check('Two passes',[[1,0,'retry',0],[1,1,'retry',0],[2,0,'retry',0],[2,1,'retry',0]])
  unavailable=false
  await advance(60)
  const passes=await check('Two passes',[[1,0,'skipped'],[1,1,'skipped'],[2,0,'sent'],[2,1,'sent']])
  assert.equal(passes.pages[0].detail,'Waited for the mail service; sent as one page with others for the same person')
  await ack('Two passes')
  assert.equal((await w.renewPolicy()).status,200)
  // The minute job stood still until the whole escalation was over. Whoever it owed a page gets one, once.
  await trigger('Stood still')
  await tick()
  await trigger('Stood still from the start')
  await advance(600)
  await check('Stood still',[primary,[1,1,'sent'],[2,0,'sent'],[2,1,'sent']])
  await check('Stood still from the start',[[2,0,'sent'],[2,1,'sent']])
  await ack('Stood still','closed')
  await ack('Stood still from the start','closed')
  assert.equal((await w.renewPolicy()).status,200)
  console.log('PASS relay outage holds each page until the relay answers, sends it once and ends with an acknowledgment')
  for(const name of ['Revoked','Stop','Uncertain','Opt out']){
    await trigger(name)
    assert.equal((await inspect(name)).runs[0].records.filter(r=>r.state==='pending').length,2)
    if(name==='Revoked')permitted.delete(addresses[1])
    if(name==='Stop')stopped=true
    if(name==='Uncertain')uncertain=true
    if(name==='Opt out')assert.deepEqual(ok(await choose('off')),{enabled:false})
    await tick()
    const run=await check(name,[stopped||uncertain?[1,0,'skipped']:primary,[1,1,'skipped']])
    for(const value of [token,key,'private refusal'])assert.ok(!JSON.stringify(run).includes(value))
    await reader.check(name, 'team', stopped || uncertain ? {skipped:2} : {accepted:1, skipped:1})
    if (stopped) assert.deepEqual(await reader.check('Business', 'team', {accepted:2}), accepted)
    await ack(name)
    stopped=uncertain=false
    permitted.add(addresses[1])
  }
  assert.equal((await choose('on')).status,409)
  const rulePath='members/'+members[1]+'/notification-rules'
  const {revision,contacts,rules}=await api(rulePath)
  assert.equal(rules[0].enabled,false)
  await api(rulePath,{revision,contacts,rules:[{...rules[0],enabled:true}]},403)
  const exported=JSON.stringify(await api('archive'))
  assert.ok(!exported.includes(token)&&!exported.includes(key))
  console.log('PASS exact mailbox consent, replay, revocation, Stop, uncertain response and opt-out after scheduling')
  // Restore the independent provider scenario with an explicitly opted-in rule.
  await api(choicePath,{revision,rule:'now'},202)
  ok(await choose('on',choiceLink.hash.slice(1)))

  const liveLink=choiceLink.hash.slice(1)
  await trigger('Changed')
  const active=await api(rulePath)
  const changed=await api(rulePath,{revision:active.revision,contacts:[{...contacts[0],address:addresses[0]}],rules:active.rules})
  await tick()
  await check('Changed',[primary,[1,1,'skipped']])
  await ack('Changed')
  await api(choicePath,{revision:changed.revision,rule:'now'},409)
  assert.equal((await choose('on',liveLink)).status,409)
  const restored=await api(rulePath,{revision:changed.revision,contacts,rules:changed.rules})
  await trigger('Restored')
  await tick()
  await check('Restored',[primary,[1,1,'skipped']])
  await ack('Restored')
  await api(choicePath,{revision:restored.revision,rule:'now'},202)
  const expired=choiceLink.hash.slice(1)
  await advance(86401)
  assert.equal((await choose('on',expired)).status,409)
  await api(choicePath,{revision:restored.revision,rule:'now'},202)
  ok(await choose('on',choiceLink.hash.slice(1)))
  console.log('PASS final relay refusal, destination replacement and restoration, expiry and fresh choice')

  await configure('any')
  // Pausing an imported escalation ends the pages of an open alert, so the monitor outside hears that nobody has it.
  await trigger('Left alone')
  await tick()
  await check('Left alone', [primary, [1, 1, 'sent']])
  assert.equal(await unanswered(), false)
  await change(false, enabled.revision)
  assert.equal(await unanswered(), true)
  await ack('Left alone', 'closed')
  assert.equal(await unanswered(), false)
  const rotation = member => ({anchorLocal:'2026-01-01T00:00', periodDays:1, members:[member], ambiguity:'earlier'})
  const rota = await api('paging/schedules', {id:'rota', service, name:'Search', revision:0, timezone:'UTC',
    validFrom:'2026-01-01T00:00:00.000Z', validUntil:null, primary:rotation(owner), backup:rotation(members[1]), overrides:[]})
  await api('paging/policies', {service, scheduleId:rota.id, revision:0, secondStep:'backup',
    primaryWaitSeconds:300, backupWaitSeconds:180, retrySeconds:10, maxAttempts:1})
  await trigger('Early')
  await trigger('Sequential')
  await tick()
  await check('Early', [primary])
  await ack('Early')
  await advance(299)
  await check('Sequential', [primary])
  await advance(1)
  await check('Sequential', [primary, [2, 1, 'sent']])
  await check('Early', [primary])
  assert.equal(checked.size, receipts.length, 'every receiver request matched a page')
  const ids = receipts.filter(r => r.messageId).map(r => r.page).filter(Boolean)
  assert.equal(new Set(ids).size, ids.length, 'no delivery ID was accepted twice')
  console.log('PASS rota backup at 300s only for the incident still unacknowledged')

  await ack('Sequential')

  // Nobody answers before the rota changes hands: whoever is first on call then is paged, once.
  const second = async secondStep => {
    const {id, services, ...policy} = (await api('paging/state')).policies.find(row => row.service === service)
    await api('paging/policies', {...policy, secondStep})
  }
  let saved = rota
  const shift = async (from, to) => {saved = await api('schedules/rota/overrides', {revision:saved.revision, override:{id:'shift-'+saved.revision, role:'primary',
    member:members[1], start:new Date(now+from*1000).toISOString(), end:new Date(now+to*1000).toISOString()}})}
  await second('none')
  await shift(600, 1200)
  await trigger('Across the handover')
  await trigger('Answered before it')
  await trigger('Given by name')
  await tick()
  await ack('Answered before it')
  const {incident:given} = await inspect('Given by name')
  await api('command', {type:'reassign', incident:given.id, revision:given.revision, member:members[1], reason:'Knows this service'})
  await advance(300)
  await advance(240)
  await check('Across the handover', [primary])
  await advance(60)
  const handedOver = await check('Across the handover', both)
  assert.match(handedOver.records.at(-1).outcome, /First on call since the handover/)
  await advance(60)
  await advance(540) // The first person is on call again and was already paged for it.
  await check('Across the handover', both)
  await check('Answered before it', [primary])
  await check('Given by name', [primary])
  await ack('Given by name', 'closed')
  await ack('Across the handover', 'closed')
  // A change of the rota hands over as well, also while the first person's step still runs.
  await trigger('Swapped')
  await tick()
  await shift(0, 900)
  await advance(60)
  await check('Swapped', both)
  await advance(240)
  await advance(900)
  await check('Swapped', both)
  await ack('Swapped', 'closed')
  // Somebody whom the next step pages anyway is not paged twice.
  await second('primary')
  await shift(120, 900)
  await trigger('Next step')
  await tick()
  await advance(120)
  await check('Next step', [primary])
  await advance(180)
  await check('Next step', [primary, [2, 1, 'sent']])
  await advance(180)
  await advance(600)
  await check('Next step', [primary, [2, 1, 'sent']])
  await ack('Next step', 'closed')
  assert.equal((await worker.db.prepare('SELECT COUNT(*) AS n FROM oc_on_call_due WHERE due_at<=julianday(?)').bind(new Date(now).toISOString()).first()).n, 0, 'nothing keeps waking the sweep')
  await second('backup')
  console.log('PASS an unanswered alert pages the next first person once at the handover')

  await configure('owner')
  // A reach check can outlive the alert. A stopped retry must still account for the first, unconfirmed submission.
  for (const retry of [false, true]) {
    const name = retry ? 'Answered during backup retry' : 'Answered during backup reach'
    await trigger(name)
    await tick()
    await check(name, [primary])
    if (retry) {
      receivers.get(addresses[1]).next = {status:202, accepted:false}
      await advance(300)
      await check(name, [primary, [2, 1, 'retry']])
    }
    backupReach = {entered:Promise.withResolvers(), resume:Promise.withResolvers()}
    const sweep = advance(retry ? 60 : 300)
    try {
      await Promise.race([backupReach.entered.promise, sweep])
      assert.equal((await inspect(name)).runs[0].pages[1].status, 'sending')
      await ack(name)
    } finally {
      backupReach.resume.resolve()
      backupReach = undefined
      await sweep
    }
    await check(name, [primary, [2, 1, retry ? 'failed' : 'skipped']])
    assert.equal((await w.adopt()).status, 200)
    await reader.check(name, 'team', retry ? {accepted:1, unknown:1} : {accepted:1, skipped:1})
  }

  // An outage longer than both rota steps still leaves each page owed while nobody has the alert.
  unavailable=true
  await trigger('Long outage')
  await tick()
  const beganAt=(await inspect('Long outage')).runs[0].startedAt
  await advance(300)
  await advance(180)
  await check('Long outage',[[1,0,'retry',0],[2,1,'retry',0]])
  // An agent reads why nobody was paged. With no text sender, readiness says that nobody else is told.
  assert.equal((await w.adopt()).status, 200)
  const {pages:owed}=await reader.check('Long outage','team',{retry:2})
  for(const {reason} of owed)assert.match(reason,/mail service/i)
  const waitingPages=async()=>(await api('readiness')).signals.find(row=>row.id==='waiting-pages')
  const waits=await waitingPages()
  assert.deepEqual([waits.state,waits.values.waiting,waits.values.ownerToldByText],['failing',2,false])
  assert.match(waits.reason,/nobody is told/)
  // The list, the incident and the alert say so while nobody has been reached, and stop saying it once somebody is.
  const missed=(await inspect('Long outage')).runs[0]
  assert.equal(missed.nobodyReached,'Nobody was reached. The escalation ended, and Oncall still tries to send the page.')
  assert.deepEqual((await api('paging/nobody-reached')).alerts.filter(row=>row.alert===missed.alert),[{alert:missed.alert,message:missed.nobodyReached}])
  unavailable=false
  await advance(60)
  await check('Long outage',[primary,[2,1,'sent']])
  assert.equal((await waitingPages()).state,'degraded','The gap is known before mail stops')
  const late=receipts.filter(r=>r.text.startsWith('Long outage'))
  assert.ok(late.length&&late.every(r=>r.text.includes('Paging began: '+beganAt.slice(0,16).replace('T',' ')+' UTC')),'A late page says when it was due')
  assert.equal((await inspect('Long outage')).runs[0].nobodyReached,null)
  assert.ok(!(await api('paging/nobody-reached')).alerts.some(row=>row.alert===missed.alert))
  console.log('PASS a relay outage longer than the whole rota escalation loses no page')

  // Ten alerts of one outage while the relay is silent for twenty minutes: one page a person, and one answer for all.
  await ack('Long outage','closed') // Its escalation ended before the late pages went out.
  await advance(3600)
  await api('command',{type:'service',id:service,field:'pageTogether',from:null,to:30})
  const down=Array.from({length:10},(_,index)=>'Down '+index), began=receipts.length
  unavailable=true
  for(const name of down)await trigger(name)
  await tick()
  for(let minute=1;minute<20;minute++){
    if(minute===8)await trigger('Down 3',201,'recover')
    await advance(60)
  }
  assert.equal(receipts.length,began)
  unavailable=false
  await advance(60)
  const mails=receipts.slice(began)
  assert.deepEqual(mails.map(r=>r.address).sort(),addresses,'each person gets one page for all of it')
  for(const {text} of mails){
    assert.match(text,/Paging began: /)
    assert.deepEqual(down.filter(name=>text.includes('- '+name+' (')),down.filter(name=>name!=='Down 3'),'the page names what is still down')
  }
  // Something else that joins now is told by mail, and what was sent late counts from when it was sent.
  await trigger('Down 10')
  await advance(60)
  const joined=receipts.slice(began+2)
  assert.deepEqual(joined.map(r=>r.address),[addresses[0]])
  assert.ok(joined[0].text.includes('This joined the outage you were already paged for'))
  const paged=(await api('state')).alerts.find(alert=>mails[1].text.includes('/alerts/'+alert.id))
  await ack(paged.key)
  assert.ok((await inspect(paged.key)).runs.every(run=>run.state!=='running'))
  const quiet=receipts.length
  await advance(300)
  await advance(300)
  assert.equal(receipts.length,quiet,'one answer ends every page of the outage')
  console.log('PASS ten alerts held through twenty minutes without mail send each person one page, and one answer ends them all')

  // An alert that joins after the answer is told to the person who answered. When their address refuses it, the backup is paged.
  await advance(3600)
  await trigger('Answered')
  await tick()
  await ack('Answered')
  await trigger('Joined and told')
  await advance(60)
  const told=receipts.at(-1)
  assert.deepEqual([told.address,told.text.includes('This belongs to the outage you answered. Nobody else is paged for it.')],[addresses[0],true])
  await advance(60)
  const joinedTold=await inspect('Joined and told')
  assert.deepEqual([receipts.at(-1),joinedTold.incident.state,joinedTold.runs.find(run=>run.alert===joinedTold.alert.id).state],[told,'acknowledged','completed'])
  receivers.get(addresses[0]).next={status:403,accepted:false}
  await trigger('Joined and refused')
  await advance(60)
  assert.deepEqual([receipts.at(-1).address,receipts.at(-1).status],[addresses[0],403])
  await advance(60)
  const passed=receipts.at(-1)
  assert.deepEqual([passed.address,passed.text.startsWith('Joined and refused'),passed.text.includes('press Acknowledge')],[addresses[1],true,true])
  const {alerts,incidents}=await api('state'),open=alerts.find(alert=>alert.key==='Joined and refused')
  assert.deepEqual([incidents.some(row=>row.alerts.includes(open.id)),open.coordination.state,open.onCall.state],[false,'open','running'],'the answer no longer covers it')
  const taken=await w.request('/api/triage/bulk',{action:'acknowledge',items:[{kind:'alert',id:open.id,revision:open.revision}],confirmedCount:1,reason:'Taking it',evidence:'',operationId:randomUUID()},w.cookie)
  assert.equal(ok(taken).results[0].ok,true,JSON.stringify(taken.value))
  const settled=receipts.length
  await advance(300)
  await advance(300)
  assert.equal(receipts.length,settled,'its own answer ends its pages')
  // One joins while the person who was paged has the incident open. Their answer counts, for what they had read.
  await advance(3600)
  await trigger('Opened')
  await tick()
  const read=(await inspect('Opened')).incident
  await trigger('Joined unseen')
  receivers.get(addresses[0]).next={status:403,accepted:false}
  await api('command',{type:'transition',incident:read.id,revision:read.revision,state:'acknowledged',summary:'Taking responsibility'})
  const unseen=(await inspect('Joined unseen')).incident
  assert.deepEqual([unseen.id,unseen.state],[read.id,'acknowledged'])
  assert.ok(unseen.timeline.some(entry=>entry.text.startsWith('Joined unseen joined after this incident was opened to answer it')))
  assert.ok(!unseen.timeline.some(entry=>entry.text.startsWith('Opened joined')))
  await advance(60)
  assert.deepEqual([receipts.at(-1).address,receipts.at(-1).status],[addresses[0],403])
  await advance(60)
  assert.deepEqual([receipts.at(-1).address,receipts.at(-1).text.startsWith('Joined unseen')],[addresses[1],true],'somebody hears of what the answer did not name')
  await api('archive')
  const own=(await api('state')).alerts.find(alert=>alert.key==='Joined unseen')
  assert.equal(ok(await w.request('/api/triage/bulk',{action:'acknowledge',items:[{kind:'alert',id:own.id,revision:own.revision}],confirmedCount:1,reason:'Taking it',evidence:'',operationId:randomUUID()},w.cookie)).results[0].ok,true)
  await api('command',{type:'service',id:service,field:'pageTogether',from:(await api('state')).services.find(row=>row.id===service).pageTogether.minutes,to:null})
  console.log('PASS an alert that joins an answered outage is told to the person who answered, or pages the backup when that mail is refused')

  // Another incident that somebody merged in meanwhile was not on the page either, and that one is refused. Being given the incident is no conflict.
  await trigger('Merged into')
  await trigger('Merged from')
  const opened=(await inspect('Merged into')).incident,other=(await inspect('Merged from')).incident
  const answer=(incident,revision,status)=>api('command',{type:'transition',incident,revision,state:'acknowledged',summary:'Taking responsibility'},status)
  await api('command',{type:'merge-incidents',incident:opened.id,revision:opened.revision,sources:[{id:other.id,revision:other.revision}],reason:'Same cause'})
  await answer(opened.id,opened.revision,409)
  await ack('Merged into')
  await trigger('Given to the reader')
  const plain=(await inspect('Given to the reader')).incident
  await api('command',{type:'reassign',incident:plain.id,revision:plain.revision,member:owner,reason:'On site'})
  const mine=(await inspect('Given to the reader')).incident
  await api('command',{type:'note',incident:mine.id,revision:mine.revision,text:'The disk is full'})
  await answer(mine.id,mine.revision)
  assert.equal((await inspect('Given to the reader')).incident.state,'acknowledged')
  await tick()
  console.log('PASS an answer is refused for a merge that it did not see, and not for a note after the incident was given to its person')

  // A refusal does not change with waiting, so the backup hears the next minute instead of after 300 seconds.
  receivers.get(addresses[0]).next={status:403,accepted:false}
  await trigger('Refused first')
  await tick()
  await check('Refused first',[[1,0,'failed']])
  await advance(60)
  await check('Refused first',[[1,0,'failed'],[2,1,'sent']])
  await ack('Refused first')
  console.log('PASS a refused address does not keep the backup waiting')
  // People's own records may fill up. An alarm still arrives, still reaches the backup and can still be answered.
  await worker.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<1999) INSERT INTO oc_audit(id,ordinal,data)
    SELECT 'old-notice-'||i,1000000+i,json_object('id','old-notice-'||i,'at','2026-01-01T00:00:00.000Z','actor',?,'kind','schedule-change-notice','text',hex(zeroblob(300))) FROM n`).bind(owner).run()
  const full=await w.request('/api/command',{type:'declare',title:'A note by hand',service,severity:'info',summary:'Written by hand',alerts:[]},w.cookie)
  assert.match(full.value.error,/Workspace storage profile exceeded/,'Only new records of people are refused')
  await trigger('Full history')
  await tick()
  await advance(300)
  await check('Full history',[primary,[2,1,'sent']])
  await ack('Full history')
  // The same from the alert list.
  await trigger('Full history again')
  await tick()
  const listed=(await inspect('Full history again')).incident,choice={action:'acknowledge',items:[{id:listed.id,revision:listed.revision}],reason:'Taking it',evidence:''}
  for(const action of ['acknowledge','reassign']){
    const answer=await w.request('/api/triage/bulk',{...choice,action,operationId:randomUUID(),...(action==='reassign'?{member:owner}:{})},w.cookie)
    if(action==='acknowledge')assert.equal(ok(answer).results[0].ok,true,JSON.stringify(answer.value))
    else assert.match(answer.value.error,/Workspace storage profile exceeded/)
  }
  assert.equal((await inspect('Full history again')).incident.state,'acknowledged')
  // Readiness shows the room left, and warns before it is gone.
  const room=async()=>(await api('readiness')).signals.find(row=>row.id==='records')
  const none=await room()
  assert.deepEqual([none.state,none.values.roomLeftBytes],['failing',0])
  const spare=none.values.usedBytes-850000,rowBytes=(await worker.db.prepare("SELECT length(data)+1 AS n FROM oc_audit WHERE id='old-notice-1999'").first()).n
  await worker.db.prepare("DELETE FROM oc_audit WHERE id IN (SELECT id FROM oc_audit WHERE id LIKE 'old-notice-%' ORDER BY ordinal DESC LIMIT ?)").bind(Math.ceil(spare/rowBytes)).run()
  const little=await room()
  assert.deepEqual([little.state,little.values.percentUsed],['degraded',84])
  await worker.db.prepare("DELETE FROM oc_audit WHERE id LIKE 'old-notice-%'").run()
  assert.equal((await room()).state,'ok')
  console.log('PASS a full history refuses no alarm, no page and no acknowledgement')

  // Nor does a step in which nobody can be told, whatever the reason. Everybody after it is paged in turn.
  const policyOf = async change => {
    const {id, services, ...policy} = (await api('paging/state')).policies.find(row => row.service === service)
    await api('paging/policies', {...policy, ...change})
  }
  const cover = async (role, member, seconds = 600) => {saved = await api('schedules/rota/overrides', {revision:saved.revision, override:{id:role+'-'+saved.revision, role,
    member, start:new Date(now).toISOString(), end:new Date(now+seconds*1000).toISOString()}})}
  const casey = (await api('members', {name:'Casey Untold', role:'responder', password:randomUUID()}, 201)).id
  members.push(casey)
  addresses.push('casey@example.invalid')
  await policyOf({thirdStep:owner})
  await cover('primary', null)
  await trigger('Nobody on call')
  await tick()
  await advance(60)
  await check('Nobody on call', [[2, 1, 'sent']])
  await advance(120)
  await check('Nobody on call', [[2, 1, 'sent']]) // The backup was told and keeps the saved 180 seconds.
  await advance(60)
  await check('Nobody on call', [[2, 1, 'sent'], [3, 0, 'sent']])
  await ack('Nobody on call')
  await advance(600)
  await cover('primary', casey)
  await cover('backup', casey)
  await trigger('No rule twice')
  await tick()
  await advance(60)
  await check('No rule twice', [])
  await advance(60)
  await check('No rule twice', [[3, 0, 'sent']])
  await ack('No rule twice')
  await advance(600)
  await cover('primary', casey)
  const caseyRules = (revision, ...delays) => api('members/'+casey+'/notification-rules', {revision,
    contacts:[{id:'work', type:'email', label:'Work', address:addresses[2], countryCode:null}],
    rules:delays.map(delayMinutes => ({id:'after-'+delayMinutes, contact:'work', urgency:'high', delayMinutes}))})
  await caseyRules(0, 0)
  await trigger('Never opted in')
  await tick()
  const silent = await check('Never opted in', [[1, 2, 'skipped']])
  assert.equal(silent.pages[0].detail, 'Recipient has not opted in to this email rule')
  await advance(60)
  await check('Never opted in', [[1, 2, 'skipped'], [2, 1, 'sent']])
  await ack('Never opted in')
  // A rule still to come in the step keeps its time.
  await caseyRules(1, 0, 2)
  await trigger('Later rule')
  await tick()
  await advance(60)
  await check('Later rule', [[1, 2, 'skipped']])
  await advance(60)
  await check('Later rule', [[1, 2, 'skipped'], [1, 2, 'skipped']])
  await advance(60)
  await check('Later rule', [[1, 2, 'skipped'], [1, 2, 'skipped'], [2, 1, 'sent']])
  await ack('Later rule')
  await advance(600)
  await policyOf({thirdStep:null})
  // Nobody is backup yet, but somebody is when the saved wait ends: the wait stays, so that they are asked.
  await cover('primary', null)
  await cover('backup', null, 120)
  await trigger('Backup to come')
  await tick()
  await advance(120)
  await check('Backup to come', [])
  await advance(180)
  await check('Backup to come', [[2, 1, 'sent']])
  await ack('Backup to come')
  await advance(600)
  // A rota that asks its first person twice sends them one mail when the minute job missed both times.
  await policyOf({secondStep:'primary'})
  await trigger('Both turns missed')
  await advance(400)
  await check('Both turns missed', [[2, 0, 'sent']])
  await ack('Both turns missed')
  await policyOf({secondStep:'backup'})
  // The owner has only a text rule. An accepted text keeps the full wait, a refused one does not.
  sender = senders.both
  await w.restart()
  await w.time(now)
  const ownerRules = 'members/'+owner+'/notification-rules'
  await api(ownerRules, {revision:(await api(ownerRules)).revision, contacts:[{id:'mobile', type:'sms', label:'Account mobile', address:'', countryCode:null}],
    rules:[{id:'immediate', contact:'mobile', urgency:'high', delayMinutes:0}]})
  const texted = async name => (await inspect(name)).runs[0].pages.map(p => [p.step, members.indexOf(p.member), p.channel, p.status])
  await trigger('Text accepted')
  await tick()
  await advance(60)
  await advance(239)
  assert.deepEqual(await texted('Text accepted'), [[1, 0, 'sms', 'sent']])
  await advance(1)
  assert.deepEqual(await texted('Text accepted'), [[1, 0, 'sms', 'sent'], [2, 1, 'email', 'sent']])
  await ack('Text accepted')
  textAccepted = false
  await trigger('Text refused')
  await tick()
  assert.deepEqual(await texted('Text refused'), [[1, 0, 'sms', 'failed']])
  await advance(60)
  assert.deepEqual(await texted('Text refused'), [[1, 0, 'sms', 'failed'], [2, 1, 'email', 'sent']])
  await ack('Text refused')
  console.log('PASS a step in which nobody can be told does not keep the next person waiting')
  sender = senders.text
  await w.restart()
  await w.time(now)
  assert.equal((await w.adopt()).status, 200)
  const path = 'members/'+owner+'/notification-rules'
  await api(path, {revision:(await api(path)).revision,
    contacts:[{id:'mobile', type:'sms', label:'Account mobile', address:'', countryCode:null}],
    rules:[{id:'immediate', contact:'mobile', urgency:'high', delayMinutes:0}]})
  await trigger('Text')
  await tick()
  await reader.textRetry('Text', advance, () => texts)
  await reader.detach('Business')
  assert.equal((await w.outboundRequests()).length, receipts.length + checks + invitations + ownerTexts + texts)
}
try {
  for (const address of addresses) await listen(address)
  worker = await agentRuntime({clock:start, pagingRecorder:{
    fetch:edge, get bindings() { return {MAIL_FROM:'Oncall <app@example.invalid>', ...sender} },
  }})
  await exercise({...worker, request:worker.nativeRequest})
} finally {
  await Promise.all([...receivers.values()].map(server => new Promise(resolve => server.close(resolve))))
  await worker?.close()
}
