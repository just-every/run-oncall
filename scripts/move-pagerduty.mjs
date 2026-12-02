#!/usr/bin/env node
import {createInterface} from 'node:readline'
import {pathToFileURL} from 'node:url'
import {chromium} from '@playwright/test'

/** Drive the same saved-file page as an operator. The caller owns the browser
 * session. Return only counts, source IDs and explanations for its receipt. */
export async function movePagerDuty(page, origin, file, apply=false) {
  const started=performance.now()
  await page.goto(origin+'/settings/move-in')
  const request=async(action,body)=>{
    const response=await page.request.post(origin+'/api/operator/import/'+action,{data:body,
      headers:{Origin:origin,'X-Import-Source':'pagerduty'}})
    const result=await response.json()
    if(!response.ok())throw Error(action+' HTTP '+response.status()+': '+(result.error??'request failed'))
    return result
  }
  await page.getByLabel('Source',{exact:true}).selectOption('pagerduty')
  const [response]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/operator/import/plan',{timeout:120000}),
    page.getByLabel('Export JSON').setInputFiles(file),
  ])
  const plan=await response.json()
  if(!response.ok())throw Error('Plan HTTP '+response.status()+': '+(plan.error??'request failed'))
  const base={planId:plan.planId,reviewedFingerprint:plan.fingerprint}
  const preview=await request('account-preview',base)
  if(!apply || preview.alreadyAdopted)return {...preview,byKind:plan.counts.byKind,seconds:(performance.now()-started)/1000}
  const [checked]=await Promise.all([
    page.waitForResponse(r=>new URL(r.url()).pathname==='/api/operator/import/reconcile',{timeout:240000}),
    (async()=>{
      await page.getByRole('button',{name:'Import paused',exact:true}).click()
      await page.getByRole('button',{name:'Confirm paused import',exact:true}).click()
    })(),
  ])
  const reconciliation=await checked.json()
  if(reconciliation.ok!==true)throw Error('Paused import reconciliation failed')
  const proposal=await request('account-preview',base)
  const result=await request('account-adopt',{...base,workspaceFingerprint:proposal.workspaceFingerprint})
  return {...result,byKind:plan.counts.byKind,seconds:(performance.now()-started)/1000}
}

export async function openOwner(page, privateUrl) {
  const url=new URL(privateUrl)
  if(url.protocol!=='http:' || !['localhost','127.0.0.1','[::1]'].includes(url.hostname))throw Error('Expected a local rer dev owner link on stdin')
  try { await page.goto(url.href) } catch { throw Error('Could not open the local owner session') }
  await page.waitForURL(u=>u.pathname==='/setup' || (u.pathname==='/on-call' && !u.hash))
  if(new URL(page.url()).pathname==='/setup'){
    const finish=page.getByRole('button',{name:'Finish setup',exact:true})
    await page.getByRole('checkbox').check()
    await finish.click()
    await page.waitForURL(u=>u.pathname!=='/setup')
  }
  await page.locator('.oncall-frame').waitFor()
  return new URL(page.url()).origin
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [file,mode,...extra]=process.argv.slice(2)
  if(!file || extra.length || !['--preview','--apply'].includes(mode))throw Error('Usage: node scripts/move-pagerduty.mjs FILE --preview|--apply (local rer dev owner link on stdin)')
  const lines=createInterface({input:process.stdin,terminal:false})
  let url
  for await(const line of lines) {
    const match=/^(?:RER_OPEN )?(https?:\/\/\S+)$/.exec(line.trim())
    if(match){url=match[1];break}
  }
  if(!url)throw Error('Missing local rer dev owner link on stdin')
  const browser=await chromium.launch()
  try {
    const page=await browser.newPage(),origin=await openOwner(page,url)
    console.log(JSON.stringify(await movePagerDuty(page,origin,file,mode==='--apply'),null,2))
  }finally{await browser.close()}
}
