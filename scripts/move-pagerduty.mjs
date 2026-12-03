#!/usr/bin/env node
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {basename} from 'node:path'
import {createInterface} from 'node:readline'
import {pathToFileURL} from 'node:url'
import {chromium} from '@playwright/test'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function localImportDoor(page, origin) {
 return async (action, data) => {
  const response = await page.request.post(`${origin}/api/operator/import/${action}`, {
   headers: { Origin: origin, 'X-Import-Source': 'pagerduty' }, data, maxRedirects: 0, timeout: 60_000,
  }).catch(() => { throw Error(`Move-in ${action} could not reach the local app.`) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok()) {
   const code = [result.code, result.error].find(value => typeof value === 'string' && /^[a-zA-Z0-9_]+$/.test(value))
   const reason = [result.message, result.error].find(value => typeof value === 'string' && value !== code)
   throw Error(`Move-in ${action} returned HTTP ${response.status()}${code ? ` (${code})` : ''}.${reason ? ` ${reason}` : ''}`)
  }
  return result
 }
}

export async function previewSavedFile(door, bytes, name) {
 const bundleSha256 = sha256(bytes), chunkBytes = 65_536
 const totalChunks = Math.ceil(bytes.length / chunkBytes)
 let uploadId
 for (let index = 0; index < totalChunks; index++) {
  const chunk = bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes)
  ;({ uploadId } = await door('uploads', { uploadId, name, bundleSha256, totalBytes: bytes.length, totalChunks, index, chunkSha256: sha256(chunk), base64: chunk.toString('base64') }))
 }
 return door('plan', { uploadId })
}

export async function completeSavedImport(door, plan) {
 let job
 for (let batch = 0; batch < 100; batch++) {
  ;({ job } = await door('apply', { planId: plan.planId, reviewedFingerprint: plan.fingerprint }))
  if (job.state === 'completed') return job
  if (!['queued', 'applying'].includes(job.state)) throw Error(`Move-in stopped in state ${job.state}.`)
 }
 throw Error('Move-in did not finish within 100 batches. Resume the reviewed import in the journal.')
}

// Use the signed-in owner's checksummed file door. A digest from the
// dry run binds the apply to the exact reviewed file across invocations.
export async function movePagerDuty(page, origin, file, review, peopleLinks) {
 const started = performance.now()
 const bytes = await readFile(file), fileSha256 = sha256(bytes)
 if(review && (review.fileSha256!==fileSha256 || review.alreadyAdopted!==true && !/^[a-f0-9]{64}$/.test(review.workspaceFingerprint??'')))
   throw Error('Supply the original workspace preview for this exact file')
 const door = localImportDoor(page, origin)
 const plan = await previewSavedFile(door, bytes, basename(file))
 const base = {planId:plan.planId, reviewedFingerprint:plan.fingerprint,peopleLinks:review?.peopleLinks??peopleLinks}
 const receipt = result => ({...result, planId:plan.planId, fileSha256, byKind:plan.counts.byKind, seconds:(performance.now()-started)/1000})
 if(!review) return receipt(await door('account-preview',base))
 if(review.planId!==plan.planId) throw Error('This file has a different import plan. Review it in this installation.')
 if(review.alreadyAdopted) {
   const current=await door('account-preview',base)
   if(!current.alreadyAdopted) throw Error('Adoption changed since preview. Review the current workspace.')
   return receipt(current)
 }
 if(plan.conflict) throw Error('The import conflicts with existing records. Review the saved journal.')
 await completeSavedImport(door,plan)
 const reconciliation = await door('reconcile',{planId:plan.planId})
 if(!reconciliation.ok) throw Error('Paused import reconciliation failed')
 return receipt(await door('account-adopt',{...base,workspaceFingerprint:review.workspaceFingerprint}))
}

export async function openOwner(page, privateUrl) {
  const url=new URL(privateUrl)
  if(url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname) || url.username || url.password)
    throw Error('Expected a local rer dev owner link on stdin')
  try {
    await page.goto(url.href)
    await page.waitForURL(u=>u.origin===url.origin && (u.pathname==='/setup' || u.pathname==='/on-call' && !u.hash))
    if(new URL(page.url()).pathname==='/setup'){
      await page.getByRole('checkbox').check()
      await page.getByRole('button',{name:'Finish setup',exact:true}).click()
      await page.waitForURL(u=>u.origin===url.origin && u.pathname!=='/setup')
    }
    await page.locator('.oncall-frame').waitFor()
  } catch {throw Error('Could not open the local owner session')}
  return url.origin
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [file,mode,argumentFile,...extra]=process.argv.slice(2)
  if(!file || extra.length || !(mode==='--preview' || mode==='--apply' && argumentFile))throw Error('Usage: node scripts/move-pagerduty.mjs FILE --preview [PEOPLE_LINKS_JSON] | FILE --apply PREVIEW_JSON (local rer dev owner link on stdin)')
  const lines=createInterface({input:process.stdin,terminal:false})
  let url
  for await(const line of lines) {
    const match=/^(?:RER_OPEN )?(https?:\/\/\S+)$/.exec(line.trim())
    if(match){url=match[1];break}
  }
  if(!url)throw Error('Missing local rer dev owner link on stdin')
  const browser=await chromium.launch({executablePath:process.env.ONCALL_CHROMIUM_PATH})
  try {
    const page=await browser.newPage(),origin=await openOwner(page,url)
    const argument=argumentFile?JSON.parse(await readFile(argumentFile,'utf8')):undefined
    if(argumentFile && (!argument || typeof argument!=='object' || Array.isArray(argument))) throw Error('Expected a JSON object')
    const result=mode==='--preview'
     ?await movePagerDuty(page,origin,file,undefined,argument)
     :await movePagerDuty(page,origin,file,argument)
    console.log(JSON.stringify(result,null,2))
  }finally{await browser.close()}
}
