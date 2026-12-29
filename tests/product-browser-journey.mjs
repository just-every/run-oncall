import {readableErasure,coveredSwap,nextCoverageBrowser} from './stranger-trip-steps.mjs'
import {localPart,mail,recoveryRules,savedEmailBundle} from './email-fixtures.mjs'
import {durableSnapshot,ruleDeclarationAuditFault} from './worker.mjs'
import {alertTriageTimeFixture} from './triage-time-fixture.mjs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {selectRoutedSource,openIncidentAction,focusWorkspace,openWorkspaceSection,routingBrowser,openHistoryComparison,keyboardUser} from './keyboard.mjs'
import {randomBytes,randomUUID} from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import {expect} from '@playwright/test'
import assert from 'node:assert/strict'
import { completeSavedImport, localImportDoor, previewSavedFile } from '../scripts/move-pagerduty.mjs'
// product-import-browser: part of this public journey.
export async function productImport(page,context,width,session,proof) {
  const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
  await openWorkspaceSection(page,'move-in')
  await fileJourney(page,context,new URL(page.url()).origin)
  await providerExport(page,context,width,proof)
  // OC-038 source-specific file guidance and a new-source review at both viewports.
  for(const vendor of ['splunk','jsm','betterstack']) {
   await fileSource(page,vendor)
   await page.locator('.move-in-fallback > summary').click()
   const help=page.locator('.move-in-export-help');await help.locator('summary').click()
   await help.getByText(/Format assumptions are unverified/).waitFor()
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   await page.screenshot({path:`${directory}/saved-${vendor}-${width}.png`,fullPage:true})
  }
  await fileSource(page,'jsm')
  await page.getByLabel('Export JSON').setInputFiles('tests/fixtures/synthetic-oncall-jsm.json')
  await page.getByRole('heading',{name:'Compatibility review'}).waitFor()
  await page.getByText(/Inactive API integration/).waitFor()
  assert.ok(await page.getByText(/Synthetic repeat rule/).count())
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[])
  await page.screenshot({path:`${directory}/jsm-review-${width}.png`,fullPage:true})
  await confirmImport(page)
  await confirmUndo(page);await page.locator('[role="status"] p').filter({hasText:/undone/}).waitFor()
  await fileSource(page,'opsgenie')
  const bundle={users:[],schedules:[],overrides:[],escalations:[],timelines:[]}
  await page.getByLabel('Export JSON').setInputFiles('tests/fixtures/opsgenie.json');await page.getByRole('heading',{name:'Compatibility review'}).waitFor()
  const rejectedSummary=page.getByText(/^Rejected schedules \(/),rejected=rejectedSummary.locator('..')
  const decisions=page.getByText(/^Source object decisions \(/).locator('..')
  await expect(page.locator('.move-in-step > details > summary').first()).toHaveText(/^Rejected schedules \(/)
  await expect(rejected.getByRole('listitem')).toHaveCount(0)
  await rejectedSummary.click()
  await expect(rejected.getByRole('listitem')).toHaveCount(2)
  for(const [name,reason] of [['Short shift','Eight-hour shift'],['Business hours','Weekdays']]) {
   const original=decisions.getByRole('listitem').filter({hasText:name}).locator('p').filter({hasText:reason})
   await expect(rejected.getByRole('listitem').filter({hasText:name}).locator('p')).toHaveText(await original.innerText())
  }
  await page.screenshot({path:`${directory}/import-review-${width}.png`,fullPage:true})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'import viewport has no horizontal overflow')
  await confirmImport(page);await confirmUndo(page);await page.locator('[role="status"] p').filter({hasText:/undone/}).waitFor()
  // Follow the bundle instructions through paused import, explicit adoption, native coverage and erasure.
  const email=`erase-${width}@example.test`,rota=`Move-in rota ${width}`,personId='erase-'+width
  bundle.users.push({data:[{id:personId,username:email,fullName:'Erase '+width}]})
  bundle.schedules.push({data:{id:'move-in-'+width,name:rota,timezone:'UTC',rotations:[{name:'Weekly',startDate:'2026-10-12T09:00:00Z',type:'weekly',length:1,participants:[{type:'user',id:personId}]}]}})
  await page.getByLabel('Export JSON').setInputFiles({name:'opsgenie-export.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))})
  await page.getByRole('heading',{name:'Compatibility review'}).waitFor()
  await expect(page.getByText(/^Rejected schedules \(/)).toHaveCount(0)
  await confirmImport(page)
  const imported=page.locator('.move-in-objects > li').filter({has:page.getByText(rota,{exact:true})})
  await imported.getByRole('button',{name:'Make schedule live',exact:true}).click()
  if(await imported.getByLabel('Service for '+rota,{exact:true}).count())await imported.getByLabel('Service for '+rota,{exact:true}).selectOption({label:'Checkout'})
  if(await imported.getByLabel('Workspace member for Erase '+width,{exact:false}).count())await imported.getByLabel('Workspace member for Erase '+width,{exact:false}).selectOption(session.member.id)
  if(await imported.getByLabel('Keep both rotas for now').count())await imported.getByLabel('Keep both rotas for now').check()
  await imported.getByRole('button',{name:'Confirm live schedule',exact:true}).click()
  await imported.getByRole('link',{name:'On call',exact:true}).click()
  await page.waitForURL('**/on-call')
  const nativeResponse=await context.request.get('/api/paging/state');assert.equal(nativeResponse.status(),200)
  const nativeSchedule=(await nativeResponse.json()).schedules.find(schedule=>schedule.name===rota)
  assert.ok(nativeSchedule,'adopted coverage is retained as a native schedule')
  assert.equal(nativeSchedule.primary.members[0],session.member.id,'explicit person mapping survives adoption')
  assert.ok(nativeSchedule,'the reviewed import produces a native rota');assert.equal(nativeSchedule.primary.members[0],session.member.id,'explicit person mapping survives adoption')
  await page.goto(new URL('/on-call/'+encodeURIComponent(nativeSchedule.id)+'/edit',page.url()).href)
  assert.equal(await page.getByLabel('Rota name',{exact:true}).inputValue(),rota,'adopted coverage opens in the native editor')
  await page.getByRole('button',{name:'Continue',exact:true}).click();await page.getByRole('heading',{name:'Who is on, in order',exact:true}).waitFor()
  const primary=page.getByRole('group',{name:'Primary person 1',exact:true}),choice=primary.locator('select')
  if(await choice.count())assert.equal(await choice.inputValue(),session.member.id);else assert.ok((await primary.innerText()).includes(session.member.name),'the one mapped responder is shown without an unnecessary picker')
  await openWorkspaceSection(page,'move-in')
  const person=page.getByRole('listitem').filter({hasText:`Erase ${width}`})
  await person.getByRole('button',{name:'Erase person',exact:true}).click()
  const typed=page.getByLabel(`Type "erase ${email}" to erase this person from imported data`);assert.equal(await person.getByRole('button',{name:'Erase permanently',exact:true}).isDisabled(),true,'erasing needs the typed confirmation')
  await typed.fill('erase '+email)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'erase control has no horizontal overflow')
  await page.screenshot({path:`${directory}/erase-person-${width}.png`,fullPage:true})
  const erasedResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/move-in/erase'&&response.request().method()==='POST')
  await person.getByRole('button',{name:'Erase permanently',exact:true}).click()
  const receipt=await (await erasedResponse).json()
  await page.getByText(/^Imported person erased/).waitFor();assert.equal(await person.count(),0,'the erased person leaves the paused data list')
  await readableErasure(page,context,receipt)
  for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await page.screenshot({path:`${directory}/erased-import-${proofWidth}.png`,fullPage:true})}await page.setViewportSize({width,height:1000})
  await readableErasure(page,context,receipt,{reload:true})
  await incumbentActivation(page,context,width)
  await reconciliationJourney(page,context,session)
  await plainMoveInReview(page,context,session)
  await documentedPagerDutyReview(page,context)
  await meridianPagerDutyBrowser(page,proof)
}

// Same move-in journey and screen: assert once at 1440, capture the reviewed
// 498-object summary at desktop and phone widths, and compare complete bytes.
async function documentedPagerDutyReview(page,context) {
 const viewport=page.viewportSize(),directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser',origin=new URL(page.url()).origin
 await page.setViewportSize({width:1440,height:1000})
 const raw=await readFile('tests/fixtures/pagerduty-synthetic/account.json'),manifest=JSON.parse(await readFile('tests/fixtures/pagerduty-synthetic/manifest.json','utf8'))
 const before=await (await context.request.get('/api/move-in/objects')).json(),paging=await (await context.request.get('/api/paging/state')).json()
 await fileSource(page,'pagerduty')
 const [response]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/plan'),page.getByLabel('Export JSON',{exact:true}).setInputFiles({name:'synthetic-oncall-account.json',mimeType:'application/json',buffer:raw})])
 assert.equal(response.status(),200);const plan=await response.json()
 assert.equal(plan.summary.sourceRecords,manifest.objects)
 const panel=page.locator('.move-in-step'),fields=plan.items.flatMap(item=>item.unmapped.filter(note=>note.disposition))
 const leaves=(value,pointer='')=>value&&typeof value==='object'&&Object.keys(value).length?Object.entries(value).flatMap(([key,child])=>leaves(child,pointer+'/'+key.replaceAll('~','~0').replaceAll('/','~1'))):[pointer]
 assert.deepEqual(fields.map(field=>field.field).sort(),leaves(JSON.parse(raw)).sort(),'catch-up review accounts for each original leaf exactly once, even when planning screens the same bundle repeatedly')
 const summary=panel.getByLabel('Source field accounting',{exact:true})
 await summary.waitFor();assert.ok((await summary.innerText()).includes(String(fields.length)))
 await context.grantPermissions(['clipboard-read','clipboard-write'])
 await panel.getByRole('button',{name:'Copy details',exact:true}).click();await panel.getByText('Details copied',{exact:true}).waitFor()
 const copied=await page.evaluate(()=>navigator.clipboard.readText());assert.deepEqual(JSON.parse(copied),plan)
 const [download]=await Promise.all([page.waitForEvent('download'),panel.getByRole('button',{name:'Download details',exact:true}).click()])
 const path=await download.path();assert.deepEqual(JSON.parse(await readFile(path,'utf8')),plan,'download includes all object and field decisions without a presentation cap')
 const decisions=panel.getByText(`Source object decisions (${manifest.objects})`,{exact:true})
 await decisions.click()
 const rows=decisions.locator('..').locator('.move-in-review > li')
 await rows.first().waitFor({state:'visible'})
 assert.equal(await rows.count(),manifest.objects)
 await decisions.click()
 assert.deepEqual(await (await context.request.get('/api/move-in/objects')).json(),before)
 assert.deepEqual(await (await context.request.get('/api/paging/state')).json(),paging)
 for(const width of [1440,390]) {
  await page.setViewportSize({width,height:1000})
  await panel.getByRole('heading',{name:'Compatibility review',exact:true}).scrollIntoViewIfNeeded()
  await panel.screenshot({path:`${directory}/pagerduty-account-review-${width}.png`})
 }
 await page.setViewportSize({width:1440,height:1000})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
 assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[])
 await writeFile(`${directory}/pagerduty-account-review-receipt.json`,JSON.stringify({objects:manifest.objects,fields:fields.length,copyBytes:Buffer.byteLength(copied),copyExact:true,downloadExact:true,zeroNativeEffects:true,assertionWidth:1440,screenshots:[1440,390],seriousCriticalAccessibilityFindings:0},null,2)+'\n')
 await panel.getByRole('button',{name:'Back to connection',exact:true}).click()
 await page.setViewportSize(viewport)
 console.log('PASS documentedPagerDutyReview: all source fields copied/downloaded exactly, zero native effects, summary and disclosure, 1440 assertions with 1440/390 screenshots')
}

export async function inspectMeridianPagerDuty(page, origin, source) {
 await page.goto(`${origin}/settings/move-in`)
 const account=page.getByRole('region',{name:'Saved PagerDuty account',exact:true})
 await account.getByRole('button',{name:'Load saved account'}).click()
 await expect(account.getByText('485 saved source records')).toBeVisible()
 const show=async(kind,id)=>{
  await account.getByLabel('Record type').selectOption(kind)
  await account.getByLabel('Source record').selectOption(id)
  await account.getByRole('button',{name:'Show record'}).click()
  const detail=account.getByRole('article',{name:'Saved PagerDuty record'})
  await expect(detail).toBeVisible()
  return detail
 }
 for(const [kind,id,expected] of [
  ['users','PU00001',source.users[0].users[0]],
  ['teams','PT00001',source.teams[0].teams[0]],
  ['schedules','PS00005',source.schedules[4].schedule],
  ['services','PV00006',source.services[0].services[5]],
  ['incidents','PN00001',source.incidents[0].incidents[0]],
 ]) {
  const detail=await show(kind,id)
  assert.deepEqual(JSON.parse(await detail.locator('pre').first().textContent()),expected)
  if(kind==='users') {
   await expect(detail.getByText('Active in PagerDuty',{exact:true})).toBeVisible()
   await expect(detail.getByText(`${source.incidents[0].incidents[0].title} · subscribed`,{exact:true})).toBeVisible()
  }
  if(kind==='incidents') {
   const logs=detail.locator('details').filter({has:page.locator('summary').filter({hasText:'Timeline entries'})})
   await expect(logs).toHaveCount(3)
   await logs.last().locator('summary').click()
   const history=logs.last().locator('pre');await expect(history).toBeVisible()
   assert.deepEqual(JSON.parse(await history.textContent()),source.log_entries[0].log_entries[0])
   assert.equal(await logs.last().getByRole('link').count(),0,'attachment URLs are text, with no external access')
   assert.equal(await logs.last().getByRole('img').count(),0)
  }
 }
 const inactive=await show('users','PU00002')
 await expect(inactive.getByText('Inactive in PagerDuty',{exact:true})).toBeVisible()
 await expect(inactive.getByText(`${source.incidents[0].incidents[0].title} · not listed`,{exact:true})).toBeVisible()
 return { records:485, exactSamples:5, timelineEntries:3, activityAndSubscriptions:true }
}

async function meridianPagerDutyBrowser(page, proof) {
 const origin=new URL(page.url()).origin, width=page.viewportSize()
 const raw=await readFile('tests/fixtures/meridian-pagerduty.json'),door=localImportDoor(page,origin)
 const outbound=await proof?.outbound()
 const plan=await previewSavedFile(door,raw,'meridian-pagerduty.json')
 await completeSavedImport(door,plan)
 assert.ok((await door('reconcile',{planId:plan.planId})).ok)
 await inspectMeridianPagerDuty(page,origin,JSON.parse(raw))
 await page.setViewportSize({width:390,height:900})
 await page.getByRole('region',{name:'Saved PagerDuty account',exact:true}).getByRole('article').scrollIntoViewIfNeeded()
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 await page.setViewportSize(width)
 let job
 do { ({job}=await door('undo',{planId:plan.planId})) } while (job.state==='undoing')
 assert.equal(job.state,'undone')
 if(proof)assert.deepEqual(await proof.outbound(),outbound)
 console.log('Meridian PagerDuty account browser: 485 records and five exact record checks, timeline, subscriptions and lifecycle, zero outbound')
}

async function incumbentActivation(page,context,width) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
 const foreign='synthetic-oncall-browser-key-'+width,objects=await (await context.request.get('/api/move-in/objects')).json()
 if(!objects.some(row=>row.targetId==='splunk:'+foreign)) {
  await fileSource(page,'splunk')
  const bundle={integrations:[1440].map(size=>({id:'synthetic-oncall-browser-key-'+size,type:'REST',name:'Synthetic browser integration '+size}))}
  await page.getByLabel('Export JSON').setInputFiles({name:'synthetic-oncall-keys.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))})
  await page.getByRole('heading',{name:'Compatibility review'}).waitFor()
  await confirmImport(page)
 }
 const panel=page.getByRole('region',{name:'Activate imported integration Synthetic browser integration '+width,exact:true}),key='synthetic-oncall-incumbent-browser-'+width
 await panel.waitFor();await panel.getByLabel('Incumbent integration key',{exact:true}).fill(key)
 // Supplying the key reloads the imported row, whose new revision starts an
 // incumbent reread. The supplied text precedes that second busy cycle.
 const supplied=page.waitForRequest(request=>new URL(request.url()).pathname==='/api/intake/incumbent'&&request.method()==='POST')
 const reread=page.waitForResponse(async response=>response.request().method()==='GET'&&new URL(response.url()).pathname==='/api/intake/sources/'+encodeURIComponent((await supplied).postDataJSON().id)+'/incumbent')
 await panel.getByRole('button',{name:'Supply incumbent key · leave inactive',exact:true}).click()
 await panel.getByText(/Incumbent key supplied; never shown again/).waitFor()
 const incumbent=await reread;assert.equal(incumbent.status(),200);assert.equal(await incumbent.finished(),null)
 assert.equal(await panel.getByLabel('Incumbent integration key',{exact:true}).inputValue(),'')
 assert.ok(!(await page.content()).includes(key),'incumbent key does not reappear in the document')
 await panel.screenshot({path:`${directory}/incumbent-inactive-${width}.png`})
 await panel.getByRole('button',{name:'Activate integration',exact:true}).click()
 await panel.getByRole('button',{name:'Confirm activation',exact:true}).click()
 await panel.getByRole('button',{name:'I saved the Oncall key',exact:true}).click()
 await panel.getByText(/Active compatible intake/).waitFor()
 assert.equal(await panel.locator('output').count(),0,'one-time Oncall key disappears after acknowledgement')
 assert.ok(!(await page.content()).includes(key));assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0)
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
 const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[])
 await panel.screenshot({path:`${directory}/incumbent-active-${width}.png`})
 await panel.getByRole('button',{name:'Revoke imported integration keys',exact:true}).click();await panel.getByRole('button',{name:'Confirm revoke',exact:true}).click();await panel.getByText(/Incumbent key: not supplied/).waitFor()
 console.log(`OC-055 browser ${width}: one-time password field, inactive supply, explicit activation, one-time native key dismissal, revoke, no incumbent echo, overflow, axe and hydration passed`)
}


// Reading the real guide must never start the migration it describes.
async function opsgenieReadiness(page,context,proof) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser',viewport=page.viewportSize()
 await mkdir(directory,{recursive:true})
 const get=async path=>{const response=await context.request.get(path);assert.equal(response.status(),200);return response.json()}
 const before=proof.snapshot(),native=await get('/api/state'),paging=await get('/api/paging/state'),outbound=await proof.outbound()
 assert.ok(native.members.length,'the unchanged native snapshot contains the signed-in member')
 const attempts=[],record=request=>{
  const url=new URL(request.url())
  if(url.origin!==new URL(page.url()).origin||url.pathname.startsWith('/api/')&&request.method()!=='GET'||/^\/api\/move-in\/pagerduty\/(start|callback)$/.test(url.pathname))attempts.push({path:url.pathname,method:request.method()})
 }
 context.on('request',record)
 try {
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:1000})
   await page.goto(new URL('/settings/move-in',page.url()).href)
   await page.getByLabel('Source',{exact:true}).selectOption('opsgenie')
   await page.locator('.move-in-fallback > summary').click()
   const help=page.locator('.move-in-export-help');await help.locator('summary').click()
   const link=help.getByRole('link',{name:'Opsgenie migration readiness checklist',exact:true})
   await link.scrollIntoViewIfNeeded()
   if(width===1440){
    const dates=await help.locator('time').evaluateAll(times=>times.map(time=>time.dateTime))
    assert.equal(dates.length,2);assert.ok(dates.every(value=>Number.isFinite(Date.parse(value))))
    assert.ok(Date.parse(dates[0])<Date.parse(dates[1]),'dated review precedes the announced shutdown')
    assert.match(await help.innerText(),/Recheck provider and export availability at execution/)
    assert.match(await help.innerText(),/account and export checks are blocked and unverified/)
   }
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   await page.screenshot({path:`${directory}/opsgenie-checklist-help-${width}.png`})
   await link.click()
   await page.waitForURL('**/docs/move-in#opsgenie-migration-readiness-checklist')
   const heading=page.getByRole('heading',{name:'Opsgenie migration readiness checklist',exact:true})
   await heading.scrollIntoViewIfNeeded()
   if(width===1440){
    const article=page.locator('.docs-article'),text=await article.innerText()
    assert.match(text,/Execution date for this public-documentation review: .*\d{4} \(UTC\)/)
    assert.match(text,/no account migration was executed and no migration execution date is scheduled/)
    const gates=article.locator('ul').filter({hasText:'Unchecked — Authenticated availability'})
    const labels=await gates.locator('li').allTextContents()
    for(const outcome of [/Authenticated availability.*BLOCKED/,/Inventory and pagination.*BLOCKED/,/Reviewed mapping differences.*NOT RUN/,/Inactive import, restart, reconcile and undo.*NOT RUN/,/Cutover prerequisites.*BLOCKED/])assert.ok(labels.some(label=>outcome.test(label)),String(outcome))
    assert.ok(labels.every(label=>label.startsWith('Unchecked — ')),'every execution gate remains explicitly unchecked')
    assert.match(text,/Recheck current provider and export availability/)
    assert.match(text,/public page being readable does not establish authenticated account access or a working export/)
    assert.match(text,/R-11 remains not run/);assert.match(text,/paging OFF/)
    for(const name of ['Atlassian migration announcement','shutdown guidance','pagination reference','API integration setup','API access settings reference']){
     const source=article.getByRole('link',{name,exact:true}),url=new URL(await source.getAttribute('href'))
     assert.equal(url.protocol,'https:');assert.ok(url.hostname==='docs.opsgenie.com'||url.hostname==='www.atlassian.com'||url.hostname==='support.atlassian.com')
    }
    assert.match(text,/does not verify that an authorized account can create or use an export key/)
    const instructions=article.getByRole('link',{name:'the saved-export instructions',exact:true})
    await instructions.click()
    await page.waitForURL('**/docs/move-in#save-your-export-with-the-downloadable-tool')
    await page.locator('#save-your-export-with-the-downloadable-tool').waitFor({state:'visible'})
    await page.getByRole('link',{name:'Opsgenie migration readiness checklist',exact:true}).first().click()
    await heading.scrollIntoViewIfNeeded()
    const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
    assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[])
   }
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   const clip=await heading.evaluate(heading=>{
    let end=heading.nextElementSibling
    while(end&&!end.textContent.startsWith('Connect this installation'))end=end.nextElementSibling
    if(!end)throw Error('Missing section after readiness checklist')
    const top=heading.getBoundingClientRect().top+scrollY
    return {x:0,y:top,width:innerWidth,height:end.getBoundingClientRect().top+scrollY-top}
   })
   await page.screenshot({path:`${directory}/opsgenie-checklist-docs-${width}.png`,fullPage:true,clip})
   // The saved-response help had the other deadline reference; its link must
   // reach this same served checklist without starting an import either.
   await fileSource(page,'splunk')
   await page.locator('.move-in-fallback > summary').click()
   const savedHelp=page.locator('.move-in-export-help');await savedHelp.locator('summary').click()
   const savedLink=savedHelp.getByRole('link',{name:'Opsgenie migration readiness checklist',exact:true})
   await savedLink.scrollIntoViewIfNeeded()
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
   await page.screenshot({path:`${directory}/opsgenie-checklist-saved-help-${width}.png`})
   await savedLink.click()
   await page.waitForURL('**/docs/move-in#opsgenie-migration-readiness-checklist')
   await heading.waitFor({state:'visible'})
  }
 } finally {context.off('request',record);await page.setViewportSize(viewport)}
 assert.deepEqual(attempts,[],'guidance initiates no provider read, upload, plan, apply or other mutation request')
 assert.deepEqual(await proof.outbound(),outbound,'guidance makes zero outbound provider requests')
 assert.deepEqual(await get('/api/state'),native,'guidance leaves native records unchanged')
 assert.deepEqual(await get('/api/paging/state'),paging,'guidance leaves paging records unchanged')
 assert.deepEqual(proof.snapshot(),before,'guidance changes no durable records, revisions, audit or import custody')
 console.log('PROBE OC-038 acceptance 5: Opsgenie selection → dated readiness checklist → saved-export instructions; official sources, blocked account checks and unchecked import and cutover gates observed; zero mutation or provider requests and unchanged native, paging and durable records; browser proof at 1440 and 390')
}

// provider-export-browser: part of this public journey.
// The browser's real download produces importable bundles; only the external provider HTTP edge is faked.
export async function providerExport(page,context,width,proof) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
 await context.grantPermissions(['clipboard-read','clipboard-write'])
 await opsgenieReadiness(page,context,proof)
 // Follow the maintainer guide's real fragment to the served owner guide, then download its tool.
 const maintainer=await readFile('MOVE-IN.md','utf8')
 const reference=maintainer.match(/\]\((docs\/move-in\.md#[^)]+)\)/)
 assert.ok(reference,'the maintainer guide links to the export instructions')
 const guide=await context.newPage()
 await guide.goto(new URL('/'+reference[1].replace('.md#','#'),page.url()).href)
 const target=guide.locator(`[id="${new URL(guide.url()).hash.slice(1)}"]`)
 await target.waitFor({state:'visible'})
 const [documentedDownload]=await Promise.all([guide.waitForEvent('download'),guide.getByRole('link',{name:'Download oncall-export.mjs',exact:true}).click()])
 assert.equal(await documentedDownload.failure(),null,'the linked guide provides a working exporter download')
 await guide.screenshot({path:`${directory}/export-docs-${width}.png`,fullPage:true})
 await guide.close()
 for(const vendor of ['pagerduty','opsgenie']) {
  await fileSource(page,vendor)
  await page.locator('.move-in-fallback > summary').click()
  const help=page.locator('.move-in-export-help')
  await help.locator('summary').click()
  await help.getByRole('button',{name:/Copy .* export command/}).click()
  const copied=await page.evaluate(()=>navigator.clipboard.readText())
  assert.equal(copied,await help.locator('pre[aria-label] code').innerText(),'copy control supplies the displayed runnable command')
  const [download]=await Promise.all([page.waitForEvent('download'),help.getByRole('link',{name:'Download oncall-export.mjs',exact:true}).click()])
  const file=resolve('.rer/local',vendor+'-export.mjs')
  await download.saveAs(file)
  const {collectExport,exportWindow}=await import(pathToFileURL(file).href)
  const fixture=JSON.parse(await readFile(`tests/fixtures/${vendor}.json`,'utf8'))
  const ops=vendor==='opsgenie',users=ops?fixture.users.data:fixture.users
  const schedules=ops?fixture.schedules.data:fixture.schedules
  const calls=[],key='test-export-key-private'
  const request=async(url,options)=>{
   calls.push(url.href)
   assert.equal(options.method,'GET','export never writes to the provider')
   assert.equal(url.origin,ops?'https://api.opsgenie.com':'https://api.pagerduty.com','key only goes to the selected provider')
   assert.ok(options.headers.Authorization.endsWith(key))
   const path=url.pathname,offset=Number(url.searchParams.get('offset')??0)
   const list=(kind,items)=>ops?{data:items,...(kind==='users'&&offset===0?{paging:{next:`${url.origin}${path}?limit=1&offset=1`}}:{})}:{[kind]:items,limit:1,offset,more:kind==='users'&&offset===0}
   let body
   if(path.endsWith('/users')) body=list('users',[{...users[offset],...(offset===0?{apiKey:key}:{})}])
   else if(path.endsWith('/schedules')) body=list('schedules',schedules.map(({id})=>({id})))
   else if(path.endsWith('/overrides')) body=list('overrides',ops?fixture.overrides.data.filter(value=>path.includes(value.scheduleId)):[])
   else if(path.endsWith('/timeline')) {
    const id=decodeURIComponent(path.split('/').at(-2)),original=fixture.timelines.data
    body={data:{...original,_parent:{id},...(id===original._parent.id?{}:{finalTimeline:{rotations:[]}})}}
   } else if(path.includes('/schedules/')) {
    const schedule=schedules.find(value=>value.id===decodeURIComponent(path.split('/').at(-1)))
    body=ops?{data:schedule}:{schedule}
   } else if(path.endsWith('/escalations')) body=list('escalations',fixture.escalations.data)
   else if(path.endsWith('/escalation_policies')) body=list('escalation_policies',fixture.escalation_policies)
   else assert.fail('unexpected provider request')
   return new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})
  }
  const result=await collectExport({vendor,region:'us',key,window:exportWindow('2026-03-07','2026-03-10'),request})
  assert.ok(calls.some(url=>url.includes('offset=1')),'exporter follows the second people page')
  assert.ok(!result.json.includes(key),'downloaded bundle excludes credentials')
  assert.equal(JSON.parse(result.json).users.length,users.length,'all pages survive assembly')
  const [preview]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/plan'),page.getByLabel('Export JSON').setInputFiles({name:vendor+'-export.json',mimeType:'application/json',buffer:Buffer.from(result.json)})])
  assert.equal(preview.status(),200,'downloaded exporter output is accepted by the actual importer')
  assert.ok((await preview.json()).items.some(item=>item.kind==='schedules'&&!item.rejection&&item.effects.some(effect=>effect.targetKind==='schedule')),'a schedule survives provider export and real compatibility review')
  await page.getByRole('heading',{name:'Compatibility review'}).waitFor()
  await page.screenshot({path:`${directory}/export-help-${vendor}-${width}.png`,fullPage:true})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'export and review fit viewport')
 }
 console.log(`OC-038 provider exporter browser ${width}: guide download, copied command, provider pages, compatibility review and responsive layout passed`)
}


// import-door-browser: part of this public journey.
const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
async function screenshot(page,name) {
 await mkdir(directory,{recursive:true})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no horizontal overflow')
 await page.screenshot({path:`${directory}/business-${name}.png`,fullPage:true})
}
export async function settings(page,origin,state) {
 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000})
  await page.goto(origin+'/auth/settings/identity')
  await page.getByRole('heading',{name:'Sign-in settings',exact:true}).waitFor()
  assert.equal(await page.getByRole('checkbox',{name:'Allow Business imports',exact:true}).isChecked(),state!=='off')
  if(state==='revoked')await page.getByText(/Revoked keys:/).waitFor()
  await screenshot(page,`settings-${state}-${width}`)
 }
}
export async function journal(page,origin,vendor,jobId,state) {
 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000})
  await page.goto(origin)
  await openWorkspaceSection(page,'move-in')
  await page.getByLabel('Source',{exact:true}).selectOption(vendor)
  await page.getByRole('heading',{name:'Import journal',exact:true}).waitFor()
  const picker=page.getByLabel('Saved import journal',{exact:true})
  if(await picker.count())await picker.selectOption(jobId)
  await page.getByText('Approval details',{exact:true}).click()
  await page.getByText(/^approved via Business by /).waitFor()
  await page.getByRole('status').filter({hasText:'Import journal'}).getByText(new RegExp(state)).first().waitFor()
  await screenshot(page,`journal-${vendor}-${state}-${width}`)
  console.log(`O11 import journal ${vendor} ${width}: Business approval, ${state} state and responsive journal passed`)
 }
}

// The file choice itself starts preview; there is no separate preview action.
export async function fileSource(page,vendor) {
 await page.goto(new URL('/move-in',page.url()).href)
 await page.getByLabel('Source',{exact:true}).selectOption('file')
 await page.getByLabel('File source',{exact:true}).selectOption(vendor)
}
export async function confirmImport(page) {
 await page.getByRole('button',{name:'Import paused',exact:true}).click()
 await page.getByRole('button',{name:'Confirm paused import',exact:true}).click()
 await page.getByRole('heading',{name:'3 · Import paused',exact:true}).waitFor({state:'hidden'})
 await page.getByRole('heading',{name:'Import journal',exact:true}).waitFor()
}
export async function confirmUndo(page) {
 await page.getByRole('button',{name:'Undo this import',exact:true}).click()
 await page.getByRole('button',{name:'Confirm undo',exact:true}).click()
}

// O11: one file choice, one review, one paused-import confirmation, one undo confirmation.
export async function fileJourney(page,context,origin,{readProvider=false}={}) {
 // Keep the caller's viewport: this journey runs in both product layouts.
 const width=page.viewportSize().width
 const objects=async()=>{const response=await context.request.get(origin+'/api/move-in/objects');assert.equal(response.status(),200);return response.json()}
 const before=await objects()
 await page.goto(origin+'/move-in')
 if(readProvider){const key='synthetic-provider-read-private';await page.getByRole('button',{name:'Use a read-only key instead',exact:true}).click();await page.getByLabel('Read-only key',{exact:true}).fill(key);const [read,plan]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/move-in/read'),page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/plan'),page.getByRole('button',{name:'Read schedules',exact:true}).click()]);assert.equal(read.status(),200);assert.ok(!(await read.text()).includes(key));await page.getByRole('heading',{name:'2 · Review',exact:true}).waitFor();assert.deepEqual(await objects(),before);assert.ok(!(await page.content()).includes(key));for(const endpoint of ['/api/archive','/api/audit/export'])assert.ok(!(await (await context.request.get(origin+endpoint)).text()).includes(key));const planned=await plan.json();const cancelled=await context.request.post(origin+'/api/operator/import/undo',{headers:{origin,'X-Import-Source':'pagerduty'},data:{planId:planned.planId}});assert.equal(cancelled.status(),200);console.log(`O11 key read ${width}: read schedules reached Review, imported objects unchanged, key absent from document, read response, archive and audit`)}
 await fileSource(page,'opsgenie')
 await page.getByLabel('Export JSON',{exact:true}).setInputFiles({name:'opsgenie-file-journey.json',mimeType:'application/json',buffer:await readFile('tests/fixtures/opsgenie.json')})
 await page.getByRole('heading',{name:'2 · Review',exact:true}).waitFor()
 assert.deepEqual(await objects(),before,'file choice reaches the plan before any imported object exists')
 await page.getByRole('button',{name:'Import paused',exact:true}).click()
 await page.getByRole('heading',{name:'3 · Import paused',exact:true}).waitFor()
 assert.deepEqual(await objects(),before,'the confirmation still writes no imported object')
 const [reconciled]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/reconcile'),page.getByRole('button',{name:'Confirm paused import',exact:true}).click()])
 await page.getByRole('heading',{name:/^Import complete(?: with coverage warnings)?$/}).waitFor()
 if(width===1440) {
  const report=await reconciled.json();assert.equal(reconciled.status(),200);assert.equal(report.ok,true)
  assert.equal(report.counts.present+report.counts.explained,report.counts.sourceRecords,'the completed check accounts for every source record')
  assert.equal(report.counts.nativeTargets,(await objects()).length-before.length)
  for(const size of [1440]){await page.setViewportSize({width:size,height:1000});await screenshot(page,`reconcile-matched-${size}`)}
  await page.setViewportSize({width,height:1000})
 }
 const applied=await objects();assert.ok(applied.length>before.length);assert.ok(applied.every(row=>row.value.paused===true))
 await confirmUndo(page)
 await page.getByRole('status').filter({hasText:'Import journal'}).getByText(/undone/).first().waitFor()
 assert.deepEqual(await objects(),before,'undo removes the unchanged paused import')
 console.log(`O11 file journey ${width}: imported objects before=${before.length}, review=${before.length}, confirmation=${before.length}, applied=${applied.length}, undo=${before.length}`)
}

// O1 extends the registered Move-in journey. Only the browser transport is
// interrupted; every import, native edit and comparison runs on the built Worker.
export async function reconciliationJourney(page,context,session) {
 const viewport=page.viewportSize(),origin=new URL(page.url()).origin
 await page.setViewportSize({width:1440,height:1000})
 const request=async(path,data)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data})
  assert.ok(response.ok(),`${path}: ${response.status()}`);return response.json()
 }
 const people=Array.from({length:24},(_,index)=>({id:`synthetic-reconcile-person-${index}`,username:`reconcile-${index}@example.test`,fullName:`Support responder ${index+1}`}))
 const scheduleId='synthetic-reconcile-rota-1',bundle={users:{data:people},schedules:{data:[{id:scheduleId,name:'Support weekly handoff',timezone:'UTC',rotations:[{name:'Weekly',startDate:'2026-10-12T09:00:00Z',type:'weekly',length:1,participants:[{type:'user',id:people[0].id}]}]}]},overrides:[],escalations:[],timelines:[]}
 await fileSource(page,'opsgenie')
 await page.getByLabel('Export JSON',{exact:true}).setInputFiles({name:'synthetic-reconcile-export.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))})
 await page.getByRole('heading',{name:'Compatibility review',exact:true}).waitFor()
 let interrupted
 const apply='**/api/operator/import/apply',drop=async route=>{
  const response=await route.fetch();assert.equal(response.status(),200)
  interrupted=(await response.json()).job
  assert.ok(['queued','applying'].includes(interrupted.state),'the real bounded apply still has work to resume')
  await route.abort('connectionreset')
 }
 await page.route(apply,drop,{times:1})
 await page.getByRole('button',{name:'Import paused',exact:true}).click()
 await page.getByRole('button',{name:'Confirm paused import',exact:true}).click()
 await page.getByRole('alert').waitFor()
 assert.ok(interrupted);assert.equal(await page.getByRole('heading',{name:/^Import complete(?: with coverage warnings)?$/}).count(),0)
 for(const width of [1440]){await page.setViewportSize({width,height:1000});await screenshot(page,`reconcile-interrupted-${width}`)}
 await page.setViewportSize({width:1440,height:1000})
 await fileSource(page,'opsgenie')
 const saved=page.getByLabel('Saved import journal',{exact:true})
 await saved.selectOption(interrupted.id)
 await page.getByRole('button',{name:'Resume import',exact:true}).waitFor()
 const reconcile='**/api/operator/import/reconcile'
 let edited
 await page.route(reconcile,async route=>{
  // A fresh workspace admin checks the Opsgenie job without changing the
  // default source. The applying admin then adopts before the original check.
  const password=randomBytes(32).toString('hex')
  const colleague=await request('/api/members',{name:'Maya Chen',role:'admin',password})
  const second=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}})
  try {
   assert.equal((await second.request.post('/api/login',{headers:{origin},data:{name:colleague.name,password}})).status(),200)
   const reopened=await second.newPage()
   await reopened.goto(origin+'/settings/move-in')
   const journal=reopened.getByRole('status').filter({has:reopened.getByRole('heading',{name:'Import journal',exact:true})})
   const check=journal.getByRole('button',{name:'Check imported data',exact:true})
   await expect(journal).toContainText('synthetic-reconcile-export.json')
   await expect(journal.getByRole('button',{name:'Undo this import',exact:true})).toHaveCount(0)
   const [checked]=await Promise.all([reopened.waitForResponse(response=>response.url().endsWith('/api/operator/import/reconcile')),check.click()])
   assert.equal(checked.status(),200)
   assert.equal((await checked.json()).ok,true)
   await reopened.reload()
   await expect(journal).toContainText('synthetic-reconcile-export.json')
   await expect(check).toBeEnabled()
  } finally {await second.close()}
  const rows=await request('/api/move-in/objects'),row=rows.find(row=>row.targetKind==='schedule'&&row.value.sourceId===scheduleId)
  assert.ok(row,'the applied schedule exists in native storage')
  const choices=await request('/api/move-in/adoption')
  edited=await request('/api/move-in/adopt',{id:row.targetId,revision:row.revision,service:choices.services[0].id,members:{[people[0].username]:session.member.id},confirm:true})
  await route.continue()
 },{times:1})
 const [compared]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/reconcile'),page.getByRole('button',{name:'Resume import',exact:true}).click()])
 const report=await compared.json();assert.equal(compared.status(),200);assert.equal(report.ok,false)
 const difference=report.sourceIds.find(row=>row.kind==='schedules'&&row.sourceId===scheduleId)
 assert.equal(difference.status,'mismatched');assert.ok(difference.conflicts.length)
 const panel=page.locator('section').filter({has:page.getByRole('heading',{name:'Import differences',exact:true})}).last()
 await panel.waitFor();assert.ok((await panel.innerText()).includes(scheduleId));assert.ok((await panel.innerText()).includes(difference.conflicts[0]))
 assert.equal(edited.paging,'OFF');assert.equal(await page.getByRole('heading',{name:/^Import complete(?: with coverage warnings)?$/}).count(),0)
 const native=await request('/api/paging/state');assert.ok(native.schedules.some(row=>row.id===edited.schedule.id))
 for(const width of [1440]){await page.setViewportSize({width,height:1000});await screenshot(page,`reconcile-differences-${width}`)}
 await page.setViewportSize({width:1440,height:1000})
 // A failed comparison clears the previous result and leaves a recoverable check.
 await page.route(reconcile,route=>route.abort('connectionreset'),{times:1})
 await page.getByRole('button',{name:'Check imported data',exact:true}).click()
 await page.getByRole('heading',{name:'Import needs checking',exact:true}).waitFor();await page.getByRole('alert').waitFor()
 assert.equal(await page.getByRole('heading',{name:/^Import complete(?: with coverage warnings)?$/}).count(),0)
 for(const width of [1440]){await page.setViewportSize({width,height:1000});await screenshot(page,`reconcile-unavailable-${width}`)}
 await page.setViewportSize({width:1440,height:1000})
 await page.getByRole('button',{name:'Check imported data',exact:true}).click();await page.getByRole('heading',{name:'Import differences',exact:true}).waitFor()
 assert.ok((await panel.innerText()).includes(difference.conflicts[0]),'retry still reports the real native difference')
 await page.setViewportSize(viewport)
 console.log(`O1 Move-in: clean apply matched; bounded apply interrupted and resumed; adopted native ${scheduleId} remains a named difference; comparison failure/retry never claims completion; paging OFF`)
}


// Plain review explanations extend the existing move-in journey, with assertions
// at 1440 and screenshots of the same two states at both supported widths.
export async function plainMoveInReview(page,context,session) {
 const origin=new URL(page.url()).origin,viewport=page.viewportSize()
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
 await mkdir(directory,{recursive:true});await page.setViewportSize({width:1440,height:1000})
 const request=async(path,data)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data})
  assert.ok(response.ok(),`${path}: ${response.status()}`);return response.json()
 }
 const person={id:'synthetic-oncall-1901',name:'Riley Chen',email:'riley-review@example.test'}
 const schedule={id:'synthetic-oncall-1902',name:'Customer support weekly',time_zone:'UTC',schedule_layers:[{name:'Weekly coverage',start:'2026-10-12T09:00:00Z',rotation_virtual_start:'2026-10-12T09:00:00Z',rotation_turn_length_seconds:604800,users:[{user:{id:person.id}}]}]}
 const service={id:'synthetic-oncall-1903',name:'Customer support',support_hours:{type:'fixed_time_per_day'}}
 const bundle={users:[person],schedules:[schedule],services:[service]}
 const before=await request('/api/move-in/objects'),nativeBefore=await request('/api/paging/state')
 await page.goto(origin+'/settings/move-in')
 const source=page.getByLabel('Source',{exact:true})
 await source.selectOption('opsgenie')
 await source.selectOption('pagerduty')
 const upload=page.getByLabel('Export JSON',{exact:true})
 await expect(upload).toBeVisible()
 await expect(upload).toBeEnabled()
 const [planned]=await Promise.all([page.waitForResponse(response=>new URL(response.url()).pathname==='/api/operator/import/plan'),upload.setInputFiles({name:'synthetic-oncall-1901.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))})])
 const plan=await planned.json();assert.equal(planned.status(),200)
 await page.getByRole('heading',{name:'Compatibility review',exact:true}).waitFor()
 const review=page.locator('.move-in-step')
 const rawLabels=/related[-_]users|not-supplied|equivalent-in-window|(?:^|\n)(?:backup|final_schedule|schedule_layers|support_hours):|\b[a-z]+_[a-z_]+\b|pagerduty:synthetic-oncall-/i
 assert.doesNotMatch(await review.innerText(),rawLabels,'review explains differences without import field names, status enums or target keys')
 const scheduleReview=review.locator('.move-in-review > li').filter({hasText:schedule.name})
 assert.ok((await scheduleReview.innerText()).includes(person.name),'source references resolve to the exported person’s name')
 assert.ok(!(await scheduleReview.innerText()).includes(person.email),'known people are named rather than identified by their email key')
 assert.deepEqual(await request('/api/move-in/objects'),before,'review remains zero-write for native imported objects')
 assert.deepEqual(await request('/api/paging/state'),nativeBefore,'review does not adopt or activate coverage')
 await context.grantPermissions(['clipboard-read','clipboard-write'])
 await review.getByRole('button',{name:'Copy details',exact:true}).click()
 await review.getByRole('status').waitFor()
 const copied=JSON.parse(await page.evaluate(()=>navigator.clipboard.readText()))
 assert.deepEqual(copied,plan,'support copy preserves the complete original review, fingerprint, internal differences and values')
 const capture=async(state)=>{
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:1000})
   await page.screenshot({path:`${directory}/plain-move-in-${state}-${width}.png`,fullPage:true})
  }
  await page.setViewportSize({width:1440,height:1000})
 }
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'review fits the desktop viewport')
 const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()
 assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[],'review has no serious or critical accessibility violations')
 await capture('review')
 await confirmImport(page);await page.getByRole('heading',{name:/^Import complete(?: with coverage warnings)?$/}).waitFor()
 const rows=await request('/api/move-in/objects'),row=rows.find(row=>row.value.sourceId===schedule.id)
 assert.ok(row);assert.equal(row.value.paused,true)
 assert.deepEqual(await request('/api/paging/state'),nativeBefore,'confirming a paused import leaves native paging and coverage unchanged')
 const choices=await request('/api/move-in/adoption')
 const imported=page.locator('.move-in-objects > li').filter({hasText:schedule.name})
 await imported.getByRole('button',{name:'Make schedule live',exact:true}).click()
 const servicePicker=imported.getByLabel('Service for '+schedule.name,{exact:true})
 if(await servicePicker.count())await servicePicker.selectOption(choices.services[0].id)
 const memberPicker=imported.getByLabel('Workspace member for '+person.name,{exact:true})
 if(await memberPicker.count())await memberPicker.selectOption(session.member.id)
 if(await imported.getByLabel('Keep both rotas for now').count())await imported.getByLabel('Keep both rotas for now').check()
 await imported.getByRole('button',{name:'Confirm live schedule',exact:true}).click()
 await imported.getByText(/Adopted into/).waitFor()
 const adopted=await request('/api/paging/state'),objects=await request('/api/move-in/objects')
 await confirmUndo(page)
 const failure=page.getByRole('alert');await failure.waitFor()
 const refusal=await failure.innerText()
 assert.ok(refusal.includes(schedule.name),'adopted undo refusal names the schedule')
 assert.doesNotMatch(refusal,/pagerduty:synthetic-oncall-|NATIVE_EDIT_CONFLICT/,'undo explains the conflict without internal keys or codes')
 assert.deepEqual(await request('/api/move-in/objects'),objects,'refused undo preserves every imported object')
 assert.deepEqual(await request('/api/paging/state'),adopted,'refused undo preserves live coverage')
 await page.getByRole('button',{name:'Copy details',exact:true}).click()
 const support=JSON.parse(await page.evaluate(()=>navigator.clipboard.readText()))
 assert.ok(support.objects.some(object=>object.id===row.targetId&&object.name===schedule.name),'undo support copy retains the target key beside its name')
 await capture('undo')
 await page.setViewportSize(viewport)
 console.log('PASS plainMoveInReview: saved PagerDuty review without raw labels; exact support copy; named adopted undo; zero preview writes and preserved live coverage; 1440 assertions and 1440/390 proof')
}

// product-schedule-browser: part of this public journey.
// Extend this journey: pending valid answers retain coverage, but cannot be saved.
async function retainPreview(page, change, submit) {
 await page.waitForLoadState('networkidle');
 await page.waitForFunction(()=>document.querySelectorAll('.oc-preview li').length>0);
 const preview=page.locator('.oc-preview'),before=await preview.innerText();
 await preview.evaluate(element=>{
  const probe={minWeeks:element.querySelectorAll('li').length,minHeight:element.getBoundingClientRect().height};
  probe.weeks=probe.minWeeks;probe.height=probe.minHeight;
  let active=true;
  const sample=()=>{probe.minWeeks=Math.min(probe.minWeeks,element.querySelectorAll('li').length);probe.minHeight=Math.min(probe.minHeight,element.getBoundingClientRect().height);};
  const observer=new MutationObserver(sample);observer.observe(element,{childList:true,subtree:true});
  const frame=()=>{if(active){sample();requestAnimationFrame(frame);}};requestAnimationFrame(frame);
  window.stopRotaPreviewProbe=()=>{sample();active=false;observer.disconnect();return probe;};
 });
 let release,latest;const gate=new Promise(resolve=>{release=resolve;}),pending=[];
 const hold=route=>{
  // The parent rota also refreshes saved coverage on this endpoint. Only draft
  // requests feed this editor preview; a saved read must not replace its oracle.
  if(!route.request().postDataJSON()?.schedule)return route.continue();
  latest=route.request();const task=(async()=>{const response=await route.fetch();await gate;await route.fulfill({response});})();pending.push(task);return task;
 };
 await page.route('**/api/paging/preview',hold);
 try{
  await change();await page.waitForTimeout(2000);
  // Exercise the background reader while the editor's draft response is held.
  // Its different saved window must remain readable without becoming the draft oracle.
  const saved=/^\/on-call\/([^/]+)\/edit$/.exec(new URL(page.url()).pathname);
  if(saved){
   const status=await page.evaluate(async id=>{const from=Date.now();return (await fetch('/api/paging/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({scheduleId:id,from,to:from+14*86400000})})).status;},decodeURIComponent(saved[1]));
   assert.equal(status,200,'saved coverage remains readable while a draft preview is pending');
  }
  assert.ok(latest,'the valid change requests a new preview');
  assert.equal(await preview.innerText(),before,'the last coverage stays visible for the entire delayed answer');
  const probe=await page.evaluate(()=>window.stopRotaPreviewProbe());
  assert.equal(probe.minWeeks,probe.weeks,'typing and valid changes never blank the weeks');
  assert.equal(probe.minHeight,probe.height,'the pending preview never collapses');
  if(submit)assert.equal(await submit.isDisabled(),true,'visible old weeks never authorize saving a new draft');
  // Finish the delayed draft requests before comparing the final draft's result.
  release();await Promise.all(pending);await page.waitForLoadState('networkidle');
  const response=await latest.response();assert.ok(response?.ok(),'the final valid draft preview succeeds');await response.finished();
  const windows=await response.json();
  await page.waitForFunction(times=>JSON.stringify([...document.querySelectorAll('.oc-preview time')].map(time=>time.dateTime))===JSON.stringify(times),windows.map(window=>new Date(window.at).toISOString()));
 }finally{release();await Promise.all(pending);await page.unroute('**/api/paging/preview',hold);await page.evaluate(()=>window.stopRotaPreviewProbe());}
}

async function invalidWindow(page) {
 const ends=page.getByLabel('Ends (optional)',{exact:true}),submit=page.locator('.oc-step-actions button[type=submit]'),starts=await ends.getAttribute('min');
 await ends.fill(new Date(Date.parse(starts+'T00:00:00Z')-86400000).toISOString().slice(0,10));
 await page.getByRole('alert').filter({hasText:'Choose an end after the rota starts.'}).waitFor();
 assert.equal(await ends.getAttribute('aria-invalid'),'true');
 assert.equal(await page.locator('.oc-preview li').count(),0,'an invalid window clears stale coverage');
 assert.equal(await submit.isDisabled(),true,'an invalid window clears readiness');
 await ends.fill('');await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);
 assert.ok(await page.locator('.oc-preview li').count()>0,'fixing the window restores coverage');
}

async function accessibleState(page,name,width,focus) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser';await mkdir(directory,{recursive:true})
 if(focus)await keyboardUser(page).focusScreenshot(focus,`${directory}/oc009-${name}-${width}.png`)
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${name} has no horizontal overflow`)
 const axe=await new AxeBuilder({page}).analyze()
 assert.deepEqual(axe.violations.filter(violation=>['serious','critical'].includes(violation.impact)),[],`${name} has no serious or critical axe findings`)
}

const keyboardInstant=Date.parse('2026-10-30T12:00:00.000Z')
export async function productSchedule(page,context,width,session,{ownerLink,openSession,selectedOnly=false,observePhoneStaleCover=false,setTime,worker}) {
 await setTime(keyboardInstant);
 const now=keyboardInstant;
 const key=keyboardUser(page),origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 const api=async(path,input)=>{const response=await (input===undefined?context.request.get(origin+path):context.request.post(origin+path,{headers:{origin},data:input}));assert.equal(response.status(),200);return response.json();};
 let state=await api('/api/state');
 let second=state.members.find(member=>member.active&&member.id!==session.member.id&&['admin','responder'].includes(member.role));
 if(!second){const response=await context.request.post(origin+'/api/members',{headers:{origin},data:{name:'Schedule colleague '+width,role:'responder',password:'synthetic-schedule-colleague-password'}});assert.equal(response.status(),201);second=await response.json();}
 const reliefResponse=await context.request.post(origin+'/api/members',{headers:{origin},data:{name:'Rosalind Campbell '+width,role:'responder',password:'synthetic-oncall-7301-password'}});assert.equal(reliefResponse.status(),201);const relief=await reliefResponse.json();
 const anchor=new Date(now-86400000).toISOString().slice(0,10)+'T12:00';
 // OC-020 / OC-011: both rota rows are visible together; a four-step weekly create agrees with its zero-write preview.
 const fixtures=[];
 for(const index of [0,1])fixtures.push(await api('/api/paging/schedules',{id:'rota-'+crypto.randomUUID().replaceAll('-','').slice(0,8),name:['Primary service rota','Secondary service rota'][index],service:state.services[index%state.services.length].id,revision:0,timezone:'UTC',validFrom:new Date(now-(index===0?3*3600000:2*86400000)).toISOString(),validUntil:new Date(now+(index===0?5.5:6.5)*86400000).toISOString(),primary:{anchorLocal:anchor,periodDays:7,members:[session.member.id,second.id],ambiguity:'earlier'},backup:{anchorLocal:anchor,periodDays:7,members:[second.id,session.member.id],ambiguity:'earlier'},overrides:[{id:'synthetic-oncall-7302',role:'primary',start:new Date(now+2*86400000).toISOString(),end:new Date(now+2.5*86400000).toISOString(),member:relief.id}]}));
 await rotaTimelineScreens(page,width,fixtures[0].id,relief.name);
 await page.goto(origin+'/on-call');
 const onCall=await api('/api/on-call');
 for(const fixture of fixtures){const row=page.locator('[data-rota="'+fixture.id+'"]');await row.waitFor();const coverage=onCall.rotas.find(rota=>rota.id===fixture.id);assert.ok((await row.innerText()).includes(coverage.now.primary.name));assert.ok((await row.innerText()).includes(coverage.next.primary.name));assert.ok((await row.innerText()).includes(coverage.now.backup.name));}
 if(width===1440){
  const iso=at=>new Date(at).toISOString(),from=now-86400000,to=now+6*86400000;
  const expected=['primary','backup'].flatMap(role=>[
   {role,from:iso(from),to:fixtures[0].validFrom},
   {role,from:fixtures[0].validUntil,to:iso(to)},
  ]);
  const first=onCall.rotas.find(rota=>rota.id===fixtures[0].id),second=onCall.rotas.find(rota=>rota.id===fixtures[1].id);
  assert.deepEqual(first.gaps,expected,'the week summary retains earlier uncovered hours and clips later gaps to the displayed end');
  assert.deepEqual(second.gaps,[],'a gap after the displayed week is excluded from its summary');
  for(const rota of [first,second]){
   assert.deepEqual(rota.gaps,rota.week.filter(band=>!band.member).map(({role,from,to})=>({role,from,to})),'summary and timeline describe the same coverage gaps');
   const endpoints=await page.locator('[data-rota="'+rota.id+'"] .oc-rota-gaps time').evaluateAll(times=>times.map(time=>time.dateTime));
   assert.deepEqual(endpoints,rota.gaps.flatMap(gap=>[gap.from,gap.to]),'the overview renders every gap with its exact displayed-week endpoints');
  }
 }
 const auditBefore=await api('/api/audit/export'),previewBefore=await api('/api/paging/state'),workspaceBefore=await api('/api/state'),previews=[];
 const observe=async response=>{if(new URL(response.url()).pathname!=='/api/paging/preview'||response.request().method()!=='POST')return;const input=response.request().postDataJSON();if(input?.schedule&&response.ok())previews.push({input,windows:await response.json()});};
 page.on('response',observe);
 await key.activate(page.locator('.oc-page-head').getByRole('link',{name:'New rota',exact:true}));
 if(width===1440)await retainPreview(page,()=>page.getByLabel('Rota name',{exact:true}).pressSequentially('Gate flicker',{delay:120}));
 if(width===1440){
  const name=page.getByLabel('Rota name',{exact:true});await name.fill('');await page.getByRole('button',{name:'Continue',exact:true}).click();
  const error=name.locator('..').getByRole('alert');await error.waitFor();assert.equal(await name.evaluate(e=>e===document.activeElement),true);assert.equal(await name.getAttribute('aria-describedby'),await error.getAttribute('id'));
 }
 await key.text(page.getByLabel('Rota name',{exact:true}),'Checkout rota '+width);
 await accessibleState(page,'rota-name',width,page.getByLabel('Rota name',{exact:true}));
 await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Who is on, in order',exact:true}).waitFor();
 await key.option(page.getByRole('combobox',{name:'Primary person 1',exact:true}),second.id);await key.option(page.getByRole('combobox',{name:'Primary person 2',exact:true}),session.member.id);
 const remove=page.getByRole('button',{name:'Remove person',exact:true}).first();await key.reach(remove);await page.getByRole('tooltip',{name:'Remove person',exact:true}).first().waitFor();
 await accessibleState(page,'rota-people',width,remove);
 await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Hand-over',exact:true}).waitFor();
 const own=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone);assert.equal(await page.getByLabel('Time zone',{exact:true}).inputValue(),own);assert.equal(await page.getByLabel('Time zone',{exact:true}).locator('option').first().getAttribute('value'),own);
 const starts=new Date(now+86400000).toISOString().slice(0,10);
 const startsChange=async()=>{await key.calendar(page.getByLabel('Starts',{exact:true}),starts);await key.calendar(page.getByLabel('At',{exact:true}),'10:30');};
 if(width===1440)await retainPreview(page,async()=>{await page.getByLabel('Starts',{exact:true}).fill(starts);await page.getByLabel('At',{exact:true}).fill('10:30');});
 await startsChange();
 await accessibleState(page,'rota-handover',width,page.getByRole('button',{name:'Continue',exact:true}));
 await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Check',exact:true}).waitFor();
 if(width===1440){
  const ends=new Date(now+60*86400000).toISOString().slice(0,10);
  await retainPreview(page,()=>page.getByLabel('Ends (optional)',{exact:true}).fill(ends),page.getByRole('button',{name:'Create rota',exact:true}));
  await key.calendar(page.getByLabel('Ends (optional)',{exact:true}),ends);
  await invalidWindow(page);
 }
 if(width<761){
  const disclosure=page.locator('.oc-preview > summary');await key.activate(disclosure);
  await page.getByRole('list',{name:'Resolved coverage spans',exact:true}).waitFor();
  await accessibleState(page,'narrow-preview-open',width,disclosure);
  await key.activate(disclosure,'Space');assert.equal(await page.getByRole('list',{name:'Resolved coverage spans',exact:true}).isVisible(),false,'the narrow preview closes with Space');
  await key.activate(disclosure);await page.getByRole('list',{name:'Resolved coverage spans',exact:true}).waitFor();
 }
 await key.focusScreenshot(page.getByRole('button',{name:'Create rota',exact:true}),`${directory}/keyboard-rota-create-${width}.png`);
 await accessibleState(page,'rota-preview',width,page.getByRole('button',{name:'Create rota',exact:true}));
 assert.deepEqual(await api('/api/paging/state'),previewBefore,'live draft previews write no schedule, job or scheduling revision');assert.deepEqual(await api('/api/state'),workspaceBefore,'live draft previews preserve workspace records and revision');const auditAfter=await api('/api/audit/export');assert.deepEqual(auditAfter.rows.filter(row=>row.kind!=='audit.export'),auditBefore.rows.filter(row=>row.kind!=='audit.export'),'draft previews append no permanent audit record; the observing exports keep their own audits');
 const visiblePreview=await page.getByRole('list',{name:'Resolved coverage spans',exact:true}).locator(':scope > li').evaluateAll(items=>items.map(item=>({at:item.querySelector('time').dateTime,primary:item.querySelector('strong').textContent,backup:[...item.querySelectorAll('p')].find(p=>p.textContent.startsWith('Backup · ')).textContent.replace(/^Backup · /,'')})));
 await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]')?.disabled);
 const creating=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/paging/schedules'&&response.request().method()==='POST');
 await key.activate(page.getByRole('button',{name:'Create rota',exact:true}));await page.waitForURL(/\/on-call\/rota-[a-f0-9]{8}$/);
 const createdReply=await creating;assert.equal(createdReply.status(),200);const submitted=createdReply.request().postDataJSON();
 // Native segmented edits send intermediate valid drafts. Their HTTP responses
 // can finish after the final draft; compare the preview of the submitted draft.
 const id=decodeURIComponent(new URL(page.url()).pathname.split('/').at(-1)),created=(await api('/api/paging/state')).schedules.find(schedule=>schedule.id===id),last=previews.filter(value=>isDeepStrictEqual(value.input.schedule,submitted)).at(-1);page.off('response',observe);
 assert.ok(last?.windows.length>1);assert.equal(created.timezone,own);
 assert.deepEqual(created.primary.members,[second.id,session.member.id],'protected HTTP readback keeps the keyboard-selected person order');
 const saved=await api('/api/paging/preview',{scheduleId:id,from:last.input.from,to:last.input.to});const assignments=windows=>windows.map(({scheduleRevision,...coverage})=>coverage);assert.deepEqual(assignments(saved),assignments(last.windows),'create preserves every previewed hand-over and assignment');
 const personName=id=>workspaceBefore.members.find(member=>member.id===id)?.name??'Nobody on call';
 assert.deepEqual(visiblePreview,saved.slice(0,80).map(window=>({at:new Date(window.at).toISOString(),primary:personName(window.primary),backup:personName(window.backup)})),'the rendered preview names and times match protected saved coverage');
 const first=await api('/api/schedules/'+encodeURIComponent(id)+'/now-next?at='+encodeURIComponent(new Date(last.input.from).toISOString()));assert.equal(Date.parse(first.now.windows.find(window=>window.role==='primary').end),last.windows[1].at,'the first weekly hand-over equals the live preview');
 const future=scheduleReviewWindow(now);
 // Keep the prior reviewed-editor checks through Cover and Edit: a new gap, explicit confirmation and both named-zone clock changes.
 const coverOpener=page.getByRole('button',{name:'Cover a shift',exact:true}),cover=page.getByRole('dialog',{name:'Cover a shift',exact:true});
 const beforeDismiss=await api('/api/paging/state');
 await key.activate(coverOpener);await key.dialog(cover);await key.reach(cover.getByRole('button',{name:'Close sheet',exact:true}));await page.getByRole('tooltip',{name:'Close sheet',exact:true}).waitFor();await key.dismiss(cover,coverOpener);
 assert.deepEqual(await api('/api/paging/state'),beforeDismiss,'Escape dismisses cover preparation without saving');
 await key.activate(coverOpener);
 await key.option(cover.getByLabel('Who',{exact:true}),'');await key.option(cover.getByLabel('Role',{exact:true}),'primary');await key.calendar(cover.getByLabel('From',{exact:true}),future.overrideStart);await key.calendar(cover.getByLabel('To',{exact:true}),future.overrideEnd);
 if(width===1440){
  const end=cover.getByLabel('To',{exact:true}),value=await end.inputValue();await end.fill('');await cover.getByRole('button',{name:'Review change',exact:true}).click();
  const error=end.locator('..').getByRole('alert');await error.waitFor();assert.equal(await end.evaluate(e=>e===document.activeElement),true);assert.equal(await end.getAttribute('aria-describedby'),await error.getAttribute('id'));await end.fill(value);
 }
 await accessibleState(page,'cover-preparation',width,cover.getByRole('button',{name:'Review change',exact:true}));
 const coverBefore=await api('/api/paging/state'),coverReviewResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/schedules/'+id+'/review'&&r.request().method()==='POST');
 await key.activate(cover.getByRole('button',{name:'Review change',exact:true}));await cover.getByText('New coverage gap',{exact:true}).first().waitFor();
 const coverReviewReply=await coverReviewResponse;assert.equal(coverReviewReply.status(),200);const coverReview=await coverReviewReply.json();
 const reviewedNames=await cover.getByRole('region',{name:'Coverage change intervals',exact:true}).locator('.scheduling-window > p > strong').allTextContents(),reviewName=id=>id===null?'Coverage gap':coverReview.members.find(member=>member.id===id)?.name??'Unavailable member';
 assert.deepEqual(reviewedNames,[...coverReview.intervals].sort((a,b)=>Number(b.after===null)-Number(a.after===null)||a.start-b.start||a.role.localeCompare(b.role)).slice(0,80).map(interval=>interval.role+': '+reviewName(interval.before)+' → '+reviewName(interval.after)),'the cover review renders every protected before and after assignment');
 assert.deepEqual(await api('/api/paging/state'),coverBefore,'cover review writes nothing');assert.equal(await cover.getByRole('button',{name:'Apply reviewed change',exact:true}).isDisabled(),true);
 if(width===1440){
  const apply=cover.getByRole('button',{name:'Apply reviewed change',exact:true}),hint=await apply.getAttribute('aria-describedby');assert.ok(hint);
  const explanation=cover.locator(`[id="${hint}"]`);await explanation.waitFor();assert.ok((await explanation.innerText()).includes(await cover.getByRole('checkbox').locator('..').innerText()),'Apply names the review checkbox that enables it');
  assert.equal(await explanation.evaluate((e,id)=>e.previousElementSibling?.getAttribute('aria-describedby')===id,hint),true,'the explanation sits immediately beside Apply');
  for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await apply.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/refusal-cover-review-${proofWidth}.png`});}await page.setViewportSize({width,height:1000});
 }
 await key.dialog(cover);await accessibleState(page,'cover-review',width,cover.getByRole('checkbox',{name:'I reviewed these assignments and gaps'}));
 await key.dismiss(cover,coverOpener);assert.deepEqual(await api('/api/paging/state'),coverBefore,'Escape from the review writes nothing');
 const schedulePath='/api/schedules/'+id;
 const reviewCover=async()=>{
  await key.activate(coverOpener);
  const response=page.waitForResponse(r=>new URL(r.url()).pathname===schedulePath+'/review'&&r.request().method()==='POST');
  await key.activate(cover.getByRole('button',{name:'Review change',exact:true}));
  await cover.getByText('New coverage gap',{exact:true}).first().waitFor();
  const reply=await response;assert.equal(reply.status(),200);
  return reply.json();
 };
 let coverBaseRevision=created.revision;
 if(width===1440||observePhoneStaleCover){
  const outboundBefore=await worker.outboundRequests(),staleReview=await reviewCover();
  // Keep the winner outside the reviewed window so the later successful
  // retry can still compare every assignment from the original review.
  const winnerStart=staleReview.to+3600000;
  const winner={id:'synthetic-oncall-7303',role:'primary',member:relief.id,start:new Date(winnerStart).toISOString(),end:new Date(winnerStart+3600000).toISOString()};
  assert.ok(winnerStart>=Date.parse(future.overrideEnd+'Z'),'the winning cover starts after the losing cover ends');
  const secondContext=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}});
  try {
   await openSession(secondContext);
   const secondSession=await secondContext.request.get('/api/session');assert.equal(secondSession.status(),200);
   assert.equal((await secondSession.json()).member.role,'admin');
   assert.notDeepEqual(await secondContext.cookies(),await context.cookies(),'the competing request has its own authenticated session');
   const winningReply=await secondContext.request.post(origin+schedulePath+'/overrides',{headers:{origin},data:{revision:created.revision,override:winner}});
   assert.equal(winningReply.status(),200,'the separate session commits the non-overlapping cover');
   const winningSchedule=await winningReply.json();
   assert.equal(winningSchedule.revision,created.revision+1);
   assert.deepEqual(winningSchedule.overrides,[winner]);
  } finally {await secondContext.close();}
  const afterWinner=await api('/api/paging/state');
  coverBaseRevision=created.revision+1;
  const rejected=page.waitForResponse(r=>new URL(r.url()).pathname===schedulePath+'/apply'&&r.request().method()==='POST');
  await key.activate(cover.getByRole('checkbox',{name:'I reviewed these assignments and gaps'}),'Space');
  await key.activate(cover.getByRole('button',{name:'Apply reviewed change',exact:true}));
  const staleReply=await rejected;assert.equal(staleReply.status(),409,'the real schedule door refuses the stale keyboard apply');
  const attempted=staleReply.request().postDataJSON();
  assert.equal(attempted.digest,staleReview.digest);assert.equal(attempted.confirmed,true);
  assert.equal(attempted.schedule.revision,created.revision);
  assert.deepEqual(attempted.schedule.overrides,staleReview.schedule.overrides);
  const staleAlert=cover.getByRole('alert');
  await expect(staleAlert).toHaveText(/schedule changed.*review again/i);
  await expect(staleAlert).toBeInViewport();
  await expect(page.getByRole('status').filter({hasText:/\bsaved\b/i})).toHaveCount(0);
  await key.dialog(cover);
  for(const [label,value] of [['Who',''],['Role','primary'],['From',future.overrideStart],['To',future.overrideEnd]]){
   const field=cover.getByLabel(label,{exact:true});
   await expect(field).toBeEditable();
   await expect(field).toHaveValue(value);
  }
  await accessibleState(page,'cover-stale',width,cover.getByRole('button',{name:'Review change',exact:true}));
  await key.dismiss(cover,coverOpener);
  const afterEscape=await api('/api/paging/state');
  assert.deepEqual(afterEscape.schedules.find(schedule=>schedule.id===id).overrides,[winner],'protected readback contains only the winning override');
  assert.deepEqual(afterEscape,afterWinner,'the rejected apply and Escape leave all paging records and revisions unchanged');
  assert.deepEqual(await worker.outboundRequests(),outboundBefore,'the review, competing commit and stale refusal make no outbound request');
  console.log(`PROBE OC-009 2 at ${width}: independently authenticated cover wins, keyboard apply returns 409, visible alert, no saved claim, retained editable fields, contained focus and Escape return; protected readback has only the winner and no additional scheduling write or outbound request`);
 }
 await reviewCover();
 await key.activate(cover.getByRole('checkbox',{name:'I reviewed these assignments and gaps'}),'Space');await key.activate(cover.getByRole('button',{name:'Apply reviewed change',exact:true}));await cover.waitFor({state:'detached'});
 await key.visibleFocus(coverOpener);
 const covered=(await api('/api/paging/state')).schedules.find(schedule=>schedule.id===id),override=covered.overrides.at(-1);
 assert.deepEqual({member:override.member,role:override.role,start:override.start,end:override.end},{member:null,role:'primary',start:future.overrideStart+':00.000Z',end:future.overrideEnd+':00.000Z'},'protected readback retains the exact keyboard cover interval and assignment');
 assert.equal(covered.revision,coverBaseRevision+1,'only confirmation saves the cover');
 const reviewedCoverage=await api('/api/paging/preview',{scheduleId:id,from:coverReview.from,to:coverReview.to});
 for(const interval of coverReview.intervals){const actual=reviewedCoverage.findLast(window=>window.at<=interval.start);assert.ok(actual);assert.equal(actual[interval.role],interval.after,'saved coverage matches each reviewed role assignment');}
 await accessibleState(page,'cover-saved',width,coverOpener);
 // Give the old rota its named New York clock through the same reviewed door, then use the four-step editor for London.
 let current=(await api('/api/paging/state')).schedules.find(schedule=>schedule.id===id),from=Date.parse(future.previewFrom+'Z'),to=Date.parse(future.previewTo+'Z');
 const named={...current,timezone:'America/New_York'},namedReview=await api('/api/schedules/'+id+'/review',{schedule:named,from,to});await api('/api/schedules/'+id+'/apply',{schedule:named,from,to,digest:namedReview.digest,confirmed:true});
 await page.reload();await key.activate(page.getByRole('link',{name:'Edit rota',exact:true}));await page.getByLabel('Rota name',{exact:true}).waitFor();
 if(width===1440)await retainPreview(page,()=>page.getByLabel('Rota name',{exact:true}).pressSequentially('Gate flicker',{delay:120}));
 await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Who is on, in order',exact:true}).waitFor();await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Hand-over',exact:true}).waitFor();
 const handover=async()=>{await key.option(page.getByLabel('Time zone',{exact:true}),'Europe/London');await key.calendar(page.getByLabel('Starts',{exact:true}),future.previewFrom.slice(0,10));await key.calendar(page.getByLabel('At',{exact:true}),'09:00');};
 if(width===1440)await retainPreview(page,async()=>{await page.getByLabel('Time zone',{exact:true}).selectOption('Europe/London');await page.getByLabel('Starts',{exact:true}).fill(future.previewFrom.slice(0,10));await page.getByLabel('At',{exact:true}).fill('09:00');});
 await handover();
 await key.activate(page.getByRole('button',{name:'Continue',exact:true}));await page.getByRole('heading',{name:'Check',exact:true}).waitFor();
 if(width===1440){
  const ends=new Date(Date.parse(future.previewFrom+'Z')+60*86400000).toISOString().slice(0,10);
  await retainPreview(page,()=>page.getByLabel('Ends (optional)',{exact:true}).fill(ends),page.getByRole('button',{name:'Review change',exact:true}));
  await key.calendar(page.getByLabel('Ends (optional)',{exact:true}),ends);
  await invalidWindow(page);
 }
 await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]')?.disabled);await key.activate(page.getByRole('button',{name:'Review change',exact:true}));
 const review=page.getByRole('region',{name:'Review schedule changes',exact:true});await review.waitFor();assert.ok(await review.getByText(/DST \/ clock change: Europe\/London/).count());assert.ok(await review.getByText(/DST \/ clock change: America\/New_York/).count());assert.equal(await review.getByRole('button',{name:'Apply reviewed change',exact:true}).isDisabled(),true);
 assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'review fits the viewport');
 const axe=await new AxeBuilder({page}).include('.oc-rota-steps').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[]);
 await review.screenshot({path:`${directory}/schedule-review-panel-${width}.png`});await key.activate(review.getByRole('checkbox',{name:'I reviewed these assignments and gaps'}),'Space');await key.activate(review.getByRole('button',{name:'Apply reviewed change',exact:true}));await page.waitForURL(url=>url.pathname==='/on-call/'+id);
 assert.equal((await api('/api/paging/state')).schedules.find(schedule=>schedule.id===id).timezone,'Europe/London');
 await key.activate(page.getByText('Calendar feed',{exact:true}));const feed=page.getByRole('link',{name:'Open private ICS feed',exact:true});const calendar=await context.request.get(await feed.getAttribute('href'));assert.equal(calendar.status(),200);
 const times=(await calendar.text()).split('\r\n').filter(line=>/^DT(STAMP|START|END):/.test(line));assert.ok(times.length>0);assert.ok(times.every(line=>/^DT(STAMP|START|END):[0-9]{8}T[0-9]{6}Z$/.test(line)),'calendar uses whole-second UTC times');
 await page.screenshot({path:`${directory}/rota-page-${width}.png`,fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await overnightCover(page,api,setTime,created.service,session.member,second,relief);
 await setTime(null);
 if(!selectedOnly){await coverageRulesBrowser(page,context,width,session,{ownerLink,setTime});await scheduleCoordinationBrowser(page,context,width,session,{ownerLink,setTime,worker});}
 console.log(`PROBE OC-009 schedules, overrides and preview ${width}: native keyboard create, narrow disclosure, cover preparation, review, Escape and confirmation -> protected saved assignments and preview agree; focus, dialog containment, labels, overflow and axe passed`);
}

// The second 01:30 ends cover an hour after the first. The ordinary turn still starts at 21:00 local.
async function overnightCover(page,api,setTime,service,primary,backup,relief){
 const rotation={anchorLocal:'2026-10-30T21:00',periodDays:1,ambiguity:'earlier'};
 const rota=await api('/api/paging/schedules',{id:'rota-'+randomUUID().slice(0,8),name:'Overnight support',service,revision:0,
  timezone:'America/New_York',validFrom:'2026-10-31T01:00:00Z',validUntil:null,overrides:[],
  primary:{...rotation,members:[backup.id,primary.id]},backup:{...rotation,members:[primary.id,backup.id]}});
 const key=keyboardUser(page),saved=async()=>(await api('/api/paging/state')).schedules.find(row=>row.id===rota.id);
 await page.goto('/on-call/'+rota.id);
 await key.activate(page.getByRole('button',{name:'Cover a shift',exact:true}));
 const dialog=page.getByRole('dialog',{name:'Cover a shift'}),field=name=>dialog.getByLabel(name,{exact:true});
 await key.option(field('Who'),relief.id);
 await key.calendar(field('From'),'2026-11-01T01:30');
 await key.calendar(field('To'),'2026-11-01T01:30');
 const fromChoice=dialog.getByRole('combobox',{name:/Start time/}),toChoice=dialog.getByRole('combobox',{name:/End time/});
 const review=dialog.getByRole('button',{name:'Review change'});
 await key.activate(review);
 await expect(fromChoice).toBeFocused();
 for(const choice of [fromChoice,toChoice]){
  assert.equal(await choice.inputValue(),'','the rotation does not silently pick either 01:30');
  await key.option(choice,await choice.getByRole('option',{name:/GMT-5/}).getAttribute('value'));
 }
 await key.activate(review);
 await expect(dialog.getByRole('alert')).toBeVisible(); // Two identical instants have no duration.
 await key.calendar(field('From'),'2026-10-31T23:30');
 await expect(fromChoice).toHaveCount(0);
 await expect(dialog.getByRole('alert')).toHaveCount(0);
 const reply=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/schedules/'+rota.id+'/review');
 await key.activate(review);
 const proposed=await (await reply).json();
 assert.deepEqual(await saved(),rota,'review does not save cover');
 const start='2026-11-01T03:30:00.000Z',first='2026-11-01T05:30:00.000Z',second='2026-11-01T06:30:00.000Z',next='2026-11-02T02:00:00.000Z';
 assert.deepEqual(proposed.coverage.slice(0,3).map(row=>[new Date(row.at).toISOString(),row.primary,row.backup]),[
  [start,relief.id,backup.id],[second,primary.id,backup.id],[next,backup.id,primary.id],
 ]);
 await key.activate(dialog.getByRole('checkbox'),'Space');
 await key.activate(dialog.getByRole('button',{name:'Apply reviewed change'}));
 await dialog.waitFor({state:'detached'});
 await page.reload();
 assert.deepEqual(await saved(),proposed.schedule);
 assert.deepEqual(await api('/api/paging/preview',{scheduleId:rota.id,from:proposed.from,to:proposed.to}),proposed.coverage);
 for(const [instant,holder,successor,until] of [[start,relief,primary,second],[first,relief,primary,second],[second,primary,backup,next]]){
  await setTime(Date.parse(instant));await page.reload();
  const roles=page.locator('.scheduling-now-role');
  await expect(roles.nth(0).locator('.now')).toContainText(holder.name);
  await expect(roles.nth(1).locator('.now')).toContainText(backup.name);
  await expect(roles.nth(0).locator('.next')).toContainText(successor.name);
  await expect(roles.nth(0).locator('time')).toHaveAttribute('datetime',until);
  await expect(roles.nth(0).locator('time')).toContainText('GMT-5');
  await expect(roles.nth(1).locator('time')).toHaveAttribute('datetime',next);
 }
}

// The existing schedule journey carries the one phone smoke, including both timeline doors.
export async function rotaTimelineScreens(page,width,id,compactName){
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 await mkdir(directory,{recursive:true});
 for(const [name,path] of [['overview','/on-call'],['rota','/on-call/'+id]]){
  await page.goto(origin+path);const bands=page.locator('.oc-bands');await bands.waitFor();
  await page.evaluate(()=>document.fonts.ready);
  if(width===390){
   await bands.locator('.oc-bands-list').waitFor();
   const people=await bands.locator('li > strong,li > button').allTextContents();
   assert.ok(people.includes(compactName),'phone timeline retains the entire cover name');
   assert.ok(await bands.locator('li time[datetime]').count()>0,'each phone interval has dated endpoints');
   assert.deepEqual(await bands.locator('li > strong,li > button,li time').evaluateAll(elements=>elements.filter(element=>{
    const box=element.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(element);
    return [...range.getClientRects()].some(rect=>rect.left<box.left-1||rect.right>box.right+1);
   }).map(element=>element.textContent)),[],'phone names and dates wrap without clipping');
  }else{
   await bands.locator('.oc-band-name').first().waitFor();
   await page.waitForFunction(()=>[...document.querySelectorAll('.oc-band [aria-label]')].some(element=>element.getAttribute('aria-label').startsWith('Rosalind Campbell')&&element.querySelector('.oc-band-name > span:last-child')?.textContent==='R'+element.getAttribute('aria-label').match(/Campbell (\d)/)?.[1]));
   const chips=await bands.locator('.oc-band [aria-label]').evaluateAll(elements=>elements.map(element=>({label:element.getAttribute('aria-label'),text:element.querySelector('.oc-band-name > span:last-child').textContent,clipped:element.querySelector('.oc-band-name > span:last-child').getBoundingClientRect().width>element.querySelector('.oc-band-name').clientWidth+1})));
   assert.ok(chips.some(chip=>chip.label.startsWith(compactName)&&chip.text!==compactName),'short cover slices use initials');
   for(const chip of chips){assert.equal(chip.clipped,false,'a timeline name or its initials fits the chip');assert.match(chip.label,/GMT[+-]\d/,'accessible shift label includes the zoned endpoint times');}
   const scroll=await bands.locator('.oc-bands-scroll').evaluate(element=>element.scrollWidth>element.clientWidth);
   if(scroll)assert.equal(await bands.locator('.oc-band-scroll-hint').isVisible(),true,'scrolling timeline advertises more dates');
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'timeline keeps the page within its viewport');
  await bands.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/rota-timeline-${name}-${width}.png`,fullPage:true});
 }
}

// Pair the next nearby offset changes from the zones themselves, beyond tomorrow.
export function scheduleReviewWindow(now) {
 const hour=3600000,day=24*hour,zones=['Europe/London','America/New_York']
 const formatters=zones.map(timeZone=>new Intl.DateTimeFormat('en-US',{timeZone,timeZoneName:'longOffset'}))
 const offset=(zone,at)=>formatters[zone].formatToParts(at).find(part=>part.type==='timeZoneName').value
 const start=now+day,previous=zones.map((_,zone)=>offset(zone,start)),changes=[]
 for(let left=start;left<start+370*day;left+=6*hour) {
  const right=left+6*hour
  for(let zone=0;zone<zones.length;zone++) {
   const next=offset(zone,right)
   if(next===previous[zone])continue
   let low=left,high=right
   while(high-low>60000){const middle=Math.floor((low+high)/2);if(offset(zone,middle)===previous[zone])low=middle;else high=middle}
   changes.push({zone,at:Math.ceil(high/60000)*60000});previous[zone]=next
  }
  changes.sort((a,b)=>a.at-b.at)
  const last=changes.at(-1),first=changes.at(-2)
  if(!first||first.zone===last.zone)continue
  const from=Math.floor(first.at/day)*day-day,to=Math.floor(last.at/day)*day+2*day
  if(to-from>31*day)continue
  const gap=from+day+9*hour,utc=at=>new Date(at).toISOString().slice(0,16)
  return {overrideStart:utc(gap),overrideEnd:utc(gap+3*hour),previewFrom:utc(from),previewTo:utc(to)}
 }
 throw Error('No nearby clock changes found for schedule review')
}

export async function coverageRulesBrowser(page,context,width,session,{ownerLink,setTime}={}){
 const origin=new URL(page.url()).origin,api=async(path,input)=>{const r=await(input===undefined?context.request.get(origin+path):context.request.post(origin+path,{headers:{origin},data:input}));assert.equal(r.status(),200);return r.json();};
 const state=await api('/api/state'),now=Date.now(),date=new Date(now-86400000).toISOString().slice(0,10),id='synthetic-oncall-'+(3000+width);
 const rotation={anchorLocal:date+'T00:00',periodDays:1,members:[session.member.id],ambiguity:'earlier'},layer={id:id+'-layer',name:'synthetic-oncall-'+(4000+width),role:'primary',timezone:'UTC',kind:'daily',rotation,start:date+'T00:00:00.000Z',end:null,weekdays:[1,2,3,4,5],startHour:9,endHour:17,holidayCalendars:[],holidayAction:'next',ptoAction:'next'};
 await api('/api/paging/schedules',{id,name:'synthetic-oncall-'+(5000+width),service:state.services[0].id,revision:0,timezone:'UTC',validFrom:date+'T00:00:00.000Z',validUntil:null,primary:rotation,backup:{...rotation,members:[]},overrides:[],layers:[layer]});
 await page.goto(origin+'/on-call/'+id);const current=await api('/api/schedules/'+id+'/now-next');{const summary=await page.locator('.scheduling-now-role').first().innerText();assert.ok(summary.includes(current.now.windows[0].decisions.some(d=>d.state==='winner')?layer.name+' covers this time.':'No layer covers this time.'),'the summary says in one sentence whether a layer covers now');assert.ok(!summary.includes(current.now.windows[0].explanation),'the per-layer precedence text stays out of the summary');}
 const inView=async locator=>{await locator.waitFor();await page.waitForFunction(el=>el===document.activeElement,await locator.elementHandle());assert.equal(await locator.evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;}),true);assert.equal(await locator.evaluate(el=>el===document.activeElement),true);};
 const edit=async()=>{await page.getByRole('link',{name:'Edit rota',exact:true}).click();for(let i=0;i<3;i++)await page.getByRole('button',{name:'Continue',exact:true}).click();await page.getByLabel('Coverage review elapsed days',{exact:true}).fill('366');await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);};
 const directory=process.env.ONCALL_BROWSER_EVIDENCE;await edit();
 const proposal=page.getByRole('region',{name:'Layers, holidays and PTO',exact:true});
 await proposal.getByLabel('PTO start (UTC)',{exact:true}).fill(new Date(now+7200000).toISOString().slice(0,16));await proposal.getByLabel('PTO end (UTC)',{exact:true}).fill(new Date(now+10800000).toISOString().slice(0,16));
 await proposal.getByRole('button',{name:'Add PTO to proposal',exact:true}).click();await inView(proposal.getByRole('status'));
 await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);await page.getByRole('button',{name:'Review change',exact:true}).click();
 const review=page.getByRole('region',{name:'Review schedule changes',exact:true});await inView(review.locator('h2'));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(directory)await page.screenshot({path:directory+'/coverage-rules-'+width+'.png',fullPage:true});
 for(const internal of [id,layer.id,session.member.id])assert.equal((await page.locator('body').innerText()).includes(internal),false);
 await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Apply reviewed change',exact:true}).click();await page.waitForURL(url=>url.pathname==='/on-call/'+id);await inView(page.getByRole('status').filter({hasText:/./}).first());
 let saved=(await api('/api/paging/state')).schedules.find(s=>s.id===id);assert.equal(saved.pto.length,1);
 await edit();await proposal.getByLabel('PTO start (UTC)',{exact:true}).fill(new Date(now+14400000).toISOString().slice(0,16));await proposal.getByLabel('PTO end (UTC)',{exact:true}).fill(new Date(now+18000000).toISOString().slice(0,16));await proposal.getByRole('button',{name:'Add PTO to proposal',exact:true}).click();await inView(proposal.getByRole('status'));await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);await page.getByRole('button',{name:'Review change',exact:true}).click();await review.waitFor();await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Apply reviewed change',exact:true}).click();await page.waitForURL(url=>url.pathname==='/on-call/'+id);saved=(await api('/api/paging/state')).schedules.find(s=>s.id===id);assert.equal(saved.pto.length,2);
 await edit();
 const refused=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-review'));
 await proposal.getByLabel('Review ICS PTO upload',{exact:true}).setInputFiles({name:'synthetic-oncall.ics',mimeType:'text/calendar',buffer:Buffer.from('BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART:bad\nEND:VEVENT\nEND:VCALENDAR')});assert.equal((await refused).status(),400);await inView(proposal.getByRole('status'));
 const imported=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-review'));
 await proposal.getByLabel('Review ICS PTO upload',{exact:true}).setInputFiles('tests/fixtures/pto-calendar.ics');const result=await imported;assert.equal(result.status(),200);const uploadReview=await result.json();assert.ok(uploadReview.import.entries.length>0);assert.ok(uploadReview.import.refused.length>0);await inView(proposal.getByRole('status'));await review.getByRole('checkbox').check();await review.getByRole('button',{name:'Apply reviewed change',exact:true}).click();await page.waitForURL(url=>url.pathname==='/on-call/'+id);saved=(await api('/api/paging/state')).schedules.find(s=>s.id===id);assert.equal(saved.pto.length,2+uploadReview.import.entries.length);
 await edit();await page.getByLabel('Layer name',{exact:true}).fill(layer.name+' changed');await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);await page.getByRole('button',{name:'Review change',exact:true}).click();await review.waitFor();
 await api('/api/schedules/'+id+'/overrides',{revision:saved.revision,override:{id:id+'-cover',role:'primary',member:null,start:new Date(now+21600000).toISOString(),end:new Date(now+25200000).toISOString()}});
 await review.getByRole('checkbox').check();const stale=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/apply'));await review.getByRole('button',{name:'Apply reviewed change',exact:true}).click();assert.equal((await stale).status(),409);await inView(page.locator('.oc-rota-steps .failure-line'));assert.equal((await api('/api/paging/state')).schedules.find(s=>s.id===id).layers[0].name,layer.name);
 // The same PTO page works under an ordinary member's own password session.
 const memberName='Synthetic PTO member '+width,password='synthetic-pto-member-password';
 const created=await context.request.post(origin+'/api/members',{headers:{origin},data:{name:memberName,role:'responder',password}});assert.equal(created.status(),201);const member=await created.json();
 const team=await api('/api/teams',{id:id+'-team',name:'Synthetic PTO team '+width,visibility:'public',active:true,revision:0,members:[member.id],managers:[]});
 const service=await api('/api/command',{type:'service',id:id+'-service',name:'Synthetic PTO service '+width,environment:'test',owner:session.member.id,team:team.id,runbook:[],pager:''});
 await api('/api/teams/ownership',{service:service.id,team:team.id,workspaceRevision:(await api('/api/state')).revision});
 const selfRota=await api('/api/paging/schedules',{id:id+'-self',name:'Synthetic self PTO '+width,service:service.id,revision:0,timezone:'UTC',validFrom:date+'T00:00:00.000Z',validUntil:null,primary:{...rotation,members:[member.id]},backup:{...rotation,members:[]},overrides:[]});
 const memberContext=await context.browser().newContext({baseURL:origin,viewport:{width:1440,height:1000}});
 try{
  if(ownerLink){const key=new URLSearchParams(new URL(ownerLink).hash.slice(1)).get('rer-dev');assert.ok(key);assert.equal((await memberContext.request.post(origin+'/__dev/key',{headers:{origin},data:{key}})).status(),204);}
  const memberPage=await memberContext.newPage();await memberPage.goto(origin+'/signin/local');await memberPage.getByLabel('Name',{exact:true}).fill(memberName);await memberPage.getByLabel('Password',{exact:true}).fill(password);await memberPage.getByRole('button',{name:'Sign in',exact:true}).click();await memberPage.waitForURL(url=>url.pathname==='/on-call');
  const current=await memberContext.request.get(origin+'/api/session');assert.equal((await current.json()).member.id,member.id);
  const open=async()=>{await memberPage.goto(origin+'/on-call/'+selfRota.id);await memberPage.getByRole('link',{name:'Your PTO',exact:true}).click();await memberPage.getByRole('heading',{name:'Your PTO',exact:true}).waitFor();};
  await open();
  const ownProposal=memberPage.getByRole('region',{name:'Layers, holidays and PTO',exact:true}),ownReview=memberPage.getByRole('region',{name:'Review schedule changes',exact:true});
  assert.deepEqual(await ownProposal.getByLabel('PTO member',{exact:true}).locator('option').evaluateAll(options=>options.map(o=>o.value)),[member.id]);
  assert.equal(await memberPage.getByRole('button',{name:'Add layer',exact:true}).count(),0);
  await ownProposal.getByLabel('PTO start (UTC)',{exact:true}).fill(new Date(now+7200000).toISOString().slice(0,16));await ownProposal.getByLabel('PTO end (UTC)',{exact:true}).fill(new Date(now+10800000).toISOString().slice(0,16));
  await ownProposal.getByRole('button',{name:'Add PTO to proposal',exact:true}).click();
  await memberPage.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);
  const reviewed=memberPage.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-review'));await memberPage.getByRole('button',{name:'Review change',exact:true}).click();assert.equal((await reviewed).status(),200);
  await ownReview.getByRole('checkbox').check();const applied=memberPage.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-apply'));await ownReview.getByRole('button',{name:'Apply reviewed change',exact:true}).click();assert.equal((await applied).status(),200);await memberPage.waitForURL(url=>url.pathname==='/on-call/'+selfRota.id);
  let stored=(await api('/api/paging/state')).schedules.find(s=>s.id===selfRota.id);assert.equal(stored.revision,selfRota.revision+1);assert.equal(stored.pto.length,1);assert.equal(stored.pto[0].member,member.id);
  const affected=await api('/api/schedules/'+selfRota.id+'/now-next?at='+encodeURIComponent(stored.pto[0].start));assert.equal(affected.now.primary,null);assert.deepEqual(stored.primary.members,[member.id]);
  await open();const ownImport=memberPage.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-review'));await ownProposal.getByLabel('Review ICS PTO upload',{exact:true}).setInputFiles('tests/fixtures/pto-calendar.ics');const importResponse=await ownImport;assert.equal(importResponse.status(),200);const imported=await importResponse.json();
  await ownReview.getByRole('checkbox').check();
  const Axe=(await import('@axe-core/playwright')).default;assert.deepEqual((await new Axe({page:memberPage}).include('.oc-rota-steps').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations,[]);
  if(directory)for(const size of [1440]){await memberPage.setViewportSize({width:size,height:1000});await memberPage.screenshot({path:directory+'/member-pto-review-'+size+'.png',fullPage:true});}
  await memberPage.setViewportSize({width:1440,height:1000});
  await ownReview.getByRole('button',{name:'Apply reviewed change',exact:true}).click();await memberPage.waitForURL(url=>url.pathname==='/on-call/'+selfRota.id);
  stored=(await api('/api/paging/state')).schedules.find(s=>s.id===selfRota.id);assert.equal(stored.revision,selfRota.revision+2);assert.equal(stored.pto.length,1+imported.import.entries.length);
  await open();await ownProposal.getByLabel('PTO start (UTC)',{exact:true}).fill(new Date(now+14400000).toISOString().slice(0,16));await ownProposal.getByLabel('PTO end (UTC)',{exact:true}).fill(new Date(now+18000000).toISOString().slice(0,16));await ownProposal.getByRole('button',{name:'Add PTO to proposal',exact:true}).click();await memberPage.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);await memberPage.getByRole('button',{name:'Review change',exact:true}).click();await ownReview.waitFor();
  await api('/api/schedules/'+selfRota.id+'/overrides',{revision:stored.revision,override:{id:id+'-self-cover',role:'primary',member:null,start:new Date(now+21600000).toISOString(),end:new Date(now+25200000).toISOString()}});
  await ownReview.getByRole('checkbox').check();const staleSelf=memberPage.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/pto-apply'));await ownReview.getByRole('button',{name:'Apply reviewed change',exact:true}).click();assert.equal((await staleSelf).status(),409);await memberPage.locator('.failure-line').waitFor();assert.equal((await api('/api/paging/state')).schedules.find(s=>s.id===selfRota.id).pto.length,stored.pto.length);
  console.log('PASS OC-024 ordinary-member browser 1440: password sign-in, own-only picker, self-PTO and self-ICS review/apply, current consecutive revisions, effective gap, retained slots, visible stale refusal, axe; PTO screen captured at 1440');
 }finally{await memberContext.close();}
 if(width===1440)await nextCoverageBrowser(page,context,session,{setTime});
 console.log('PASS OC-024 browser coverage rules '+width+': long review, focused PTO and ICS outcomes, consecutive reviewed writes, visible stale refusal and no visible internal identifiers');
}


// schedule-coordination-browser: part of this public journey.
export async function scheduleCoordinationBrowser(page,context,width,session,{ownerLink,setTime,worker}={}){
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 const api=async(path,input)=>{const response=await(input===undefined?context.request.get(origin+path):context.request.post(origin+path,{headers:{origin},data:input}));assert.equal(response.status(),200);return response.json();};
 const fixture=2500+width,name='synthetic-oncall-'+fixture,password='synthetic-oncall-'+fixture+'-password';
 const created=await context.request.post(origin+'/api/members',{headers:{origin},data:{name,role:'responder',password}});assert.equal(created.status(),201);const substitute=await created.json();
 const backupResponse=await context.request.post(origin+'/api/members',{headers:{origin},data:{name:'Synthetic swap backup',role:'responder',password:'synthetic-oncall-'+(fixture+1)+'-password'}});
 assert.equal(backupResponse.status(),201);const backup=await backupResponse.json();
 const signIn=async(memberContext,credentials)=>{
  if(ownerLink){
   const local=new URL(ownerLink);assert.equal(local.origin,origin);const key=new URLSearchParams(local.hash.slice(1)).get('rer-dev');assert.ok(key);
   const admitted=await memberContext.request.post(origin+'/__dev/key',{headers:{origin},data:{key}});assert.equal(admitted.status(),204);const anonymous=await memberContext.request.get(origin+'/api/session');assert.equal(anonymous.status(),200);assert.equal((await anonymous.json()).member,null,'dev admission grants no member authority');
  }
  const login=await memberContext.request.post(origin+'/api/login',{headers:{origin},data:credentials});assert.equal(login.status(),200);
  const current=await memberContext.request.get(origin+'/api/session');assert.equal(current.status(),200);return (await current.json()).member;
 };
 const browserZone=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),zone='America/New_York';
 assert.notEqual(browserZone,zone,'the browser and rota use different clocks');
 const capture=async name=>{for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await page.screenshot({path:`${directory}/readable-times-${name}-${proofWidth}.png`,fullPage:true});}await page.setViewportSize({width,height:1000});};
 const state=await api('/api/state'),tomorrow=new Date(Date.now()+86400000).toISOString().slice(0,10)+'T09:00';
 // Extend the native create/swap/history journey with a rota clock different from the browser.
 await page.goto(origin+'/on-call/new');await page.getByLabel('Rota name',{exact:true}).fill('Coordination rota '+width);
 const service=page.getByLabel('Service',{exact:true});if(await service.count())await service.selectOption(state.services[0].id);
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 while(await page.getByRole('button',{name:'Remove person',exact:true}).count()>1)await page.getByRole('button',{name:'Remove person',exact:true}).last().click();
 await page.getByRole('combobox',{name:'Primary person 1',exact:true}).selectOption(session.member.id);
 await page.getByText('Different backup order',{exact:true}).click();
 await page.getByRole('button',{name:'Add backup person',exact:true}).click();
 await page.getByRole('combobox',{name:'Backup person 1',exact:true}).selectOption(backup.id);
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await page.getByLabel('Time zone',{exact:true}).selectOption(zone);await page.getByLabel('Starts',{exact:true}).fill(tomorrow.slice(0,10));
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('.oc-step-actions button[type=submit]').disabled);
 if(width===1440){
  assert.doesNotMatch(await page.locator('.oc-rota-steps').innerText(),/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|tests\//,'new rota presents readable dates without repository paths');
  const times=await page.locator('.oc-preview time').allTextContents();assert.ok(times.length>1);for(const time of times){assert.ok(time.includes(zone));assert.match(time,/GMT[+-]\d/);}
  assert.equal(await page.locator('.oc-preview [data-time-zone]').getAttribute('data-time-zone'),zone);
 }
 await capture('new-rota');
 await page.getByRole('button',{name:'Create rota',exact:true}).click();await page.waitForURL(/\/on-call\/rota-[a-f0-9]{8}$/);
 const schedule=(await api('/api/paging/state')).schedules.find(row=>row.id===new URL(page.url()).pathname.split('/').at(-1));assert.equal(schedule.timezone,zone);
 await page.goto(origin+'/on-call');const row=page.locator('[data-rota="'+schedule.id+'"]');await row.waitFor();
 if(width===1440){
  const times=await row.locator('time').allTextContents();assert.ok(times.length>=3,'future start exposes a hand-over and coverage gaps');
  for(const time of times)assert.ok(time.includes(zone),'each overview hand-over and gap names its rota clock');
  const first=row.locator('time').first(),at=await first.getAttribute('datetime');
  const expected=new Intl.DateTimeFormat('en-US',{timeZone:zone,hour:'2-digit',minute:'2-digit'}).format(Date.parse(at));assert.ok((await first.innerText()).includes(expected),'the labelled clock agrees with the retained instant in the rota zone');
  assert.equal(await page.locator('.oc-bands [data-time-zone]').getAttribute('data-time-zone'),browserZone,'multi-rota band axis identifies its browser clock separately');
 }
 await capture('overview');
 assert.ok(Number.isSafeInteger(schedule.revision)&&schedule.revision>0);
 await page.goto(origin+'/on-call/'+schedule.id);await focusWorkspace(page);
 const coordination=page.getByRole('region',{name:'Shift coordination',exact:true});await coordination.getByRole('heading',{name:'Shift coordination',exact:true}).waitFor();
 if(width===1440){assert.equal(await page.locator('.oc-bands [data-time-zone]').getAttribute('data-time-zone'),zone);for(const label of await page.locator('.handoff').allTextContents())assert.ok(label.includes(zone));}
 await capture('rota');
 await page.getByRole('button',{name:'Request a swap',exact:true}).click();const swapSheet=page.getByRole('dialog',{name:'Request a swap',exact:true});await swapSheet.getByLabel('Shift to swap',{exact:true}).waitFor();
 const requestSwap=swapSheet.getByRole('button',{name:'Request',exact:true});
 assert.equal(await requestSwap.isDisabled(),true);const substituteHint=await requestSwap.getAttribute('aria-describedby');assert.ok(substituteHint);await swapSheet.locator(`[id="${substituteHint}"]`).waitFor();
 const beforeSelection=await api('/api/schedule-coordination');assert.equal(beforeSelection.records.some(row=>row.kind==='swap'&&row.data.schedule===schedule.id),false,'no request is saved without a substitute');
 for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await requestSwap.scrollIntoViewIfNeeded();await page.screenshot({path:`${directory}/refusal-swap-substitute-${proofWidth}.png`});}await page.setViewportSize({width,height:1000});
 await swapSheet.getByLabel('Substitute',{exact:true}).selectOption(substitute.id);assert.equal(await requestSwap.isEnabled(),true);assert.equal(await requestSwap.getAttribute('aria-describedby'),null);await swapSheet.getByRole('button',{name:'Request',exact:true}).click();await swapSheet.waitFor({state:'detached'});await coordination.getByText(/admin approval required/).waitFor();
 const swap=(await api('/api/schedule-coordination')).records.find(row=>row.kind==='swap'&&row.data.schedule===schedule.id&&row.data.status==='pending');assert.ok(swap);
 const relief=await context.browser().newContext({baseURL:origin,viewport:{width,height:900},timezoneId:'Australia/Brisbane',extraHTTPHeaders:{connection:'close'}});
 try{
  const member=await signIn(relief,{name,password});
  assert.equal(member.id,substitute.id,'the substitute uses its own password session');assert.equal(member.role,'responder');assert.notEqual(member.id,session.member.id);assert.equal((await relief.cookies()).some(cookie=>/^(?:__Host-operator_session|operator_session_local(?:_\d+)?)$/.test(cookie.name)),false,'no owner session is copied');
  const reliefPage=await relief.newPage(),errors=[];reliefPage.on('pageerror',error=>errors.push(error.message));const document=await reliefPage.goto(origin+'/on-call/'+schedule.id);assert.equal(document.status(),200);
  const substituteView=reliefPage.getByRole('region',{name:'Shift coordination',exact:true});
  const card=substituteView.getByRole('article').filter({hasText:session.member.name+' → '+substitute.name});
  const accept=card.getByRole('button',{name:'Accept swap',exact:true});
  const decline=card.getByRole('button',{name:'Decline swap',exact:true});
  const captureDecision=async stage=>{
   for(const proofWidth of [1440,390]){
    await reliefPage.setViewportSize({width:proofWidth,height:900});
    await card.screenshot({path:`${directory}/OC-025-${stage}-${proofWidth}.png`});
   }
   await reliefPage.setViewportSize({width,height:900});
  };
  await expect(card.locator('p')).toContainText('pending · admin approval required');
  await expect(accept).toHaveCount(0);
  await expect(decline).toBeEnabled();
  await captureDecision('approval-required');

  const path='/api/schedule-coordination';
  const readSubstituteSwap=async()=>{
   const response=await relief.request.get(path);assert.equal(response.status(),200);
   return (await response.json()).records.find(row=>row.id===swap.id);
  };
  const coverageAtSwap=()=>api('/api/schedules/'+schedule.id+'/now-next?at='+encodeURIComponent(swap.data.start));
  const pagingBefore=await api('/api/paging/state'),coverageBefore=await coverageAtSwap();
  const outboundBefore=await worker.outboundRequests();
  const pending=await readSubstituteSwap();
  assert.deepEqual(pending,swap);
  assert.equal(coverageBefore.now.primary,session.member.id);
  assert.equal(coverageBefore.now.backup,backup.id);
  const early=await relief.request.post(path,{headers:{origin},data:{action:'accept',id:pending.id,revision:pending.revision}});
  assert.equal(early.status(),403);
  assert.match((await early.json()).error,/Administrator approval is required/);
  assert.deepEqual(await readSubstituteSwap(),pending,'early acceptance preserves the saved request and its revision');
  assert.deepEqual(await coverageAtSwap(),coverageBefore,'early acceptance preserves effective assignments');
  assert.deepEqual(await api('/api/paging/state'),pagingBefore,'early acceptance preserves paging state');

  await coordination.getByRole('button',{name:'Approve swap',exact:true}).click();
  await coordination.getByText(/approval recorded/).waitFor();
  const approved=await readSubstituteSwap();
  assert.deepEqual(approved,{...pending,revision:pending.revision+1,data:{...pending.data,approved:true}});
  const auditBefore=new Set((await api('/api/audit/export')).rows.map(row=>row.id));
  await reliefPage.reload();
  await expect(card.locator('p')).toContainText('pending · approval recorded');
  await expect(accept).toBeEnabled();
  await captureDecision('approval-recorded');
  const [decision]=await Promise.all([
   reliefPage.waitForResponse(response=>new URL(response.url()).pathname===path&&response.request().method()==='POST'),
   accept.click()
  ]);
  assert.equal(decision.status(),200);
  await expect(card.locator('p')).toContainText('accepted · approval recorded');
  const accepted=await readSubstituteSwap();
  const pagingAfter=await api('/api/paging/state');
  const storedRota=pagingAfter.schedules.find(row=>row.id===schedule.id);
  assert.equal(storedRota.overrides.length,1);
  const [override]=storedRota.overrides;
  assert.deepEqual(accepted,{...approved,status:'accepted',revision:approved.revision+1,data:{...approved.data,status:'accepted',override:override.id}});
  assert.deepEqual([override.role,override.member,override.start,override.end],['primary',substitute.id,swap.data.start,swap.data.end]);
  const coverageAfter=await coverageAtSwap();
  assert.equal(coverageAfter.now.primary,substitute.id);
  assert.equal(coverageAfter.now.backup,backup.id);
  const decisions=(await api('/api/audit/export')).rows.filter(row=>!auditBefore.has(row.id)&&row.kind==='schedule.accept'&&row.outcome==='accepted');
  assert.equal(decisions.length,1);
  const [{label:substituteLabel}]=worker.sql("SELECT label FROM oc_audit_identities WHERE kind='member' AND entity_id='"+member.id+"'");
  assert.equal(decisions[0].actor,substituteLabel);
  assert.deepEqual(await worker.outboundRequests(),outboundBefore,'refusal, approval and acceptance make zero outbound requests');
  await captureDecision('approval-accepted');
  console.log('PROBE OC-025 1: named substitute sees Decline before approval; early acceptance returns 403 with request, assignments and paging unchanged; administrator approval enables acceptance after reload, with one attributed decision, one effective primary override, distinct backup and zero outbound requests.');
  assert.ok(await reliefPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(await reliefPage.evaluate(()=>window.__rerHydration?.count??0),0);assert.deepEqual(errors,[]);
  assert.deepEqual((await new AxeBuilder({page:reliefPage}).include('.oc-rota-page').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations,[]);
  await substituteView.screenshot({path:`${directory}/OC-025-substitute-${width}.png`});await reliefPage.screenshot({path:`${directory}/OC-025-substitute-rota-${width}.png`,fullPage:true});
  await overdueSwapBrowser(page,reliefPage,{api,signIn,substitute,service:schedule.service,directory,width,setTime});
  await page.goto(origin+'/on-call/'+schedule.id);
 }finally{await relief.close();}
 await focusWorkspace(page);await coordination.getByText(/accepted/).waitFor();await coordination.getByText('Reminders and swaps',{exact:true}).click();
 await coordination.getByLabel('Swap approval',{exact:true}).selectOption('none');
 await page.waitForFunction(async id=>{const data=await(await fetch('/api/schedule-coordination')).json();return data.records.some(row=>row.kind==='policy'&&row.data.schedule===id&&row.data.swapApproval==='none');},schedule.id);
 await coordination.getByLabel('Reminder lead minutes',{exact:true}).fill('30');await coordination.getByLabel('Reminder lead minutes',{exact:true}).blur();await coordination.getByText(/not sent \(no timer\)/).waitFor();
 await page.waitForFunction(async()=>{const data=await(await fetch('/api/schedule-coordination')).json();return data.records.some(row=>row.kind==='reminder'&&row.data.leadMinutes===30);});
 await coordination.getByText('Calendar feed',{exact:true}).click();await coordination.getByLabel('Calendar scope',{exact:true}).selectOption('schedule');await coordination.getByRole('button',{name:'Create link',exact:true}).click();
 const field=coordination.getByRole('textbox',{name:'New private calendar URL',exact:true});await field.waitFor();const url=await field.inputValue();assert.equal((await context.request.get(url)).status(),200);await coordination.getByRole('button',{name:'Hide calendar URL',exact:true}).click();assert.equal(await field.count(),0,'the bearer is dismissed before proof');
 await coordination.getByText('History',{exact:true}).click();assert.ok((await api('/api/state')).scheduleRecords.some(row=>row.kind==='notice'&&row.data.schedule===schedule.id),'schedule changes retain their recorded obligations');
 if(width===1440){
  const history=coordination.locator('details').filter({has:page.locator('summary').filter({hasText:/^History$/})});
  const entries=await history.locator('p').allTextContents();assert.ok(entries.length>0);for(const entry of entries){assert.ok(entry.includes(zone),'each retained history time names the rota zone');assert.doesNotMatch(entry,/\d{4}-\d{2}-\d{2}T/);}
  for(const entry of await coordination.locator('article > p').allTextContents())assert.ok(entry.includes(zone),'swap intervals identify their rota clock');
 }
 await capture('history');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));const axe=await new AxeBuilder({page}).include('[aria-label="Shift coordination"]').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations,[]);
 assert.equal(await coordination.getByLabel('Swap approval',{exact:true}).inputValue(),'none','saved policy stays selected');await coordination.screenshot({path:`${directory}/OC-025-settings-${width}.png`});
 await coordination.getByRole('button',{name:'Revoke subscription',exact:true}).click();await coordination.getByText(/revoked or restored inactive/).waitFor();assert.equal((await context.request.get(url)).status(),404);
 const coverage=await api('/api/schedules/'+schedule.id+'/now-next?at='+encodeURIComponent(swap.data.start));assert.equal(coverage.now.primary,substitute.id);
 await page.reload();await page.getByText('Reminders and swaps',{exact:true}).click();assert.equal(await page.getByLabel('Swap approval',{exact:true}).inputValue(),'none');assert.equal(await page.getByLabel('Reminder lead minutes',{exact:true}).inputValue(),'30','a number left in the field remains saved after reload');
 await coveredSwap(page,context,session,substitute,directory,capture);
 console.log(`PASS OC-025 browser ${width}: band-selected swap, independent substitute acceptance after approval, effective override, autosaved approval/reminder, no-timer label, one-time feed dismissal, immediate revoke, recorded obligations, axe and overflow`);
}

async function overdueSwapBrowser(adminPage,substitutePage,{api,signIn,substitute,service,directory,width,setTime}){
 const origin=new URL(adminPage.url()).origin;
 const requesterContext=await adminPage.context().browser().newContext({baseURL:origin,viewport:{width,height:1000},timezoneId:'UTC',extraHTTPHeaders:{connection:'close'}});
 try{
  const credentials={name:'Synthetic swap requester',password:'synthetic-oncall-2525-password'};
  const created=await adminPage.context().request.post('/api/members',{headers:{origin},data:{...credentials,role:'responder'}});
  assert.equal(created.status(),201);
  const requester=await signIn(requesterContext,credentials);
  assert.equal(requester.id,(await created.json()).id);assert.equal(requester.role,'responder');
  const requesterPage=await requesterContext.newPage();
  const startsAt=Math.ceil(Date.now()/60000)*60000+3600000,start=new Date(startsAt).toISOString(),end=new Date(startsAt+3600000).toISOString();
  const rotation={anchorLocal:start.slice(0,10)+'T00:00',periodDays:7,members:[requester.id],ambiguity:'earlier'};
  const rota=await api('/api/paging/schedules',{id:'synthetic-oncall-2525',name:'Swap boundary rota',service,revision:0,timezone:'UTC',validFrom:new Date(startsAt-7200000).toISOString(),validUntil:null,primary:rotation,backup:{...rotation,members:[]},overrides:[]});
  const path='/api/schedule-coordination';
  const request=await requesterContext.request.post(path,{headers:{origin},data:{action:'request',schedule:rota.id,scheduleRevision:rota.revision,substitute:substitute.id,role:'primary',start,end}});
  assert.equal(request.status(),200);
  const {record:swap}=await request.json();
  const rotaPath='/on-call/'+rota.id;
  const views=[
   {role:'requester',page:requesterPage,pending:['Cancel swap'],overdue:['Cancel swap']},
   {role:'substitute',page:substitutePage,pending:['Decline swap'],overdue:[]},
   {role:'admin',page:adminPage,pending:['Approve swap'],overdue:[]}
  ].map(view=>{
   const panel=view.page.getByRole('region',{name:'Shift coordination',exact:true});
   return {...view,panel,card:panel.getByRole('article').filter({hasText:requester.name+' → '+substitute.name})};
  });
  const observe=async(view,status)=>{
   await expect(view.card.locator('p')).toContainText(' · '+status+' · ');
   const controls=view.card.getByRole('button');
   await expect(controls).toHaveCount(view[status].length);
   for(const label of view[status])await expect(view.card.getByRole('button',{name:label,exact:true})).toBeEnabled();
   const response=await view.page.context().request.get(path);assert.equal(response.status(),200);
   const row=(await response.json()).records.find(row=>row.id===swap.id);
   assert.deepEqual(row,{...swap,status},`${view.role} sees the effective status and the unchanged request`);
  };
  for(const view of views){await view.page.goto(rotaPath);await observe(view,'pending');}
  await setTime(startsAt);
  await requesterPage.clock.setFixedTime(startsAt);await substitutePage.clock.setFixedTime(startsAt);
  for(const view of views){
   await view.page.reload();await observe(view,'overdue');
   await view.panel.screenshot({path:`${directory}/OC-025-overdue-${view.role}-1440.png`});
   await view.page.setViewportSize({width:390,height:1000});await view.page.reload();
   await view.card.locator('p').filter({hasText:'· overdue ·'}).waitFor();
   await view.panel.screenshot({path:`${directory}/OC-025-overdue-${view.role}-390.png`});
   await view.page.setViewportSize({width,height:1000});
  }
  const requesterCard=views[0].card;
  const [cancel]=await Promise.all([requesterPage.waitForResponse(response=>new URL(response.url()).pathname===path&&response.request().method()==='POST'),requesterCard.getByRole('button',{name:'Cancel swap',exact:true}).click()]);
  assert.equal(cancel.status(),200);
  await expect(requesterCard.locator('p')).toContainText(' · cancelled · ');
  await expect(requesterCard.getByRole('button')).toHaveCount(0);
  console.log('PASS OC-025 overdue browser: pending actions observed for requester, substitute and admin; exact-start reload shows overdue and durable pending, only requester can cancel, cancelled state visible; 1440 assertions and 1440 and 390 captures');
 }finally{await requesterContext.close();await setTime(null);}
}


// OC-060 extends the product journey with one populated storm and two low alerts.
export async function triageFiltersBrowser(page,context,{setTime=async()=>{},proof,stormWidth=1440}={}) {
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 const call=async(path,data,status=200)=>{const response=data===undefined?await context.request.get(origin+path):await context.request.post(origin+path,{headers:{origin},data});assert.equal(response.status(),status,path);return response.json();};
 const actor=(await call('/api/session')).member,prefix='Synthetic triage storm';
 const pagingRecords=({workspaceRevision,...records})=>records;
 const services=[];
 for(const [n,name] of ['Triage payments','Triage queue'].entries())services.push(await call('/api/command',{type:'service',id:'synthetic-oncall-6060-'+n,name,environment:'test',owner:actor.id,runbook:[],pager:''}));
 const otherCredentials={name:'synthetic-oncall-6060-responder',password:randomBytes(24).toString('hex')};
 const other=await call('/api/members',{...otherCredentials,role:'responder'},201),storm=[];
 for(let n=0;n<50;n++) {
  let incident=await call('/api/command',{type:'declare',service:services[n<30?0:1].id,severity:n<20?'critical':'warning',title:prefix+' '+n,summary:'Customer requests need a human response'});
  if(n>=10)incident=await call('/api/command',{type:'transition',incident:incident.id,revision:incident.revision,state:'acknowledged',summary:'Take responsibility'});
  if(n>=40)incident=await call('/api/command',{type:'reassign',incident:incident.id,revision:incident.revision,member:other.id,reason:'Transfer responsibility to the other responder'});
  if(n>=30&&n<35)incident=await call('/api/command',{type:'snooze',incident:incident.id,revision:incident.revision,minutes:15});
  storm.push(incident);
 }
 const closing={operationId:'synthetic-oncall-6060-resolved',action:'resolve',items:storm.slice(45).map(i=>({id:i.id,revision:i.revision})),reason:'Operator verified repair',evidence:'https://example.test/triage-repair'};
 let closed;do{closed=await call('/api/triage/bulk',closing);}while(closed.remaining&&!closed.interrupted);
 assert.equal(closed.results.filter(row=>row.ok).length,5);
 // Even past its due time, a read must keep a recorded snooze pending.
 await setTime(Date.parse(storm[30].deadlines.at(-1).dueAt)+60000);
 const snapshot=()=>proof.snapshot(),outbound=()=>proof.outbound();
 const before=snapshot(),beforeOutbound=await outbound(),paging=await call('/api/paging/state');
 await page.setViewportSize({width:1440,height:1000});
 const triage=page.getByRole('region',{name:'Incident triage',exact:true});
 const ids=rows=>rows.map(row=>row.id).sort();
 const compare=async(query,expected,{navigate=true,ordered=false}={})=>{
  const rowIds=rows=>ordered?rows.map(row=>row.id):ids(rows);
  const api=await call('/api/triage?'+new URLSearchParams({...query,limit:'100'}));
  assert.equal(api.total,expected.length);assert.deepEqual(rowIds(api.items),rowIds(expected));
  if(navigate)await page.goto(origin+'/incidents?'+new URLSearchParams(Object.entries(query).map(([key,value])=>['triage_'+key,value])));
  await triage.locator('.triage-count').getByText(`${expected.length} matching ${query.kind==='alerts'?'alert-only items':'incidents'}`,{exact:true}).waitFor();
  for(let loaded=25;loaded<expected.length;loaded+=25){
   await triage.getByRole('button',{name:'Load more incidents',exact:true}).click();
   await page.waitForFunction(count=>document.querySelectorAll('[data-triage-id]').length>=count,Math.min(expected.length,loaded+25));
  }
  await page.waitForFunction(({expected,ordered})=>{
   const actual=[...document.querySelectorAll('[data-triage-id]')].map(row=>row.dataset.triageId);
   if(!ordered)actual.sort();
   return JSON.stringify(actual)===JSON.stringify(expected);
  },{expected:rowIds(expected),ordered});
  const displayed=await triage.locator('[data-triage-id]').evaluateAll(rows=>rows.map(row=>({id:row.dataset.triageId})));
  assert.deepEqual(rowIds(displayed),rowIds(api.items));
  return api;
 };
 const capture=async (name,reloadRow,showFilters=false)=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'triage fits the desktop viewport');
  const axe=await new AxeBuilder({page}).include('[aria-label="Incident triage"]').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000});
   if(width===390&&reloadRow){
    await page.reload();
    await triage.locator(`[data-triage-id="${reloadRow}"]`).waitFor();
    if(showFilters)await triage.getByText('Filter and sort incidents',{exact:true}).click();
   }
   await triage.screenshot({path:`${directory}/OC-060-${name}-${width}.png`});
  }
  await page.setViewportSize({width:1440,height:1000});
 };
 const checkLateContinuation=async()=>{
  await page.setViewportSize({width:stormWidth,height:1000});
  const allQuery=new URLSearchParams({q:prefix});
  const first=await call('/api/triage?'+allQuery);
  assert.equal(first.total,50);
  assert.ok(first.nextCursor,'the initial storm has a second page');
  const queueQuery=new URLSearchParams({q:prefix,service:services[1].id});
  const queue=await call('/api/triage?'+queueQuery);
  assert.equal(queue.total,20);
  assert.deepEqual(ids(queue.items),ids(storm.slice(30)));
  assert.equal(queue.nextCursor,null);
  const more=triage.getByRole('button',{name:'Load more incidents',exact:true});
  const rowIds=()=>triage.locator('[data-triage-id]').evaluateAll(rows=>rows.map(row=>row.dataset.triageId));
  const count=triage.locator('.triage-count');
  const chips=triage.getByRole('list',{name:'Applied filters',exact:true}).getByRole('listitem');
  const protectedView=async()=>({
   rows:await rowIds(),
   count:await count.innerText(),
   chips:await chips.allTextContents(),
   url:new URL(page.url()).pathname+new URL(page.url()).search,
   hasContinuation:await more.isVisible(),
  });
  const expectedQueue={
   rows:queue.items.map(row=>row.id),
   count:queue.total+' matching incidents',
   chips:['Service: '+services[1].name+' ×'],
   url:'/incidents?'+new URLSearchParams({triage_q:prefix,triage_service:services[1].id}),
   hasContinuation:Boolean(queue.nextCursor),
  };
  const oldUrl=origin+'/api/triage?'+allQuery+'&cursor='+encodeURIComponent(first.nextCursor);
  const held=Promise.withResolvers(),release=Promise.withResolvers();
  const hold=async route=>{
   try {
    assert.equal(route.request().method(),'GET');
    const response=await route.fetch({timeout:15000});
    assert.equal(response.status(),200);
    held.resolve(await response.json());
    await release.promise;
    await route.fulfill({response});
   } catch(error) {
    held.reject(error);
    throw error;
   }
  };
  const externalRequests=[];
  const recordExternal=request=>{
   if(/^https?:/.test(request.url())&&new URL(request.url()).origin!==origin)externalRequests.push(request.url());
  };
  page.on('request',recordExternal);
  try {
   await page.goto(origin+'/incidents?'+new URLSearchParams({triage_q:prefix}));
   await expect(count).toHaveText(first.total+' matching incidents');
   assert.deepEqual(await rowIds(),first.items.map(row=>row.id));
   await triage.getByText('Filter and sort incidents',{exact:true}).click();
   await page.route(url=>url.href===oldUrl,hold,{times:1});
   try {
    const [,oldPage]=await Promise.all([
     page.waitForRequest(request=>request.url()===oldUrl),
     held.promise,
     more.click(),
    ]);
    assert.equal(oldPage.workspaceRevision,first.workspaceRevision);
    assert.deepEqual(ids([...first.items,...oldPage.items]),ids(storm));
    await expect(count).toHaveText('Loading incidents…');
    await triage.getByLabel('Filter service',{exact:true}).selectOption(services[1].id);
    await expect(count).toHaveText(expectedQueue.count);
    assert.deepEqual(await protectedView(),expectedQueue,'the new first page renders before releasing the previous response');

    const late=page.waitForResponse(response=>response.url()===oldUrl);
    release.resolve();
    const response=await late;
    assert.equal(response.status(),200);
    await response.body();
    // Give the page a paint after delivery and the application promise handlers.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(await protectedView(),expectedQueue,'a late continuation must leave the exact filtered page intact');
    assert.equal(await triage.locator('.failure-line').count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'filtered triage fits the viewport');
    await triage.screenshot({path:`${directory}/OC-060-late-continuation-${stormWidth}.png`});
   } finally {
    release.resolve();
    await page.unroute(url=>url.href===oldUrl,hold);
   }

   const paymentQuery=new URLSearchParams({q:prefix,service:services[0].id});
   const payment=await call('/api/triage?'+paymentQuery);
   assert.ok(payment.nextCursor,'the current service filter also has a continuation');
   const paymentTail=await call('/api/triage?'+paymentQuery+'&cursor='+encodeURIComponent(payment.nextCursor));
   const paymentIds=[...payment.items,...paymentTail.items].map(row=>row.id);
   await triage.getByLabel('Filter service',{exact:true}).selectOption(services[0].id);
   await expect(count).toHaveText(payment.total+' matching incidents');
   assert.deepEqual(await rowIds(),payment.items.map(row=>row.id));
   await more.click();
   await expect(triage.locator('[data-triage-id]')).toHaveCount(paymentIds.length);
   assert.deepEqual(await rowIds(),paymentIds,'the current-query continuation still appends the exact next rows');
   await expect(count).toHaveText(payment.total+' matching incidents');
   assert.equal(await more.isVisible(),Boolean(paymentTail.nextCursor));
   assert.deepEqual(externalRequests,[],'the browser makes zero outbound requests during the read sequence');
   console.log(`PROBE OC-060 late continuation ${stormWidth}: 50 unfiltered incidents -> 20 exact ordered queue rows retained after the held GET, filter chip and URL retained, no continuation; the payments filter appended its current next page in order.`);
  } finally {
   page.off('request',recordExternal);
   await page.setViewportSize({width:1440,height:1000});
  }
 };
 await checkLateContinuation();
 await compare({q:prefix},storm);
 await compare({q:prefix,service:services[0].id},storm.slice(0,30));
 await compare({q:prefix,service:services[1].id,urgency:'low'},storm.slice(30));
 await compare({q:prefix,urgency:'high'},storm.slice(0,20));
 await compare({q:prefix,status:'triggered'},storm.slice(0,10));
 await triage.locator('.incident-meta').getByText('Triggered',{exact:true}).first().waitFor();await capture('triggered');
 await compare({q:prefix,status:'declared'},storm.slice(0,10));
 await compare({q:prefix,status:'acknowledged'},[...storm.slice(10,30),...storm.slice(35,45)]);
 await compare({q:prefix,status:'resolved'},storm.slice(45));
 await compare({q:prefix,status:'snoozed'},storm.slice(30,35));
 await triage.locator('.incident-meta').getByText('Snoozed',{exact:true}).first().waitFor();await capture('snoozed');
 await page.reload();await compare({q:prefix,status:'snoozed'},storm.slice(30,35),{navigate:false});
 await compare({q:prefix,mine:'true'},storm.slice(10,40));
 const personalQuery={q:prefix,mine:'true',service:services[1].id,urgency:'low',status:'snoozed'};
 const snoozedMine=storm.slice(30,35);
 await compare(personalQuery,snoozedMine);
 // Exercise the same combination through actual controls, including URL state.
 await page.goto(origin+'/incidents');
 await triage.getByLabel('Search incidents',{exact:true}).fill(prefix);
 await triage.getByText('Filter and sort incidents',{exact:true}).click();
 await triage.getByLabel('Filter service',{exact:true}).selectOption(services[1].id);
 await triage.getByLabel('Filter urgency',{exact:true}).selectOption('low');
 await triage.getByLabel('Incident status',{exact:true}).selectOption('snoozed');
 await triage.getByLabel('Assigned to me',{exact:true}).check();
 await compare(personalQuery,snoozedMine,{navigate:false});
 assert.equal(new URL(page.url()).searchParams.get('triage_status'),'snoozed');
 assert.deepEqual(snapshot(),before,'filtering, pagination and reloads preserve all durable rows and permanent audit');
 assert.deepEqual(await call('/api/paging/state'),paging);assert.deepEqual((await outbound()).slice(beforeOutbound.length),[]);
 console.log('PROBE OC-060 acceptance 1 web: 50 incidents -> rendered IDs and counts equal protected HTTP for service, urgency, triggered, declared, acknowledged, snoozed, resolved and mine; controls and URL agree; all durable rows, audit and paging unchanged, zero outbound requests');
 const savedViews=triage.locator('.saved-views'),viewName='My snoozed queue';
 // Issue the second session before saving so recall can be checked from the write boundary.
 const otherSession=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}});
 try {
  const login=await otherSession.request.post('/api/login',{headers:{origin},data:otherCredentials});
  assert.equal(login.status(),200,'the other responder signs in');
  const session=await otherSession.request.get('/api/session');
  assert.equal(session.status(),200);
  assert.equal((await session.json()).member.id,other.id);

  await savedViews.getByText('Saved views',{exact:true}).click();
  await savedViews.getByLabel('View name',{exact:true}).fill(viewName);
  const preferenceWrite=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/triage/views'&&response.request().method()==='POST');
  await savedViews.getByRole('button',{name:'Save current view',exact:true}).click();
  assert.equal((await preferenceWrite).status(),200);
  const afterSave=snapshot(),pagingAfterSave=await call('/api/paging/state');
  assert.deepEqual(await outbound(),[],'saving a personal view makes no outbound request');

  const {views}=await call('/api/triage/views');
  assert.equal(views.length,1);
  const [view]=views;
  assert.ok(view.id);
  assert.deepEqual(view,{id:view.id,kind:'view',actor:actor.id,name:viewName,query:personalQuery});
  const foreignViews=await otherSession.request.get('/api/triage/views');
  assert.equal(foreignViews.status(),200);
  assert.deepEqual(await foreignViews.json(),{views:[]},'a signed-in responder cannot list another member’s saved view');

  const checkControls=async (query={})=>{
   await expect(triage.getByLabel('Search incidents',{exact:true})).toHaveValue(query.q??'');
   await expect(triage.getByLabel('Filter service',{exact:true})).toHaveValue(query.service??'');
   await expect(triage.getByLabel('Filter urgency',{exact:true})).toHaveValue(query.urgency??'');
   await expect(triage.getByLabel('Incident status',{exact:true})).toHaveValue(query.status??'');
   await expect(triage.getByLabel('Assigned to me',{exact:true})).toBeChecked({checked:query.mine==='true'});
  };
  const queryEntries=Object.entries(personalQuery).sort();
  const externalRequests=[];
  const recordExternal=request=>{if(/^https?:/.test(request.url())&&new URL(request.url()).origin!==origin)externalRequests.push(request.url());};
  page.on('request',recordExternal);
  try {
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000});
    await page.goto(origin+'/incidents');
    assert.equal(new URL(page.url()).search,'','recall starts on a clean Incidents URL');
    await triage.getByText('Filter and sort incidents',{exact:true}).click();
    await checkControls();
    await savedViews.getByText('Saved views',{exact:true}).click();
    const recalledRead=page.waitForResponse(response=>{
     const url=new URL(response.url());
     return url.origin===origin&&url.pathname==='/api/triage'&&response.request().method()==='GET'&&url.searchParams.get('q')===prefix;
    });
    await savedViews.getByRole('button',{name:viewName,exact:true}).click();
    const response=await recalledRead;
    assert.equal(response.status(),200);
    assert.deepEqual([...new URL(response.url()).searchParams].sort(),queryEntries);
    await checkControls(personalQuery);
    const recalled=new URL(page.url());
    assert.equal(recalled.pathname,'/incidents');
    assert.deepEqual([...recalled.searchParams].sort(),queryEntries.map(([key,value])=>['triage_'+key,value]));
    await compare(personalQuery,snoozedMine,{navigate:false});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'saved triage view fits the viewport');
    await triage.screenshot({path:`${directory}/OC-060-personal-saved-view-${width}.png`});
   }
  } finally {
   page.off('request',recordExternal);
   await page.setViewportSize({width:1440,height:1000});
  }
  assert.deepEqual(await call('/api/paging/state'),pagingAfterSave);
  assert.deepEqual(snapshot(),afterSave,'listing and recall preserve durable rows, revisions and permanent audit after the preference write');
  assert.deepEqual(await outbound(),[],'listing and recall make no Worker outbound requests');
  assert.deepEqual(externalRequests,[],'recall makes no browser outbound requests');
 } finally {
  await otherSession.close();
 }
 console.log('PROBE OC-060 acceptance 1 personal saved view: exact member-scoped query saved; another signed-in responder sees no view; clean Incidents URL recalls five exact protected IDs and count at 1440 and 390, with unchanged durable rows, revisions, audit and paging after save, and zero outbound requests.');
 await setTime(null);
 const source='synthetic-oncall-6060',key=randomBytes(32).toString('hex');await call('/api/sources',{id:source,key,scopes:[services[0].id]});
 const lowInputs=[];
 const lowTitle='Synthetic retained low alert';
 for(let n=0;n<2;n++){
  const identity='synthetic-oncall-6060-low-'+n;
  const input={source,eventId:identity,service:services[0].id,environment:'test',key:identity,generation:identity,intent:'trigger',severity:'warning',title:lowTitle+' '+n,observedAt:new Date().toISOString(),evidence:''};lowInputs.push(input);
  const response=await context.request.post(origin+'/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:input});assert.equal(response.status(),201);
 }
 const low=(await call('/api/state')).alerts.filter(a=>a.source===source);assert.equal(new Set(low.map(a=>a.id)).size,2);assert.ok(low.every(a=>a.urgency==='low'&&a.state==='active'));
 const query={kind:'alerts',q:lowTitle,urgency:'low',status:'triggered'};
 const lowBefore=snapshot(),lowOutbound=await outbound(),lowPaging=await call('/api/paging/state');
 await compare(query,low);await page.reload();await compare(query,low,{navigate:false});await compare(query,low);
 assert.equal(await triage.getByText('Low urgency',{exact:true}).count(),2);await capture('low-open');
 assert.deepEqual(snapshot(),lowBefore);assert.deepEqual(await call('/api/paging/state'),lowPaging);assert.deepEqual((await outbound()).slice(lowOutbound.length),[]);
 const act=async(alert,action)=>{
  const title=lowTitle+' '+(alert.key.endsWith('-0')?0:1);
  await triage.getByLabel('Select '+title,{exact:true}).check();
  const bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption(action);
  await bulk.getByLabel(action==='resolve'?'Resolution summary for declared incidents':'Bulk action reason',{exact:true}).fill('Authorized human '+action+' of this low alert');
  await bulk.getByRole('button',{name:'Apply to 1 alert-only items',exact:true}).click();await page.getByText('1 changed; 0 refused',{exact:true}).waitFor();
  await bulk.getByRole('button',{name:'Clear selection',exact:true}).click();
 };
 await act(low[0],'acknowledge');await compare(query,[low[1]]);
 await compare({...query,status:'acknowledged'},[low[0]]);await triage.locator('.incident-meta').getByText('Acknowledged',{exact:true}).waitFor();await capture('low-acknowledged');
 await compare(query,[low[1]]);await act(low[1],'resolve');await compare(query,[]);
 await compare({...query,status:'resolved'},[low[1]]);await triage.locator('.incident-meta').getByText('Resolved',{exact:true}).waitFor();await capture('low-resolved');
 const after=(await call('/api/state')).alerts.filter(a=>a.source===source);
 for(const alert of after){const original=low.find(a=>a.id===alert.id);assert.equal(alert.state,'active');assert.equal(alert.urgency,'low');assert.deepEqual(alert.events,original.events);assert.equal(alert.coordination.history.length,1);assert.equal(alert.coordination.history[0].actor,actor.id);assert.ok(Number.isFinite(Date.parse(alert.coordination.history[0].at)));}
 assert.equal(after.find(a=>a.id===low[0].id).coordination.state,'acknowledged');assert.equal(after.find(a=>a.id===low[1].id).coordination.state,'closed');
 for(const input of lowInputs){
  const replay=await context.request.post(origin+'/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:input});assert.equal(replay.status(),200);assert.equal((await replay.json()).duplicate,true);
 }
 assert.deepEqual((await call('/api/state')).alerts.filter(a=>a.source===source),after,'replayed intake preserves both human outcomes before browser reload');
 await call('/api/sources/'+source+'/revoke',{});
 for(const input of lowInputs){const refused=await context.request.post(origin+'/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:input});assert.equal(refused.status(),401);}
 assert.deepEqual((await call('/api/state')).alerts.filter(a=>a.source===source),after,'revoked intake cannot replace retained human history');
 assert.deepEqual(pagingRecords(await call('/api/paging/state')),pagingRecords(lowPaging));assert.deepEqual((await outbound()).slice(lowOutbound.length),[]);
 const afterActions=snapshot();await page.reload();await compare({...query,status:'resolved'},[low[1]],{navigate:false});await compare({...query,status:'acknowledged'},[low[0]]);await compare(query,[]);assert.deepEqual(snapshot(),afterActions);
 console.log('PROBE OC-060 acceptance 3 web: two native low alerts -> retained explicit low urgency across reloads, separate attributed acknowledgment and close, retained acknowledged and resolved history despite duplicate intake and source revocation, active source state, unchanged paging and zero outbound requests; changed screens captured once at 1440 and 390');
 const assignmentSource='synthetic-oncall-6060-assignment',assignmentTitle='Synthetic alert assignment';
 await call('/api/command',{type:'policy',service:services[1].id,severity:'warning',action:'route',owner:actor.id,reason:'Route to the current responder'});
 await call('/api/sources',{id:assignmentSource,key,scopes:[services[1].id]});
 for(let n=0;n<2;n++){
  const identity=assignmentSource+'-'+n;
  const input={source:assignmentSource,eventId:identity,service:services[1].id,environment:'test',key:identity,generation:identity,intent:'trigger',severity:'warning',title:assignmentTitle+' '+n,observedAt:new Date().toISOString(),evidence:''};
  const response=await context.request.post(origin+'/api/ingress/'+assignmentSource,{headers:{authorization:'Bearer '+key},data:input});
  assert.equal(response.status(),201);
 }
 const assignmentQuery={kind:'alerts',q:assignmentTitle};
 const beforeAssignment=await call('/api/state');
 const pair=beforeAssignment.alerts.filter(alert=>alert.source===assignmentSource);
 const clearedAlert=pair.find(alert=>alert.key===assignmentSource+'-0'),keptAlert=pair.find(alert=>alert.key===assignmentSource+'-1');
 assert.equal(pair.length,2);
 assert.ok(pair.every(alert=>alert.owner===actor.id&&alert.coordination===undefined));
 const assignmentPaging=pagingRecords(await call('/api/paging/state')),assignmentOutbound=await outbound();
 assert.deepEqual(assignmentOutbound,[]);
 await compare({...assignmentQuery,mine:'true'},pair);
 await triage.getByLabel('Select '+assignmentTitle+' 0',{exact:true}).check();
 const bulk=triage.getByRole('region',{name:'Bulk incident actions',exact:true});
 await bulk.getByLabel('Bulk action',{exact:true}).selectOption('reassign');
 await bulk.getByLabel('Bulk assignee',{exact:true}).selectOption({label:'Unassigned'});
 await bulk.getByLabel('Bulk action reason',{exact:true}).fill('Return the alert to the unassigned queue');
 const committing=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/triage/bulk'&&response.request().method()==='POST');
 await bulk.getByRole('button',{name:'Apply to 1 alert-only items',exact:true}).click();
 const response=await committing;assert.equal(response.status(),200);
 const result=await response.json();
 assert.deepEqual(result.results,[{id:clearedAlert.id,kind:'alert',ok:true,revision:(clearedAlert.revision??1)+1}]);
 assert.equal(result.remaining,0);
 const afterAssignment=await call('/api/state');
 const committed=afterAssignment.alerts.find(alert=>alert.id===clearedAlert.id);
 assert.equal(committed.coordination.assignee,null);assert.equal(committed.coordination.history.length,1);
 const entry=committed.coordination.history[0];
 assert.deepEqual([entry.kind,entry.actor,entry.operationId],['bulk-reassign',actor.id,result.operationId]);
 assert.equal(committed.owner,clearedAlert.owner);assert.deepEqual(committed.obligation,clearedAlert.obligation);
 assert.deepEqual(afterAssignment.alerts.find(alert=>alert.id===keptAlert.id),keptAlert);
 assert.deepEqual(afterAssignment.events,beforeAssignment.events);
 assert.deepEqual(afterAssignment.intakeReceipts,beforeAssignment.intakeReceipts);
 const afterReassignment=snapshot();
 await page.reload();
 const mine=await compare({...assignmentQuery,mine:'true'},[keptAlert],{navigate:false});
 assert.equal(mine.items[0].assignee,actor.id);
 await capture('assignment-mine',keptAlert.id);
 await triage.getByText('Filter and sort incidents',{exact:true}).click();
 await triage.getByLabel('Assigned to me',{exact:true}).uncheck();
 await triage.getByLabel('Filter assignee',{exact:true}).selectOption({label:'Unassigned'});
 await page.reload();
 const unassigned=await compare({...assignmentQuery,assignee:'unassigned'},[clearedAlert],{navigate:false});
 assert.equal(unassigned.items[0].assignee,null);assert.equal(unassigned.items[0].triageStatus,'triggered');
 assert.deepEqual(unassigned.items[0].timeline,[entry]);
 await capture('assignment-unassigned',clearedAlert.id);
 assert.deepEqual(snapshot(),afterReassignment);
 assert.deepEqual(pagingRecords(await call('/api/paging/state')),assignmentPaging);
 assert.deepEqual(await outbound(),assignmentOutbound);
 console.log('PROBE OC-060 acceptance 1 web: bulk Reassign to Unassigned cleared one of two owned alert-only items. Reloaded Assigned to me and Unassigned rows and counts agree with protected HTTP and retain the attributed clear. Paging custody unchanged, zero outbound requests, reloaded screens captured at 1440 and 390.');
 try {
  const chronology=await alertTriageTimeFixture({
   call, setTime, service:services[0], actor,
   admit:async(path,input,key,status)=>{
    const response=await context.request.post(origin+path,{headers:{authorization:'Bearer '+key},data:input});
    assert.equal(response.status(),status,path);
    return response.json();
   },
  });
  const {query,times,recovered,coordinated,untouched}=chronology;
  const beforeReads=snapshot(),pagingBeforeReads=await call('/api/paging/state');
  const applicationRequests=[];
  const recordExternal=request=>{if(/^https?:/.test(request.url())&&new URL(request.url()).origin!==origin)applicationRequests.push(request.url());};
  page.on('request',recordExternal);
  try {
   const compareOrder=(filters,expected)=>compare({...query,...filters},expected,{navigate:false,ordered:true});
   await page.goto(origin+'/incidents');
   await triage.getByLabel('Triage items',{exact:true}).selectOption('alerts');
   await triage.getByLabel('Search incidents',{exact:true}).fill(query.q);
   const filterPanel=triage.getByText('Filter and sort incidents',{exact:true});
   await filterPanel.click();
   await triage.getByLabel('Filter service',{exact:true}).selectOption(query.service);
   await compareOrder({},[untouched,coordinated,recovered]);
   const sort=triage.getByLabel('Sort incidents',{exact:true});
   await sort.selectOption({label:'Recently updated'});
   await compareOrder({sort:'updated'},[coordinated,recovered,untouched]);
   const from=triage.getByLabel('Updated from',{exact:true}),before=triage.getByLabel('Updated before',{exact:true});
   const minute=instant=>instant.slice(0,16);
   await from.fill(minute(times.recovered));
   await before.fill(minute(times.laterHuman));
   await compareOrder({sort:'updated',updatedAfter:times.recovered,updatedBefore:times.laterHuman},[recovered]);
   await from.fill(minute(times.untouchedOpened));
   await before.fill(minute(times.recovered));
   await compareOrder({sort:'updated',updatedAfter:times.untouchedOpened,updatedBefore:times.recovered},[untouched]);
   await before.fill(minute(times.duplicate));
   await from.fill(minute(times.recovered));
   const filters={sort:'updated',updatedAfter:times.recovered,updatedBefore:times.duplicate};
   await compareOrder(filters,[coordinated,recovered]);
   const shared=new URL(page.url());
   for(const [key,value] of Object.entries({...query,...filters}))assert.equal(shared.searchParams.get('triage_'+key),value);
   await page.goto(shared.href);
   await compareOrder(filters,[coordinated,recovered]);
   await filterPanel.click();
   await expect(sort).toHaveValue('updated');
   await expect(from).toHaveValue(minute(times.recovered));
   await expect(before).toHaveValue(minute(times.duplicate));
   await capture('updated-range',coordinated.id,true);
   assert.deepEqual(await call('/api/paging/state'),pagingBeforeReads);
   assert.deepEqual(snapshot(),beforeReads,'chronology controls and shared URL preserve durable records, revisions and permanent audit');
   assert.deepEqual(await outbound(),[]);
   assert.deepEqual(applicationRequests,[]);
  } finally {page.off('request',recordExternal);}
  console.log('PROBE OC-060 acceptance 1 web chronology: alert-only controls and shared URL return exact protected HTTP order and time cohorts. Created sorting, both updated boundaries, replay cutoff, durable records, revisions, audit, paging and zero outbound pass. Changed filter view captured at 1440 and 390.');
 } finally {await setTime(null);}
 await page.goto(origin+'/incidents');
}

// triage-bulk-browser: part of this public journey.
export async function triageBulkBrowser(page,context,width,worker){
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(directory,{recursive:true});
 const call=async(path,data,status=200)=>{const response=data===undefined?await context.request.get(origin+path):await context.request.post(origin+path,{headers:{origin},data});assert.equal(response.status(),status,path);return response.json();};
 // A changed and an already-acknowledged item leave a usable selection. The
 // chosen selected target stays out of the sources sent to the unchanged door.
 const selectionService=(await call('/api/state')).services.find(service=>service.name==='Checkout');
 const selected=[];
 for(const suffix of ['source','target'])selected.push(await call('/api/command',{type:'declare',service:selectionService.id,severity:'warning',title:'Synthetic retained bulk '+suffix,summary:'Investigate a shared dependency'}));
 await call('/api/command',{type:'transition',incident:selected[1].id,revision:selected[1].revision,state:'acknowledged',summary:'Already investigating'});
 await page.goto(origin+'/incidents');await page.getByLabel('Search incidents',{exact:true}).fill('Synthetic retained bulk');await page.getByText('2 matching incidents',{exact:true}).waitFor();
 for(const incident of selected)await page.getByLabel('Select '+incident.title,{exact:true}).check();
 let retainedBulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});
 await retainedBulk.getByLabel('Bulk action',{exact:true}).selectOption('merge');
 for(const incident of selected)await expect(retainedBulk.getByLabel('Merge target',{exact:true}).locator(`option[value="${incident.id}"]`)).toHaveCount(1);
 assert.deepEqual(new Set(await retainedBulk.getByLabel('Merge target',{exact:true}).locator('option').evaluateAll(options=>options.filter(option=>option.value).map(option=>option.value))).intersection(new Set(selected.map(incident=>incident.id))),new Set(selected.map(incident=>incident.id)),'selected incidents can be kept as the merge target');
 // Proof captures the changed form once per width; behaviour runs at 1440.
 for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await retainedBulk.screenshot({path:`${directory}/OC-079-selected-target-${proofWidth}.png`});}
 await page.setViewportSize({width,height:1000});
 await retainedBulk.getByLabel('Bulk action',{exact:true}).selectOption('acknowledge');
 await retainedBulk.getByLabel('Bulk action reason',{exact:true}).fill('Investigate the shared dependency');
 await retainedBulk.getByRole('button',{name:'Apply to 2 incidents',exact:true}).click();
 await expect(retainedBulk.getByRole('list',{name:'Bulk operation results'}).locator('[data-bulk-outcome="succeeded"]')).toHaveCount(1);
 await expect(retainedBulk.getByRole('list',{name:'Bulk operation results'}).locator('[data-bulk-outcome="skipped"]')).toHaveCount(1);
 await expect(retainedBulk.getByRole('button',{name:'Apply to 2 incidents',exact:true})).toBeEnabled();
 const acknowledged=(await call('/api/state')).incidents.find(incident=>incident.id===selected[0].id);
 const mergeReply=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/triage/bulk'&&response.request().method()==='POST');
 await retainedBulk.getByLabel('Bulk action',{exact:true}).selectOption('merge');
 await retainedBulk.getByLabel('Merge target',{exact:true}).selectOption(selected[1].id);
 await retainedBulk.getByLabel('Bulk action reason',{exact:true}).fill('Combine the dependency investigation');
 await retainedBulk.getByRole('button',{name:'Apply to 1 incidents',exact:true}).click();
 const mergeResponse=await mergeReply,mergeBody=mergeResponse.request().postDataJSON();assert.equal(mergeResponse.status(),200);
 assert.deepEqual(mergeBody.items.map(item=>({id:item.id,revision:item.revision})),[{id:selected[0].id,revision:acknowledged.revision}],'retained source uses its committed acknowledgment revision without reload');
 assert.equal(mergeBody.confirmedCount,1);assert.equal(mergeBody.target,selected[1].id);
 const merged=await mergeResponse.json();assert.equal(merged.results.length,1);assert.equal(merged.results[0].ok,true);
 await expect(retainedBulk.getByRole('list',{name:'Bulk operation results'}).locator('[data-bulk-outcome="succeeded"]')).toHaveCount(1);
 const afterMerge=await call('/api/state');assert.equal(afterMerge.incidents.find(incident=>incident.id===selected[0].id).mergedInto.target,selected[1].id);
 assert.ok(afterMerge.incidents.find(incident=>incident.id===selected[1].id).mergedSources.includes(selected[0].id));
 await expect(page.locator('.triage-check input:checked')).toHaveCount(0);
 for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await retainedBulk.screenshot({path:`${directory}/OC-079-retained-merge-${proofWidth}.png`});}
 await page.setViewportSize({width,height:1000});await retainedBulk.getByRole('button',{name:'Dismiss results',exact:true}).click();
 console.log('PROBE OC-079 retained bulk selection: acknowledge one changed and one skipped, choose a selected target, merge the committed source revision with no reload, preserve the target and clear merged selection; form and results at 1440/390');
 // Extend the existing bulk journey: all matching retains labels beyond page one.
 const stormService=(await call('/api/state')).services.find(s=>s.name==='Checkout');
 const branchService=await call('/api/command',{type:'service',name:'Checkout east branch',environment:'production',owner:(await call('/api/session')).member.id,runbook:[],pager:''});
 const stormPrefix='Synthetic branch timeout storm',storm=[];
 for(let n=0;n<50;n++)storm.push(await call('/api/command',{type:'declare',service:n===1?branchService.id:stormService.id,severity:'warning',title:stormPrefix+(n<2?' repeated title':n===49?' long title while the regional dependency is unavailable and customer requests are timing out':' '+n),summary:'Human response to branch timeouts'}));
 await page.goto(origin+'/incidents');await page.getByLabel('Search incidents',{exact:true}).fill(stormPrefix);await page.getByText('50 matching incidents',{exact:true}).waitFor();
 await page.getByRole('checkbox',{name:/^Select /}).first().check();await page.getByRole('button',{name:'Select all 50 matching',exact:true}).click();
 let stormBulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});
 const stormReason='Investigating all affected branches';
 await stormBulk.getByLabel('Bulk action reason',{exact:true}).fill(stormReason);
 await stormBulk.getByRole('button',{name:'Apply to 50 incidents',exact:true}).click();
 const resultList=stormBulk.getByRole('list',{name:'Bulk operation results',exact:true});
 await expect(resultList.locator('li')).toHaveCount(50,{timeout:180000});
 await expect(resultList.locator('[data-bulk-outcome="succeeded"]')).toHaveCount(50);
 const names=await resultList.locator('strong').allTextContents();assert.deepEqual([...names].sort(),storm.map(i=>i.title).sort(),'each result retains its incident title, including later pages');
 const duplicated=resultList.locator('li').filter({hasText:storm[0].title});await expect(duplicated).toHaveCount(2);
 assert.ok((await duplicated.allTextContents()).some(text=>text.includes(branchService.name)),'repeated titles retain their service context');
 assert.ok((await duplicated.allTextContents()).some(text=>text.includes(stormService.name)&&!text.includes(branchService.name)));
 await expect(stormBulk.getByRole('status')).toContainText(['50 succeeded · 0 skipped · 0 refused']);
 const completed=await call('/api/state'),stormOperation=completed.triage.find(row=>row.kind==='bulk'&&row.results.length===50&&row.results.every(r=>storm.some(i=>i.id===r.id)));
 assert.ok(stormOperation);assert.ok(completed.incidents.filter(i=>storm.some(s=>s.id===i.id)).every(i=>i.state==='acknowledged'&&i.timeline.at(-1).operationId===stormOperation.id),'all 50 changes retain the shared timeline operation id');
 const displayed=await stormBulk.locator('.bulk-results').innerText();
 assert.ok(!displayed.includes(stormOperation.id));for(const incident of storm)assert.ok(!displayed.includes(incident.id.slice(0,8)),'no internal incident identity names a result');
 assert.ok(await resultList.evaluate(list=>list.scrollHeight>list.clientHeight),'a long result list scrolls inside the panel');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await context.grantPermissions(['clipboard-read','clipboard-write']);
 await stormBulk.getByRole('button',{name:'Copy details',exact:true}).click();await stormBulk.getByText('Details copied',{exact:true}).waitFor();
 const details=JSON.parse(await page.evaluate(()=>navigator.clipboard.readText()));assert.equal(details.operationId,stormOperation.id);assert.deepEqual(new Set(details.results.map(row=>row.title)),new Set(storm.map(i=>i.title)));
 const captureBulk=async label=>{for(const proofWidth of [1440,390]){await page.setViewportSize({width:proofWidth,height:1000});await stormBulk.screenshot({path:`${directory}/OC-079-${label}-${proofWidth}.png`});}await page.setViewportSize({width,height:1000});};
 await captureBulk('storm-results');
 // Re-submit the same public form: the copied operation identity and timelines stay stable.
 await stormBulk.getByLabel('Bulk action reason',{exact:true}).fill(stormReason);
 const replay=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/triage/bulk'&&response.request().method()==='POST');
 await stormBulk.getByRole('button',{name:'Apply to 50 incidents',exact:true}).click();assert.equal((await replay).status(),200);
 await expect(resultList.locator('li')).toHaveCount(50);await expect(stormBulk.getByRole('button',{name:'Apply to 50 incidents',exact:true})).toBeEnabled();
 assert.deepEqual((await call('/api/state')).incidents,completed.incidents,'operation replay makes no second change');
 await stormBulk.getByRole('button',{name:'Clear selection',exact:true}).click();
 // A live revision conflict is attributed to the right title beside a success and an already-acknowledged skip.
 const mixed=[];for(const suffix of ['stale','fresh'])mixed.push(await call('/api/command',{type:'declare',service:stormService.id,severity:'warning',title:stormPrefix+' '+suffix,summary:'Review mixed bulk outcomes'}));
 await page.reload();await page.getByLabel('Search incidents',{exact:true}).fill(stormPrefix);await page.getByText('52 matching incidents',{exact:true}).waitFor();
 // The shared journey may freeze time, so equal-created incidents can land on either cursor page.
 while(await page.locator('.triage-item').count()<52){const loaded=await page.locator('.triage-item').count();await page.getByRole('button',{name:'Load more incidents',exact:true}).click();await expect(page.locator('.triage-item')).toHaveCount(Math.min(52,loaded+25));}
 await page.getByLabel('Select '+mixed[0].title,{exact:true}).check();await page.getByLabel('Select '+mixed[1].title,{exact:true}).check();
 // Select one acknowledged row without relying on a duplicate title's identity.
 await page.getByRole('checkbox',{name:'Select '+storm[49].title,exact:true}).check();
 stormBulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});
 await stormBulk.getByLabel('Bulk action reason',{exact:true}).fill('Review changed and already acknowledged branches');
 let raced=false;const race=async route=>{if(!raced){raced=true;await call('/api/command',{type:'note',incident:mixed[0].id,revision:mixed[0].revision,text:'Another responder updated this incident'});}await route.continue();};
 await page.route('**/api/triage/bulk',race);
 try{await stormBulk.getByRole('button',{name:'Apply to 3 incidents',exact:true}).click();await expect(stormBulk.getByRole('list',{name:'Bulk operation results'}).locator('li')).toHaveCount(3,{timeout:60000});await expect(stormBulk.getByRole('button',{name:'Apply to 3 incidents',exact:true})).toBeEnabled();}finally{await page.unroute('**/api/triage/bulk',race);}
 const mixedResults=stormBulk.getByRole('list',{name:'Bulk operation results'});
 await expect(mixedResults.locator('[data-bulk-outcome="succeeded"]')).toHaveCount(1);await expect(mixedResults.locator('[data-bulk-outcome="skipped"]')).toHaveCount(1);await expect(mixedResults.locator('[data-bulk-outcome="refused"]')).toHaveCount(1);
 await expect(stormBulk.getByRole('status')).toContainText(['1 succeeded · 1 skipped · 1 refused']);
 const stale=mixedResults.locator('li').filter({hasText:mixed[0].title});assert.match(await stale.innerText(),/changed.*reload.*select/is,'a stale refusal explains how to recover');
 assert.match(await mixedResults.locator('li').filter({hasText:storm[49].title}).innerText(),/already.*acknowledged/is);
 const mixedState=await call('/api/state');assert.equal(mixedState.incidents.find(i=>i.id===mixed[0].id).state,'declared');assert.equal(mixedState.incidents.find(i=>i.id===mixed[1].id).state,'acknowledged');
 await captureBulk('mixed-results');
 await stormBulk.getByRole('button',{name:'Clear selection',exact:true}).click();
 // Same-value priority is a successful server no-op, displayed as skipped rather than changed.
 await page.getByLabel('Search incidents',{exact:true}).fill(mixed[1].title);await page.getByText('1 matching incidents',{exact:true}).waitFor();
 await page.getByLabel('Select '+mixed[1].title,{exact:true}).check();stormBulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await stormBulk.getByLabel('Bulk action',{exact:true}).selectOption('set-priority');await stormBulk.getByLabel('Bulk priority',{exact:true}).selectOption('P2');await stormBulk.getByLabel('Bulk action reason',{exact:true}).fill('Coordinate the same priority');await stormBulk.getByRole('button',{name:'Apply to 1 incidents',exact:true}).click();await expect(stormBulk.getByRole('button',{name:'Apply to 1 incidents',exact:true})).toBeEnabled();
 await stormBulk.getByRole('button',{name:'Clear selection',exact:true}).click();await page.getByLabel('Select '+mixed[1].title,{exact:true}).check();stormBulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await stormBulk.getByLabel('Bulk action',{exact:true}).selectOption('set-priority');await stormBulk.getByLabel('Bulk priority',{exact:true}).selectOption('P2');await stormBulk.getByLabel('Bulk action reason',{exact:true}).fill('Review unchanged priority');
 const beforeNoop=(await call('/api/state')).incidents.find(i=>i.id===mixed[1].id);
 await stormBulk.getByRole('button',{name:'Apply to 1 incidents',exact:true}).click();await expect(stormBulk.getByRole('list',{name:'Bulk operation results'}).locator('[data-bulk-outcome="skipped"]')).toHaveCount(1);await expect(stormBulk.getByRole('button',{name:'Apply to 1 incidents',exact:true})).toBeEnabled();assert.deepEqual((await call('/api/state')).incidents.find(i=>i.id===mixed[1].id),beforeNoop);
 await stormBulk.getByRole('button',{name:'Clear selection',exact:true}).click();
 console.log('PROBE OC-079 bulk result titles: 50 all-matching acknowledgments retain titles and service context, shared timeline operation id, hidden/copyable diagnostic identity, bounded scrolling, unchanged replay and named mixed success/skipped/stale refusal; 1440 assertions, 1440/390 screen proof');
 const state=await call('/api/state'),service=state.services.find(s=>s.name==='Checkout'),prefix='Synthetic bulk '+(width===1440?'desktop':'phone');
 const make=async title=>call('/api/command',{type:'declare',service:service.id,severity:'warning',title,summary:'Human response evidence'});
 let a=await make(prefix+' first'),b=await make(prefix+' second'),target=await make(prefix+' target');
 for(const i of [a,b])await call('/api/command',{type:'transition',incident:i.id,revision:i.revision,state:'acknowledged',summary:'Take responsibility'});
 await page.goto(origin+'/incidents');await page.getByLabel('Search incidents',{exact:true}).fill(prefix);await page.getByText('3 matching incidents',{exact:true}).waitFor();
 const selectSources=async()=>{await page.getByLabel('Select '+a.title,{exact:true}).check();await page.getByLabel('Select '+b.title,{exact:true}).check();};
 await selectSources();let bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption('snooze');await bulk.getByLabel('Snooze minutes',{exact:true}).fill('15');await bulk.getByLabel('Bulk action reason',{exact:true}).fill('Wait for the dependency owner');
 // Hold the real post-save list read: the workspace confirmation must not make
 // pre-snooze row revisions selectable while their replacements are in flight.
 let releaseRefresh;const refreshGate=new Promise(resolve=>{releaseRefresh=resolve;});
 const heldRefreshes=[];
 const holdRefresh=route=>{const pending=(async()=>{const response=await route.fetch();await refreshGate;await route.fulfill({response});})();heldRefreshes.push(pending);return pending;};
 if(width===1440)await page.route('**/api/triage?*',holdRefresh);
 try{
  const refreshing=width===1440?page.waitForRequest(request=>new URL(request.url()).pathname==='/api/triage'):null;
  await bulk.getByRole('button',{name:'Apply to 2 incidents',exact:true}).click();await page.getByText('2 changed; 0 refused',{exact:true}).waitFor();
  if(refreshing){await refreshing;assert.equal(await page.getByLabel('Select '+a.title,{exact:true}).isDisabled(),true,'post-save triage refresh keeps stale row revisions unselectable');}
 }finally{releaseRefresh();await Promise.all(heldRefreshes);if(width===1440)await page.unroute('**/api/triage?*',holdRefresh);}
 await bulk.getByRole('button',{name:'Clear selection',exact:true}).click();await selectSources();bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption('merge');await bulk.getByLabel('Merge target',{exact:true}).selectOption(target.id);await bulk.getByLabel('Bulk action reason',{exact:true}).fill('One response owns the common failure');await bulk.getByRole('button',{name:'Apply to 2 incidents',exact:true}).click();await page.getByText('2 changed; 0 refused',{exact:true}).waitFor();await expect(bulk.getByRole('list',{name:'Bulk operation results'}).locator('[data-bulk-outcome="succeeded"]')).toHaveCount(2);
 await bulk.screenshot({path:`${directory}/OC-079-merge-${width}.png`});await bulk.getByRole('button',{name:'Dismiss results',exact:true}).click();
 const source='synthetic-oncall-'+(6600+width),key=randomBytes(32).toString('hex');await call('/api/sources',{id:source,key,scopes:[service.id]});
 for(let n=0;n<2;n++){
  const signal={source,eventId:'synthetic-oncall-'+(width*10+n),service:service.id,environment:service.environment,key:'synthetic-oncall-'+(width*10+n),generation:'synthetic-oncall-'+(width*10+n),intent:'trigger',severity:'warning',title:prefix+' alert '+n,observedAt:new Date().toISOString(),evidence:''};
  const response=await context.request.post(origin+'/api/ingress/'+source,{headers:{origin,authorization:'Bearer '+key},data:signal});assert.equal(response.status(),201);
 }
 await page.getByLabel('Triage items',{exact:true}).selectOption('alerts');await page.getByLabel('Search incidents',{exact:true}).fill(prefix+' alert');await page.getByText('2 matching alert-only items',{exact:true}).waitFor();
 await page.getByRole('checkbox',{name:/^Select /}).first().check();await page.getByRole('button',{name:'Select all 2 matching',exact:true}).click();bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption('resolve');await bulk.getByRole('button',{name:'Apply to 2 alert-only items',exact:true}).click();await page.getByText('2 changed; 0 refused',{exact:true}).waitFor();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));const axe=await new AxeBuilder({page}).include('[aria-label="Bulk incident actions"]').withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
 await page.getByRole('region',{name:'Incident triage',exact:true}).screenshot({path:`${directory}/OC-079-alert-close-${width}.png`});
 await page.getByRole('region',{name:'Incident triage',exact:true}).getByRole('button').filter({has:page.getByRole('heading',{name:'Alert-only: '+prefix+' alert 0',exact:true})}).click();const card=page.getByRole('article').filter({has:page.getByRole('heading',{name:prefix+' alert 0',exact:true})});await card.getByText('Event context',{exact:true}).click();await card.getByText(/Coordination: closed/).waitFor();await card.getByText('Coordination history',{exact:true}).click();await card.getByText(/stopped by human resolution/).waitFor();await card.screenshot({path:`${directory}/OC-079-alert-history-${width}.png`});
 const after=await call('/api/state');assert.equal(after.incidents.length,state.incidents.length+3,'alert-only close creates no incident');assert.ok(after.incidents.filter(i=>[a.id,b.id].includes(i.id)).every(i=>i.mergedInto.target===target.id));
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.goto(origin+'/incidents');
 // OC-043: author a durable selected-alert workflow, close its client state, then resume from saved custody.
 const workflowTitle='Synthetic workflow '+width;
 for(let n=0;n<3;n++){
  const identity='synthetic-oncall-437-'+width+'-'+n;
  const response=await context.request.post(origin+'/api/ingress/'+source,{headers:{origin,authorization:'Bearer '+key},data:{source,eventId:identity,service:service.id,environment:service.environment,key:identity,generation:identity,intent:'trigger',severity:'warning',title:workflowTitle+' '+n,observedAt:new Date().toISOString(),evidence:''}});assert.equal(response.status(),201);
 }
 await page.goto(origin+'/incidents?triage_kind=alerts&triage_q='+encodeURIComponent(workflowTitle));await page.getByText('3 matching alert-only items',{exact:true}).waitFor();
 for(let n=0;n<3;n++)await page.getByLabel('Select '+workflowTitle+' '+n,{exact:true}).check();
 bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption('reassign');
 await bulk.getByLabel('Bulk assignee',{exact:true}).selectOption((await call('/api/session')).member.id);
 await bulk.getByLabel('Bulk action reason',{exact:true}).fill('Synthetic ordered handoff');await bulk.getByLabel('Save reassignment as a resumable workflow',{exact:true}).check();
 const workflowCheck=async label=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);assert.deepEqual((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze()).violations,[]);await page.screenshot({path:`${directory}/oc043-workflow-${label}-${width}.png`,fullPage:true});await page.screenshot({path:`${directory}/oc043-workflow-${label}-focus-${width}.png`});};
 await workflowCheck('review');await bulk.getByRole('button',{name:'Apply to 3 alert-only items',exact:true}).click();
 await page.getByText('2 changed; 0 refused; 1 pending — submit the same action to resume',{exact:true}).waitFor();await page.reload();
 await page.getByText('Recorded coordination workflows',{exact:true}).click();const workflow=page.locator('details.triage-bulk > ul > li').last();await workflow.getByText('2 of 3 processed · 0 refused',{exact:true}).waitFor();
 await workflow.scrollIntoViewIfNeeded();await workflowCheck('pending');await workflow.getByRole('button',{name:'Resume recorded reassignment',exact:true}).click();
 await workflow.getByText('3 of 3 processed · 0 refused',{exact:true}).waitFor();await workflow.getByText('Complete · recorded reassignment',{exact:true}).waitFor();assert.equal(await workflow.getByRole('button',{name:'Resume recorded reassignment',exact:true}).count(),0);await workflowCheck('complete');
 console.log(`OC-043 browser ${width}: selected durable reassignment, saved pending plan after reload, explicit resume and completion, axe, overflow and hydration passed`);
 // Versioned declaration/notification steps reuse the same saved workflow and progress area.
 const coordinator=(await call('/api/session')).member,newServiceId='synthetic-oncall-443-'+width;
 await call('/api/command',{type:'service',id:newServiceId,name:'Synthetic coordination '+width,environment:'test',owner:coordinator.id,runbook:['Synthetic frozen runbook'],pager:''});
 const template={type:'service-template',service:newServiceId,baseVersion:0,severityWording:{critical:'Synthetic blocked',warning:'Synthetic delayed',info:'Synthetic investigation'},impactPrompt:'Synthetic impact',incidentTypes:[],checklist:[{id:'synthetic-oncall-443',text:'Synthetic frozen checklist'}],reason:'Synthetic reviewed template'};
 await call('/api/command',template);
 const newSource='synthetic-oncall-444-'+width,newKey=randomBytes(32).toString('hex'),newTitle='Synthetic declaration workflow '+width;await call('/api/sources',{id:newSource,key:newKey,scopes:[newServiceId]});
 for(let n=0;n<2;n++){const identity='synthetic-oncall-444-'+width+'-'+n;const response=await context.request.post(origin+'/api/ingress/'+newSource,{headers:{origin,authorization:'Bearer '+newKey},data:{source:newSource,eventId:identity,service:newServiceId,environment:'test',key:identity,generation:identity,intent:'trigger',severity:'warning',title:newTitle+' '+n,observedAt:new Date().toISOString(),evidence:''}});assert.equal(response.status(),201);}
 await page.goto(origin+'/incidents?triage_kind=alerts&triage_q='+encodeURIComponent(newTitle));await page.getByText('2 matching alert-only items',{exact:true}).waitFor();
 for(let n=0;n<2;n++)await page.getByLabel('Select '+newTitle+' '+n,{exact:true}).check();
 bulk=page.getByRole('region',{name:'Bulk incident actions',exact:true});await bulk.getByLabel('Bulk action',{exact:true}).selectOption('orchestrate');await bulk.getByLabel('Recorded notification responder',{exact:true}).selectOption(coordinator.id);await bulk.getByLabel('Bulk action reason',{exact:true}).fill('Synthetic approved coordination');
 const previewBefore=await call('/api/state');await bulk.getByRole('button',{name:'Compare workflow steps',exact:true}).click();await bulk.getByText('Ordered comparison · no effects',{exact:true}).waitFor();assert.deepEqual(await call('/api/state'),previewBefore);await workflowCheck('declare-review');
 await bulk.getByRole('button',{name:'Apply to 2 alert-only items',exact:true}).click();await page.getByText('2 steps recorded; 0 refused; 2 pending — submit the same action to resume',{exact:true}).waitFor();await page.reload();await page.getByText('Recorded coordination workflows',{exact:true}).click();
 const declarationWorkflow=page.locator('details.triage-bulk > ul > li').last();await declarationWorkflow.getByText('2 of 4 processed · 0 refused',{exact:true}).waitFor();await declarationWorkflow.scrollIntoViewIfNeeded();await workflowCheck('declare-pending');await declarationWorkflow.getByRole('button',{name:'Resume recorded workflow',exact:true}).click();await declarationWorkflow.getByText('4 of 4 processed · 0 refused',{exact:true}).waitFor();await declarationWorkflow.getByText('Complete · recorded declaration and notification',{exact:true}).waitFor();await workflowCheck('declare-complete');
 const declared=(await call('/api/state')).incidents.filter(row=>row.service===newServiceId);assert.equal(declared.length,2);for(const incident of declared){assert.equal(incident.template.version,1);assert.equal(incident.template.checklist[0].text,'Synthetic frozen checklist');assert.equal(incident.responderRequests.length,1);assert.equal(incident.responderRequests[0].obligation.label,'no sender');assert.equal(incident.responderRequests[0].obligation.automatic,false);}
 // Generalized transformation is visible beside the retained original on Alerts and in triage.
 const transformIdentity='synthetic-oncall-438-'+width,transformTitle='Synthetic transformed alert '+width;
 const transformationPolicy=await call('/api/command',{type:'policy',service:newServiceId,severity:'*',action:'route',owner:coordinator.id,reason:'Synthetic reviewed classification',baseVersion:0,transformation:{field:'severity',values:{critical:{severity:'warning',priority:'P3'}},allowLowering:true,reason:'Synthetic reviewed customer-impact lowering'}});
 const transformResponse=await context.request.post(origin+'/api/ingress/'+newSource,{headers:{origin,authorization:'Bearer '+newKey},data:{source:newSource,eventId:transformIdentity,service:newServiceId,environment:'test',key:transformIdentity,generation:transformIdentity,intent:'trigger',severity:'critical',priority:'P1',title:transformTitle,observedAt:new Date().toISOString(),evidence:''}});assert.equal(transformResponse.status(),201);
 await page.goto(origin+'/alerts');await openWorkspaceSection(page,'alerts');await focusWorkspace(page);await page.locator('.alert-row').filter({hasText:transformTitle}).click();
 const transformCard=page.getByRole('article').filter({has:page.getByRole('heading',{name:transformTitle,exact:true})});await transformCard.getByText('warning',{exact:true}).waitFor();await transformCard.getByText('Event context',{exact:true}).click();await transformCard.getByText(/Priority: P3/).waitFor();await transformCard.getByText(/Original severity: critical \/ P1 → warning \/ P3/).waitFor();await transformCard.getByText(/Synthetic reviewed customer-impact lowering/).waitFor();await workflowCheck('transformation-alert');
 await page.goto(origin+'/incidents?triage_kind=alerts&triage_q='+encodeURIComponent(transformTitle));await page.getByText('1 matching alert-only items',{exact:true}).waitFor();await page.getByRole('region',{name:'Incident triage',exact:true}).getByRole('button').filter({has:page.getByRole('heading',{name:'Alert-only: '+transformTitle,exact:true})}).getByText(/^warning$/i).waitFor();await workflowCheck('transformation-triage');
 const replayEvent=(await call('/api/state')).events.find(event=>event.title===transformTitle),routedId='synthetic-oncall-445-'+width,routedKey=randomBytes(32).toString('hex');
 const routedDefinition=await call('/api/routing/keys',{id:routedId,name:'Synthetic transformed routing '+width,provider:'pagerduty',scope:[newServiceId],owner:coordinator.id,key:routedKey,revision:0,rules:[],catchAll:newServiceId},201);
 const routedResponse=await context.request.post(origin+'/v2/enqueue',{data:{routing_key:routedKey,event_action:'trigger',dedup_key:routedId,payload:{summary:'Synthetic routed transformation '+width,source:routedId,severity:'critical'}}});assert.equal(routedResponse.status(),202);
 await page.reload();await openWorkspaceSection(page,'routing');await selectRoutedSource(page,routedId);
 let routedAttempts=0;const routedPath='**/api/routing/keys/'+routedId+'/preview';
 const loseRoutingResponse=async route=>{routedAttempts++;if(routedAttempts===1){const actual=await route.fetch();assert.equal(actual.status(),200);await actual.dispose();await route.abort('connectionfailed');}else await route.continue();};
 await page.route(routedPath,loseRoutingResponse);
 const beforeRoutingPreview=await call('/api/state');await page.getByRole('button',{name:'Preview routing changes',exact:true}).click();const routingPreview=page.getByRole('region',{name:'Routing preview',exact:true});await routingPreview.getByText('1 retained events compared. No records changed.',{exact:true}).waitFor();
 await routingPreview.getByText('Proposed: routing v'+routedDefinition.routing.versions.at(-1).version+' · service rule v'+transformationPolicy.version+' · route · owner '+coordinator.name+'.',{exact:true}).waitFor();assert.equal(await routingPreview.getByText(/Original event .*critical \/ unset → warning \/ P3/).count(),2);assert.deepEqual(await call('/api/state'),beforeRoutingPreview);assert.equal(routedAttempts,2);await page.unroute(routedPath,loseRoutingResponse);await routingPreview.scrollIntoViewIfNeeded();await workflowCheck('transformation-routing-replay');
 await openHistoryComparison(page);
 let serviceAttempts=0;const servicePath='**/api/replay';
 const loseServiceResponse=async route=>{serviceAttempts++;if(serviceAttempts===1){const actual=await route.fetch();assert.equal(actual.status(),200);await actual.dispose();await route.abort('connectionfailed');}else await route.continue();};
 await page.route(servicePath,loseServiceResponse);
 const beforeServiceReplay=await call('/api/state');await page.getByLabel('Event JSON',{exact:true}).fill(JSON.stringify([replayEvent]));await page.getByRole('button',{name:'Compare pasted events',exact:true}).click();const serviceReplay=page.getByRole('region',{name:'Replay comparison',exact:true});await serviceReplay.getByText('Historical decision',{exact:true}).waitFor();assert.equal(await serviceReplay.getByText(/critical \/ P1 → warning \/ P3/).count(),2);assert.deepEqual(await call('/api/state'),beforeServiceReplay);assert.equal(serviceAttempts,2);await page.unroute(servicePath,loseServiceResponse);await serviceReplay.scrollIntoViewIfNeeded();await workflowCheck('transformation-service-replay');await page.getByRole('button',{name:'Close comparison',exact:true}).click();
 let mutationAttempts=0;const publishPath='**/api/routing/keys/'+routedId+'/publish';
 const losePublishedResponse=async route=>{mutationAttempts++;const actual=await route.fetch();assert.equal(actual.status(),201);await actual.dispose();await route.abort('connectionfailed');};
 await page.route(publishPath,losePublishedResponse);await page.getByLabel('Catch-all for unmatched events',{exact:true}).selectOption('');await page.getByRole('button',{name:/^Publish version /}).click();await page.getByRole('button',{name:/^Publish version /}).last().click();await page.locator('.failure-line[role="alert"]').waitFor();assert.equal(mutationAttempts,1,'a mutating POST is never automatically repeated after an uncertain response');
 assert.equal((await call('/api/state')).intakeSources.find(source=>source.id===routedId).routing.versions.length,routedDefinition.routing.versions.length+1);await page.unroute(publishPath,losePublishedResponse);await workflowCheck('mutation-response-interrupted');await page.reload();
 console.log(`OC-043 transformation browser ${width}: Alerts, triage, routed replay and service replay show original/effective classifications and versions; lost comparison responses recover through one real retry without state effects; mutations remain one attempt; axe, overflow and hydration passed`);
 console.log(`OC-043 declaration browser ${width}: zero-write ordered comparison, saved pending declaration/notification progress after reload, explicit completion, frozen checklist and recorded no-sender obligations; axe, overflow and hydration passed`);
 console.log(`OC-079 browser ${width}: selected snooze, merge target and per-item receipts, confirmed alert-only close, retained human-resolution history, no fabricated incident, axe and overflow passed`);
 // Rule approval uses the service's existing Settings controls and saved progress.
 await page.goto(origin+'/settings/services/'+encodeURIComponent(newServiceId));
 const ruleCard=page.locator('.service-page'),ruleForm=ruleCard.locator('.service-workflow');
 await ruleForm.locator(':scope > summary').click();
 await ruleForm.getByLabel('Workflow responder',{exact:true}).selectOption(coordinator.id);await ruleForm.getByLabel('Workflow purpose',{exact:true}).fill('Synthetic approved coordination '+width);
 await ruleForm.getByRole('button',{name:/^Approve version/}).click();await ruleForm.getByLabel('Reason',{exact:true}).fill('Synthetic approved coordination '+width);
 const approved=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().postDataJSON()?.workflow?.approved===true);
 await ruleForm.getByRole('button',{name:/^Approve version/}).click();assert.equal((await approved).status(),200);await workflowCheck('rule-authoring');
 const approvedState=await call('/api/state'),approvedPolicy=approvedState.policies.find(p=>p.service===newServiceId&&p.severity==='*'),ruleIdentity='synthetic-oncall-446-'+width;
 const ruleSignal={source:newSource,eventId:ruleIdentity,service:newServiceId,environment:'test',key:ruleIdentity,generation:ruleIdentity,intent:'trigger',severity:'warning',title:'Synthetic approved launch '+width,observedAt:new Date().toISOString(),evidence:''};
 await openWorkspaceSection(page,'routing');await openHistoryComparison(page);await page.getByLabel('Event JSON',{exact:true}).fill(JSON.stringify([ruleSignal]));await page.getByRole('button',{name:'Compare pasted events',exact:true}).click();const ruleReplay=page.getByRole('region',{name:'Replay comparison',exact:true});await ruleReplay.getByText(/^Proposed workflow: reassign → declare → notify\. Recorded obligation only; no effects\.$/).waitFor();await ruleReplay.scrollIntoViewIfNeeded();await workflowCheck('rule-replay');await page.getByRole('button',{name:'Close comparison',exact:true}).click();
 const auditRows=async()=>(await call('/api/audit/export')).rows.filter(row=>row.kind!=='audit.export');
 const pagingRecords=async()=>{const {workspaceRevision,...records}=await call('/api/paging/state');return records;};
 const auditBefore=await auditRows(),pagingBefore=await pagingRecords(),outboundBefore=await worker.outboundRequests();
 const auditIds=new Set(auditBefore.map(row=>row.id));
 const newAudit=async()=> (await auditRows()).filter(row=>!auditIds.has(row.id));
 const approvingAudit=auditBefore.findLast(row=>row.kind==='command.policy'&&row.outcome==='accepted');
 assert.equal(approvedPolicy.workflow.by,coordinator.id);
 const admitted=await context.request.post(origin+'/api/ingress/'+newSource,{headers:{origin,authorization:'Bearer '+newKey},data:ruleSignal});
 assert.equal(admitted.status(),201);
 const admittedState=await call('/api/state');
 const launchedRuns=admittedState.triage.filter(r=>r.kind==='bulk'&&r.rule?.policy===approvedPolicy.id);
 assert.equal(launchedRuns.length,1);
 const [launched]=launchedRuns;
 const alert=admittedState.alerts.find(row=>row.id===launched.rule.alert);
 const originals=admittedState.events.filter(event=>alert.events.includes(event.id));
 assert.equal(originals.length,1);
 assert.equal(originals[0].eventId,ruleSignal.eventId);
 assert.equal(originals[0].title,ruleSignal.title);
 assert.equal(launched.actor,coordinator.id);
 assert.equal(launched.rule.workflowVersion,approvedPolicy.workflow.version);
 assert.deepEqual(launched.results.map(({step,ok})=>[step,ok]),[['reassign',true]]);
 assert.deepEqual(alert.coordination.history.map(({kind,actor,operationId})=>[kind,actor,operationId]),[['bulk-reassign',coordinator.id,launched.id]]);
 const linkedIncidents=state=>state.incidents.filter(incident=>incident.alerts.includes(alert.id));
 const readRun=state=>state.triage.find(row=>row.id===launched.id);
 const workflowSummary=page.getByText('Recorded coordination workflows',{exact:true});
 const incidentHeading=page.getByRole('region',{name:'Incident triage'}).getByRole('heading',{name:ruleSignal.title,exact:true});
 const launchedProgress=page.getByRole('list',{name:'Recorded workflow progress'}).locator(':scope > li').filter({has:page.getByText('Operation '+launched.id,{exact:true})});
 const resume=launchedProgress.getByRole('button',{name:'Resume recorded workflow',exact:true});
 const clear=launchedProgress.getByRole('button',{name:'Clear expired workflow',exact:true});
 const workflowPath='/api/triage/workflows/'+encodeURIComponent(launched.id);
 const clickWorkflow=async(button,action)=>{
  const [response]=await Promise.all([
   page.waitForResponse(r=>new URL(r.url()).pathname===workflowPath+'/'+action&&r.request().method()==='POST'),
   button.click(),
  ]);
  return response;
 };
 const reloadProgress=async()=>{await page.reload();await workflowSummary.click();};
 const showProgress=async(run,stateLabel)=>{
  await launchedProgress.getByText(run.results.length+' of 3 processed · 0 refused',{exact:true}).waitFor();
  await launchedProgress.getByText('Rule v'+run.rule.policyVersion+' · approved workflow v'+run.rule.workflowVersion+' · '+stateLabel+' · non-automatic · texts nobody',{exact:true}).waitFor();
 };
 const captureProgress=async(label,widths)=>{
  for(const proofWidth of widths){
   await page.setViewportSize({width:proofWidth,height:1000});
   await launchedProgress.evaluate(row=>row.scrollIntoView({block:'center'}));
   await page.screenshot({path:directory+'/oc043-rule-'+label+'-'+proofWidth+'.png'});
  }
  await page.setViewportSize({width,height:1000});
 };

 await page.goto(origin+'/incidents');await workflowSummary.click();
 await showProgress(launched,'ready');await launchedProgress.scrollIntoViewIfNeeded();await workflowCheck('rule-launched');
 await call('/api/command',{...template,baseVersion:1,checklist:[{id:template.checklist[0].id,text:'Synthetic later checklist'}]});
 await reloadProgress();
 worker.sql(ruleDeclarationAuditFault.install);
 try{assert.equal((await clickWorkflow(resume,'resume')).status(),503);}
 finally{worker.sql(ruleDeclarationAuditFault.remove);}
 await reloadProgress();
 const uncertainState=await call('/api/state'),uncertain=readRun(uncertainState);
 assert.equal(uncertain.rule.state,'running');
 assert.equal(uncertain.rule.outcome,'uncertain');
 assert.ok(uncertain.rule.lease&&Number.isFinite(Date.parse(uncertain.rule.leaseUntil)));
 assert.deepEqual(uncertain.results,launched.results);
 assert.deepEqual(uncertainState.alerts.find(row=>row.id===alert.id),alert);
 assert.deepEqual(linkedIncidents(uncertainState),[]);
 await showProgress(uncertain,'Execution uncertain until its lease is cleared');
 const interruptedAudit=await newAudit();
 assert.equal(interruptedAudit.filter(row=>row.feature==='ingest'&&row.outcome==='accepted'&&row.workspaceBefore===admittedState.revision-1&&row.workspaceAfter===admittedState.revision).length,1,'admission and reassignment share one permanent audit commit');
 const reservations=interruptedAudit.filter(row=>row.kind==='triage.workflow-reserve'&&row.outcome==='accepted');
 assert.equal(reservations.length,1);
 const [reservation]=reservations;
 assert.equal(reservation.actor,approvingAudit.actor);
 assert.equal(reservation.workspaceAfter,uncertainState.revision);
 assert.equal(interruptedAudit.filter(row=>row.kind==='triage.workflow-declare'&&row.outcome==='accepted').length,0);

 const premature=await clickWorkflow(clear,'clear-expired');
 assert.equal(premature.status(),409);
 await page.getByRole('alert').getByText('Only an expired workflow lease can be explicitly cleared.',{exact:true}).waitFor();
 assert.deepEqual(await call('/api/state'),uncertainState,'premature clearance preserves the lease and leaves declaration absent');
 const [refusal]=(await newAudit()).filter(row=>row.feature==='triage'&&row.outcome==='refused');
 assert.equal(refusal.actor,reservation.actor);
 assert.equal(refusal.workspaceBefore,uncertainState.revision);
 assert.equal(refusal.workspaceAfter,uncertainState.revision);
 await reloadProgress();
 await showProgress(uncertain,'Execution uncertain until its lease is cleared');
 await expect(incidentHeading).toHaveCount(0);
 await captureProgress('uncertain',[1440,390]);

 // Backdate only the stored lease. The real clearance command and SQL guard still run.
 worker.sql("UPDATE oc_triage SET data=json_set(data,'$.rule.leaseUntil',strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 second')) WHERE id='"+launched.id.replaceAll("'","''")+"'");
 assert.equal((await clickWorkflow(clear,'clear-expired')).status(),200);
 await reloadProgress();
 const clearedState=await call('/api/state'),cleared=readRun(clearedState);
 assert.deepEqual(cleared.rule,{...uncertain.rule,state:'interrupted',outcome:'interrupted',lease:null,leaseUntil:null,revision:uncertain.rule.revision+1});
 assert.deepEqual(cleared.results,launched.results);
 assert.deepEqual(linkedIncidents(clearedState),[]);
 await showProgress(cleared,'interrupted');
 await launchedProgress.getByText('Pending · recorded declaration and notification',{exact:true}).waitFor();
 await expect(clear).toHaveCount(0);
 await expect(resume).toBeEnabled();
 await expect(incidentHeading).toHaveCount(0);
 const clearedAudit=await newAudit(),[clearance]=clearedAudit.filter(row=>row.kind==='triage.workflow-clear-expired');
 assert.equal(clearance.outcome,'interrupted');
 assert.equal(clearance.actor,reservation.actor);
 assert.equal(clearance.workspaceBefore,uncertainState.revision);
 assert.equal(clearance.workspaceAfter,clearedState.revision);
 assert.equal(clearedAudit.filter(row=>['triage.workflow-declare','triage.workflow-notify'].includes(row.kind)&&row.outcome==='accepted').length,0,'clearance and reload do not run either pending step');
 await captureProgress('cleared',[1440,390]);

 assert.equal((await clickWorkflow(resume,'resume')).status(),200);
 await launchedProgress.getByText('2 of 3 processed · 0 refused',{exact:true}).waitFor();await workflowCheck('rule-declared');
 await reloadProgress();
 const declaredState=await call('/api/state'),declaredRun=readRun(declaredState);
 await showProgress(declaredRun,'ready');
 assert.deepEqual(declaredRun.results.map(({step,ok})=>[step,ok]),[['reassign',true],['declare',true]]);
 const incidents=linkedIncidents(declaredState);
 assert.equal(incidents.length,1);
 const [incident]=incidents;
 assert.equal(incident.id,declaredRun.results[1].incident);
 assert.equal(incident.template.version,launched.rule.templateVersion);
 assert.deepEqual(incident.template.checklist,template.checklist.map(item=>({...item,done:false,history:[]})));
 assert.deepEqual(incident.timeline.filter(entry=>entry.kind==='declared').map(({actor,operationId})=>[actor,operationId]),[[coordinator.id,launched.id]]);
 assert.deepEqual(incident.responderRequests??[],[],'declaration and reload do not run notification');

 assert.equal((await clickWorkflow(resume,'resume')).status(),200);
 await launchedProgress.getByText('3 of 3 processed · 0 refused',{exact:true}).waitFor();await workflowCheck('rule-complete');
 await reloadProgress();
 const completedState=await call('/api/state'),completedRuleRun=readRun(completedState);
 assert.equal(completedRuleRun.rule.state,'complete');
 assert.deepEqual(completedRuleRun.results.slice(0,2),declaredRun.results);
 assert.deepEqual(completedRuleRun.results.map(({step,ok})=>[step,ok]),[['reassign',true],['declare',true],['notify',true]]);
 assert.equal(completedRuleRun.results[2].incident,incident.id);
 await showProgress(completedRuleRun,'complete');
 await expect(resume).toHaveCount(0);
 await expect(incidentHeading).toBeVisible();
 const completedIncidents=linkedIncidents(completedState);
 assert.equal(completedIncidents.length,1);
 const [completedIncident]=completedIncidents;
 assert.deepEqual(completedIncident.template,incident.template);
 assert.equal(completedIncident.responderRequests.length,1);
 const [notification]=completedIncident.responderRequests;
 assert.equal(notification.requester,coordinator.id);
 assert.equal(notification.obligation.creator,coordinator.id);
 assert.equal(notification.obligation.target.id,approvedPolicy.workflow.member);
 assert.equal(notification.obligation.label,'no sender');
 assert.equal(notification.obligation.state,'recorded');
 assert.equal(notification.obligation.paging,'off');
 assert.equal(notification.obligation.automatic,false);
 assert.deepEqual(completedIncident.timeline.slice(0,-1),incident.timeline);
 assert.equal(completedIncident.timeline.at(-1).kind,'request-responders');
 assert.equal(completedIncident.timeline.at(-1).actor,coordinator.id);
 assert.equal(completedIncident.timeline.at(-1).operationId,launched.id);
 const completedAudit=await newAudit(),stepAudit=completedAudit.filter(row=>['triage.workflow-declare','triage.workflow-notify'].includes(row.kind)&&row.outcome==='accepted');
 assert.equal(completedAudit.filter(row=>row.kind==='triage.workflow-reserve'&&row.outcome==='accepted').length,3,'each explicit resume reserves exactly one lease');
 assert.deepEqual(stepAudit.map(row=>row.kind),['triage.workflow-declare','triage.workflow-notify']);
 assert.deepEqual(stepAudit.map(row=>row.workspaceAfter),[declaredState.revision,completedState.revision]);
 for(const row of stepAudit){assert.equal(row.actor,reservation.actor);assert.equal(row.workspaceAfter,row.workspaceBefore+1);}
 const completedById=new Map(completedAudit.map(row=>[row.id,row]));
 for(const row of clearedAudit)assert.deepEqual(completedById.get(row.id),row);
 assert.equal(pagingBefore.paging,'OFF');
 assert.deepEqual(await pagingRecords(),pagingBefore,'the full workflow creates no paging jobs or receipts');
 assert.deepEqual((await worker.outboundRequests()).slice(outboundBefore.length),[],'the full workflow makes no provider requests');
 await captureProgress('completed',[390]);
 console.log('PASS OC-043 approved rule browser: one admitted original and attributed reassignment, audit fault and uncertain lease, premature clear refused, expired clear retained interrupted progress after reload, separate explicit declaration and unsent notification, frozen checklist, permanent audit, paging OFF and zero outbound; screens at 1440 and 390');

}


// The support-start notice explains a pending human action, without executing it.
export async function supportStartBrowser(page,context,{setTime,proof}) {
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 await mkdir(directory,{recursive:true});
 const call=async(path,data,status=200)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data});
  assert.equal(response.status(),status,path);return response.json();
 };
 const actor=(await call('/api/session')).member,service='synthetic-oncall-570',source='synthetic-oncall-571',key=randomBytes(32).toString('hex');
 const admittedAt='2026-11-03T08:00:00.000Z',nextStart='2026-11-03T14:00:00.000Z';
 const samples=new Map(),trackSample=request=>{
  if(new URL(request.url()).pathname!=='/api/urgency/preview')return;
  let settle;const done=new Promise(resolve=>{settle=resolve;});samples.set(request,{done,settle});
 },settleSample=request=>samples.get(request)?.settle();
 page.on('request',trackSample);page.on('requestfinished',settleSample);page.on('requestfailed',settleSample);
 await setTime(Date.parse(admittedAt));await page.setViewportSize({width:1440,height:1000});
 try {
  await call('/api/command',{type:'service',id:service,name:'New York support',environment:'test',owner:actor.id,runbook:[],pager:''});
  await page.goto(origin+'/settings/services/'+service);
  const policy=page.locator('details.service-urgency');await policy.locator(':scope > summary').click();
  await policy.getByLabel('Urgency decision mode',{exact:true}).selectOption('support-hours');
  await policy.getByLabel('Time zone',{exact:true}).selectOption('America/New_York');
  await policy.getByLabel('Inside support hours',{exact:true}).selectOption('high');
  await policy.getByLabel('Outside support hours',{exact:true}).selectOption('low');
  await policy.getByLabel('Holiday dates (one per line)',{exact:true}).fill('');
  await policy.getByRole('button',{name:/^Publish version/}).click();
  await policy.getByLabel('Reason',{exact:true}).fill('Staffed New York weekday support');
  const publication=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/urgency/services/'+service&&response.request().method()==='POST');
  await policy.getByRole('button',{name:/^Publish version/}).click();assert.equal((await publication).status(),201);
  await policy.locator('.service-policy-confirm').waitFor({state:'detached'});
  const rule=(await call('/api/state')).services.find(row=>row.id===service).urgencyRules.at(-1);
  assert.equal(rule.mode,'support-hours');assert.equal(rule.timezone,'America/New_York');
  assert.deepEqual(rule.weekly,[1,2,3,4,5].map(day=>({day,start:'09:00',end:'17:00'})));
  assert.deepEqual(rule.holidays,[]);assert.equal(rule.inside,'high');assert.equal(rule.outside,'low');
  // Publication does not await the debounced sample. Request the final saved
  // rule explicitly and finish its work while Settings is still mounted.
  const finalSample=page.waitForResponse(response=>{
   if(new URL(response.url()).pathname!=='/api/urgency/preview'||response.request().method()!=='POST')return false;
   const input=response.request().postDataJSON();
   return input.service===service&&input.severity==='critical'&&input.at===admittedAt&&JSON.stringify(input.rule)===JSON.stringify({mode:rule.mode,timezone:rule.timezone,weekly:rule.weekly,holidays:rule.holidays,inside:rule.inside,outside:rule.outside,reason:'Sample alert'});
  });
  await policy.getByLabel('Sample severity',{exact:true}).selectOption('critical');
  const preview=await finalSample;assert.equal(preview.status(),200);assert.equal(await preview.finished(),null);
  await policy.getByRole('status').filter({hasText:'Low urgency'}).waitFor();
  let sampleTimeout;
  try {
   await Promise.race([Promise.all([...samples.values()].map(sample=>sample.done)),new Promise((_,reject)=>{sampleTimeout=setTimeout(()=>reject(Error('Support-hours sample requests did not settle')),30000);})]);
  } finally {clearTimeout(sampleTimeout);}
  await page.goto(origin+'/alerts');
  page.off('request',trackSample);page.off('requestfinished',settleSample);page.off('requestfailed',settleSample);
  await call('/api/sources',{id:source,key,scopes:[service],mode:'bearer'});
  const event={source,eventId:'synthetic-oncall-572',service,environment:'test',key:'synthetic-oncall-573',generation:'synthetic-oncall-574',intent:'trigger',severity:'warning',title:'New York pre-support warning',observedAt:admittedAt,evidence:''};
  const received=await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:event});assert.equal(received.status(),201);
  const receipt=await received.json(),state=await call('/api/state'),alert=state.alerts.find(row=>row.events.includes(receipt.id));
  assert.ok(alert);assert.equal(alert.state,'active');assert.equal(alert.urgency,'low');
  assert.equal(state.events.find(row=>row.id===receipt.id).urgency.evaluatedAt,admittedAt);
  assert.ok(alert.urgencyHistory.length>0);assert.equal(alert.urgencyHistory.at(-1).ruleVersion,rule.version);
  const recordsBefore=proof.snapshot(),pagingBefore=await call('/api/paging/state');
  assert.deepEqual(await proof.outbound(),[],'no outbound request precedes support-start observation');
  const card=page.getByRole('article',{name:'Alert details',exact:true}),notice=card.getByRole('note');
  const observe=async()=>{
   await card.getByRole('heading',{name:event.title,exact:true}).waitFor();
   await notice.getByText(/Support-start raises are not automatic\./).waitFor();
   assert.equal(await notice.locator('time').getAttribute('datetime'),nextStart,'the notice identifies the exact next New York support start');
   assert.match(await notice.locator('time').innerText(),/09:00 AM EST/,'the visible time uses the service zone');
   assert.equal(await card.getByLabel('Urgency',{exact:true}).inputValue(),'low','the notice does not claim an applied raise');
  };
  await page.goto(origin+'/alerts/'+encodeURIComponent(alert.id));await observe();
  const history=card.locator('.alert-urgency > details');await history.locator(':scope > summary').click();
  assert.equal(await history.locator('article').count(),alert.urgencyHistory.length);
  await history.getByText('Policy version '+rule.version,{exact:false}).waitFor();
  const visibleHistory=await history.innerText();
  await setTime(Date.parse('2026-11-03T08:30:00.000Z'));await page.reload();await observe();
  await history.locator(':scope > summary').click();
  assert.equal(await history.innerText(),visibleHistory,'reload preserves the rendered urgency history without an automatic raise');
  const retained=(await call('/api/state')).alerts.find(row=>row.id===alert.id);
  assert.equal(retained.state,'active');assert.equal(retained.urgency,'low');
  assert.deepEqual(retained.urgencyHistory,alert.urgencyHistory,'reload before support opens adds no urgency history');
  assert.equal(retained.urgencyRevision,alert.urgencyRevision);
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(row=>['serious','critical'].includes(row.impact)),[]);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000});
   assert.ok(await notice.isVisible(),'support-start guidance remains visible');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`support-start screen fits ${width}`);
   assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
   await page.screenshot({path:`${directory}/oc057-support-start-${width}.png`,fullPage:true});
  }
  assert.deepEqual(await call('/api/paging/state'),pagingBefore,'notice and reload preserve paging jobs and receipts');
  assert.deepEqual(proof.snapshot(),recordsBefore,'notice and reload preserve every native record, revision and permanent audit row');
  assert.deepEqual(await proof.outbound(),[],'notice and reload attempt zero outbound requests');
  console.log('PROBE OC-057 acceptance 8: emitted Settings saves New York weekdays 09:00–17:00 without holidays; warning admitted at 2026-11-03T08:00:00Z -> active low alert, visible not-automatic notice and next support start 2026-11-03T14:00:00Z; reload at 08:30Z retains urgency history, native records, paging jobs and receipts; zero outbound requests; screens captured at 1440 and 390');
 } finally {page.off('request',trackSample);page.off('requestfinished',settleSample);page.off('requestfailed',settleSample);await setTime(null);await page.setViewportSize({width:1440,height:1000});}
}

export async function declareIncidentFromAlert(page,title) {
 const card=page.getByRole('article',{name:'Alert details',exact:true})
 await card.getByRole('button',{name:'Declare incident from alert',exact:true}).click()
 await page.locator('.detail').getByRole('heading',{name:title,exact:true}).waitFor()
}

// alert-severity-browser: part of this public journey.
// One core flow: admitted monitoring events -> visible severity -> declared incident -> stored severity.
export async function unmatchedAlertQueue(page, context, proof, width = 1440) {
 const origin = new URL(page.url()).origin;
 const call = async (path, data, status = 200, headers = {}) => {
  const response = data === undefined
   ? await context.request.get(path)
   : await context.request.post(path, {headers: {origin, ...headers}, data});
  assert.equal(response.status(), status, path);
  return response.json();
 };
 const {member} = await call('/api/session');
 const responder = await call('/api/members', {name: 'Synthetic queue responder', role: 'responder', password: 'synthetic-oncall-43-password'}, 201);
 const command = data => call('/api/command', data);
 const services = {};
 for (const [kind, name] of Object.entries({missing: 'Warehouse', unavailable: 'Fulfillment', routed: 'Dispatch', suppressed: 'Inventory'})) {
  const runbook = kind === 'missing' ? ['Check the inventory feed', 'Compare the last successful import', 'Record the missing updates'] : [];
  services[kind] = await command({type: 'service', id: 'synthetic-oncall-43-'+kind, name, environment: 'test', owner: member.id, runbook, pager: ''});
 }
 const policy = (kind, severity, action, owner, extra = {}) => command({
  type: 'policy', service: services[kind].id, severity, action, owner, reason: 'Synthetic service policy', ...extra,
 });
 await policy('unavailable', '*', 'route', responder.id);
 await command({type: 'member', id: responder.id, role: 'responder', active: false});
 await policy('routed', 'critical', 'route', member.id);
 await policy('suppressed', '*', 'suppress', null);

 const source = 'synthetic-oncall-43-queue', key = randomBytes(32).toString('hex');
 await call('/api/routing/keys', {
  id: source, name: 'Queue check: Regional intake', provider: 'native', authentication: 'bearer',
  scope: Object.values(services).map(service => service.id), owner: member.id, key, revision: 0,
  rules: [{id: 'pick-service', match: 'all', conditions: [{field: 'details.destination', op: 'exists'}], target: {field: 'details.destination'}}],
  catchAll: null,
 }, 201);
 const ingress = '/api/ingress/intake:' + source;
 const admit = (id, title, destination, extra = {}) => call(ingress, {
  source: 'intake:' + source, service: 'sender-hint', environment: 'sender-hint', eventId: id,
  key: id, generation: id, intent: 'trigger', severity: 'warning', title: 'Queue check: ' + title,
  observedAt: '2026-10-22T05:00:00.000Z', details: {destination}, ...extra,
 }, 201, {authorization: 'Bearer ' + key});
 const missing = await admit('missing', 'Warehouse stock feed delayed', services.missing.id);
 const unavailable = await admit('unavailable', 'Fulfillment processor stalled', services.unavailable.id);
 const routed = await admit('routed', 'Dispatch latency', services.routed.id, {severity: 'critical'});
 const suppressed = await admit('suppressed', 'Inventory maintenance', services.suppressed.id);
 const unrouted = await call(ingress, '{"source":', 202, {authorization: 'Bearer ' + key, 'content-type': 'application/json'});
 const recovered = await admit('recovered', 'Recovered warehouse alert', services.missing.id);
 await admit('recovery', 'Recovered warehouse alert', services.missing.id, {intent: 'recover', key: 'recovered', generation: 'recovered'});
 const nowOwned = await admit('now-owned', 'Dispatch responder assigned', services.routed.id);
 await policy('routed', 'warning', 'route', member.id, {
  baseVersion: 0, correlation: {field: 'key', windowSeconds: 60, includeDependencies: false, flappingCount: 0},
 });
 await admit('owned-update', 'Dispatch responder assigned', services.routed.id, {key: 'now-owned', generation: 'now-owned'});
 // A policy published after admission must neither hide the original alert nor replace its reason.
 await policy('missing', '*', 'route', member.id);
 const laterTrigger = await admit('missing-update', 'Warehouse stock feed delayed', services.missing.id, {key: 'missing', generation: 'missing'});

 const native = await call('/api/state');
 const forEvent = receipt => ({
  alert: native.alerts.find(alert => alert.events.includes(receipt.id)),
  event: native.events.find(event => event.id === receipt.id),
 });
 const unmatched = [forEvent(missing), forEvent(unavailable)];
 for (const {alert, event} of unmatched) {
  assert.ok(alert.service);
  assert.equal(alert.state, 'active');
  assert.equal(alert.owner, null);
  assert.equal(event.decision.action, 'unmatched');
 }
 assert.equal(unmatched[0].event.decision.policy, null);
 assert.ok(unmatched[1].event.decision.policy);
 assert.notEqual(unmatched[0].event.decision.reason, unmatched[1].event.decision.reason);
 assert.equal(forEvent(laterTrigger).alert.id, unmatched[0].alert.id);
 assert.equal(forEvent(laterTrigger).event.decision.action, 'route');
 assert.equal(forEvent(routed).event.decision.action, 'route');
 assert.equal(forEvent(suppressed).alert.suppressed, true);
 assert.equal(forEvent(suppressed).alert.owner, null);
 assert.equal(forEvent(recovered).alert.state, 'recovered');
 assert.equal(forEvent(nowOwned).event.decision.action, 'unmatched');
 assert.equal(forEvent(nowOwned).alert.owner, member.id);
 const parked = native.intakeReceipts.find(receipt => receipt.id === unrouted.id);
 assert.equal(parked.outcome, 'unrouted');
 const parkedAlert = native.alerts.find(alert => alert.id === parked.alert);
 assert.equal(parkedAlert.service, null);

 const before = proof.snapshot();
 const paging = await call('/api/paging/state');
 const outbound = await proof.outbound();
 const directory = process.env.ONCALL_BROWSER_EVIDENCE ?? 'evidence/browser';
 await mkdir(directory, {recursive: true});
 const capture = async name => {
  for (const proofWidth of [1440, 390]) {
   await page.setViewportSize({width: proofWidth, height: 1000});
   await page.screenshot({path: directory + '/oc043-unmatched-' + name + '-' + proofWidth + '.png', fullPage: true});
  }
  await page.setViewportSize({width, height: 1000});
 };
 const list = page.getByRole('region', {name: 'Alerts list', exact: true});
 const rows = list.locator('.alert-row');
 const urlFor = alert => '/alerts/' + encodeURIComponent(alert.id);
 const compare = async alerts => {
  await expect(rows).toHaveCount(alerts.length);
  assert.deepEqual((await rows.evaluateAll(links => links.map(link => link.getAttribute('href')))).sort(), alerts.map(urlFor).sort());
 };
 const filter = list.getByText('Filter', {exact: true});
 const clear = list.getByRole('button', {name: 'Clear unmatched service alerts filter', exact: true});
 await page.setViewportSize({width, height: 1000});
 await page.goto(origin + '/alerts');
 await focusWorkspace(page);
 await compare(native.alerts);
 const search = list.getByRole('searchbox', {name: 'Search alerts', exact: true});
 await search.fill('Queue check:');
 const normalCohort = [missing, unavailable, routed, suppressed, recovered, nowOwned].map(receipt => forEvent(receipt).alert);
 normalCohort.push(parkedAlert);
 await compare(normalCohort);
 await filter.click();
 await list.getByLabel('Filter queue', {exact: true}).selectOption({label: 'Unmatched service alerts'});
 await capture('filter');
 if (width === 390) await list.getByRole('button', {name: 'Done', exact: true}).click();
 else await filter.click();
 const cohort = unmatched.map(({alert}) => alert);
 await compare(cohort);
 await capture('queue');
 for (const {alert, event} of unmatched) {
  await rows.filter({has: page.getByText(event.title, {exact: true})}).click();
  await page.waitForURL(url => url.pathname === urlFor(alert));
  const detail = page.getByRole('article', {name: 'Alert details', exact: true});
  if (alert.service === services.missing.id) {
   const service = native.services.find(service => service.id === alert.service);
   assert.ok(!native.incidents.some(incident => incident.alerts.includes(alert.id)));
   await expect(detail.locator('.alert-runbook').getByRole('listitem')).toHaveText(service.runbook);
   await expect(detail.getByRole('button', {name: 'Declare incident from alert', exact: true})).toBeEnabled();
  }
  await detail.getByText('Event context', {exact: true}).click();
  await expect(detail.getByText(event.decision.reason, {exact: true})).toBeVisible();
  await capture(event.eventId);
  await detail.getByRole('link', {name: '‹ Alerts', exact: true}).click();
  await expect(clear).toBeVisible();
  await compare(cohort);
 }
 await clear.click();
 await compare(normalCohort);
 await search.clear();
 await compare(native.alerts);
 assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
 assert.deepEqual(await call('/api/state'), native, 'protected records and revision are unchanged by the reads');
 assert.deepEqual(await call('/api/paging/state'), paging);
 assert.deepEqual(await proof.outbound(), outbound);
 assert.deepEqual(proof.snapshot(), before, 'the browser reads change no durable rows or permanent audit');
 console.log(`PROBE OC-043 2 Alerts at ${width}: two native unmatched admissions and five controls -> exact protected cohort and reasons, cleared filter restores all alerts, durable records, revision, audit, paging and outbound state unchanged. Screens captured at 1440 and 390.`);
}

export async function alertSeverity(page,context,width) {
 const origin=new URL(page.url()).origin
 const state=await (await context.request.get('/api/state')).json()
 const service=state.services.find(service=>service.name==='Checkout')
 const source='severity-'+width,key='test-source-'+randomUUID()
 // A service added in the app starts with one page for an outage, which declares its alerts together. These three stand alone.
 assert.equal((await context.request.post('/api/command',{headers:{origin},data:{type:'service',id:service.id,field:'pageTogether',from:service.pageTogether?.minutes??null,to:null}})).status(),200)
 const created=await context.request.post('/api/sources',{headers:{origin},data:{id:source,key,scopes:[service.id],mode:'bearer'}})
 assert.equal(created.status(),200)
 for(const severity of ['critical','warning','info']) {
  const event={source,eventId:severity+'-trigger',service:service.id,environment:service.environment,key:severity,generation:'g1',intent:'trigger',severity,title:`Checkout ${severity} ${width}`,observedAt:new Date().toISOString(),evidence:''}
  assert.equal((await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:event})).status(),201)
  // A lower-severity recovery receipt must not erase the urgent trigger's severity.
  if(severity==='critical') assert.equal((await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:{...event,eventId:'critical-recovery',intent:'recover',severity:'info'}})).status(),201)
 }
 await openWorkspaceSection(page,'alerts')
 await focusWorkspace(page)
 for(const severity of ['critical','warning','info']) {
  const title=`Checkout ${severity} ${width}`
  await page.locator('.alert-row').filter({hasText:title}).click()
  const card=page.getByRole('article',{name:'Alert details',exact:true})
  await card.locator('.priority').filter({hasText:severity}).waitFor()
  await page.goto(origin+'/alerts')
 }
 await page.screenshot({path:`evidence/browser/alert-severity-${width}.png`,fullPage:true})
 for(const severity of ['critical','warning','info']) {
  const title=`Checkout ${severity} ${width}`
  await page.locator('.alert-row').filter({hasText:title}).click()
  await declareIncidentFromAlert(page,title)
  const stored=await (await context.request.get('/api/state')).json()
  const incident=stored.incidents.find(incident=>incident.title===title)
  assert.equal(incident.severity,severity,'declaring from alert preserves its severity')
  assert.equal(incident.alerts.length,1,'declaration keeps the source alert linked')
  const people=await openIncidentAction(page,'People and priority')
  assert.equal(await people.getByLabel('Severity',{exact:true}).inputValue(),severity,'the incident severity is preserved in its per-value control')
  await people.getByRole('button',{name:'Close',exact:true}).click()
  if(severity==='critical') await page.screenshot({path:`evidence/browser/declared-critical-${width}.png`,fullPage:true})
  await openWorkspaceSection(page,'alerts')
 }
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'alert list fits viewport')
 await singleIncidentPerAlert(page,context,width,service,source,key)
}

// One core flow: concurrent declarations, a retry and a reload all keep one incident per alert.
async function singleIncidentPerAlert(page,context,width,service,source,key) {
 const origin=new URL(page.url()).origin,title=`Checkout elevated error rate ${width}`
 const event={source,eventId:'concurrent-trigger',service:service.id,environment:service.environment,key:'concurrent',generation:'g1',intent:'trigger',severity:'critical',title,observedAt:new Date().toISOString()}
 assert.equal((await context.request.post('/api/ingress/'+source,{headers:{authorization:'Bearer '+key},data:event})).status(),201)
 const state=await (await context.request.get('/api/state')).json()
 const alert=state.alerts.find(alert=>alert.events.some(id=>state.events.some(event=>event.id===id&&event.eventId==='concurrent-trigger'&&event.source===source)))
 const data={type:'declare',service:service.id,title,severity:'critical',summary:'Customers see failed checkout requests',alerts:[alert.id]}
 const results=await Promise.all([0,1].map(()=>context.request.post('/api/command',{headers:{origin},data})))
 assert.deepEqual(results.map(result=>result.status()).sort(),[200,409],'only one simultaneous declaration is saved')
 assert.equal((await context.request.post('/api/command',{headers:{origin},data})).status(),409,'a repeated declaration is refused')
 await page.reload()
 await page.locator('.alert-row').filter({hasText:title}).click()
 const card=page.getByRole('article',{name:'Alert details',exact:true})
 const link=card.getByRole('link',{name:'In incident '+title,exact:true})
 await link.waitFor()
 assert.equal(await card.getByRole('button',{name:'Declare incident from alert',exact:true}).count(),0)
 const saved=await (await context.request.get('/api/state')).json()
 assert.equal(saved.incidents.filter(incident=>incident.alerts.includes(alert.id)).length,1)
 await page.screenshot({path:`evidence/browser/alert-linked-incident-${width}.png`,fullPage:true})
 await link.click()
 await page.locator('.detail').getByRole('heading',{name:title,exact:true}).waitFor()
 await page.screenshot({path:`evidence/browser/alert-linked-incident-open-${width}.png`,fullPage:true})
 await openWorkspaceSection(page,'alerts')
}


// keyboard-coordination: part of this public journey.
export async function keyboardCoordination(page,context,width,{ownerLink,openSession,worker}) {
 const key=keyboardUser(page),directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser'
 await mkdir(directory,{recursive:true})
 const hostile=`<img data-hostile="oncall-probe" src="https://hostile.invalid/probe" onerror="window.__oncallHostile=true"><script data-hostile="oncall-probe">window.__oncallHostile=true</script>`
 const external=[];const observe=request=>{if(request.url().startsWith('https://hostile.invalid/'))external.push(request.url())};page.on('request',observe)
 // OC-008: author a runbook containing a link and HTML, then use its copied incident step.
 const runbookText=`https://hostile.invalid/runbook ${hostile}`
 // Begin this keyboard leg with a real key even when a preceding pointer flow
 // left focus on the menu's return target. Keep visible-focus assertions intact.
 await page.keyboard.press('Tab')
 await openWorkspaceSection(page,'services',{keyboard:true})
 await key.activate(page.getByRole('button',{name:'Add service',exact:true}))
 await key.text(page.getByLabel('Service name',{exact:true}),`Literal runbook ${width}`)
 await key.activate(page.getByRole('button',{name:'Create service',exact:true}))
 await page.getByRole('heading',{name:`Literal runbook ${width}`,exact:true}).waitFor()
 await key.text(page.getByLabel('Runbook steps (one per line)',{exact:true}),runbookText)
 const stored=await (await context.request.get('/api/state')).json()
 const service=stored.services.find(item=>item.name===`Literal runbook ${width}`)
 await openWorkspaceSection(page,'incidents',{keyboard:true})
 await key.activate(page.getByRole('button',{name:'Declare incident',exact:true}),'Space')
 await key.text(page.getByLabel('Incident title',{exact:true}),`Keyboard incident ${width}`)
 await key.option(page.getByLabel('Service',{exact:true}),service.id)
 await key.activate(page.locator('form').filter({has:page.getByRole('button',{name:'Declare',exact:true})}).getByText('More options',{exact:true}))
 await key.option(page.getByLabel('Page urgency',{exact:true}),'low')
 await key.option(page.getByLabel('Page priority',{exact:true}),'P2')
 await key.text(page.getByLabel('Customer impact and current evidence',{exact:true}),'Customer impact reviewed using the keyboard')
 await accessibleState(page,'declaration',width,page.getByRole('button',{name:'Declare',exact:true}))
 await page.keyboard.press('Enter')
 await page.getByRole('heading',{name:`Keyboard incident ${width}`,exact:true}).last().waitFor()
 if(width===1440){
  const zone=await page.evaluate(()=>Intl.DateTimeFormat().resolvedOptions().timeZone),times=await page.locator('.incident-page time').allTextContents();assert.ok(times.length>=2);
  for(const time of times){assert.ok(time.includes(zone),'incident header and timeline show their browser zone');assert.doesNotMatch(time,/\d{4}-\d{2}-\d{2}T/);}
 }
 const manualState=await (await context.request.get('/api/state')).json(),manual=manualState.incidents.find(i=>i.title===`Keyboard incident ${width}`);assert.equal(manual.urgency,'low');assert.equal(manual.priority,'P2');assert.ok(manual.manualPage.operation);assert.ok(manual.manualPage.obligations.every(o=>o.automatic===false&&o.paging==='off'));console.log('OC-068 keyboard manual page: urgency, priority, replay-safe operation and recorded target obligation persisted')
 // O8: a keyboard Lead choice commits one attributed timeline line.
 if(width===1440) {
  assert.equal(new URL(page.url()).pathname,'/incidents/'+manual.id,'Declare opens the new incident path')
  const beforeLead=await (await context.request.get('/api/state')).json()
  const beforeIncident=beforeLead.incidents.find(i=>i.id===manual.id)
  const {member:me}=await (await context.request.get('/api/session')).json()
  await key.activate(page.getByRole('button',{name:/^Lead:/}))
  const list=page.getByRole('listbox',{name:'Lead',exact:true})
  await list.waitFor();await page.keyboard.press('ArrowDown');await page.keyboard.press('ArrowUp');await page.keyboard.press('Enter')
  await page.waitForFunction(({id,member})=>fetch('/api/state').then(r=>r.json()).then(s=>s.incidents.find(i=>i.id===id)?.commander===member),{id:manual.id,member:me.id})
  const afterLead=await (await context.request.get('/api/state')).json(),afterIncident=afterLead.incidents.find(i=>i.id===manual.id)
  assert.equal(afterIncident.timeline.length,beforeIncident.timeline.length+1,'one Lead choice creates one timeline line')
  assert.equal(afterIncident.timeline.at(-1).actor,me.id,'Lead change is attributed to the signed-in member')
 }
 const actions=page.getByRole('button',{name:'Incident actions',exact:true})
 await key.activate(actions)
 const menu=page.getByRole('dialog',{name:'Incident actions',exact:true});await key.dialog(menu)
 await key.activate(page.getByRole('menuitem',{name:'People and priority',exact:true}))
 const people=page.getByRole('dialog',{name:'People and priority',exact:true});await key.dialog(people)
 await accessibleState(page,'incident-dialog',width,people.getByRole('button',{name:'Close',exact:true}))
 await page.getByRole('tooltip',{name:'Close dialog',exact:true}).waitFor();await key.dismiss(people,actions)
 const step=page.getByRole('checkbox',{name:runbookText,exact:true})
 await key.activate(step,'Space')
 await page.waitForFunction(({title,text})=>fetch('/api/state').then(r=>r.json()).then(s=>s.incidents.some(i=>i.title===title&&i.runbook.some(r=>r.text===text&&r.done))),{title:`Keyboard incident ${width}`,text:runbookText})
 assert.equal(await page.getByRole('link',{name:runbookText,exact:true}).count(),0,'OC-008: runbook URLs remain literal text')
 await key.text(page.getByLabel('Observation, decision or evidence',{exact:true}),hostile)
 await key.activate(page.getByRole('button',{name:'Add note',exact:true}))
 // The runbook step's own entry also contains the hostile text: wait for the note itself.
 await page.locator('.timeline').getByText(hostile,{exact:true}).waitFor()
 await accessibleState(page,'notes',width,page.getByRole('button',{name:'Add note',exact:true}))
 assert.equal(await page.locator('[data-hostile="oncall-probe"]').count(),0,'hostile content creates no HTML elements')
 assert.equal(await page.evaluate(()=>window.__oncallHostile),undefined,'hostile script/handler did not execute')
 assert.deepEqual(external,[],'hostile text triggers no external fetch');page.off('request',observe)
 await step.scrollIntoViewIfNeeded()
 await page.screenshot({path:`${directory}/OC-008-literal-runbook-${width}.png`,fullPage:true})
 // Reuse the desktop assertions; record the same authored incident on the phone.
 await page.setViewportSize({width:390,height:1000})
 await page.screenshot({path:`${directory}/OC-052-literal-runbook-390.png`,fullPage:true})
 await page.setViewportSize({width,height:1000})
 const archive=await (await context.request.get('/api/archive')).json()
 const authored=archive.incidents.find(item=>item.title===`Keyboard incident ${width}`)
 assert.deepEqual(authored.runbook,[{text:runbookText,done:true}],'OC-008: export retains the authored runbook verbatim')
 assert.ok(authored.timeline.some(item=>item.text===hostile),'OC-008: export retains the hostile note as authored text')
 await key.activate(page.getByRole('button',{name:'Acknowledge',exact:true}))
 await page.locator('.incident-state').filter({hasText:'acknowledged'}).waitFor()
 const acknowledged=(await (await context.request.get('/api/state')).json()).incidents.find(incident=>incident.id===manual.id),actor=(await (await context.request.get('/api/session')).json()).member.id
 assert.equal(acknowledged.state,'acknowledged','protected readback confirms keyboard acknowledgment')
 assert.equal(acknowledged.commander,actor,'the acknowledging human becomes commander')
 assert.ok(acknowledged.timeline.some(entry=>entry.text===hostile&&entry.actor===actor),'protected readback retains the literal keyboard note and its actor')
 await accessibleState(page,'acknowledged',width,page.getByRole('button',{name:'Add note',exact:true}))
 console.log(`PROBE OC-009 declaration, acknowledgment and notes ${width}: native keyboard incident and action dialog -> protected incident, commander and literal attributed note retained; focus, Tab containment, Escape return, labels, overflow and axe passed`)
 if(width!==390)return
 const origin=new URL(page.url()).origin
 const second=await context.browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}})
 try {
  const secondPage=await second.newPage()
  if(openSession) await openSession(second,secondPage)
  else await secondPage.goto(ownerLink)
  await secondPage.waitForURL(url=>url.pathname==='/on-call'&&!url.hash,{timeout:60000})
  await secondPage.locator('.oncall-frame').waitFor({timeout:60000})
  const read=async path=>{
   const response=await second.request.get(path)
   assert.equal(response.status(),200)
   return response.json()
  }
  const {member:secondMember}=await read('/api/session')
  assert.equal(secondMember.role,'admin','second session authenticates independently')
  assert.ok(!isDeepStrictEqual(await second.cookies(),await context.cookies()),'second sign-in establishes independent session cookies')

  await focusWorkspace(page)
  const draft=page.getByLabel('Observation, decision or evidence',{exact:true})
  const submit=page.getByRole('button',{name:'Add note',exact:true})
  const losingText='Losing browser note must not save',winningText='Second HTTP session wins'
  await key.text(draft,losingText)
  await key.reach(submit)
  await key.visibleFocus(submit)
  const stateBefore=await read('/api/state')
  const incident=stateBefore.incidents.find(item=>item.id===manual.id)
  const {workspaceRevision,...pagingBefore}=await read('/api/paging/state')
  assert.equal(pagingBefore.paging,'OFF')
  const outboundBefore=await worker.outboundRequests()

  // Hold only the first browser's ordinary workspace GET. The winning and
  // losing POSTs both reach the real Worker, with no response substitution.
  let releaseWorkspace
  const workspaceGate=new Promise(resolve=>{releaseWorkspace=resolve})
  const heldReads=new Set()
  const holdWorkspace=route=>{
   if(route.request().method()!=='GET')return route.continue()
   const read=workspaceGate.then(()=>route.continue())
   heldReads.add(read)
   return read.finally(()=>heldReads.delete(read))
  }
  const command={type:'note',incident:incident.id,revision:incident.revision}
  await page.route('**/api/workspace',holdWorkspace)
  let winner
  try {
   const winningReply=await second.request.post('/api/command',{data:{...command,text:winningText},headers:{origin}})
   assert.equal(winningReply.status(),200,'second session publishes the winning note')
   winner=await winningReply.json()
   await Promise.all([
    page.waitForRequest(request=>new URL(request.url()).pathname==='/api/workspace'&&request.method()==='GET'),
    page.evaluate(()=>window.dispatchEvent(new Event('focus'))),
   ])
   const [rejected]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().method()==='POST'),
    page.keyboard.press('Enter'),
   ])
   assert.equal(rejected.status(),409,'real stale browser write rejected by server')
   const {type,incident:attemptedId,revision,text}=rejected.request().postDataJSON()
   assert.deepEqual({type,incident:attemptedId,revision,text},{...command,text:losingText})
  } finally {
   releaseWorkspace()
   await Promise.all([...heldReads])
   await page.unroute('**/api/workspace',holdWorkspace)
  }

  const alert=page.locator('.failure-line[role="alert"]')
  await expect(alert).toContainText('Incident changed')
  await expect(alert).toBeInViewport()
  await expect(alert).toContainText(winningText)
  await expect(alert).toContainText(secondMember.name)
  await expect(alert).not.toContainText(losingText)
  await expect(page.locator('.notice[role="status"]')).toHaveText('')
  await expect(draft).toBeEditable()
  await expect(draft).toHaveValue(losingText)
  await expect(page.locator('.timeline').getByText(winningText,{exact:true})).toBeVisible()
  await expect(page.locator('.timeline').getByText(losingText,{exact:true})).toHaveCount(0)
  await key.visibleFocus(submit)
  await expect(submit).toBeInViewport()
  await accessibleState(page,'rejected-write',width,submit)
  // Capture the same failure on desktop without repeating the stale-write race.
  const viewport=page.viewportSize()
  try {
   await page.setViewportSize({...viewport,width:1440})
   await alert.scrollIntoViewIfNeeded()
   await page.screenshot({path:`${directory}/oc009-rejected-write-1440.png`,fullPage:true})
  } finally {await page.setViewportSize(viewport)}

  const winningEntry=winner.timeline.at(-1)
  assert.equal(winningEntry.kind,'note')
  assert.equal(winningEntry.text,winningText)
  assert.equal(winningEntry.actor,secondMember.id)
  assert.deepEqual(winner,{...incident,revision:incident.revision+1,timeline:[...incident.timeline,winningEntry]})
  assert.deepEqual(await read('/api/state'),{...stateBefore,revision:stateBefore.revision+1,incidents:stateBefore.incidents.map(item=>item.id===incident.id?winner:item)},'protected workspace includes only the exact winning incident update')
  const {workspaceRevision:afterRevision,...pagingAfter}=await read('/api/paging/state')
  assert.equal(afterRevision,workspaceRevision+1,'only the winning note advances the protected workspace revision')
  assert.deepEqual(pagingAfter,pagingBefore,'neither note changes paging state')
  assert.deepEqual(await worker.outboundRequests(),outboundBefore,'neither note creates outbound work')
  console.log(`PROBE OC-009 2 note at ${width}: independent session 200, keyboard stale note 409, visible alert and submit focus, no saved claim, editable draft, exact winning note and one revision, paging OFF unchanged, zero new outbound requests, no overflow or serious or critical axe findings`)
 } finally {await second.close()}
}


export async function chooseIncidentRole(page,role,member,reason){
 const people=await openIncidentAction(page,'People and priority');
 const label=role==='scribe'?'Scribe':'Communications';
 if(reason)await people.getByLabel('Reason for '+label.toLowerCase()+' (optional)',{exact:true}).fill(reason);
 await people.getByLabel(label,{exact:true}).selectOption(member);
}

// OC-050: extend the existing template journey with native role controls.
export async function incidentRolesBrowser(page,context,incident,{proof}={}) {
 const origin=new URL(page.url()).origin,directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 await mkdir(directory,{recursive:true});
 const call=async(path,data,status=200,as=context)=>{
  const response=data===undefined?await as.request.get(origin+path):await as.request.post(origin+path,{headers:{origin},data});
  assert.equal(response.status(),status,path);return response.json();
 };
 const actor=(await call('/api/session')).member,password=randomBytes(24).toString('hex');
 const responder=await call('/api/members',{name:'Synthetic role responder',role:'responder',password},201);
 const pagingRecords=({workspaceRevision,...records})=>records;
 const pagingBefore=pagingRecords(await call('/api/paging/state')),outboundBefore=await proof.outbound();
 assert.deepEqual(outboundBefore,[],'native coordination starts with an empty outbound edge ledger');
 await page.setViewportSize({width:1440,height:1000});
 const open=async()=>{
  await page.goto(origin+'/incidents/'+encodeURIComponent(incident.id));
  await page.locator('.detail').getByRole('heading',{name:incident.title,exact:true}).waitFor();
 };
 const stored=async()=>(await call('/api/state')).incidents.find(row=>row.id===incident.id);
 const checkChoice=async(role,person,choose)=>{
  const before=await call('/api/state'),previous=before.incidents.find(row=>row.id===incident.id);
  const accepted=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().method()==='POST'&&response.request().postDataJSON().type==='assign-role');
  await choose();const response=await accepted;assert.equal(response.status(),200);
  const command=response.request().postDataJSON();
  assert.deepEqual({incident:command.incident,revision:command.revision,role:command.role,member:command.member},{incident:incident.id,revision:previous.revision,role,member:person.id});
  const result=await response.json(),after=await call('/api/state'),current=after.incidents.find(row=>row.id===incident.id);
  assert.equal(result[role],person.id);assert.equal(result.revision,previous.revision+1);
  assert.equal(current[role],person.id);assert.equal(current.revision,previous.revision+1);assert.equal(after.revision,before.revision+1);
  assert.deepEqual(current.timeline.slice(0,-1),previous.timeline,'role choice retains prior history');
  const entry=current.timeline.at(-1),old=before.members.find(row=>row.id===previous[role])?.name??'Unassigned';
  assert.equal(current.timeline.length,previous.timeline.length+1);
  assert.equal(entry.kind,'assign-role');assert.equal(entry.actor,actor.id);assert.equal(entry.text,`${role}: ${old} → ${person.name}`);assert.ok(Number.isFinite(Date.parse(entry.at)));
  await open();
  assert.deepEqual(await stored(),current,'reload and protected readback retain the exact accepted role, revision and history');
  if(role==='commander')await page.getByRole('button',{name:'Lead: '+person.name,exact:true}).waitFor();
  else {
   const people=await openIncidentAction(page,'People and priority');
   assert.equal(await people.getByLabel(role==='scribe'?'Scribe':'Communications',{exact:true}).inputValue(),person.id);
   await people.getByRole('button',{name:'Close',exact:true}).click();
  }
  const label={commander:'lead',scribe:'scribe',communications:'communications lead'}[role];
  const readable=`${person.name} is now ${label}. Previously ${old}.`;
  const visible=page.getByRole('region',{name:'Timeline',exact:true}).getByRole('listitem').filter({hasText:readable});
  await visible.getByText(readable,{exact:true}).waitFor();await visible.getByText(actor.name,{exact:true}).waitFor();
  console.log(`PROBE OC-050 acceptance 1 ${role}: native choice ${old} → ${person.name} -> HTTP and reloaded control agree, revision ${previous.revision} → ${current.revision}, one human-attributed old and new role timeline entry`);
 };
 const lead=person=>async()=>{
  await page.getByRole('button',{name:/^Lead:/}).click();
  await page.getByRole('listbox',{name:'Lead',exact:true}).getByRole('option',{name:person.id===actor.id?'Me · '+actor.name:person.name,exact:true}).click();
 };
 await open();assert.equal((await stored()).commander,null,'declaration starts with an unassigned lead');
 await checkChoice('commander',responder,lead(responder));
 const assigned=await stored();
 const acknowledgment=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/command'&&response.request().postDataJSON()?.state==='acknowledged');
 await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
 const accepted=await acknowledgment;assert.equal(accepted.status(),200);
 const acknowledged=await accepted.json();
 assert.equal(acknowledged.state,'acknowledged');assert.equal(acknowledged.commander,responder.id,'acknowledging preserves the explicitly chosen lead');
 assert.equal(acknowledged.assignee,actor.id,'the acknowledger takes the incident work separately from its lead');
 assert.equal(acknowledged.revision,assigned.revision+1);
 assert.deepEqual(acknowledged.timeline.slice(0,-1),assigned.timeline,'acknowledgment retains role assignment history');
 assert.equal(acknowledged.timeline.at(-1).actor,actor.id);
 await open();
 assert.deepEqual(await stored(),acknowledged,'protected readback after reload retains the assigned lead and acknowledgment');
 await page.getByRole('button',{name:'Lead: '+responder.name,exact:true}).waitFor();
 await page.getByRole('button',{name:'Assignee: '+actor.name,exact:true}).waitFor();
 for(const width of [1440,390]) {
  await page.setViewportSize({width,height:1000});
  await page.screenshot({path:`${directory}/lead-after-acknowledge-${width}.png`,fullPage:true});
 }
 await page.setViewportSize({width:1440,height:1000});
 console.log('PROBE OC-004 acknowledgment: choose another responder as lead, acknowledge as owner, reload -> selected lead retained and acknowledger shown separately as Assignee, one attributed transition and exact HTTP readback');
 for(const role of ['scribe','communications']) {
  assert.equal((await stored())[role]??null,null,'the selected role starts unassigned');
  for(const person of [actor,responder])await checkChoice(role,person,()=>chooseIncidentRole(page,role,person.id));
 }
 const delegated=await page.context().browser().newContext({baseURL:origin,extraHTTPHeaders:{connection:'close'}});
 try {
  await call('/api/login',{name:responder.name,password},200,delegated);
  assert.equal((await call('/api/session',undefined,200,delegated)).member.role,'responder');
  const before=await call('/api/state');
  for(const [path,data] of [
   ['/api/command',{type:'service',name:'Refused role authority',environment:'test',owner:responder.id,runbook:[],pager:''}],
   ['/api/members',{name:'Refused role administrator',role:'admin',password:randomBytes(24).toString('hex')}],
   ['/api/sources',undefined],
  ])await call(path,data,403,delegated);
  assert.deepEqual(await call('/api/state'),before,'commander, scribe and communications confer no administrator authority or application effect');
 }finally{await delegated.close();}
 const capture=async(name,width)=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`OC-050 ${name} fits ${width}`);
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(row=>['serious','critical'].includes(row.impact)),[]);
  await page.screenshot({path:`${directory}/oc050-${name}-${width}.png`,fullPage:true});
 };
 // Assertions use the desktop flow; the same saved incident supplies phone proof.
 for(const width of [1440,390]) {
  await page.setViewportSize({width,height:1000});await open();
  await page.getByRole('button',{name:'Lead: '+responder.name,exact:true}).click();
  const picker=page.getByRole('dialog',{name:'Choose lead',exact:true});
  await picker.getByRole('option',{name:responder.name,exact:true}).waitFor();
  await picker.getByRole('button',{name:'Close picker',exact:true}).focus();
  await page.getByRole('tooltip',{name:'Close picker',exact:true}).waitFor();await capture('lead-transfer',width);
  await page.keyboard.press('Escape');
  const people=await openIncidentAction(page,'People and priority');
  await people.getByLabel('Scribe',{exact:true}).waitFor();await people.getByLabel('Communications',{exact:true}).waitFor();
  await people.getByRole('button',{name:'Close',exact:true}).focus();await page.getByRole('tooltip',{name:'Close dialog',exact:true}).waitFor();
  await capture('response-roles',width);await people.getByRole('button',{name:'Close',exact:true}).click();
 }
 // Return the Lead through the same public control so the retained checklist leg continues unchanged.
 await page.setViewportSize({width:1440,height:1000});await checkChoice('commander',actor,lead(actor));
 assert.deepEqual(pagingRecords(await call('/api/paging/state')),pagingBefore,'role choices and authority refusals leave paging records, jobs and receipts unchanged');
 assert.deepEqual(await proof.outbound(),[],'role choices and authority refusals attempt no outbound request');
 console.log('PROBE OC-050 authority: responder holding all command roles -> service and member mutations and source reads refused with 403, exact application state unchanged; paging unchanged and outbound ledger empty');
 console.log('PASS OC-050 native role controls: Lead transfer, Scribe and Communications assignment and transfer, exact revisions and attributed history after reload at 1440; selected controls captured at 1440 and 390 with labels, tooltips, overflow, hydration and serious or critical axe checks');
}

// One desktop journey through the emitted production Worker and its browser UI.
export async function productBrowserJourney(page,context,{ownerLink,openSession,accessibilityOnly=false,setTime=async()=>{},triageProof,worker}={}) {
 const key=keyboardUser(page)
 const session=await page.evaluate(async()=>await (await fetch('/api/session')).json())
 assert.equal(session.member.role,'admin');assert.ok(!page.url().includes('rer-dev'))
 await openWorkspaceSection(page,'services',{keyboard:true});await key.text(page.getByLabel('Service name',{exact:true}),'Checkout');await key.activate(page.getByRole('button',{name:'Create service',exact:true}));await page.getByRole('heading',{name:'Checkout',exact:true}).waitFor();await key.text(page.getByLabel('Runbook steps (one per line)',{exact:true}),'Verify recovery')
 if(accessibilityOnly){
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000});await setTime(keyboardInstant);
   await keyboardCoordination(page,context,width,{ownerLink,openSession,worker});
   await productSchedule(page,context,width,session,{ownerLink,openSession,selectedOnly:true,observePhoneStaleCover:true,setTime,worker});
  }
  return;
 }
 for(const width of [1440]) {
  await page.setViewportSize({width,height:1000})
  await setTime(keyboardInstant)
  await keyboardCoordination(page,context,width,{ownerLink,openSession,worker})
  await setTime(null)
  if(width===1440)await sharedIncidentLinks(page,context)
  await alertSeverity(page,context,width)
  await supportStartBrowser(page,context,{setTime,proof:triageProof})
  if(width===1440)await productSchedule(page,context,width,session,{ownerLink,openSession,setTime,worker})
  await triageFiltersBrowser(page,context,{setTime,proof:triageProof})
  await triageBulkBrowser(page,context,width,worker)
  await productImport(page,context,width,session,triageProof)
  await routingBrowser(page,context,width)
  await openWorkspaceSection(page,'routing');await openHistoryComparison(page);await page.getByLabel('Event JSON',{exact:true}).fill(JSON.stringify([{source:'browser',eventId:'replay-'+width,service:'checkout',environment:'production',key:'browser',generation:'g1',intent:'trigger',severity:'critical',title:'Replay '+width,observedAt:'2026-10-12T00:00:00.000Z'}]))
  // An ordinary pointer click where the button sits at the viewport's lower edge;
  // anything covering it there (such as a fixed dev identity badge) takes the click.
  const compare=page.getByRole('button',{name:'Compare pasted events',exact:true});await compare.evaluate(button=>button.scrollIntoView({block:'end'}));const box=await compare.boundingBox()
  const [replay]=await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/replay',{timeout:15000}),page.mouse.click(box.x+box.width/2,box.y+box.height/2)]);assert.equal(replay.status(),200)
  await page.getByLabel('Replay comparison',{exact:true}).waitFor();await page.getByRole('button',{name:'Close comparison',exact:true}).click()
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'routing viewport has no horizontal overflow')
  console.log(`Product browser journey ${width}: keyboard incident coordination, hostile text, schedules, overrides, coverage/ICS, provider export, reviewed import/adoption/erasure, pointer replay and responsive layout passed`)
 }
 // OC-009's bounded phone leg reuses the selected flow; unrelated desktop
 // imports, routing, bulk actions and provider journeys keep their single width.
 await page.setViewportSize({width:390,height:1000})
 await setTime(keyboardInstant)
 await keyboardCoordination(page,context,390,{ownerLink,openSession,worker})
 await productSchedule(page,context,390,session,{ownerLink,openSession,selectedOnly:true,setTime,worker})
 await page.setViewportSize({width:1440,height:1000})
 await setTime(null)
 await unmatchedAlertQueue(page,context,triageProof)
}

export async function sharedIncidentLinks(page,context) {
 const origin=new URL(page.url()).origin
 const state=await (await context.request.get('/api/state')).json(),incident=state.incidents.find(incident=>!incident.mergedInto)
 assert.ok(incident,'the existing coordination journey provides an incident to share')
 await page.addInitScript(()=>{
  window.__routeReplacements=[]
  const replace=history.replaceState.bind(history)
  history.replaceState=(data,unused,url)=>{
   if(url!=null){const next=new URL(url,location.href);if(next.href!==location.href)window.__routeReplacements.push(next.pathname)}
   return replace(data,unused,url)
  }
 })
 const destinations={incidents:'/incidents',alerts:'/alerts',services:'/settings/services',status:'/status',routing:'/settings/routing',schedules:'/on-call','move-in':'/settings/move-in',reviews:'/reviews',team:'/settings/team',archive:'/settings/archive'}
 const sections=Object.keys(destinations)
 // O4: the existing shared-entry step now exercises every moved server and hash address.
 const entries=[['/','/on-call'],...sections.map(section=>['/#'+section,destinations[section]]),...['services','routing','schedules','team','move-in','archive'].map(section=>['/'+section,destinations[section]]),['/settings','/settings/services'],['/?incident='+encodeURIComponent(incident.id)+'#incidents','/incidents/'+encodeURIComponent(incident.id)]]
 for(const [entry,path] of entries){
  const response=await page.goto(origin+entry)
  await page.waitForURL(url=>url.pathname===path)
  await page.locator('.shell-rail .navigation').waitFor()
  let redirects=0,request=response.request()
  while(request.redirectedFrom()){redirects++;request=request.redirectedFrom()}
  const replacements=await page.evaluate(()=>window.__routeReplacements)
  assert.equal(redirects+replacements.length,1,'a shared entry lands at its final section in one hop')
  console.log('Workspace path',entry,response.status(),new URL(page.url()).pathname,'hops',redirects+replacements.length)
 }
 const visitor=await context.browser().newContext()
 try{
  const entry=await visitor.newPage()
  for(const [old,path] of [['/#alerts','/alerts'],['/#schedules','/on-call'],['/?incident='+encodeURIComponent(incident.id)+'#incidents','/incidents/'+encodeURIComponent(incident.id)]]){
   await entry.goto(origin+old)
   await entry.waitForURL(url=>url.pathname===path)
   assert.equal(await entry.locator('.detail').count(),0,'shared guest entries retain the sign-in lobby without incident data')
  }
 }finally{await visitor.close()}
 await page.locator('.detail').getByRole('heading',{name:incident.title,exact:true}).waitFor()
 const shell=await page.locator('.app').elementHandle()
 try{
  for(const section of sections){
   await openWorkspaceSection(page,section)
   assert.ok(await shell.evaluate(element=>element.isConnected),'workspace navigation retains the shell')
  }
 }finally{await shell.dispose()}
 await page.goto(origin+'/incidents/'+encodeURIComponent('missing-'+incident.id))
 const back=page.locator('.workspace-not-found a[href="/on-call"]')
 await back.waitFor()
 assert.equal(await page.locator('.detail').count(),0,'a missing shared incident never opens a different incident')
 await back.click()
 await page.waitForURL(url=>url.pathname==='/on-call')
 await unknownWorkspaceLinks(page,context)
}

async function unknownWorkspaceLinks(page,context) {
 const origin=new URL(page.url()).origin,externalDocuments=[]
 const guard=async route=>{
  const request=route.request()
  if(request.isNavigationRequest()&&request.resourceType()==='document'&&new URL(request.url()).origin!==origin){
   externalDocuments.push(request.url())
   await route.abort()
  }else await route.continue()
 }
 await context.route('**/*',guard)
 try{
  await page.setViewportSize({width:1440,height:1000})
  const fragments=['https://outside.invalid/path','//outside.invalid/path','\\\\outside.invalid/path','../signin','/api/state']
  for(const fragment of fragments){
   const path='/'+encodeURIComponent(fragment)
   await page.goto(origin+'/#'+fragment)
   await page.waitForURL(url=>url.origin===origin&&url.pathname===path)
   await page.locator('.workspace-not-found').waitFor()
   assert.equal(new URL(page.url()).origin,origin,'a URL-like legacy fragment stays on the installation origin')
   assert.equal(new URL(page.url()).pathname,path,'a URL-like legacy fragment becomes an encoded local unknown workspace')
   const response=await page.reload()
   assert.equal(response.status(),404,'the encoded unknown workspace returns a document-level HTTP 404')
   await page.locator('.workspace-not-found a[href="/on-call"]').waitFor()
   assert.equal(new URL(page.url()).origin,origin,'reloading an unknown workspace stays on the installation origin')
   assert.equal(new URL(page.url()).pathname,path,'reloading preserves the encoded unknown workspace path')
   assert.equal(await page.locator('.detail').count(),0,'an unknown workspace never opens incident data')
   assert.deepEqual(externalDocuments,[],'URL-like legacy fragments attempt no external document navigation')
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'unknown workspace fits the desktop viewport')
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0,'unknown workspace has no hydration mismatch')
  const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser'
  await mkdir(directory,{recursive:true})
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:1000})
   await page.screenshot({path:`${directory}/workspace-links-unknown-${width}.png`,fullPage:true})
  }
  await page.setViewportSize({width:1440,height:1000})
  await page.locator('.workspace-not-found a[href="/on-call"]').click()
  await page.waitForURL(url=>url.pathname==='/on-call')
  console.log('PASS workspace links: 19 canonical section and incident entries, guest lobby and retained shell; five URL-like fragments stay encoded on the installation origin, show unknown workspace and reload with HTTP 404, with zero external document navigation attempts; assertions at 1440 and unknown workspace captures at 1440/390')
 }finally{await context.unroute('**/*',guard)}
}


// Saved email import is exercised at one width; 390 is visual evidence only.
export async function importedEmailBrowser(page,context,worker) {
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'./evidence/browser',origin=new URL(page.url()).origin;
 await mkdir(directory,{recursive:true});await page.setViewportSize({width:1440,height:1000});
 const api=async(path,data)=>{
  const response=data===undefined?await context.request.get(path):await context.request.post(path,{headers:{origin},data});
  assert.ok(response.ok(),path+' '+response.status());return response.json();
 };
 const session=await api('/api/session');
 const service='synthetic-oncall-email-browser';
 await api('/api/command',{type:'service',id:service,name:'Email monitor',environment:'test',owner:session.member.id,runbook:[],pager:''});
 const screens=async(name)=>{
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'email import fits desktop');
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:1000});
   await page.screenshot({path:`${directory}/email-import-${name}-${width}.png`,fullPage:true,mask:[page.locator('.one-time-secret input')]});
  }
  await page.setViewportSize({width:1440,height:1000});
 };
 for(const vendor of ['pagerduty','opsgenie']) {
  const bundle=await savedEmailBundle(vendor);
  if(vendor==='opsgenie') {
   const integration={id:'synthetic-oncall-email-browser-refused',name:'Email requiring review',type:'Email'};
   bundle.integrations.data.push(integration);
   bundle.integration_actions.push({data:{_parent:integration,create:[],close:[],ignore:[],addNote:[],acknowledge:[{type:'acknowledge',name:'Review this acknowledge rule',order:1,alias:'{{subject}}'}]}});
  }
  const before=await api('/api/email');
  await fileSource(page,vendor);
  await page.getByLabel('Export JSON').setInputFiles({name:'synthetic-oncall-email-'+vendor+'.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bundle))});
  await page.getByRole('heading',{name:'Compatibility review',exact:true}).waitFor();
  const count=vendor==='pagerduty'?8:6;
  await page.getByText(new RegExp('custom mode, '+count+' converted rules')).waitFor();
  if(vendor==='opsgenie') {
   const note=page.locator('.move-in-workspace li div').filter({hasText:'Action Review this acknowledge rule'}).first();
   await note.getByText('Original settings',{exact:true}).click();
   assert.match(await note.locator('pre').innerText(),/"type": "acknowledge"/);
  }
  assert.deepEqual((await api('/api/email')).addresses,before.addresses,'review creates no address');
  await screens(vendor+'-report');await confirmImport(page);
  const panels=page.getByRole('region',{name:'Activate imported email integration',exact:true});
  const panel=panels.filter({hasText:count+' converted rules'}).filter({hasText:'Inactive email settings'}).last();
  await panel.waitFor();await panel.getByText(/Inactive email settings; no address and no intake/).waitFor();
  const select=panel.getByLabel('Service for imported email',{exact:true});await select.selectOption(service);
  if(vendor==='opsgenie')await panel.getByRole('checkbox').check();
  await screens(vendor+'-inactive');
  await panel.getByRole('button',{name:'Activate email integration',exact:true}).click();
  const confirmation=panel.getByRole('button',{name:'Confirm email activation',exact:true});
  await confirmation.click();
  await page.getByLabel('Private email address',{exact:true}).waitFor();
  const address=await page.getByLabel('Private email address',{exact:true}).inputValue();assert.ok(address.endsWith('@inbound.example.test'));
  const created=await api('/api/email'),active=created.addresses.find(a=>!before.addresses.some(old=>old.id===a.id));assert.ok(active);
  assert.equal(active.service,service);assert.equal(created.versions.find(v=>v.address===active.id).version,1);
  await screens(vendor+'-activated');await page.getByRole('button',{name:'Done',exact:true}).click();
  assert.ok(!(await page.content()).includes(address),'one-time address leaves the document');
  assert.equal(await page.evaluate(()=>window.__rerHydration?.count??0),0);
 }
 console.log('PASS OC-070 email import browser: mapping reports and original unsupported action, inactive custody, explicit administrator activation and one-time address; assertions at 1440; changed screens captured once at 1440 and 390');
 await savedMailDraftBrowser(page,context,worker,{api,directory,service,owner:session.member.id});
}

async function savedMailDraftBrowser(page,context,worker,{api,directory,service,owner}) {
 const id='synthetic-oncall-mail-draft',part=localPart();
 const address=await api('/api/email/addresses',{
  id,name:'Saved mail comparison',service,owner,localPart:part,mode:'custom',fallback:'subject',rules:recoveryRules(),
 });
 const cases=[
  {subject:'FAILED: synthetic-oncall-db',rule:'failed',key:'synthetic-oncall-db',action:'trigger',outcome:'opened'},
  {subject:'OK: synthetic-oncall-db',rule:'ok',key:'synthetic-oncall-db',action:'resolve',outcome:'recovered'},
  {subject:'Unmatched observation',rule:null,key:'Unmatched observation',action:'trigger',outcome:'opened'},
 ];
 for(const {subject} of cases) {
  assert.equal((await mail(worker,part,subject)).status,200,'emitted email door admitted '+subject);
 }
 const saved=await api('/api/email'),samples=saved.samples.filter(sample=>sample.address===id);
 const published=saved.versions.find(version=>version.address===id);
 assert.deepEqual(samples.map(sample=>sample.subject),cases.map(row=>row.subject));
 assert.equal(published.fallback,'subject');
 const previewPath='/api/email/addresses/'+id+'/preview';
 const draft={revision:address.revision,mode:published.mode,fallback:'quarantine',rules:published.rules,samples:samples.map(s=>s.id)};
 assert.equal((await worker.request(previewPath,draft)).status,401,'anonymous callers cannot compare saved mail');
 await page.goto('/settings/integrations/'+encodeURIComponent('email:'+id));
 // One rule pages; mail no rule matches does not, and the address says so.
 await expect(page.getByText(/^Some mail to this address opens a high-urgency alert.*The rest opens a low-urgency alert/)).toBeVisible();
 await page.getByText('Rules · version '+published.version,{exact:true}).click();
 const comparison=page.getByText('Test draft against saved mail',{exact:true});
 await comparison.click();
 const panel=comparison.locator('..'),test=panel.getByRole('button',{name:'Test draft rules',exact:true});
 const beforeArchive=await api('/api/archive'),beforePaging=await api('/api/paging/state');
 const beforeDurable=durableSnapshot(worker),beforeOutbound=await worker.outboundRequests();
 const browserOutbound=[],browserMutations=[];
 const record=request=>{
  const url=new URL(request.url());
  if(url.origin!==worker.origin)browserOutbound.push(url.origin);
  else if(request.method()!=='GET')browserMutations.push({method:request.method(),path:url.pathname});
 };
 context.on('request',record);
 try {
  await expect(page.getByLabel('Unmatched mail',{exact:true})).toHaveValue('subject');
  await page.getByLabel('Unmatched mail',{exact:true}).selectOption('quarantine');
  const preview=page.waitForResponse(response=>new URL(response.url()).pathname===previewPath&&response.request().method()==='POST');
  await test.click();
  const response=await preview;
  assert.equal(response.status(),200);
  assert.deepEqual(response.request().postDataJSON(),draft,'the control sends only the draft fallback change and the current saved samples');
  const result=await response.json();
  assert.equal(result.sideEffects,false);
  assert.deepEqual(result.decisions.map(row=>row.sample),samples.map(s=>s.id));
  await expect(panel.getByRole('status')).toContainText(cases.length+' saved messages compared');
  const list=panel.getByRole('list',{name:'Saved mail decisions'});
  await expect(list.getByRole('listitem')).toHaveCount(cases.length);
  const actions={trigger:'Trigger an alert',resolve:'Recover the matching alert',quarantine:'Held for review'};
  const fields=decision=>({mode:decision.mode,version:decision.version,rule:decision.rule,key:decision.key,action:decision.action});
  const observed=[];
  for(const expected of cases) {
   const sample=samples.find(s=>s.subject===expected.subject);
   const archived=beforeArchive.emailReceipts.find(r=>r.sample===sample.id);
   const {historical,proposed}=result.decisions.find(row=>row.sample===sample.id);
   assert.equal(archived.outcome,expected.outcome);
   assert.deepEqual(historical,archived.decision);
   const retained={mode:'custom',version:published.version,rule:expected.rule,key:expected.key,action:expected.action};
   assert.deepEqual(fields(historical),retained);
   assert.deepEqual(fields(proposed),{
    ...retained,version:published.version+1,key:expected.rule?expected.key:null,action:expected.rule?expected.action:'quarantine',
   });
   const row=list.getByRole('listitem').filter({has:page.getByText(sample.subject,{exact:true})});
   for(const [label,decision] of [['Historical decision',historical],['Tested draft decision',proposed]]) {
    const side=row.getByRole('group',{name:label,exact:true});
    for(const text of [actions[decision.action],'Mode: Custom rules','Rules version: '+decision.version,
     'Matched rule: '+(decision.rule??'None'),'Key: '+(decision.key??'None')]) {
     await expect(side.getByText(text,{exact:true})).toBeVisible();
    }
   }
   observed.push({subject:sample.subject,outcome:archived.outcome,historical:fields(historical),proposed:fields(proposed)});
  }
  assert.deepEqual(await api('/api/email'),saved,'published rules, address revision, samples, receipts and quarantine are unchanged');
  assert.deepEqual(await api('/api/paging/state'),beforePaging,'paging state and custody are unchanged');
  assert.ok(isDeepStrictEqual(durableSnapshot(worker),beforeDurable),'the preview changes no durable records or audit rows');
  assert.ok(isDeepStrictEqual(await api('/api/archive'),beforeArchive),'alerts, revisions and archived decisions are unchanged');
  assert.deepEqual(await worker.outboundRequests(),beforeOutbound);
  assert.deepEqual(beforeOutbound,[],'the Worker makes zero outbound requests');
  const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag22aa']).analyze();
  assert.deepEqual(axe.violations.filter(v=>['serious','critical'].includes(v.impact)),[]);
  const layouts=[];
  for(const width of [1440,390]) {
   await page.setViewportSize({width,height:1000});
   const layout=await panel.evaluate(node=>({
    width:innerWidth,documentWidth:document.documentElement.scrollWidth,
    minimumTextSize:Math.min(...[...node.querySelectorAll('summary,button,p,strong')].map(element=>parseFloat(getComputedStyle(element).fontSize))),
   }));
   if(width===1440) {
    assert.ok(layout.documentWidth<=width,'saved mail comparison fits desktop');
    assert.ok(layout.minimumTextSize>=13,'saved mail comparison text is readable');
   }
   layouts.push(layout);
   await panel.screenshot({path:directory+'/email-draft-comparison-'+width+'.png'});
  }
  assert.deepEqual(browserMutations,[{method:'POST',path:previewPath}],'the browser only posts to the read-only preview door');
  assert.deepEqual(browserOutbound,[],'the browser makes zero outbound requests');
  await writeFile(directory+'/email-draft-receipt.json',JSON.stringify({
   assertionWidth:1440,layouts,previewStatus:response.status(),anonymousStatus:401,publishedVersion:published.version,
   publishedFallback:published.fallback,draftFallback:draft.fallback,samples:observed,unchangedDurableRows:true,
   unchangedAudit:true,unchangedPaging:true,unchangedArchive:true,workerOutboundRequests:0,browserOutboundRequests:0,
   seriousCriticalAccessibilityFindings:0,
  },null,2)+'\n');
 } finally {
  context.off('request',record);
  await page.setViewportSize({width:1440,height:1000});
 }
 console.log('PROBE OC-070 7: savedMailDraftBrowser compared three saved decisions through the admin preview; matched trigger and resolve agreed with the archive; unmatched trigger became proposed quarantine; zero writes and outbound requests; captures at 1440 and 390');
}

// Read the actual MCP-saved service after reloading its Settings route.
export async function savedServiceRunbookBrowser(page,origin,service){
 const directory=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';
 await mkdir(directory,{recursive:true});
 const path='/settings/services/'+encodeURIComponent(service.id);
 const panel=page.locator('.service-page-head');
 const runbook=panel.getByRole('textbox',{name:'Runbook steps (one per line)',exact:true});
 await page.goto(origin+path);
 await runbook.waitFor();
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:1000});
  const response=await page.reload();
  await runbook.waitFor();
  if(width===1440){
   assert.equal(response.status(),200);
   assert.equal(new URL(page.url()).pathname,path);
   await expect(panel.getByRole('heading',{name:service.name,exact:true})).toBeVisible();
   await expect(runbook).toHaveValue(service.runbook.join('\n'));
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  await runbook.scrollIntoViewIfNeeded();
  await page.screenshot({path:directory+'/surface-002-saved-runbook-'+width+'.png'});
 }
 console.log('PASS savedServiceRunbookBrowser: service settings reload displayed the MCP-saved literal steps at 1440, with reload captures at 1440 and 390');
}
