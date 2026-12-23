import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {accessToken, seconds, signJws} from '../src/modules/agent-door/conformance/crypto.mjs'

const scope = 'incidents:read'
const read = 'oncall.incidents.read'
const code = reply => reply.result?._meta?.['com.runeditrun/error']?.code ?? reply.body.error?.data?.code

export function incidentReader(w, inspect, secrets) {
  async function invoke(name, args, {permission=scope, bearer, denied}={}) {
    const before = (await w.outboundRequests()).length
    const reply = await w.mcp('tools/call', {name, arguments:args}, {scope:permission}, bearer, {version:'2025-11-25'})
    assert.equal((await w.outboundRequests()).length, before, 'MCP read must not call reach or send')
    const wire = JSON.stringify(reply.body)
    for (const value of [...secrets(), 'text-private', '…5189', '"5189"'].filter(Boolean)) assert.ok(!wire.includes(value), 'Sensitive data in MCP envelope')
    if (denied) {
      assert.equal(code(reply), denied)
      assert.equal(reply.result?.structuredContent, undefined)
      return
    }
    assert.equal(reply.result?.isError, false, code(reply))
    return reply.result.structuredContent
  }
  async function check(name, email, expected, distinct=expected.accepted ?? 0) {
    const {incident, alert, runs} = await inspect(name)
    const result = await invoke(read, {id:incident.id})
    assert.equal(result.data[0].id, incident.id)
    assert.equal(result.paging, email ? 'CONFIGURED' : 'OFF')
    assert.deepEqual(result.pagingConfiguration, {email, text:null})
    const evidence = result.pageEvidence
    assert.equal(evidence.incident, incident.id)
    assert.equal(evidence.recordedPages, runs[0].pages.length)
    assert.deepEqual(evidence.handoff, {accepted:0, failed:0, unknown:0, skipped:0, sending:0, retry:0, ...expected})
    assert.equal(evidence.distinctAcceptedMembers, distinct)
    assert.deepEqual(evidence.delivery, {tracking:'unavailable', confirmed:0, unknownAfterAcceptance:expected.accepted ?? 0})
    assert.equal(evidence.pages.length, evidence.recordedPages)
    const answer = incident.timeline.find(row => row.lifecycle?.to === 'acknowledged')
    const listed = (await invoke('oncall.alerts.list', {service:incident.service, limit:100})).data.alerts.find(row => row.id === alert.id)
    assert.deepEqual(listed.acknowledged, answer ? {by:answer.actor, at:answer.at} : null, 'The alert list names who answered')
    assert.deepEqual((await inspect(name)).runs, runs, 'Read changed the run or page log')
    for (const page of evidence.pages) {
      assert.equal(typeof page.reason, page.handoff === 'accepted' ? 'undefined' : 'string', 'A page that was not accepted says why')
      assert.equal(page.alert, alert.id)
      assert.equal(page.channel, 'email')
      assert.equal(page.delivery, page.handoff === 'skipped' ? 'not_applicable' : 'unknown')
      assert.ok(runs[0].pages.some(row => row.step === page.step && row.attempts === page.attempts &&
        row.updatedAt === Date.parse(page.updatedAt)))
    }
    console.log('PASS MCP', name, result.paging, email, JSON.stringify(evidence.handoff), 'confirmed', evidence.delivery.confirmed)
    return evidence
  }
  async function authority(name) {
    const {incident} = await inspect(name)
    const args = {id:incident.id}
    const list = await invoke('oncall.incidents.list', {})
    assert.equal(list.paging, 'CONFIGURED')
    assert.equal(list.pagingConfiguration.email, 'team')
    assert.ok(list.data.some(row => row.id === incident.id))
    assert.equal(list.pageEvidence, undefined)
    for (const permission of ['services:read', 'incidents:write']) {
      await invoke(read, args, {permission, denied:'insufficient_scope'})
    }
    await invoke(read, {id:randomUUID()}, {denied:'not_found'})
    for (const service of [incident.service, 'agent-foreign-service']) {
      const bearer = randomUUID()
      const created = await w.http('/api/automation/clients', {name:'Reader '+service, key:bearer, services:[service], permissions:[scope]})
      assert.equal(created.status, 201)
      await created.body.cancel()
      if (service === incident.service) assert.equal((await invoke(read, args, {bearer})).pageEvidence.handoff.accepted, 2)
      else await invoke(read, args, {bearer, denied:'not_found'})
    }
    assert.equal((await w.adopt(undefined, {paused:true})).status, 200)
    await invoke(read, args, {denied:'agents_paused'})
    assert.equal((await w.adopt()).status, 200)
    console.log('PASS MCP list configuration, read scope, missing incident, native service restriction and Pause')
  }
  async function textRetry(name, advance, calls) {
    const {incident, runs} = await inspect(name)
    const args = {id:incident.id}
    const deferred = await invoke(read, args)
    assert.deepEqual(deferred.pagingConfiguration, {email:null, text:'owner'})
    assert.equal(deferred.paging, 'CONFIGURED')
    assert.equal(deferred.pageEvidence.handoff.retry, 1)
    assert.equal(deferred.pageEvidence.pages[0].handoff, 'retry')
    assert.equal(Date.parse(deferred.pageEvidence.pages[0].retryAt), runs[0].pages[0].nextAttempt)
    assert.equal(calls(), 1)
    await advance(10)
    const {pageEvidence} = await invoke(read, args)
    assert.equal(calls(), 2)
    assert.equal(pageEvidence.recordedPages, 1)
    assert.equal(pageEvidence.handoff.accepted, 1)
    assert.equal(pageEvidence.handoff.retry, 0)
    assert.equal(pageEvidence.pages[0].channel, 'sms')
    assert.equal(pageEvidence.pages[0].attempts, 2)
    assert.equal(pageEvidence.pages[0].delivery, 'unknown')
    assert.equal(pageEvidence.delivery.confirmed, 0)
    const [page] = (await inspect(name)).runs[0].pages
    assert.equal(page.toHint, '5189')
    assert.equal(page.providerRef, 'text-private')
    console.log('PASS owner-only text retry settled to one accepted page, no delivery confirmation or receipt details')
  }

  async function detach(name) {
    const {incident} = await inspect(name)
    const {context} = w
    const {signer, person, business, origin} = context
    const bearer = await accessToken(context, {scope})
    const args = {id:incident.id}
    assert.equal((await invoke(read, args, {bearer})).pageEvidence.handoff.accepted, 2)
    const iat = seconds(context.now)
    const settings = await signJws(signer.privateKey, signer.kid, 'rer-business-settings+jwt', {
      v:1, iss:signer.issuer, aud:origin, sub:signer.installationId, business, email:person.email, owner_id:person.sub,
      jti:randomUUID(), iat, exp:iat+300, rev:2, values:{}, logo:null, team:null, detached:true,
    })
    const stopped = await w.http('/api/rer/business-settings', {settings})
    assert.equal(stopped.status, 200)
    await stopped.body.cancel()
    const before = (await w.outboundRequests()).length
    const denied = await w.tool(read, args, {}, bearer)
    assert.equal(denied.status, 401)
    assert.equal(denied.result?.structuredContent, undefined)
    assert.equal((await w.outboundRequests()).length, before)
    console.log('PASS signed Business Stop denied the same unexpired reader')
  }
  return {check, authority, textRetry, detach}
}
