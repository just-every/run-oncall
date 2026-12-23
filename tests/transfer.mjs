import {localMailChoiceRefusal,signedInInstallation,compiledHealth,installationNaming} from './installation-fit.mjs'
import {localPasskey} from './local-passkey.mjs'
import {developmentReadiness} from './readiness.mjs'
import {recordHealthOutcome} from './health-outcomes.mjs'
import {generateKeyPairSync,sign,createHash,randomUUID,randomBytes,createHmac} from 'node:crypto'
import {appendFile,mkdtemp,cp,lstat,mkdir,readFile,readdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawn,execFileSync} from 'node:child_process'
import {readDevKey,signInAs} from '../src/modules/operator-auth/dev/sign-in-as.mjs'
import {hashToken} from '../src/modules/operator-auth/crypto.mjs'
import {fixtureDatabase} from './fixture-database.mjs'
import assert from 'node:assert/strict'
import {ownerDoor,localWorker,workerPort} from './worker.mjs'
import {approvalsKept} from './agent-door-runtime.mjs'
import {localPart,mail,recoveryRules} from './email-fixtures.mjs'
import {checkpointRoundTrip,checkpointErasureCli} from './checkpoint-cli.mjs'
import {autonomousPolicy,heldPolicy,canonical} from '../src/modules/agent-door/conformance/crypto.mjs'
const isolated=await isolatedEntrypoint(import.meta.url);if(isolated!==null)process.exit(isolated)


// transfer-door: part of this public journey.
// Real Business HTTP grants; no production authority or credentials in fixtures.
export function transferDoor(m) {
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
 const kid='transfer-business',issuer='https://business.example.test',installationId=randomUUID()
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
 const jwt=(typ,payload)=>{
  const signed=encode({alg:'ES256',typ,kid})+'.'+encode(payload)
  return signed+'.'+sign('sha256',Buffer.from(signed),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
 }
 const grant=(action,extra={})=>{
  const now=Math.floor(Date.now()/1000),payload={v:1,iss:issuer,aud:m.origin,installationId,email:'transfer-owner@example.test',jti:randomUUID(),iat:now,exp:now+300,action,namespace:'pagerduty',maxBytes:512*1024,maxChunks:8,maxRecords:500,...extra}
  return jwt('rer-import-grant+jwt',payload)
 }
 const call=(action,input,token=grant(action))=>m.request('/api/rer/import/'+action,input,undefined,{Authorization:'Bearer '+token})
 const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.value));return r.value}
 let plan,approval,pendingJob,oldGrant,policyRevision=0,agentHistory,agentApprovals,agentKey,agentState
 const agentTables=['agent_door_audit','agent_door_calls','agent_door_reviews','agent_door_events']
 const history=sql=>Object.fromEntries(agentTables.map(table=>[table,sql('SELECT * FROM '+table+' ORDER BY '+(table==='agent_door_calls'?'agent,key':table==='agent_door_reviews'?'id':'sequence'))]))
 const agentCall=async(name,args)=>{
  const response=await m.request('/mcp',{jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name,arguments:args,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}},undefined,{Authorization:'Bearer '+agentKey,Accept:'application/json, text/event-stream','MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/call','Mcp-Name':name})
  assert.equal(response.status,200,JSON.stringify(response.value));assert.equal(response.value.error,undefined);return response.value.result
 }
 return {
  async configure() {
   const vars={RER_OWNER_CLAIM_PUBLIC_KEYS:JSON.stringify({[kid]:publicKey.export({format:'jwk'})}),RER_OWNER_CLAIM_ISSUER:issuer,RER_OWNER_CLAIM_INSTALLATION_ID:installationId}
   await appendFile('.dev.vars','\n'+Object.entries(vars).map(([k,v])=>k+'='+v).join('\n')+'\n',{mode:0o600})
  },
  async pairRoster() {
   const trust={v:1,issuer,audience:m.origin,subject:installationId,keys:{[kid]:publicKey.export({format:'jwk'})}}
   await appendFile('.dev.vars','\nRER_BUSINESS_TRUST='+JSON.stringify(trust)+'\n',{mode:0o600})
  },
  async pushRoster(email,team,rev) {
   const now=Math.floor(Date.now()/1000)
   const settings=jwt('rer-business-settings+jwt',{v:1,iss:issuer,aud:m.origin,sub:installationId,
    business:'restored-operations',email,owner_id:'business-owner',jti:randomUUID(),iat:now,exp:now+300,rev,values:{},logo:null,team})
   return ok(await m.request('/api/rer/business-settings',{settings}))
  },
  async choosePolicy(cookie,document=autonomousPolicy()) {
   const now=Math.floor(Date.now()/1000),business='transfer-coordination',revision=++policyRevision
   const revision_signature=jwt('rer-agent-policy-revision+jwt',{business,revision,document_sha256:hash(canonical(document))})
   const policy=jwt('rer-agent-policy+jwt',{v:1,iss:issuer,aud:m.origin,sub:installationId,business,seq:revision,revision,paused:false,catalogue:document.catalogue,document,revision_signature,iat:now,exp:now+300})
   ok(await m.request('/api/rer/agent-policy',{policy},cookie))
  },
  async personSession(cookie) {
   // The owner is operator-linked, so it holds no workspace password. The local
   // CLI door proves this checkout's SESSION_SECRET and issues a native owner session.
   const member=ok(await m.request('/api/session',undefined,cookie)).member
   const secret=(await readFile('.dev.vars','utf8')).match(/^SESSION_SECRET=["']?([^"'\n]+)/m)[1]
   const signin=await m.request('/auth/local/cli-session',{},undefined,{'x-rer-local-cli':await hashToken(secret,'local-cli','sign-in')})
   assert.equal(signin.status,303,JSON.stringify(signin.value))
   assert.equal(ok(await m.request('/api/session',undefined,signin.cookie)).member.id,member.id,'the emitted Worker uses a real native person session, never a dev credential')
   return signin.cookie
  },
  async prepareAgents(cookie,key,sql) {
   agentKey=key
   cookie=await this.personSession(cookie)
   await m.close();await m.startHttp({outboundLedger:'.rer/local/agent-transfer-outbound.jsonl'})
   await this.choosePolicy(cookie,heldPolicy())
   const created=await agentCall('oncall.incidents.declare',{service:'transfer',title:'Synthetic portable agent custody',summary:'Native history retained without execution authority',severity:'warning',idempotency_key:randomUUID()})
   assert.equal(created.isError,false);assert.ok(created._meta['com.runeditrun/review'].id)
   let target=created.structuredContent
   target=ok(await m.request('/api/command',{type:'transition',incident:target.id,revision:target.revision,state:'acknowledged',summary:'Person accepts portable custody'},cookie))
   target=ok(await m.request('/api/command',{type:'transition',incident:target.id,revision:target.revision,state:'recovered',summary:'Person observed recovery',evidence:'https://example.test/synthetic-oncall-526'},cookie))
   agentApprovals=[]
   for(const state of ['pending','executing']){
    const args={incident:target.id,revision:target.revision,summary:'Synthetic portable agent resolution',idempotency_key:randomUUID()}
    const prepared=await agentCall('oncall.incidents.resolve',args)
    assert.equal(prepared.resultType,'input_required');assert.equal(prepared._meta['com.runeditrun/decision'].disposition,'approval')
    const id=prepared._meta['com.runeditrun/approval'].id,view=ok(await m.request('/agents/api/approvals/'+id,undefined,cookie)).approval
    assert.equal(view.state,'pending');assert.deepEqual(view.approvals,[])
    // Capture the second real approval at an interrupted execution boundary.
    if(state==='executing')sql("UPDATE agent_door_approvals SET state='executing' WHERE id='"+id+"'")
    agentApprovals.push({id,args,view,row:sql("SELECT * FROM agent_door_approvals WHERE id='"+id+"'")[0]})
   }
   sql("UPDATE agent_door_state SET decision_lock='synthetic-oncall-527',decision_until="+(Date.now()+3600000)+" WHERE id=1")
   assert.deepEqual(await m.outboundRequests(),[],'agent preparation makes no outbound request')
   return cookie
  },
  captureAgents(sql) {
   agentState=sql('SELECT * FROM agent_door_state')[0]
   assert.equal(agentState.local_paused,0,'the exported agent door is active, so receiving Pause cannot be inherited from the source')
   assert.deepEqual(agentApprovals.map(({id})=>sql("SELECT * FROM agent_door_approvals WHERE id='"+id+"'")[0]),agentApprovals.map(({row})=>row),'both pending and in-flight approvals remain unconsumed at export')
   agentHistory=history(sql)
   for(const table of agentTables)assert.ok(agentHistory[table].length>0,table+' holds real agent history before export')
  },
  async assertAgentsInactive(cookie,key,client,sql) {
   assert.deepEqual(history(sql),agentHistory,'portable restore retains populated agent audit, calls, reviews and events byte for byte')
   assert.deepEqual(sql('SELECT * FROM agent_door_state')[0],{...agentState,local_paused:1,decision_lock:null,decision_until:null},'policy records survive without their source admission lease')
   const policy=ok(await m.request('/agents/api/state',undefined,cookie))
   assert.equal(policy.paused.local,true,'the receiving agent door starts paused')
   const approvalRows=()=>agentApprovals.map(({id})=>sql("SELECT * FROM agent_door_approvals WHERE id='"+id+"'")[0])
   // Restored pending and executing approvals become explicit expired history; the door's cleanup may already have dropped what they carried.
   approvalsKept(agentApprovals.map(({row})=>({...row,state:'expired',version:row.version+1})),approvalRows())
   // Provisioning a fresh local credential must not itself resume agent work.
   const clientBefore=ok(await m.request('/api/state',undefined,cookie)).apiClients.find(row=>row.id===client)
   ok(await m.request('/api/automation/clients/'+client+'/rotate',{revision:clientBefore.revision,key},cookie))
   const native=async()=>({application:ok(await m.request('/api/state',undefined,cookie)),paging:ok(await m.request('/api/paging/state',undefined,cookie))})
   const before=await native()
   const paused=await agentCall('oncall.incidents.receipt',{key:'synthetic-oncall-portable'})
   assert.equal(paused.isError,true);assert.equal(paused._meta['com.runeditrun/error'].code,'agents_paused')
   assert.equal((await m.request('/agents/api/pause',{paused:false})).status,401,'anonymous callers cannot resume restored agents')
   const expired=approvalRows()
   const refuseApprovals=async()=>{
    for(const {id,view} of agentApprovals){
     const refused=await m.request('/agents/api/approvals/'+id+'/approve',{revision:view.revision,summary_sha256:view.summary_sha256},cookie)
     assert.equal(refused.status,409);assert.equal(refused.value.code,'approval_expired')
     assert.equal(ok(await m.request('/agents/api/approvals/'+id,undefined,cookie)).approval.state,'expired')
    }
    approvalsKept(expired,approvalRows()) // Refused old approvals cannot be marked or executed.
    assert.deepEqual(await native(),before,'agent pause and approval refusals preserve native and paging records')
   }
   await refuseApprovals()
   ok(await m.request('/agents/api/pause',{paused:false},cookie))
   await this.choosePolicy(cookie)
   const resumed=await agentCall('oncall.incidents.receipt',{key:'synthetic-oncall-portable'})
   assert.equal(resumed.isError,false);assert.equal(resumed.structuredContent.data.operation.client,client,'only the signed-in owner resume enables a valid agent receipt read')
   await refuseApprovals()
   for(const {args} of agentApprovals){const replay=await agentCall('oncall.incidents.resolve',args);assert.equal(replay.isError,true)}
   for(const table of agentTables){const restored=history(sql)[table];for(const row of agentHistory[table])assert.deepEqual(restored.find(item=>item.id===row.id&&item.key===row.key),row,'receiving activity never rewrites retained '+table)}
   assert.deepEqual(await native(),before,'resuming and replaying old approvals never repeats a native action or paging effect')
   assert.deepEqual(await m.outboundRequests(),[],'restored agent calls and approvals make zero outbound requests')
   ok(await m.request('/agents/api/pause',{paused:true},cookie))
   console.log('PROBE OC-052 agent restore: real held MCP pending and in-flight approvals -> expired; exact audit, call, review and event history; agents_paused after fresh credential provisioning; anonymous resume refused; owner resume permits read; old approvals and replay cannot resolve; native and paging unchanged; zero outbound requests')
  },
  async prepare(cookie) {
   ok(await m.request('/auth/settings/imports',{enabled:true},cookie))
   const bytes=Buffer.from(JSON.stringify({users:{users:Array.from({length:45},(_,i)=>({id:'portable-pd-'+i,email:'pending-'+i+'@example.test',name:'Pending responder '+i}))}}))
   const uploaded=ok(await call('uploads',{name:'pending-pagerduty.json',bundleSha256:hash(bytes),totalBytes:bytes.length,totalChunks:1,index:0,chunkSha256:hash(bytes),base64:bytes.toString('base64')}))
   plan=ok(await call('plan',{uploadId:uploaded.uploadId}))
   approval={fingerprint:plan.fingerprint,approvalRecordId:randomUUID(),approvedAt:new Date().toISOString()}
   pendingJob=ok(await call('apply',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},grant('apply',approval))).job
   assert.ok(['queued','applying'].includes(pendingJob.state),'a bounded HTTP apply leaves real pending work and its approval')
   oldGrant=grant('apply',approval)
   return pendingJob
  },
  async assertInactive(cookie,oldCookie,sql) {
   assert.equal(ok(await m.request('/auth/settings/imports',undefined,cookie)).enabled,false,'portable restore disables Business intake')
   const before=sql('SELECT * FROM ik_jobs ORDER BY id')
   assert.equal(before.find(j=>j.id===pendingJob.id).state,'failed','restored active work retains a durable interrupted outcome')
   assert.equal(sql("SELECT state FROM oc_import_lifecycle WHERE job_id='"+pendingJob.id+"'")[0].state,'interrupted')
   assert.equal((await call('apply',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},oldGrant)).status,404,'the unconsumed old Business grant cannot execute restored work')
   assert.equal((await m.request('/api/operator/import/apply',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},oldCookie,{'X-Import-Source':'pagerduty'})).status,401,'restored sessions grant no authority')
   const fresh=await m.request('/api/operator/import/apply',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},cookie,{'X-Import-Source':'pagerduty'})
   assert.ok([403,409].includes(fresh.status),'a new owner cannot reuse the old owner approval')
   assert.deepEqual(sql('SELECT * FROM ik_jobs ORDER BY id'),before,'refused restored pending work advances no checkpoint or effects')
  },
 }
}


// isolated: part of this public journey.
/** Managed setup/reset journeys always use committed source in a fresh clone.
 * Neither an owner's installation nor the outer verify lock is test data. */
export async function isolatedEntrypoint(url){
 const root=dirname(dirname(fileURLToPath(url))),script=relative(root,fileURLToPath(url))
 if(process.env.ONCALL_NATIVE_CLONE===script)return null
 const temp=await mkdtemp(join(tmpdir(),'oncall-native-')),checkout=join(temp,'checkout')
 let child
 try{
  execFileSync('git',['clone','--quiet','--local','--no-hardlinks',root,checkout],{stdio:'ignore'})
  // The fresh browser has no dev key after passkey sign-in. Its Vite assets
  // must resolve inside the test checkout, just as they do on a normal install.
  execFileSync('pnpm',['install','--offline','--frozen-lockfile'],{cwd:checkout,stdio:'inherit'})
  await cp(join(root,'dist'),join(checkout,'dist'),{recursive:true})
  const sha=execFileSync('git',['rev-parse','HEAD'],{cwd:checkout,encoding:'utf8'}).trim()
  console.log(`Fresh-clone ${script}: ${sha}`)
  const env={...process.env,ONCALL_NATIVE_CLONE:script};delete env.RER_LOCAL_OPERATION
  child=spawn(process.execPath,[...process.execArgv,script],{cwd:checkout,env,stdio:'inherit'})
  return await new Promise(resolve=>{child.once('exit',code=>resolve(code??1));child.once('error',()=>resolve(1))})
 }finally{
  if(child&&child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited}
  const evidence=process.env.ONCALL_BROWSER_EVIDENCE??join(dirname(root),'evidence/browser')
  await mkdir(evidence,{recursive:true})
  await cp(join(checkout,'evidence/browser'),evidence,{recursive:true}).catch(error=>{if(error.code!=='ENOENT')throw error})
  await rm(temp,{recursive:true,force:true})
 }
}


// managed: part of this public journey.
export async function managedSeed(bindings={}){
 const port=await workerPort()
 const origin=`http://127.0.0.1:${port}`,children=[],env={...process.env,CI:'true',RER_SERVER_JOURNEY:'1',WRANGLER_SEND_METRICS:'false',...bindings}
 const safe=s=>s.replace(/#rer-dev=[^\s"']+/g,'#rer-dev=[redacted]').replace(/\?token=[^\s"']+/g,'?token=[redacted]')
 const commandOutcomes=[]
 function spawnCommand(args,childEnv=env){const child=spawn(process.execPath,[fileURLToPath(import.meta.resolve('@runeditrun/rer/internal/bin/rer.mjs')),...args],{env:childEnv,stdio:['ignore','pipe','pipe']});children.push(child);let output='',answer='';for(const stream of [child.stdout,child.stderr])stream.on('data',c=>output+=c);child.stdout.on('data',c=>answer+=c);const answered=new Promise(r=>child.once('close',()=>r(answer)));return {child,output:()=>output,answered}}
 async function finished(args,status,childEnv){const run=spawnCommand(args,childEnv),code=await new Promise(r=>run.child.once('exit',r));assert.equal(code,status,safe(run.output()).slice(-1400));commandOutcomes.push({verb:args[0],exitCode:code,expectedExitCode:status});return run}
 const command=async(args,status=0,childEnv=env)=>(await finished(args,status,childEnv)).output()
 // A --json answer is what the CLI writes to stdout; its notes to a person go to stderr.
 const commandJson=async(args,status=0,childEnv=env)=>JSON.parse(await (await finished(args,status,childEnv)).answered)
 let openLink
 async function start(host='127.0.0.1'){
  const run=spawnCommand(['dev','--host',host,'--foreground','--port',String(port),'--idle-timeout','180','--non-interactive']);for(let n=0;n<600;n++){if(run.child.exitCode!==null||run.child.signalCode!==null)throw Error(safe(run.output()).slice(-1400));const link=run.output().match(/RER_OPEN (http[^\s]+)/)?.[1];if(link){openLink=link;return;}await new Promise(r=>setTimeout(r,250))}throw Error('Managed dev readiness timeout')}
 async function preview(){
  const run=spawnCommand(['preview','--host','127.0.0.1','--foreground','--port',String(port),'--idle-timeout','120','--non-interactive'])
  for(let n=0;n<600;n++){
   if(run.child.exitCode!==null||run.child.signalCode!==null)throw Error(safe(run.output()).slice(-1400))
   const link=run.output().match(/RER_OPEN (http[^\s]+)/)?.[1]
   if(run.output().includes('RER_READY')&&link){
    openLink=link
    assert.equal((await fetch(origin+'/api/state')).status,401,'production preview carries no managed-dev owner identity')
    return
   }
   await new Promise(resolve=>setTimeout(resolve,250))
  }
  throw Error('Managed production preview readiness timeout')
 }
 // Serve the real Vite/Worker HTTP entry without a second process injecting cron
 // requests. Transfer tests control trigger delivery explicitly while comparing
 // exact snapshots; production scheduling is exercised by the automation journey.
 let outboundLedger
 async function startHttp(options={}){
  outboundLedger=options.outboundLedger
  if(outboundLedger)await writeFile(outboundLedger,'',{mode:0o600})
  const key=await readDevKey(process.cwd()),child=spawn(process.execPath,outboundLedger?['tests/worker-server.mjs','dist/server/wrangler.json','.wrangler/state',String(port),join(process.cwd(),'.dev.vars'),outboundLedger]:['node_modules/vite/bin/vite.js','dev','--host','127.0.0.1','--port',String(port),'--strictPort'],{env:{...env,RER_DEV_ORIGIN:origin,RER_DEV_KEY:key,RER_DEV_IDENTITY:'on'},stdio:['ignore','pipe','pipe']});children.push(child);console.log('Owned transfer HTTP runtime PID',child.pid)
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',c=>output+=c)
  for(let n=0;n<240;n++){
   if(child.exitCode!==null||child.signalCode!==null)throw Error(safe(output).split(key).join('[redacted]').slice(-1400))
   try{if((await fetch(origin+'/health')).ok)return}catch{}
   await new Promise(r=>setTimeout(r,250))
  }
  throw Error('Transfer HTTP runtime readiness timeout')
 }
 const owner=async()=>{const {header}=await signInAs({origin,key:await readDevKey(process.cwd())});return header}
 async function request(path,input,cookie,extraHeaders={}){const response=await fetch(origin+path,{method:input===undefined?'GET':'POST',redirect:'manual',headers:{origin,connection:'close','content-type':'application/json',...(cookie?{cookie}:{}),...extraHeaders},body:input===undefined?undefined:JSON.stringify(input)});const text=await response.text();let value;try{value=JSON.parse(text)}catch{value=text}return {status:response.status,value,cookie:response.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ')}}
 async function close(){
  for(const child of children){
   if(child.exitCode!==null||child.signalCode!==null)continue
   const exited=new Promise(resolve=>child.once('exit',resolve))
   child.kill('SIGTERM');await exited
  }
 }
 return {port,origin,command,commandJson,start,preview,startHttp,owner,request,close,outboundRequests:async()=>{assert.ok(outboundLedger);return (await readFile(outboundLedger,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line))},get commandOutcomes(){return [...commandOutcomes]},get openLink(){return openLink}}
}


const fetch=(url,input={})=>globalThis.fetch(url,{...input,headers:{...input.headers,connection:'close'}})

const transferPart=process.env.ONCALL_TRANSFER_PART??'all'
if(!['all','install','portable'].includes(transferPart))throw Error(`Unknown transfer part: ${transferPart}`)
if(transferPart!=='all'&&process.env.ONCALL_TRANSFER_JOURNEY)throw Error('Choose a transfer part or focused journey, not both')
const runInstall=transferPart==='all'||transferPart==='install'
const runPortable=(transferPart==='all'||transferPart==='portable')&&process.env.ONCALL_TRANSFER_JOURNEY!=='installation-fit'

const m=await managedSeed({INBOUND_EMAIL_DOMAIN:'inbound.example.test'}),ok=(r,status=200)=>{assert.equal(r.status,status,JSON.stringify(r.value));return r.value}
const business=transferDoor(m)
const statements=command=>fixtureDatabase('.wrangler/state',command)
const sql=command=>statements(command)[0]
await mkdir('.rer/local',{recursive:true,mode:0o700});await mkdir('exports',{recursive:true,mode:0o700})
const answers='.rer/local/transfer-answers.json',archive='exports/transfer-proof.rer',corrupt='exports/transfer-corrupt.rer',invalidRecords='exports/transfer-invalid-records.rer',later='exports/transfer-later.rer'
await writeFile(answers,JSON.stringify({OWNER_EMAIL:'transfer-owner@example.test'}),{mode:0o600})
async function buildAndDeployDryRun() {
 // Build through the pinned root command with real private fixture settings.
 // Removing prepared output makes setup's build or a copied build insufficient.
 const privateBuildValues=['synthetic-oncall-180','synthetic-oncall-181',await readDevKey(process.cwd())]
 const privateBuildFiles=['.dev.vars','.dev.vars.previous']
 for(const [index,path] of privateBuildFiles.entries())await appendFile(path,'\nONCALL_BUILD_PRIVATE='+privateBuildValues[index]+'\n',{mode:0o600})
 const privateBuildBefore=await Promise.all(privateBuildFiles.map(async path=>({bytes:await readFile(path),mode:(await lstat(path)).mode&0o777})))
 await rm('dist',{recursive:true,force:true})
 const buildOutput=await m.command(['build','--non-interactive'])
 assert.match(buildOutput,/dist\/server\/index\.js/,'the explicit build reports its emitted production Worker')
 assert.ok((await readFile('dist/server/index.js')).length>0,'the build emits a nonempty production Worker')
 const builtFiles=(await readdir('dist',{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name))
 assert.ok(builtFiles.some(path=>path.includes(join('dist','client','assets'))&&path.endsWith('.js')),'the build emits production client assets')
 assert.ok(privateBuildValues.every(Boolean),'the installed fixture has private settings and a development key to exclude')
 assert.ok(privateBuildValues.every(value=>!buildOutput.includes(value)),'successful build output does not disclose private fixture values or the development key')
 for(const path of builtFiles){
  assert.ok(!/(?:^|\/)(?:\.dev\.vars(?:\.[^/]*)?|\.env(?:\.[^/]*)?|[^/]+\.env)$/.test(path),'production output contains no private settings file')
  const bytes=await readFile(path)
  assert.ok(!bytes.includes('rer-dev-layer:local-only-never-deploy'),'production output contains no development identity layer')
  assert.ok(privateBuildValues.every(value=>!bytes.includes(value)),'production output excludes private fixture values and the development key')
 }
 for(const [index,path] of privateBuildFiles.entries()){
  assert.ok((await readFile(path)).equals(privateBuildBefore[index].bytes),'the build restores private fixture settings byte for byte')
  assert.equal((await lstat(path)).mode&0o777,privateBuildBefore[index].mode,'the build preserves private settings permissions')
 }
 console.log('PROBE OC-018 build: pinned rer build after removing dist -> exit 0, production Worker and client assets, no dev identity or private settings, exact settings restoration')
 await m.preview();await m.close()
 console.log('Managed production preview refuses anonymous state and carries no dev identity')
 // The pinned owner adapter plans locally. No account or mail authority is
 // supplied, and both managed runtimes have exited before this public command.
 const offlineDeployEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/(?:CLOUDFLARE|^CF_|MAIL|SMTP|SENDGRID|RESEND|POSTMARK|^AWS_|^SES_|^GH_TOKEN$|^GITHUB_TOKEN$|^RER_CLOUD_)/i.test(name)))
 Object.assign(offlineDeployEnv,{CI:'true',RER_SERVER_JOURNEY:'1',RER_DEPLOY_TRUST:'operator-trusted',WRANGLER_SEND_METRICS:'false'})
 delete offlineDeployEnv.RER_LOCAL_OPERATION
 await assert.rejects(lstat('.rer/deploy'),{code:'ENOENT'},'the disposable installation has no deployment record before planning')
 const deploySecretNames=new Set(JSON.parse(await readFile('deploy.json','utf8')).secrets.flatMap(({binding,environment})=>[binding,environment]))
 const publicEnums=new Map(JSON.parse(await readFile('rer-setup.json','utf8')).fields.filter(field=>field.kind==='select').map(field=>[field.name,new Set(field.options.map(option=>option.value))]))
 const privateDeployValues=[...privateBuildValues,...privateBuildBefore.flatMap(({bytes})=>bytes.toString('utf8').split('\n').flatMap(line=>{
  const match=/^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
  if(!match||!deploySecretNames.has(match[1])||!match[2])return []
  const value=match[2].startsWith('"')?JSON.parse(match[2]):match[2]
  // A declared enum such as the local mail mode is public configuration,
  // present in executable provider selection too; it is not a private sentinel.
  // Keep every sender, key, token and unknown value in the exclusion check.
  return publicEnums.get(match[1])?.has(value)?[]:[value]
 }))]
 const dryRunOutput=await m.command(['deploy','--environment','production','--dry-run','--non-interactive'],0,offlineDeployEnv)
 assert.match(dryRunOutput,/deploy: local dry run complete; no credentials were needed, no Cloudflare requests were made and nothing was changed remotely\. Target secrets and remote readiness were not checked\./,'the public command completes its local-only plan without provider authority')
 await assert.rejects(lstat('.rer/deploy'),{code:'ENOENT'},'a local plan creates no deployment record')
 assert.ok(privateDeployValues.every(value=>!dryRunOutput.includes(value)),'dry-run output discloses no private fixture settings or development key')
 assert.ok(!dryRunOutput.includes('rer-dev-layer:local-only-never-deploy'),'dry-run output contains no development identity layer')
 const plannedFiles=(await readdir('dist',{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name))
 assert.ok(plannedFiles.includes(join('dist','server','index.js')),'the local plan emits the production Worker')
 assert.ok(plannedFiles.some(path=>path.includes(join('dist','client','assets'))&&path.endsWith('.js')),'the local plan emits production client assets')
 for(const path of plannedFiles){
  assert.ok(!/(?:^|\/)(?:\.dev\.vars(?:\.[^/]*)?|\.env(?:\.[^/]*)?|[^/]+\.env)$/.test(path),'dry-run artifacts contain no private settings file')
  const bytes=await readFile(path)
  assert.ok(!bytes.includes('rer-dev-layer:local-only-never-deploy'),'dry-run artifacts contain no development identity layer')
  assert.ok(privateDeployValues.every(value=>!bytes.includes(value)),'dry-run artifacts exclude private fixture values and the development key')
 }
 for(const [index,path] of privateBuildFiles.entries()){
  assert.ok((await readFile(path)).equals(privateBuildBefore[index].bytes),'the dry run restores private fixture settings byte for byte')
  assert.equal((await lstat(path)).mode&0o777,privateBuildBefore[index].mode,'the dry run preserves private settings permissions')
 }
 console.log('PROBE OC-018 deploy dry-run: stopped dev and preview, no Cloudflare or mail credentials -> exit 0, local-only completion, no deployment record, clean production artifacts and exact private settings restoration')
}
async function restoreClaimAndRoster(archivedAdminId) {
 // A company-supplied exact administrator ID binds an inactive archive during
 // provisioning. The preceding restore still exercises the manual selection door.
 await mkdir('.rer/local',{recursive:true,mode:0o700})
 const restoreAnswers=async (id,peopleLinks=[])=>writeFile(answers,JSON.stringify({OWNER_EMAIL:'mapped-owner@example.test',displayName:'Mapped lead',
   company:{name:'Restored Operations',restoreAdministratorId:id,peopleLinks}}),{mode:0o600})
 const restoreSetup=['setup','--answers',answers,'--port',String(m.port),'--non-interactive']
 await restoreAnswers('absent-archived-administrator')
 assert.match(await m.command(restoreSetup,1),/restore_administrator_unavailable/)
 assert.equal(sql('SELECT count(*) AS n FROM operator_members')[0].n,0)
 await restoreAnswers(archivedAdminId)
 await m.command(restoreSetup)
 assert.equal(sql('SELECT member_id FROM operator_members')[0]?.member_id,archivedAdminId)
 assert.equal(sql('SELECT COUNT(*) AS n FROM oa_first_run')[0].n,1)
 await m.start()
 const mappedCookie=await m.owner(),mapped=ok(await m.request('/api/session',undefined,mappedCookie))
 assert.equal(mapped.member.id,archivedAdminId)
 assert.equal(mapped.member.name,'Mapped lead')
 assert.equal((await m.request('/api/identity-link',{confirm:true,adminMapping:archivedAdminId},mappedCookie)).status,409)
 const staff=ok(await m.request('/api/members',{name:'Cedar staff',role:'responder',password:randomBytes(32).toString('hex')},mappedCookie),201)
 const reader=ok(await m.request('/api/members',{name:'Cedar viewer',role:'viewer',password:randomBytes(32).toString('hex')},mappedCookie),201)
 await m.close()
 await restoreAnswers(archivedAdminId,[{businessId:'cedar-staff',memberId:staff.id},{businessId:'cedar-admin',memberId:reader.id}])
 await m.command(restoreSetup)
 await business.pairRoster()
 await m.startHttp()
 const roster=[
  {id:'cedar-staff',email:'staff@cedar.example',name:'Staff member',role:'member',invite:1},
  {id:'cedar-admin',email:'admin@cedar.example',name:'Company administrator',role:'admin',invite:1},
 ]
 const legacyRoster=roster.map(({id,...entry})=>entry)
 const unresolved=await business.pushRoster('mapped-owner@example.test',legacyRoster,1)
 assert.ok(unresolved.team.every(row=>row.state==='conflict'))
 const firstRoster=await business.pushRoster('mapped-owner@example.test',roster,2)
 assert.deepEqual(firstRoster.team.map(row=>[row.email,row.state]).sort(),[['admin@cedar.example','conflict'],['staff@cedar.example','active']])
 assert.equal(sql("SELECT operator_id FROM bs_team WHERE business_id='cedar-staff'")[0].operator_id,staff.id)
 assert.equal(sql("SELECT operator_id FROM bs_team WHERE business_id='cedar-admin'")[0].operator_id,null)
 assert.equal(sql("SELECT count(*) AS n FROM bs_audit WHERE action='person-linked'")[0].n,1)
 await business.pushRoster('mapped-owner@example.test',roster,3)
 assert.equal(sql("SELECT count(*) AS n FROM bs_audit WHERE action='person-linked'")[0].n,1)
 console.log('Claim retry selected the exact archived administrator. Signed roster linked the configured responder without an owner session, preserved a role conflict and replayed without duplicating the link.')
 await m.close()
}
try{
 const provision=['setup','--answers',answers,'--port',String(m.port),'--non-interactive'];
 let cookie,req=(path,input)=>m.request(path,input,cookie),member;
 if(runInstall){
 await installationNaming();
 const responder=await localMailChoiceRefusal(m,answers);
 await m.command(provision);
 // The stopped setup has already committed the owner, configured rota and teammate.
 const installed=()=>sql(`SELECT o.display_name AS owner,l.member_id AS ownerId,s.id AS service,r.id AS rota,t.id AS teammate
   FROM oa_first_run f JOIN oa_operators o ON o.id=f.completed_by JOIN operator_members l ON l.operator_id=o.id
   JOIN oc_services s ON json_extract(s.data,'$.owner')=l.member_id
   JOIN paging_schedules r ON json_extract(r.data,'$.service')=s.id
   JOIN oc_members t ON json_extract(t.data,'$.name')='Telemetry responder' JOIN credentials c ON c.member=t.id`);
 const prepared=installed();assert.equal(prepared.length,1);assert.equal(prepared[0].owner,'Mara Field')
 await m.command(provision);
 assert.deepEqual(installed(),prepared,'Repeated setup retains identities and first content');
 const privateAnswers=await readFile(answers,'utf8');
 const unsolicited={name:'Uncommitted setup login',role:'admin',password:randomBytes(24).toString('base64url')};
 const conflict={...JSON.parse(privateAnswers),ONCALL_MEMBERS:JSON.stringify([unsolicited,{...responder,role:'admin'}])};
 await writeFile(answers,JSON.stringify(conflict),{mode:0o600});
 assert.match(await m.command(provision,4),/existing workspace login has different access/);
 assert.deepEqual(installed(),prepared,'Refused collision preserves the existing workspace');
 assert.equal(sql("SELECT count(*) AS n FROM oc_members WHERE json_extract(data,'$.name')='Uncommitted setup login'")[0].n,0,
  'A refused setup must not create accounts before checking existing access');
 await writeFile(answers,privateAnswers,{mode:0o600});
 for(const file of ['.dev.vars','.seed/installer/setup-answers.json','src/first-run.json','src/branding.json'])
  assert.ok(!(await readFile(file,'utf8')).includes(responder.password),'Private member password absent from '+file);
 await business.configure();await m.start()
 // Read through the guest door first. No owner cookie has reached the app.
 assert.deepEqual(ok(await m.request('/setup/state')),{state:'claimed'})
 assert.equal(ok(await m.request('/api/session')).setup,false)
 assert.equal((await m.request('/api/state')).status,401)
 assert.equal(sql('SELECT count(*) AS n FROM operator_members')[0].n,1,'Business can resolve the claimed sponsor before owner entry')
 const responderLogin=await m.request('/api/login',{name:responder.name,password:responder.password});
 assert.equal(responderLogin.status,200);
 assert.equal(responderLogin.value.member.id,prepared[0].teammate);
 assert.equal(responderLogin.value.member.role,'responder');
 const visible=ok(await m.request('/api/state',undefined,responderLogin.cookie));
 assert.equal(visible.services.find(s=>s.id===prepared[0].service).name,'Telemetry desk');
 ok(await m.request('/api/logout',{},responderLogin.cookie));
 cookie=await m.owner();member=ok(await req('/api/session')).member
 assert.equal(member.name,'Mara Field')
 const initial=ok(await req('/api/state')).services
 assert.equal(initial.length,1)
 assert.deepEqual([initial[0].name,initial[0].owner,initial[0].runbook],['Telemetry desk',member.id,['Inspect the service dashboard']])
 const firstPaging=ok(await req('/api/paging/state'))
 assert.equal(firstPaging.schedules.length,1)
 assert.equal(firstPaging.schedules[0].timezone,'America/Denver')
 assert.deepEqual(firstPaging.schedules[0].primary.members,[member.id])
 await developmentReadiness(req);
 // A native restore cookie belongs to its surviving native session. Preview's
 // private owner link starts a new session and must retire that old cookie.
 ok(await req('/auth/display-name',{displayName:'Maya Chen'}));member=ok(await req('/api/session')).member
 {
  const {chromium}=await import('@playwright/test')
  const browser=await chromium.launch({headless:true,executablePath:process.env.ONCALL_CHROMIUM_PATH,args:['--no-sandbox']})
  try {
   const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage()
   await page.goto(m.openLink)
   await page.waitForURL(url=>url.pathname==='/on-call'&&!url.hash)
   await page.locator('.oncall-frame').waitFor()
   // Check the origin redirect before the branding fixture triggers a Vite reload.
   const localhost=m.origin.replace('127.0.0.1','localhost');
   const settings=await page.goto(localhost+'/auth/settings/identity');
   assert.equal(settings.status(),200,'literal localhost reaches sign-in settings on a numeric-host checkout');
   assert.equal(new URL(page.url()).origin,m.origin,'alternate loopback navigation preserves the configured origin');
   await page.getByRole('heading',{name:'Sign-in settings',exact:true}).waitFor();
   await signedInInstallation(page,m.origin,{fallback:true});
   const archiveResponse=await context.request.get(m.origin+'/api/archive'),nativeArchive=await archiveResponse.json()
   assert.equal(archiveResponse.status(),200)
   await page.goto(m.origin+'/settings/archive');await page.locator('.archive-restore > summary').click()
   await page.getByLabel('Choose archive JSON').setInputFiles({name:'synthetic-oncall-restore.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(nativeArchive))})
   await page.getByLabel('Type REPLACE to confirm').fill('REPLACE')
   const restored=page.waitForResponse(r=>r.url().endsWith('/api/restore')&&r.request().method()==='POST')
   await page.getByRole('button',{name:'Replace workspace with this archive',exact:true}).click();assert.equal((await restored).status(),200)
   assert.ok((await context.cookies()).some(row=>row.name.startsWith('oncall_session_')),'native restore issued a workspace session')
   await m.close();
   await m.start('localhost');
   const evidence=process.env.ONCALL_BROWSER_EVIDENCE;
   await localPasskey(browser,m.openLink,{width:390,capture:async(page,screen)=>{
    if(!evidence)return;
    await mkdir(evidence,{recursive:true});
    await page.screenshot({path:join(evidence,'local-passkey-'+screen+'-390.png'),fullPage:true});
   }});
   console.log('PASS local passkey: public owner entry and sign-in with a real WebAuthn ceremony');
   await m.close();
   await m.command(['build','--non-interactive']);await m.preview()
   await page.goto(m.openLink);await page.locator('.oncall-frame').waitFor()
   await signedInInstallation(page,m.origin,{capture:true});
   await compiledHealth(path=>m.request(path));
   const session=await context.request.get(m.origin+'/api/session');assert.equal(session.status(),200)
   assert.equal((await session.json()).member.id,member.id,'preview owner opens the linked native archive identity')
   assert.equal(await page.locator('.oc-door-restore').count(),0,'an already linked owner needs no mapping')
   assert.equal((await context.cookies()).some(row=>row.name.startsWith('oncall_session_')),false,'native owner sign-in retires the prior restore cookie')
   const proof=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(proof,{recursive:true})
   for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:proof+'/native-restored-preview-'+width+'.png',fullPage:true})}
   await context.close()
  }finally{await browser.close();await m.close()}
 }
 if(process.env.ONCALL_TRANSFER_JOURNEY==='installation-fit'){
  console.log('PASS installation-fit: public setup refusal, corrected setup, runnable dev, signed-in fallback and built preview identity');
 }else if(transferPart==='install'){
  console.log('PROBE OC-018 native restore: Settings archive replacement -> build -> preview private owner link in the same browser -> mapped workspace without administrator selection')
  await buildAndDeployDryRun()
  await m.command(['export','--output',archive,'--non-interactive'])
  await m.command(['reset','--yes','--non-interactive'])
  await m.command(['import','--input',archive,'--yes','--non-interactive'])
  await restoreClaimAndRoster(member.id)
  await m.command(['reset','--yes','--non-interactive'])
  console.log('PASS transfer-install: installation naming, setup refusals, local passkey, native restore preview, private-clean build/deploy dry-run and archived administrator claim/roster linking')
 }
 }
 if(runPortable){
 if(!runInstall){
  await writeFile(answers,JSON.stringify({OWNER_EMAIL:'transfer-owner@example.test',displayName:'Maya Chen',MAIL_PROVIDER:'development',
   company:{name:'Example Operations',timeZone:'America/Denver',services:[{name:'Telemetry desk',runbook:['Inspect the service dashboard']}]}}),{mode:0o600})
  await m.command(provision)
  await business.configure()
  await m.start();cookie=await m.owner();member=ok(await req('/api/session')).member
 }else{
  await m.start();cookie=await m.owner()
  console.log('PROBE OC-018 native restore: Settings archive replacement -> build -> preview private owner link in the same browser -> mapped workspace without administrator selection')
 }
 ok(await req('/api/command',{type:'service',id:'transfer',name:'Transfer service',environment:'production',owner:member.id,runbook:['Retain this instruction'],pager:''}))
 ok(await req('/api/command',{type:'service',id:'upstream',name:'Upstream service',environment:'production',owner:null,runbook:[],pager:''}))
 const portableTeam=ok(await req('/api/teams',{id:'synthetic-oncall-145',name:'synthetic-oncall-145',visibility:'public',active:true,revision:0,members:[member.id],managers:[member.id]}));
 ok(await req('/api/teams/ownership',{service:'transfer',team:portableTeam.id,workspaceRevision:ok(await req('/api/state')).revision}));
 const portableCatalog=[{kind:'Component',metadata:{name:'transfer'},spec:{dependsOn:['component:default/upstream','resource:default/synthetic-oncall-155']}}];
 const portablePreview=ok(await req('/api/teams/backstage/preview',{catalog:portableCatalog}));
 ok(await req('/api/teams/backstage/apply',{catalog:portableCatalog,digest:portablePreview.digest,choices:{}}));
 const portableDependencies=ok(await req('/api/state')).services.find(s=>s.id==='transfer').dependencyImport;
 assert.equal(portableDependencies.references[1].reason,'Only Component dependencies are supported');
 assert.equal((await req('/api/urgency/services/transfer',{baseVersion:0,mode:'support-hours',timezone:'America/New_York',weekly:[{day:1,start:'09:00',end:'17:00'}],holidays:['2026-12-25'],inside:'high',outside:'low',reason:'Retain versioned urgency and service snapshot across installations'})).status,201)
 assert.equal((await req('/api/response/services/transfer',{baseVersion:0,defaultMode:'alert-only',recoveredNotice:'notified',rules:[{id:'synthetic-oncall-80',urgency:'*',severity:'critical',policy:'*',mode:'incident'}],reason:'Retain policy, source recovery and non-automatic notices through installation recovery'})).status,201)
 const portableTemplate=ok(await req('/api/command',{type:'service-template',service:'transfer',baseVersion:0,severityWording:{critical:'Customer transactions blocked',warning:'Customer transactions delayed',info:'Investigation only'},impactPrompt:'Which customer transactions are affected?',incidentTypes:['Dependency','Database'],checklist:[{id:'customer-check',text:'Verify customer recovery'}],reason:'Retain the full incident workflow through installation recovery'}))
 const incident=ok(await req('/api/command',{type:'declare',service:'transfer',title:'Preserve authored history',severity:'warning',summary:'Archive proof',alerts:[],incidentType:'Dependency'}))
 assert.deepEqual(incident.template,{service:'transfer',...portableTemplate,incidentType:'Dependency',checklist:portableTemplate.checklist.map(item=>({...item,done:false,history:[]}))})
 let portableManual=ok(await req('/api/command',{type:'manual-page',operationId:'synthetic-oncall-68-transfer',service:'transfer',title:'Retain manual page',severity:'warning',description:'Retained request custody',users:[member.id]}))
 assert.match(portableManual.manualPage.obligations[0].outcome,/No configured escalation policy/);
 portableManual=ok(await req('/api/command',{type:'request-responders',incident:portableManual.id,revision:portableManual.revision,users:[member.id],message:'Retain this pending request inactive'}))
 ok(await req('/api/command',{type:'acknowledgment-timeout',service:'transfer',baseVersion:0,minutes:1440}));
 portableManual=ok(await req('/api/command',{type:'transition',incident:portableManual.id,revision:portableManual.revision,state:'acknowledged',summary:'Owner acknowledged portable page'}));
 portableManual=ok(await req('/api/command',{type:'snooze',incident:portableManual.id,revision:portableManual.revision,minutes:1440}));
 // OC-061's full durable status category travels with this existing installation journey.
 const stakeholderCreated=await req('/api/members',{name:'synthetic-oncall-61',role:'stakeholder',password:'synthetic-oncall-61-password'});assert.equal(stakeholderCreated.status,201);const stakeholder=stakeholderCreated.value
 ok(await req('/api/status',{action:'create',name:'Checkout',owningTeam:'Payments',supporting:['transfer'],communicationsOwner:member.id,audience:[stakeholder.id],highUrgencyImpact:false}))
 let statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout')
 ok(await req('/api/status',{action:'subscribe',id:statusBusiness.id,revision:statusBusiness.revision,member:stakeholder.id,channel:'email',active:true}))
 statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout')
 ok(await req('/api/status',{action:'override',id:statusBusiness.id,revision:statusBusiness.revision,value:'operational',reason:'Verified alternate processing path'}))
 statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout');ok(await req('/api/status',{action:'email-list-add',id:statusBusiness.id,revision:statusBusiness.revision,category:'email-list',channel:'email',address:'synthetic-oncall-619@example.test'}));
 const portableList=ok(await req('/api/state')).businessServices.find(row=>row.id===statusBusiness.id).emailLists[0];assert.ok(ok(await req('/api/state')).businessServices.find(row=>row.id===statusBusiness.id).notices.some(row=>row.target.kind==='email-list'&&row.target.id===portableList.id));
 assert.ok(ok(await req('/api/state')).businessServices[0].notices.length)
 const schedule=ok(await req('/api/paging/schedules',{id:'transfer',name:'Transfer rota',service:'transfer',revision:0,timezone:'UTC',validFrom:'2026-01-01T00:00:00.000Z',validUntil:null,primary:{anchorLocal:'2026-01-01T09:00',periodDays:1,members:[member.id],ambiguity:'earlier'},backup:{anchorLocal:'2026-01-01T09:00',periodDays:1,members:[],ambiguity:'earlier'},overrides:[],layers:[{id:'synthetic-oncall-244',name:'synthetic-oncall-244',role:'backup',timezone:'Europe/London',kind:'business',rotation:{anchorLocal:'2026-01-01T09:00',periodDays:1,members:[],ambiguity:'earlier'},start:'2026-01-01T00:00:00.000Z',end:null,weekdays:[1,2,3,4,5],startHour:9,endHour:17,holidayCalendars:['us-federal','company'],holidayAction:'next',ptoAction:'next'}],companyDates:[{id:'synthetic-oncall-247',name:'synthetic-oncall-247',date:'2026-11-02',timezone:'Europe/London',revision:1}],pto:[{id:'synthetic-oncall-248',member:member.id,start:new Date(Date.now()-2*86400000).toISOString(),end:new Date(Date.now()-86400000).toISOString(),reason:''}]}))
 const context=ok(await req('/api/handoffs/context/'+incident.id)),prepared=await req('/api/handoffs/prepare',{id:'archive-copy',incident:incident.id,incidentRevision:incident.revision,serviceHash:context.serviceHash,payload:{audience:'internal',title:'Exact copy',summary:'Authored transfer evidence',evidenceLinks:[],impactLinks:[]}})
 assert.equal(prepared.status,201);const record=prepared.value.record
 assert.equal(record.source.service.team,portableTeam.id,'reviewed handoffs retain the owning-team snapshot');
 assert.deepEqual(record.source.incident.declaration.lifecycle,{from:null,to:'declared'});assert.deepEqual(record.source.service.dependencies,['upstream']);assert.deepEqual(record.source.service.dependencyImport,portableDependencies)
 ok(await req('/api/handoffs/archive-copy/review',{actionId:'archive-review',revision:record.revision,payloadHash:record.payloadHash,sourceHash:record.sourceHash,reason:'Reviewed exact copy'}))
 let responseIncident=ok(await req('/api/state')).incidents.find(i=>i.id===incident.id)
 responseIncident=ok(await req('/api/command',{type:'assign-role',incident:incident.id,revision:responseIncident.revision,role:'scribe',member:member.id,reason:'Retain review attribution across installations'}))
 const bulk=ok(await req('/api/triage/bulk',{operationId:'portable-priority',action:'set-priority',items:[{id:incident.id,revision:responseIncident.revision}],priority:'P1',reason:'Preserve incident priority'}));assert.equal(bulk.results[0].ok,true)
 ok(await req('/api/triage/views',{name:'Open transfer work',query:{q:'authored',status:'open'}}))
 const emailPart=localPart();assert.equal((await req('/api/email/addresses',{id:'portable-email',name:'Nightly archive monitor',localPart:emailPart,service:'transfer',owner:member.id,mode:'custom',fallback:'quarantine',rules:recoveryRules()})).status,201)
 // The only phone journey: enter as the managed owner, read retained work,
 // navigate by keyboard and reload without losing the installation's identity.
 {
  const {chromium}=await import('@playwright/test')
  const browser=await chromium.launch({headless:true,executablePath:process.env.ONCALL_CHROMIUM_PATH,args:['--no-sandbox']})
  try {
   const context=await browser.newContext({viewport:{width:390,height:1000}})
   const retiredName='oncall_session_'+new URL(m.origin).port
   await context.addCookies([{name:retiredName,value:'retired-installation-session',url:m.origin}])
   const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message))
   await page.goto(m.openLink)
   await page.waitForURL(url=>url.pathname==='/on-call'&&!url.hash)
   await page.locator('.oncall-frame').waitFor()
   assert.equal((await context.cookies()).some(item=>item.name===retiredName),false,'managed owner entry clears the retired installation cookie')
   const identity=await context.request.get(m.origin+'/api/session');assert.equal(identity.status(),200)
   assert.equal((await identity.json()).member.id,member.id,'the CLI owner link reaches the same retained installation identity')
   await page.goto(m.origin+'/incidents/'+encodeURIComponent(incident.id));await page.locator('.detail h1').waitFor()
   await page.reload();await page.locator('.detail h1').waitFor()
   assert.ok((await page.locator('.detail').innerText()).includes(incident.title))
   await page.getByRole('button',{name:'Menu',exact:true}).press('Enter')
   const menu=page.getByRole('dialog',{name:'Menu',exact:true})
   await menu.locator('nav a[href="/on-call"]').press('Enter');await page.waitForURL(m.origin+'/on-call')
   await page.locator('.oncall-frame').waitFor()
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'phone navigation and held data fit the viewport')
   assert.deepEqual(errors,[])
   const proof=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(proof,{recursive:true})
   await page.screenshot({path:proof+'/managed-phone-390.png',fullPage:true})
   await context.close()
  }finally{await browser.close()}
 }
 await m.close()

 const emailWorker=await localWorker({INBOUND_EMAIL_DOMAIN:'inbound.example.test'},{persistTo:'.wrangler/state'});try{await mail(emailWorker,emailPart,'FAILED: archive-db');await mail(emailWorker,emailPart,'Unknown archive mail');await mail(emailWorker,emailPart,'OK: archive-db')}finally{await emailWorker.close()}
 await m.start()
 assert.equal(ok(await req('/api/email')).samples.length,3)
 const changeKey=randomBytes(32).toString('hex')
 assert.equal((await req('/api/changes/sources',{id:'portable-ci',name:'Portable CI context',provider:'native',service:'transfer',repository:'',mode:'bearer',revision:0,key:changeKey})).status,201)
 assert.equal((await fetch(m.origin+'/api/changes/ingress/portable-ci',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+changeKey},body:JSON.stringify({eventId:'portable-deploy',summary:'Retain deployment context',author:'transfer-ci',timestamp:new Date().toISOString()})})).status,201)
 // sd-oncall-c14 OC-065/030: existing categories carry new kinds; signing custody never travels.
 const fleetChangeKeys={argocd:randomBytes(32).toString('hex'),terraform:randomBytes(32).toString('hex')},fleetGrafanaKey=randomBytes(32).toString('hex'),fleetSigningKey=randomBytes(32).toString('hex');
 for(const provider of ['argocd','terraform'])assert.equal((await req('/api/changes/sources',{id:'synthetic-oncall-'+provider,name:'Synthetic '+provider,provider,service:'transfer',repository:'',mode:'provider',revision:0,key:fleetChangeKeys[provider]})).status,201);
 assert.equal((await req('/api/intake/sources',{id:'synthetic-oncall-grafana',name:'Synthetic Grafana',provider:'grafana',service:'transfer',key:fleetGrafanaKey,revision:0})).status,201);
 ok(await req('/api/monitoring/synthetic-oncall-grafana/signing',{revision:1,secret:fleetSigningKey}));
 const fleetSigningCustody=sql("SELECT signing_custody FROM oc_intake_credentials WHERE source='synthetic-oncall-grafana'")[0].signing_custody;
 // OC-042: a held signed-source key and its installation-sealed form never travel in an archive.
 const sourceKey=randomBytes(32).toString('hex')
 ok(await req('/api/sources',{id:'portable-signed',key:sourceKey,mode:'signed',scopes:['transfer']}))
 const sourceCustody=sql("SELECT signing_custody FROM sources WHERE id='portable-signed'")[0].signing_custody
 assert.match(sourceCustody,/^v1\./,'the signed source key is held only as installation-sealed ciphertext')
 const intakeKey=randomBytes(32).toString('hex')
 assert.equal((await req('/api/routing/keys',{id:'portable-monitor',name:'Portable monitor',provider:'pagerduty',scope:['transfer','upstream'],owner:member.id,revision:0,key:intakeKey,rules:[],catchAll:'transfer'})).status,201)
 assert.equal((await fetch(m.origin+'/v2/enqueue',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({routing_key:intakeKey,event_action:'trigger',dedup_key:'portable-alert',payload:{summary:'Retain compatible lifecycle',source:'transfer-monitor',severity:'warning'}})})).status,202)
 const nativeRoutedKey=randomBytes(32).toString('hex')
 assert.equal((await req('/api/routing/keys',{id:'portable-native',name:'Portable native monitor',provider:'native',authentication:'signed',scope:['transfer','upstream'],owner:member.id,revision:0,key:nativeRoutedKey,rules:[],catchAll:'transfer'})).status,201)
 ok(await req('/api/intake/allowances',{id:'intake:portable-native',requests:500,events:100,revision:ok(await req('/api/state')).revision}))
 const nativeBody=JSON.stringify({source:'intake:portable-native',eventId:'portable-native-event',service:'transfer',environment:'production',key:'portable-native-outage',generation:'portable-native-cycle',intent:'trigger',severity:'warning',title:'Native routed archive custody',observedAt:new Date().toISOString()})
 const nativeTimestamp=String(Math.floor(Date.now()/1000))
 assert.equal((await fetch(m.origin+'/api/ingress/intake:portable-native',{method:'POST',headers:{'content-type':'application/json','x-oncall-timestamp':nativeTimestamp,'x-oncall-signature':createHmac('sha256',nativeRoutedKey).update(nativeTimestamp+'.'+nativeBody).digest('hex')},body:nativeBody})).status,201)
 // The same portable fixture carries a policy-created incident, stopped obligation and commander reminder.
 const responseSignal={...JSON.parse(nativeBody),eventId:'synthetic-oncall-81',key:'synthetic-oncall-81',generation:'synthetic-oncall-81',severity:'critical',title:'Archive replica unavailable'}
 const responseSend=async input=>{const body=JSON.stringify(input),at=String(Math.floor(Date.now()/1000));return fetch(m.origin+'/api/ingress/intake:portable-native',{method:'POST',headers:{'content-type':'application/json','x-oncall-timestamp':at,'x-oncall-signature':createHmac('sha256',nativeRoutedKey).update(at+'.'+body).digest('hex')},body})}
 assert.equal((await responseSend(responseSignal)).status,201)
 let recoveredIncident=ok(await req('/api/state')).incidents.find(i=>i.automaticDeclaration&&i.title===responseSignal.title);assert.ok(recoveredIncident)
 recoveredIncident=ok(await req('/api/command',{type:'transition',incident:recoveredIncident.id,revision:recoveredIncident.revision,state:'acknowledged',summary:'Archive operator investigating'}))
 assert.equal((await responseSend({...responseSignal,eventId:'synthetic-oncall-82',intent:'recover'})).status,201)
 const responseState=ok(await req('/api/state')),responseAlert=responseState.alerts.find(a=>a.id===recoveredIncident.alerts[0]);recoveredIncident=responseState.incidents.find(i=>i.id===recoveredIncident.id)
 assert.equal(responseAlert.obligation.outcome,'stopped by source recovery');assert.equal(responseAlert.obligation.recoveryNotice.label,'no sender until OC-026');assert.equal(recoveredIncident.sourceRecovery.reminder.commander,member.id);assert.equal(recoveredIncident.sourceRecovery.reminder.automatic,false)
 const automaticContext=ok(await req('/api/handoffs/context/'+recoveredIncident.id));assert.deepEqual(automaticContext.source.incident.declaration.metadata,recoveredIncident.timeline[0].metadata);assert.deepEqual(automaticContext.source.service.responsePolicies,responseState.services.find(s=>s.id==='transfer').responsePolicies)
 const nativePrefixes=['synthetic-oncall-1'+'x'.repeat(70000),'synthetic-oncall-2{'];
 for(const body of nativePrefixes){const at=String(Math.floor(Date.now()/1000));const r=await fetch(m.origin+'/api/ingress/intake:portable-native',{method:'POST',headers:{'content-type':'application/json','x-oncall-timestamp':at,'x-oncall-signature':createHmac('sha256',nativeRoutedKey).update(at+'.'+body).digest('hex')},body});assert.equal(r.status,202);}
 ok(await req('/api/intake/allowances',{id:'intake:portable-native',requests:500,events:1,revision:ok(await req('/api/state')).revision}));
 {const body='synthetic-oncall-3{',at=String(Math.floor(Date.now()/1000));const r=await fetch(m.origin+'/api/ingress/intake:portable-native',{method:'POST',headers:{'content-type':'application/json','x-oncall-timestamp':at,'x-oncall-signature':createHmac('sha256',nativeRoutedKey).update(at+'.'+body).digest('hex')},body});assert.equal(r.status,429);}
 assert.ok(ok(await req('/api/state')).audit.some(row=>row.kind==='intake-throttled'));
 const prefixesBefore=sql('SELECT id,bytes,request_sha256,prefix FROM oc_native_prefixes ORDER BY id');
 assert.deepEqual(prefixesBefore.map(row=>row.prefix).sort(),nativePrefixes.map(raw=>Buffer.from(raw).subarray(0,65536).toString('base64')).sort());
 assert.equal(sql("SELECT COUNT(*) AS n FROM oc_intake_receipts WHERE json_type(data,'$.details.nativePrefix.value')='text'")[0].n,0,'new native rows retain descriptors only');
 const monitoringKey=randomBytes(32).toString('hex')
 assert.equal((await req('/api/routing/keys',{id:'portable-alertmanager',name:'Portable Alertmanager',provider:'alertmanager',scope:['transfer'],owner:member.id,revision:0,key:monitoringKey,rules:[{id:'portable-readable',match:'all',conditions:[{field:'labels.alertname',op:'equals',value:'Portable monitor'}],target:{service:'transfer'}}],catchAll:null})).status,201)
 const monitoringBody={version:'4',receiver:'portable',status:'firing',alerts:[{status:'firing',labels:{alertname:'Portable monitor',severity:'warning'},annotations:{summary:'Retain native monitoring lifecycle'},startsAt:'2026-10-17T10:00:00.123456Z',endsAt:'0001-01-01T00:00:00Z',fingerprint:'portable-monitoring'},{status:'resolved'}]}
 const monitoring=await fetch(m.origin+'/api/monitoring/portable-alertmanager',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+monitoringKey},body:JSON.stringify(monitoringBody)})
 assert.equal(monitoring.status,202);const monitoringReceipt=(await monitoring.json()).incomplete;assert.ok(monitoringReceipt,'a malformed sibling leaves durable incomplete evidence alongside the valid alert');const queueState=ok(await req('/api/state')),queuedReceipt=queueState.intakeReceipts.find(r=>r.id===monitoringReceipt.receipt),queuedAlert=queueState.alerts.find(a=>a.id===queuedReceipt.alert);assert.equal(queuedAlert.service,null);assert.equal(queuedAlert.urgency,'high');assert.deepEqual(queuedAlert.obligation.target,{kind:'user',id:member.id});assert.equal(queuedAlert.obligation.automatic,false)
 // OC-050 travels in the same full checkpoint/export/erasure comparison as every held category.
 const portableAlertIds=responseState.alerts.filter(a=>a.service==='transfer'&&['intake:portable-monitor','intake:portable-native'].includes(a.source)&&a.id!==responseAlert.id).map(a=>a.id)
 assert.equal(portableAlertIds.length,2)
 let portableMergeTarget=ok(await req('/api/command',{type:'declare',service:'transfer',title:'Portable workflow relation',severity:'warning',summary:'Retain canonical incident custody',incidentType:'Dependency'}))
 const portableMergeSource=ok(await req('/api/command',{type:'declare',service:'transfer',title:'Portable source provenance',severity:'warning',summary:'Keep the original signal record',incidentType:'Database',alerts:portableAlertIds}))
 portableMergeTarget=ok(await req('/api/command',{type:'merge-incidents',incident:portableMergeTarget.id,revision:portableMergeTarget.revision,sources:[{id:portableMergeSource.id,revision:portableMergeSource.revision}],reason:'Retain the shared cause explanation'}))
 const portableSplit=ok(await req('/api/command',{type:'split-incident',incident:portableMergeTarget.id,revision:portableMergeTarget.revision,alerts:[portableAlertIds[0]],title:'Portable separate signal',summary:'Independent investigation remains in the same lifecycle',reason:'Retain the separate cause explanation'}))
 assert.equal(portableSplit.state,portableMergeTarget.state);assert.equal(portableSplit.splitFrom.incident,portableMergeTarget.id);assert.deepEqual(portableSplit.splitFrom.alerts,[portableAlertIds[0]])
 const portableAlias=ok(await req('/api/state')).incidents.find(i=>i.id===portableMergeSource.id)
 assert.equal(portableAlias.mergedInto.target,portableMergeTarget.id);assert.deepEqual(portableAlias.alerts,portableAlertIds)
 let reviewedIncident=ok(await req('/api/state')).incidents.find(i=>i.id===incident.id)
 const reviewCommand=async data=>reviewedIncident=ok(await req('/api/command',{...data,incident:incident.id,revision:reviewedIncident.revision}))
 await reviewCommand({type:'transition',state:'acknowledged',summary:'Transfer response underway'})
 await reviewCommand({type:'template-check',item:'customer-check',done:true})
 assert.equal(reviewedIncident.template.checklist[0].done,true);assert.equal(reviewedIncident.template.checklist[0].history[0].by,member.id)
 await reviewCommand({type:'transition',state:'recovered',summary:'Operator observed recovery',evidence:'https://example.test/portable-recovery'})
 await reviewCommand({type:'transition',state:'resolved',summary:'Recovery evidence accepted'})
 await reviewCommand({type:'action',title:'Retain evidence policy',owner:member.id,escalationRecipient:member.id,due:'2026-10-20',priority:'P1',completionPolicy:'human-review'})
 await reviewCommand({type:'complete',action:reviewedIncident.actions[0].id,evidence:'https://example.test/portable-action'})
 await reviewCommand({type:'accept-action',action:reviewedIncident.actions[0].id,reason:'Human reviewed completion evidence'})
 await reviewCommand({type:'review',accept:true,materialRevision:reviewedIncident.revision,materialWorkspaceRevision:ok(await req('/api/state')).revision,rootCause:'Human assessed migration gap',impact:'Delayed preserved-history workflows',text:'Accepted review and next verification retained across installation transfer'})
 // Hold external cron injection during exact-state checkpoint assertions. The
 // real HTTP/Worker/storage carrier stays active; no application flag is changed.
 await m.close();await m.startHttp()
 // OC-053 extends this populated transfer journey with machine history and pending egress.
 const erasedNativeIncident=ok(await req('/api/command',{type:'declare',service:'transfer',title:'Synthetic erasable incident',summary:'Synthetic erasable context',severity:'warning'}));
 const apiKey=randomBytes(32).toString('hex'),endpointKey=randomBytes(32).toString('hex')
 const createdClient=await req('/api/automation/clients',{name:'alice@example.test automation',key:apiKey,services:['transfer'],permissions:['incidents:read','incidents:write']});assert.equal(createdClient.status,201);const apiClient=createdClient.value
 const createdEndpoint=await req('/api/automation/endpoints',{name:'Portable receiver',client:apiClient.id,services:['transfer'],url:'https://8.8.8.8/events',key:endpointKey,approve:true});assert.equal(createdEndpoint.status,201)
 await business.choosePolicy(cookie)
 const listedResponse=await fetch(m.origin+'/mcp',{method:'POST',headers:{origin:m.origin,authorization:'Bearer '+apiKey,'content-type':'application/json',accept:'application/json, text/event-stream','MCP-Protocol-Version':'2026-07-28','Mcp-Method':'tools/list'},body:JSON.stringify({jsonrpc:'2.0',id:randomUUID(),method:'tools/list',params:{_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}})});
 const listedTools=await listedResponse.json();assert.equal(listedResponse.status,200,JSON.stringify(listedTools));assert.equal(listedTools.error,undefined);
 const surfaceBytes=await readFile('agent-surface.json'),surface=JSON.parse(surfaceBytes);
 const catalogTool=listedTools.result.tools.find(tool=>surface.tools.some(declared=>declared.name===tool.name));
 assert.ok(catalogTool,'The CLI probe must change a tool actually exposed by the emitted MCP door');
 const machine=await fetch(m.origin+'/api/v1/incidents',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+apiKey,'idempotency-key':'synthetic-oncall-portable'},body:JSON.stringify({type:'declare',service:'transfer',title:'Portable machine incident',summary:'Retain operation and outbox identities',severity:'warning'})});assert.equal(machine.status,201)
 const machineOperation=await machine.json();
 const machineAck=await fetch(m.origin+'/api/v1/incidents',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+apiKey,'idempotency-key':'synthetic-oncall-portable-ack'},body:JSON.stringify({type:'transition',incident:machineOperation.entity,revision:1,state:'acknowledged',member:member.id,summary:'Retain permanent named responsibility'})});assert.equal(machineAck.status,201);const namedAudit=ok(await req('/api/audit/export')).rows.find(r=>r.kind==='automation.incidents'&&r.namedMember);assert.ok(namedAudit);assert.notEqual(namedAudit.actor,namedAudit.namedMember);
assert.ok(ok(await req('/api/state')).apiOutbox.some(o=>o.incident===machineOperation.entity&&o.status==='queued'))
 // Pressure is held fixture data, rather than 50 duplicate recipient journeys.
 // The actual capacity outcome still comes from a human HTTP mutation and travels
 // through checkpoint, portable restore and erasure with the other real history.
 const template=ok(await req('/api/state')).apiOutbox.find(row=>row.status==='queued')
 let capacityIncident=ok(await req('/api/state')).incidents.find(row=>row.id===machineOperation.entity),capacityOutcome
 const pressurePrefix='synthetic-transfer-pressure-',pressureIds=[]
 for(let batch=0;batch<32&&!capacityOutcome;batch++){
  const ordinal=sql('SELECT COALESCE(MAX(ordinal),-1)+1 AS n FROM oc_api_outbox')[0].n,statements=[]
  for(let n=0;n<250;n++){
   const id=pressurePrefix+batch+'-'+n,row={...template,id,payload:{...template.payload,operationId:id}}
   pressureIds.push(id)
   statements.push("INSERT INTO oc_api_outbox(id,ordinal,data) VALUES('"+id+"',"+(ordinal+n)+",'"+JSON.stringify(row).replaceAll("'","''")+"')")
  }
  sql('BEGIN;'+statements.join(';')+';COMMIT')
  const previous=capacityIncident
  capacityIncident=ok(await req('/api/command',{type:'assign-role',incident:previous.id,revision:previous.revision,role:'scribe',member:batch%2===0?member.id:null,reason:'Retain capacity outcome in installation transfer'}))
  assert.equal(capacityIncident.id,machineOperation.entity);assert.equal(capacityIncident.revision,previous.revision+1)
  capacityOutcome=ok(await req('/api/state')).apiOutbox.find(row=>row.entry===capacityIncident.timeline.at(-1).id&&row.status==='terminal'&&row.history[0].reason==='capacity-not-scheduled')
 }
 assert.ok(capacityOutcome,'full pending history retains a real capacity outcome without refusing the human command')
 assert.equal(capacityOutcome.attempts,0)
 // Remove only our pressure fixtures; retain every actual HTTP-created record.
 sql("DELETE FROM oc_api_outbox WHERE id IN ("+pressureIds.map(id=>"'"+id+"'").join(',')+")")
 assert.ok(ok(await req('/api/state')).apiOutbox.some(row=>row.id===capacityOutcome.id))
 cookie=await checkpointRoundTrip(m,cookie)
 const heldBeforeTick=ok(await req('/api/state')),heldTick=await fetch(m.origin+'/cdn-cgi/local/scheduled');assert.equal(heldTick.status,200);await heldTick.text();assert.deepEqual(ok(await req('/api/state')),heldBeforeTick,'an actual scheduled handler cannot resume restored outbox work')
 await m.close();await m.start()
 assert.deepEqual(sql('SELECT id,bytes,request_sha256,prefix FROM oc_native_prefixes ORDER BY id'),prefixesBefore,'checkpoint restore preserves exact native custody');
 assert.deepEqual(ok(await req('/api/state')).services.find(s=>s.id==='transfer').dependencyImport,portableDependencies,'checkpoint and restart retain bounded dependency provenance');
 console.log('OC-052 populated checkpoint: complete CLI round trip and inactive receiving state passed; activation owns refusal, rollback and concurrency')
 // Reauthorize locally after checkpoint recovery, so portable restore must
 // independently turn active integration definitions back into inactive history.
 const reauthorized=ok(await req('/api/state'))
 ok(await req('/api/automation/clients/'+apiClient.id+'/rotate',{revision:reauthorized.apiClients.find(c=>c.id===apiClient.id).revision,key:apiKey}))
 ok(await req('/api/automation/endpoints/'+createdEndpoint.value.id+'/rotate',{revision:reauthorized.apiEndpoints.find(e=>e.id===createdEndpoint.value.id).revision,key:endpointKey,approve:true}))
 assert.equal((await req('/api/changes/sources',{id:'portable-ci',name:'Portable CI context',provider:'native',service:'transfer',repository:'',mode:'bearer',revision:reauthorized.changeSources.find(s=>s.id==='portable-ci').revision,key:changeKey})).status,200)
 assert.equal((await req('/api/routing/keys',{id:'portable-monitor',name:'Portable monitor',provider:'pagerduty',scope:['transfer','upstream'],owner:member.id,revision:reauthorized.intakeSources.find(s=>s.id==='portable-monitor').revision,key:intakeKey,rules:[],catchAll:'transfer'})).status,200)
 assert.equal((await req('/api/routing/keys',{id:'portable-alertmanager',name:'Portable Alertmanager',provider:'alertmanager',scope:['transfer'],owner:member.id,revision:reauthorized.intakeSources.find(s=>s.id==='portable-alertmanager').revision,key:monitoringKey})).status,200)
 assert.equal((await req('/api/routing/keys',{id:'portable-native',name:'Portable native monitor',provider:'native',authentication:'signed',scope:['transfer','upstream'],owner:member.id,revision:reauthorized.intakeSources.find(s=>s.id==='portable-native').revision,key:nativeRoutedKey})).status,200)
 await business.prepare(cookie)
 cookie=await business.prepareAgents(cookie,apiKey,sql)
 statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout');ok(await req('/api/status',{action:'activate',id:statusBusiness.id,revision:statusBusiness.revision}))
 const oldCookie=cookie
 const source=await readFile('tests/fixtures/opsgenie.json','utf8'),door=ownerDoor(m,cookie),preview=ok(await door.preview('opsgenie',source)),job=ok(await door.apply('opsgenie',preview)).job;assert.equal(job.state,'completed')
 // OC-038 new adapters remain in the existing imported-data and journal archive category.
 for(const vendor of ['splunk','jsm','betterstack']) {
  const reviewed=ok(await door.preview(vendor,await readFile(`tests/fixtures/synthetic-oncall-${vendor}.json`,'utf8')))
  assert.equal(ok(await door.apply(vendor,reviewed)).job.state,'completed')
  if(vendor==='splunk')assert.equal(ok(await door.call(vendor,'reconcile',{planId:reviewed.planId})).ok,true)
 }
 assert.equal(ok(await req('/api/move-in/objects')).filter(row=>row.targetKind==='integration'&&row.value.active===false&&row.value.incumbentKey==='not supplied').length,3)
 // OC-055 portable custody: held incumbent and native hashes never travel.
 const incumbentObject=ok(await req('/api/move-in/objects')).find(row=>row.targetKind==='integration'&&row.value.provider==='splunk')
 const incumbentKey=randomBytes(32).toString('hex')
 const supplyResult=await req('/api/intake/incumbent',{importedId:incumbentObject.targetId,importedRevision:incumbentObject.revision,id:'synthetic-oncall-portable-incumbent',service:'transfer',name:'Synthetic portable incumbent',revision:0,key:incumbentKey});assert.equal(supplyResult.status,201);const supplied=supplyResult.value
 const activated=ok(await req('/api/intake/sources/synthetic-oncall-portable-incumbent/activate-incumbent',{revision:supplied.source.revision,confirmed:true}))
 const incumbentHash=sql("SELECT key_digest FROM oc_incumbent_credentials WHERE source='synthetic-oncall-portable-incumbent'")[0].key_digest
 assert.equal(activated.source.active,true)
 const at=Date.parse('2026-10-11T09:00:00Z'),pending={id:'held-pending',incident:incident.id,service:'transfer',revision:1,status:'pending',nextDue:at,createdAt:at,lastEvaluatedAt:at,currentStep:0,policy:{service:'transfer',scheduleId:'transfer',revision:1,primaryWaitSeconds:180,backupWaitSeconds:300,retrySeconds:10,maxAttempts:3},schedule,behaviors:{primary:'accepted',backup:'accepted'},steps:[],history:[{type:'created',at,actor:null,reason:null,attempt:null}]}
 sql("INSERT INTO paging_jobs VALUES('held-pending','"+incident.id+"','transfer',1,'pending',"+at+",'fixture','"+JSON.stringify(pending).replaceAll("'","''")+"')")
 // OC-025 carries every new durable record through the existing portable path.
 const swapMember=await req('/api/members',{name:'synthetic-oncall-254',role:'responder',password:'synthetic-oncall-254-password'});assert.equal(swapMember.status,201);
 const shiftStart=new Date(Date.now()+3600000).toISOString(),shiftEnd=new Date(Date.now()+7200000).toISOString();
 ok(await req('/api/schedule-coordination',{action:'request',schedule:schedule.id,scheduleRevision:ok(await req('/api/paging/state')).schedules.find(s=>s.id===schedule.id).revision,substitute:swapMember.value.id,role:'primary',start:shiftStart,end:shiftEnd}));
 ok(await req('/api/schedule-coordination',{action:'reminder',leadMinutes:30,channel:'email'}));
 const portableSubscription=ok(await req('/api/schedule-coordination',{action:'subscribe',scope:'schedule',target:schedule.id}));
 // OC-040 native categories travel in the same held installation archive.
 const erasedNativeCreated=await req('/api/members',{name:'synthetic-oncall-415@example.test',password:'synthetic-oncall-415-password',role:'responder'});assert.equal(erasedNativeCreated.status,201);const erasedNative=erasedNativeCreated.value;
 const erasedNativeSource='synthetic-oncall-415';assert.equal((await req('/api/intake/sources',{id:erasedNativeSource,name:'Synthetic erasable integration',provider:'alertmanager',service:'transfer',key:randomBytes(32).toString('hex'),revision:0})).status,201);
 const groupedService='synthetic-oncall-437',groupedKeys=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
 ok(await req('/api/command',{type:'service',id:groupedService,name:groupedService,environment:'test',owner:member.id,runbook:[],pager:''}));
 ok(await req('/api/command',{type:'policy',service:groupedService,severity:'*',action:'route',owner:member.id,reason:'Synthetic portable grouping',baseVersion:0,correlation:{field:'key',windowSeconds:300,includeDependencies:false,flappingCount:0}}));
 for(let n=0;n<2;n++){const id='synthetic-oncall-437-'+n;ok(await req('/api/sources',{id,key:groupedKeys[n],scopes:[groupedService]}));const accepted=await m.request('/api/ingress/'+id,{source:id,eventId:id,service:groupedService,environment:'test',key:groupedService,generation:id,intent:'trigger',severity:'critical',title:'Synthetic portable correlated signal',observedAt:new Date().toISOString(),evidence:''},undefined,{authorization:'Bearer '+groupedKeys[n]});assert.equal(accepted.status,201);}
 const groupedEvents=ok(await req('/api/state')).events.filter(event=>event.service===groupedService);assert.equal(groupedEvents[1].decision.correlation.originalEvent,groupedEvents[0].id);
 // The rule workflow category is populated before portable export, with one pending run.
 const ruleService='synthetic-oncall-453',ruleSource='synthetic-oncall-454',ruleKey=randomBytes(32).toString('hex');
 ok(await req('/api/command',{type:'service',id:ruleService,name:'Synthetic portable approved workflow',environment:'test',owner:member.id,runbook:[],pager:''}));
 const portableRule=ok(await req('/api/command',{type:'policy',service:ruleService,severity:'*',action:'route',owner:member.id,reason:'Synthetic portable service rule',baseVersion:0,workflow:{version:1,approved:true,member:member.id,reason:'Synthetic portable approved steps'}}));
 ok(await req('/api/sources',{id:ruleSource,key:ruleKey,scopes:[ruleService]}));
 assert.equal((await req('/api/ingress/'+ruleSource,{source:ruleSource,eventId:ruleSource,service:ruleService,environment:'test',key:ruleSource,generation:ruleSource,intent:'trigger',severity:'warning',title:'Synthetic portable approved alert',observedAt:new Date().toISOString(),evidence:''},undefined)).status,401);
 const portableAdmitted=await m.request('/api/ingress/'+ruleSource,{source:ruleSource,eventId:ruleSource,service:ruleService,environment:'test',key:ruleSource,generation:ruleSource,intent:'trigger',severity:'warning',title:'Synthetic portable approved alert',observedAt:new Date().toISOString(),evidence:''},cookie,{'authorization':'Bearer '+ruleKey});assert.equal(portableAdmitted.status,201);
 const portableRuleRun=ok(await req('/api/state')).triage.find(r=>r.rule?.policy===portableRule.id);assert.equal(portableRuleRun.rule.state,'ready');assert.equal(portableRuleRun.results.length,1);
 const permanentAudit=ok(await req('/api/audit/export')).rows
 const prior=ok(await req('/api/state')),objects=ok(await req('/api/move-in/objects'))
 const importTables=sql("SELECT name FROM sqlite_master WHERE type='table' AND (name GLOB 'ik_*' OR name GLOB 'move_in_*') ORDER BY name").map(r=>r.name)
 const importRows=()=>Object.fromEntries(statements(importTables.map(table=>'SELECT * FROM '+table).join(';')).map((rows,index)=>[importTables[index],rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]))
 const importHistory=importRows(),interruptedPlans=sql("SELECT plan_id FROM oc_import_lifecycle WHERE job_id IN (SELECT id FROM ik_jobs WHERE state IN ('queued','applying'))").map(row=>row.plan_id).filter(Boolean)
 // A live-upgraded installation may still carry the original embedded legacy bytes.
 const legacyPrefix=prefixesBefore[0];
 sql(`UPDATE oc_intake_receipts SET data=json_set(data,'$.details.nativePrefix',json_object('encoding','base64','value','${legacyPrefix.prefix}')) WHERE id='${legacyPrefix.id}'`)
 await m.close()
 // Observe the pinned CLI, including its own catalog diagnostic, in this
 // disposable managed checkout. Never substitute a validator invocation.
 const checkArgs=['check','--profile','first-party','--json','--non-interactive'];
 const cleanCheck=async()=>{
  const result=await m.commandJson(checkArgs);
  assert.equal(result.ok,true);assert.equal(result.exitCode,0);
  assert.ok(result.clauses.length>0&&result.clauses.every(clause=>clause.ok),'The clean CLI check must have no unrelated failures');
 };
 await cleanCheck();
 const uncatalogued='synthetic-oncall-162',changedSurface=structuredClone(surface);
 changedSurface.tools.find(tool=>tool.name===catalogTool.name).classes.push(uncatalogued);
 try{
  await writeFile('agent-surface.json',JSON.stringify(changedSurface,null,2)+'\n');
  const refused=await m.commandJson(checkArgs,1);
  assert.equal(refused.ok,false);assert.notEqual(refused.exitCode,0);
  const prefix=`SC-14.agents.BASE-AGENT-013.surface.${catalogTool.name}`,failures=refused.clauses.filter(clause=>!clause.ok);
  const diagnostic=failures.find(clause=>clause.id===prefix+'.classes');
  assert.ok(diagnostic,'The CLI must refuse the offending tool class itself');
  assert.match(diagnostic.message,/uncatalogued class/);
  assert.ok(diagnostic.message.includes(catalogTool.name)&&diagnostic.message.includes(uncatalogued),'The diagnostic must identify both the exposed tool and the uncatalogued class');
  assert.ok(failures.every(clause=>clause.id===prefix+'.classes'||clause.id===prefix+'.coverage.'+uncatalogued),'Source lock, fixture or schema failures cannot substitute for catalog refusal');
  console.log(`PROBE BASE-AGENT-006 point 5 CLI refusal: pinned rer check -> exit ${refused.exitCode}; ${diagnostic.message}`);
 }finally{
  await writeFile('agent-surface.json',surfaceBytes);
  assert.ok((await readFile('agent-surface.json')).equals(surfaceBytes),'Restore the exact declaration bytes even when the refusal assertion fails');
  await cleanCheck();
 }
 console.log('PROBE BASE-AGENT-006 point 5 CLI restoration: exact original declaration restored -> pinned rer check exit 0');
 if(transferPart==='all')await buildAndDeployDryRun()
 business.captureAgents(sql)
 await m.command(['export','--output',archive,'--non-interactive'])
 const exportedArchive=await readFile(archive)
 assert.ok(exportedArchive.includes('Preserve authored history'),'the archive holds readable authored records')
 const manifest=JSON.parse(exportedArchive.toString('utf8').split('\n')[0])
 assert.ok(!manifest.tables.some(table=>table.name==='oc_audit_identities'),'revocable identity associations never travel in archives')
 for(const secret of [ruleKey,...groupedKeys,incumbentKey,incumbentHash,activated.nativeKey,...Object.values(fleetChangeKeys),fleetGrafanaKey,fleetSigningKey,fleetSigningCustody,nativeRoutedKey,sourceKey,sourceCustody,changeKey,intakeKey,monitoringKey,emailPart,apiKey,endpointKey])assert.ok(!exportedArchive.includes(secret),'neither the signed source key nor its sealed form enters the archive')
 await m.command(['import','--input',archive,'--yes','--non-interactive'],4)
 const serviceRow=sql("SELECT data FROM oc_services WHERE id='transfer'")[0].data
 sql("UPDATE oc_services SET data='{\"id\":\"transfer\"}' WHERE id='transfer'");await m.command(['export','--output',invalidRecords,'--non-interactive']);sql("UPDATE oc_services SET data='"+serviceRow.replaceAll("'","''")+"' WHERE id='transfer'")
 await m.command(['reset','--yes'])
 assert.ok((await readFile(archive)).equals(exportedArchive),'the documented reset preserves the exported archive for in-place restore')
 for(const path of ['.dev.vars','.dev.vars.previous','.rer/local'])await assert.rejects(lstat(path),{code:'ENOENT'},'reset removes the previous owner and private settings')
 const targetSchema=()=>sql("SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type,name"),emptyTarget=targetSchema()
 assert.deepEqual(emptyTarget,[],'reset leaves an uninitialized target')
 await writeFile(corrupt,'{bad archive}',{mode:0o600});await m.command(['import','--input',corrupt,'--yes','--non-interactive'],2)
 assert.deepEqual(targetSchema(),emptyTarget,'invalid transfer preserves the uninitialized target before migrations')
 await m.command(['import','--input',invalidRecords,'--yes','--non-interactive'],1)
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_members UNION ALL SELECT COUNT(*) FROM move_in_objects')[0].n,0,'valid-checksum invalid product records never publish')
 const portableImportStarted=Date.now()
 await m.command(['import','--input',archive,'--yes','--non-interactive'])
 const portableImportCompleted=Date.now()
 assert.deepEqual(sql('SELECT id,bytes,request_sha256,prefix FROM oc_native_prefixes ORDER BY id'),prefixesBefore,'portable reset/import preserves exact native custody')
 assert.equal(sql(`SELECT json_extract(data,'$.details.nativePrefix.value') AS prefix FROM oc_intake_receipts WHERE id='${legacyPrefix.id}'`)[0].prefix,legacyPrefix.prefix,'portable restore preserves the archived legacy row without rewriting it')
 assert.equal(sql('SELECT COUNT(*) AS n FROM credentials UNION ALL SELECT COUNT(*) FROM sessions UNION ALL SELECT COUNT(*) FROM operator_members UNION ALL SELECT COUNT(*) FROM oc_audit_identities').every(r=>r.n===0),true,'credentials, authority and audit identity associations do not travel')
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_api_credentials UNION ALL SELECT COUNT(*) FROM oc_endpoint_credentials').every(r=>r.n===0),true,'machine and egress credentials never transfer')
 const restoredJob=JSON.parse(sql("SELECT data FROM paging_jobs WHERE id='held-pending'")[0].data);assert.equal(restoredJob.status,'paused');assert.equal(restoredJob.nextDue,null);assert.deepEqual(restoredJob.history.slice(0,-1),pending.history)
 await mkdir('.rer/local',{recursive:true,mode:0o700});await writeFile(answers,JSON.stringify({OWNER_EMAIL:'new-owner@example.test'}),{mode:0o600});await m.command(['setup','--answers',answers,'--port',String(m.port),'--non-interactive']);await business.configure();await m.start();cookie=await m.owner()
 assert.equal(ok(await req('/api/session')).member,null,'new Base owner cannot silently claim restored identities')
 assert.equal((await m.request('/api/identity-link/administrators')).status,401,'anonymous callers cannot list archived administrators')
 assert.equal((await m.request('/api/identity-link',{confirm:true,adminMapping:member.id})).status,401,'anonymous callers cannot map an archived administrator')
 assert.equal((await req('/api/identity-link',{confirm:true,adminMapping:'missing-admin'})).status,409)
 assert.equal((await req('/api/identity-link',{confirm:false,adminMapping:member.id})).status,400,'mapping still requires confirmation')
 assert.equal((await req('/api/identity-link',{confirm:true,adminMapping:member.id,displayName:' '})).status,400,'invalid edited names cannot consume the mapping')
 sql("INSERT INTO credentials VALUES('"+member.id+"','fixture-salt','fixture-password-digest')")
 assert.equal((await req('/api/identity-link',{confirm:true,adminMapping:member.id})).status,409,'held password data cannot be claimed by a new native owner')
 sql('DELETE FROM credentials')
 // Choose the retained identity through the same owner entry as a restored installation.
 {
  const {chromium}=await import('@playwright/test')
  const browser=await chromium.launch({headless:true,executablePath:process.env.ONCALL_CHROMIUM_PATH,args:['--no-sandbox']})
  try {
   const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage()
   await page.goto(m.openLink)
   await page.waitForURL(url=>url.pathname==='/signin/local'&&url.searchParams.get('restore')==='1')
   const picker=page.getByRole('combobox',{name:'Archived administrator'})
   await picker.locator('option').nth(1).waitFor({state:'attached'})
   const administrators=ok(await req('/api/identity-link/administrators')).administrators
   const options=await picker.locator('option').evaluateAll(rows=>rows.filter(row=>row.value).map(row=>({id:row.value,text:row.textContent})))
   assert.equal(options.length,administrators.length,'every archived administrator remains selectable')
   for(const admin of administrators){
    const option=options.find(row=>row.id===admin.id)
    assert.ok(option?.text.includes(admin.name),'the hidden option value retains the named administrator identity')
    assert.doesNotMatch(option.text,/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,'visible administrator choices contain no database UUID')
   }
   await picker.selectOption(member.id)
   assert.equal(await page.getByLabel('Your name',{exact:true}).inputValue(),member.name,'mapping starts with the archived authored name')
   assert.doesNotMatch(await page.locator('.oc-door-restore').innerText(),/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i,'selected identity details also contain no UUID')
   const evidence=process.env.ONCALL_BROWSER_EVIDENCE??'evidence/browser';await mkdir(evidence,{recursive:true})
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:1000})
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'restored owner entry fits the viewport')
    await page.screenshot({path:evidence+'/restored-owner-'+width+'.png',fullPage:true})
   }
   await page.getByRole('checkbox',{name:'I confirm this is my archived administrator identity.'}).check()
   const submitted=page.waitForRequest(request=>request.method()==='POST'&&new URL(request.url()).pathname==='/api/identity-link')
   await page.getByRole('button',{name:'Confirm restored owner mapping'}).click()
   assert.equal((await submitted).postDataJSON().adminMapping,member.id,'mapping submits the selected hidden identity unchanged')
   await page.locator('.oncall-frame').waitFor()
   const session=await context.request.get(m.origin+'/api/session');assert.equal(session.status(),200)
   const mapped=(await session.json()).member
   assert.equal(mapped.id,member.id,'the browser maps to the chosen archived administrator')
   assert.equal(mapped.name,member.name,'explicit portable mapping preserves the archived name')
   await page.reload();await page.locator('.oncall-frame').waitFor()
   const workspace=await context.request.get(m.origin+'/api/state'),state=await workspace.json()
   assert.equal(state.members.find(row=>row.id===member.id).name,member.name,'refresh never overwrites the archived name')
   assert.equal(state.services.find(row=>row.id==='transfer').owner,member.id)
   assert.ok(state.teams.find(row=>row.id===portableTeam.id).members.includes(member.id),'team and service ownership retain the named identity')
   const paging=await context.request.get(m.origin+'/api/paging/state');assert.ok((await paging.json()).schedules.find(row=>row.id===schedule.id).primary.members.includes(member.id),'cover retains the same named holder')
   const account=await context.request.get(m.origin+'/auth/session');assert.equal((await account.json()).operator.displayName,member.name,'the owner account adopts the confirmed archived name')
   for(const width of [1440,390]){await page.setViewportSize({width,height:1000});await page.screenshot({path:evidence+'/restored-owner-workspace-'+width+'.png',fullPage:true})}
   await context.close()
  }finally{await browser.close()}
 }
 const receivingState=ok(await req('/api/state'))
 const heldOutbox=prior.apiOutbox.map(item=>{
  if(!['queued','sending','failed'].includes(item.status))return {...item,authorized:false}
  const status=item.status==='sending'?'uncertain':'interrupted',entry=receivingState.apiOutbox.find(row=>row.id===item.id).history.at(-1)
  assert.deepEqual(Object.keys(entry).sort(),['at','reason','status'])
  assert.ok(Date.parse(entry.at)>=portableImportStarted&&Date.parse(entry.at)<=portableImportCompleted,'newly pending response work records its restore hold during import')
  return {...item,authorized:false,status,revision:item.revision+1,lease:null,leaseUntil:null,history:[...item.history,{at:entry.at,status,reason:'restore-requires-authorization'}]}
 })
 assert.deepEqual(receivingState,{...prior,policies:prior.policies.map(p=>p.workflow?{...p,workflow:{...p.workflow,held:true}}:p),triage:prior.triage.map(r=>r.rule?{...r,rule:{...r.rule,state:'interrupted',outcome:'interrupted',lease:null,leaseUntil:null,revision:r.rule.revision+1}}:r),scheduleRecords:prior.scheduleRecords.map(row=>({...row,active:false,data:row.kind==='subscription'?{...row.data,hash:null}:row.data})),incidents:prior.incidents.map(i=>({...i,...(i.deadlines?{deadlines:i.deadlines.map(d=>({...d,...(d.state==='pending'?{state:'held',outcome:'Restored inactive; deadline will not resume'}:{}),...(d.obligation?{obligation:{...d.obligation,state:'stopped'}}:{})}))}:{}),...(i.manualPage?{manualPage:{...i.manualPage,obligations:i.manualPage.obligations.map(o=>o.state==='recorded'?{...o,state:'stopped',outcome:'Restored inactive; no sender'}:o)}}:{}),...(i.responderRequests?{responderRequests:i.responderRequests.map(r=>({...r,status:r.status==='pending'?'held':r.status,obligation:r.obligation.state==='recorded'?{...r.obligation,state:'stopped',outcome:'Restored inactive; no sender'}:r.obligation,notice:r.notice?{...r.notice,state:'stopped'}:null}))}:{})})),members:prior.members.map(member=>member.role==='stakeholder'?{...member,active:false}:member),businessServices:prior.businessServices.map(service=>({...service,active:false,...(service.emailLists?{emailLists:service.emailLists.map(list=>({...list,active:false}))}:{}),subscriptions:service.subscriptions.map(row=>({...row,active:false})),notices:service.notices.map(row=>({...row,state:'stopped'}))})),changeSources:prior.changeSources.map(source=>({...source,active:false})),intakeSources:prior.intakeSources.map(source=>({...source,active:false})),emailAddresses:prior.emailAddresses.map(address=>({...address,active:false})),apiClients:prior.apiClients.map(c=>({...c,active:false})),apiEndpoints:prior.apiEndpoints.map(e=>({...e,active:false})),apiOutbox:heldOutbox},'all relational coordination and attribution restored with source definitions explicitly inactive')
 assert.deepEqual(ok(await req('/api/state')).teams,prior.teams,'public teams and membership authority survive portable restore');assert.equal(ok(await req('/api/state')).services.find(service=>service.id==='transfer').team,portableTeam.id);
 assert.equal(ok(await req('/api/state')).services.find(service=>service.id==='upstream').owner,'','OC-023 portable restore keeps unassigned ownership without mapping it to the receiving owner');
 assert.equal(ok(await req('/api/state')).businessServices[0].active,false);assert.ok(ok(await req('/api/state')).businessServices[0].subscriptions.every(row=>!row.active));assert.ok(ok(await req('/api/state')).businessServices[0].notices.every(row=>row.state==='stopped'));assert.equal(ok(await req('/api/state')).members.find(row=>row.id===stakeholder.id).active,false)
 assert.deepEqual(ok(await req('/api/state')).services.find(s=>s.id==='transfer').dependencyImport,portableDependencies,'portable restore retains references without source execution authority');
 const restoredManual=ok(await req('/api/state')).incidents.find(i=>i.id===portableManual.id);assert.equal(restoredManual.manualPage.obligations[0].state,'stopped');assert.equal(restoredManual.responderRequests[0].status,'held');assert.equal(restoredManual.deadlines.at(-1).state,'held');console.log('OC-058 portable custody: absolute deadlines retain due times and attribution but restore held, without resumed execution');console.log('OC-068 archive/checkpoint/portable custody: manual obligations and pending responder requests retained inactive without sender authority')
 assert.ok(ok(await req('/api/state')).scheduleRecords.every(row=>!row.active));assert.ok(ok(await req('/api/state')).scheduleRecords.filter(row=>row.kind==='subscription').every(row=>row.data.hash===null));assert.equal((await fetch(portableSubscription.url)).status,404,'portable restored feed cannot authorize access');console.log('OC-025 portable custody: swaps, reminders, notice history and digest-only subscriptions restore inactive; capability access stays revoked');
 assert.equal(ok(await req('/api/state')).businessServices.find(row=>row.id===statusBusiness.id).emailLists.find(row=>row.id===portableList.id).active,false,'email-list records restore inactive');
 console.log('OC-061 portable status custody: business services, overrides, subscriptions, obligations and stakeholder role restored inactive without authority')
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_email_credentials')[0].n,0,'email address keys never transfer')
 assert.deepEqual(ok(await req('/api/email')).samples,prior.emailSamples,'saved mail, versioned rules, activity and quarantine survive inactive restore')
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_intake_credentials')[0].n,0,'compatible verification hashes are excluded from portable transfers')
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_incumbent_credentials')[0].n,0,'OC-055 restored integration has no incumbent hash or binding digest')
 assert.equal(ok(await req('/api/intake/sources/synthetic-oncall-portable-incumbent/incumbent')).keySupplied,false)
 assert.deepEqual(ok(await req('/api/state')).intakeReceipts,prior.intakeReceipts,'compatible lifecycle and routing explanations survive portable transfer')
 assert.equal(ok(await req('/api/state')).intakeSources.find(source=>source.id==='portable-monitor').routing.versions[0].catchAll,'transfer','published routing definitions survive portable transfer')
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_api_credentials')[0].n,0,'service-account digests do not transfer');assert.equal(sql('SELECT COUNT(*) AS n FROM oc_endpoint_credentials')[0].n,0,'outbound signing custody does not transfer')
 for(const provider of ['argocd','terraform'])assert.ok(ok(await req('/api/state')).changeSources.some(s=>s.provider===provider&&!s.active),'sd-oncall-c14 source kind restores inactive');
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_change_credentials')[0].n,0,'change verification material is excluded from portable transfers')
 assert.equal(sql('SELECT COUNT(*) AS n FROM sources')[0].n,0,'native source keys are excluded from portable transfers')
 assert.equal((await fetch(m.origin+'/api/ingress/portable-signed',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401,'a restored installation holds no transferable source authority')
 assert.equal(ok(await req('/api/state')).changes[0].eventId,'portable-deploy','retained change identity survives portable transfer')
 assert.equal(ok(await req('/api/state')).triage.length,3,'saved views, replay-safe bulk receipts and the pending approved rule run survive the portable archive')
 const restoredRule=ok(await req('/api/state'));assert.equal(restoredRule.policies.find(p=>p.id===portableRule.id).workflow.held,true);assert.equal(restoredRule.triage.find(r=>r.id===portableRuleRun.id).rule.state,'interrupted');assert.equal(restoredRule.triage.find(r=>r.id===portableRuleRun.id).results.length,1,'portable restore never advances a pending rule workflow');
 assert.deepEqual(ok(await req('/api/move-in/objects')),objects,'paused import data restored with revisions')
 assert.equal(ok(await req('/api/move-in/objects')).filter(row=>row.targetKind==='integration'&&row.value.active===false&&row.value.incumbentKey==='not supplied').length,3,'OC-038 integration inventory restores inactive, without keys or authority')
 assert.equal(ok(await req('/api/move-in/jobs?vendor=opsgenie')).some(j=>j.id===job.id),true,'durable journal restored')
 const handoff=ok(await req('/api/handoffs/archive-copy'));assert.equal(handoff.record.held,true);assert.deepEqual(handoff.record.payload,record.payload);assert.deepEqual(handoff.record.source.service.dependencyImport,portableDependencies);assert.equal((await req('/api/handoffs/archive-copy/export')).status,409,'restored approval cannot export until reviewed again')
 const restoredAudit=new Map(ok(await req('/api/audit/export')).rows.map(row=>[row.id,row]))
 for(const row of permanentAudit)assert.deepEqual(restoredAudit.get(row.id),row,'OC-041 portable restore retains every permanent audit row unchanged')
 const restoreFact=[...restoredAudit.values()].find(row=>row.kind==='restore.installation'&&row.outcome==='accepted')
 assert.ok(restoreFact,'the restored state publishes its own accepted audit fact')
 assert.equal(restoreFact.workspaceAfter,prior.revision);assert.equal(restoreFact.handoffAfter,sql('SELECT revision FROM handoff_state')[0].revision,'restore audit records the final held handoff revision')
 assert.ok([...restoredAudit.values()].some(row=>row.kind==='import.restore'&&row.outcome==='interrupted'),'restored pending import work publishes a permanent interrupted audit fact')
 const restoredImports=importRows()
 for(const table of importTables) {
  let expected=importHistory[table]
  if(table==='ik_door_settings')expected=expected.map(row=>({...row,enabled:0}))
  if(table==='ik_jobs')expected=expected.map(row=>['queued','applying'].includes(row.state)?{...row,state:'failed',error:'import_interrupted_restore',fence:row.fence+1,lease_token:null,lease_expires:null}:row)
  if(table==='ik_door_apply_failures')expected=[...expected,...interruptedPlans.filter(id=>!expected.some(row=>row.plan_id===id)).map(plan_id=>({plan_id,reason_code:'import_interrupted_restore'}))].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
  assert.deepEqual(restoredImports[table],expected,table+' retains every import/provenance/plan/approval field, with restored in-flight work explicitly interrupted')
 }
 await business.assertInactive(cookie,oldCookie,sql)
 cookie=await business.personSession(cookie)
 await m.close();await m.startHttp({outboundLedger:'.rer/local/agent-transfer-outbound.jsonl'})
 await business.assertAgentsInactive(cookie,apiKey,apiClient.id,sql)
 console.log('OC-052 portable restore: complete import history preserved and restored pending Business execution refused')
 assert.equal((await req('/api/delivery',{})).status,409)
 // Restored entity IDs do not recover the source installation's audit labels.
 const historicalLabels=new Set(permanentAudit.flatMap(row=>[row.actor,row.subject,row.source,row.namedMember]).filter(Boolean));
 const restoredLinks=sql('SELECT * FROM oc_audit_identities');
 assert.ok(restoredLinks.every(row=>!historicalLabels.has(row.label)),'receiving identity associations never adopt portable historical labels');
 const beforeNewActivity=ok(await req('/api/state')),oldIncident=beforeNewActivity.incidents.find(row=>row.id===machineOperation.entity);
 const freshActivity=ok(await req('/api/command',{type:'note',incident:oldIncident.id,revision:oldIncident.revision,text:'Synthetic receiving-installation activity'}));
 assert.equal(freshActivity.timeline.at(-1).actor,member.id,'fresh activity uses the explicitly mapped current actor');
 const afterNewActivity=ok(await req('/api/audit/export')).rows,newFact=afterNewActivity.filter(row=>row.kind==='command.note'&&!restoredAudit.has(row.id)).at(-1);
 assert.ok(newFact);assert.equal(newFact.outcome,'accepted');assert.equal(newFact.workspaceBefore,beforeNewActivity.revision);assert.equal(newFact.workspaceAfter,ok(await req('/api/state')).revision);
 for(const label of [newFact.actor,newFact.subject,newFact.source])assert.ok(label&&!historicalLabels.has(label),'fresh actor, subject and source labels never adopt restored chronology');
 const linksAfterActivity=sql('SELECT * FROM oc_audit_identities');
 assert.equal(linksAfterActivity.find(row=>row.kind==='member'&&row.entity_id===member.id).label,newFact.actor);
 assert.equal(linksAfterActivity.find(row=>row.kind==='entity'&&row.entity_id===oldIncident.id).label,newFact.subject);
 const continuedHistory=new Map(afterNewActivity.map(row=>[row.id,row]));for(const row of permanentAudit)assert.deepEqual(continuedHistory.get(row.id),row,'new receiving activity never rewrites any portable audit fact');
 console.log('PROBE OC-041 portable labels: CLI restore, explicit owner mapping and protected incident note -> exact retained audit rows, absent old associations and fresh actor, subject and source labels');
 // Erasing an imported person: a signed-out request and an unknown email are refused, the person leaves every table, and the archive made before the erasure is refused whole under the later journal.
 const emailAddress=ok(await req('/api/email')).addresses[0];ok(await req('/api/email/addresses/portable-email/erase',{revision:emailAddress.revision}));assert.equal(ok(await req('/api/email')).samples.length,0)
 const erase=email=>req('/api/move-in/erase',{email,confirmation:'erase '+email})
 assert.equal((await m.request('/api/move-in/erase',{email:'alice@example.test',confirmation:'erase alice@example.test'})).status,401)
 assert.equal((await erase('nobody@example.test')).status,404)
 const erasedSubscriberCreated=await req('/api/members',{name:'alice@example.test status',role:'stakeholder',password:'synthetic-oncall-67-password'});assert.equal(erasedSubscriberCreated.status,201);const erasedSubscriber=erasedSubscriberCreated.value
 statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout')
 // Grant the member explicitly on a second service so no out-of-scope subscription is manufactured.
 ok(await req('/api/status',{action:'create',name:'Customer checkout',owningTeam:'Payments',supporting:['transfer'],communicationsOwner:member.id,audience:[erasedSubscriber.id],highUrgencyImpact:false}))
 const erasedBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Customer checkout')
 ok(await req('/api/status',{action:'subscribe',id:erasedBusiness.id,revision:erasedBusiness.revision,member:erasedSubscriber.id,channel:'chat',active:true}))
 const erasedResponderCreated=await req('/api/members',{name:'alice@example.test responder',role:'responder',password:'synthetic-oncall-68-password'});assert.equal(erasedResponderCreated.status,201);const erasedResponder=erasedResponderCreated.value;let erasedPage=ok(await req('/api/command',{type:'manual-page',operationId:'synthetic-oncall-68-erasure',service:'transfer',title:'Erase responder destination',severity:'warning',users:[erasedResponder.id]}));erasedPage=ok(await req('/api/command',{type:'request-responders',incident:erasedPage.id,revision:erasedPage.revision,users:[erasedResponder.id],message:'alice@example.test response request'}));
 const deadlineLogin58=await m.request('/api/login',{name:'alice@example.test responder',password:'synthetic-oncall-68-password'});ok(deadlineLogin58);const responderReq58=(input)=>m.request('/api/command',input,deadlineLogin58.cookie);let erasedDeadlinePage58=ok(await responderReq58({type:'declare',service:'transfer',title:'Erase deadline authority',severity:'warning',summary:'Check local custody'}));erasedDeadlinePage58=ok(await responderReq58({type:'transition',incident:erasedDeadlinePage58.id,revision:erasedDeadlinePage58.revision,state:'acknowledged',summary:'Responder accepts custody'}));erasedDeadlinePage58=ok(await responderReq58({type:'snooze',incident:erasedDeadlinePage58.id,revision:erasedDeadlinePage58.revision,minutes:1440}));
 const erasedScheduleLogin=await m.request('/api/login',{name:'alice@example.test responder',password:'synthetic-oncall-68-password'});ok(erasedScheduleLogin);
 const erasedScheduleSubscription=ok(await m.request('/api/schedule-coordination',{action:'subscribe',scope:'own'},erasedScheduleLogin.cookie));
 statusBusiness=ok(await req('/api/status')).services.find(row=>row.name==='Checkout');ok(await req('/api/status',{action:'email-list-add',id:statusBusiness.id,revision:statusBusiness.revision,category:'email-list',channel:'email',address:'alice@example.test'}));
 const auditBeforeErasure=ok(await req('/api/audit/export')).rows
 let erased;cookie=await checkpointErasureCli(m,cookie,async()=>{erased=ok(await erase('alice@example.test'));assert.ok(erased.receiptId)});
 assert.deepEqual(sql("SELECT result FROM rer_command_receipts WHERE command_key='synthetic-oncall-68-erasure'").map(r=>JSON.parse(r.result)),[erasedPage.id],'refresh receipt retains only an entity ID, never erased destination or personal snapshots');
 const erasedManualState=ok(await req('/api/state')).incidents.find(i=>i.id===erasedPage.id);assert.equal(erasedManualState.manualPage.obligations.length,0);assert.equal(erasedManualState.responderRequests.length,0);assert.ok(!JSON.stringify(erasedManualState.manualPage).includes(erasedResponder.id));console.log('OC-068 person erasure: manual targets, pending requests and local request text are severed atomically');
 const erasedDeadline58=ok(await req('/api/state')).incidents.find(i=>i.id===erasedDeadlinePage58.id).deadlines.at(-1);assert.equal(erasedDeadline58.state,'cancelled');assert.equal(erasedDeadline58.obligation,null);console.log('OC-058 person erasure: pending deadline authority is cancelled atomically with the subject fence; retained attribution never resumes a send');
 assert.ok(!ok(await req('/api/state')).scheduleRecords.some(row=>row.member===erasedResponder.id||row.data.substitute===erasedResponder.id));assert.equal((await fetch(erasedScheduleSubscription.url)).status,404,'subject erasure removes owned feed authority');
 const erasedRole=ok(await req('/api/state')).members.find(row=>row.id===erasedSubscriber.id);assert.equal(erasedRole.active,false);assert.equal(erasedRole.name,'Erased member');assert.equal(sql("SELECT COUNT(*) AS n FROM credentials WHERE member='"+erasedSubscriber.id+"'")[0].n,0);assert.equal((await req('/api/login',{name:'alice@example.test status',password:'synthetic-oncall-67-password'})).status,401,'erased stakeholder role has no sign-in authority')
 const erasedBusinessState=ok(await req('/api/state')).businessServices.find(row=>row.id===erasedBusiness.id);assert.ok(!JSON.stringify(erasedBusinessState).includes(erasedSubscriber.id),'subject erasure severs status audience, subscription and obligation destinations atomically')
 assert.ok(!ok(await req('/api/state')).businessServices.some(row=>(row.emailLists??[]).some(list=>list.address==='alice@example.test')),'imported-person erasure removes matching email-list destinations');
 assert.ok(!JSON.stringify(ok(await req('/api/state')).apiClients).includes('alice@example.test'),'erasure severs automation labels and authority')
 assert.ok(ok(await req('/api/state')).apiOutbox.some(o=>o.history[0].reason==='capacity-not-scheduled'),'capacity history survives safe erasure')
 assert.equal((await req('/api/automation/dispatch',{})).value.processed,0,'restored unfinished and capacity events remain held after erasure')
 const safeAudit=ok(await req('/api/audit/export')).rows,auditById=new Map(safeAudit.map(row=>[row.id,row]))
 for(const row of auditBeforeErasure)assert.deepEqual(auditById.get(row.id),row,'subject erasure never rewrites permanent audit chronology')
 for(const secret of [apiKey,endpointKey,'alice@example.test','portable-signed','portable-ci','Portable CI context','portable-monitor','portable-alertmanager',sourceKey,sourceCustody,changeKey,intakeKey,monitoringKey])assert.ok(!JSON.stringify(safeAudit).includes(secret),'protected audit export holds no erased identity or secret')
 assert.equal((await erase('alice@example.test')).status,404,'repeating an erasure changes nothing')
 const erasedChange=ok(await req('/api/state')).changes.find(row=>row.eventId==='portable-deploy');assert.ok(erasedChange);
 cookie=await checkpointErasureCli(m,cookie,async()=>{const receipt=ok(await req('/api/changes/'+erasedChange.id+'/erase',{workspaceRevision:ok(await req('/api/state')).revision,confirmation:'erase '+erasedChange.id}));assert.equal(receipt.state,'complete');assert.deepEqual(receipt.stores.oc_changes,{deleted:1,updated:0});});
 assert.ok(!(ok(await req('/api/state')).changes??[]).some(row=>row.id===erasedChange.id));
 for(const [kind,id] of [['incident',erasedNativeIncident.id],['intake',erasedNativeSource],['member',erasedNative.id]]){
  const receipt=ok(await req('/api/erasure/'+kind+'/'+id,{workspaceRevision:ok(await req('/api/state')).revision,confirmation:'erase '+id,...(kind==='member'?{identitiesReviewed:true,importedPeople:[]}:{})}));assert.equal(receipt.state,'complete');
 }
 const groupedAfterErasure=ok(await req('/api/state')).events.filter(event=>event.service===groupedService);assert.deepEqual(groupedAfterErasure.map(event=>event.decision),groupedEvents.map(event=>event.decision),'explicit member erasure redacts copied identities without changing grouping decisions');
 const retainedReportCases=sql('SELECT id,data FROM oc_erased_report_cases ORDER BY id');assert.ok(retainedReportCases.length);for(const row of retainedReportCases)assert.deepEqual(Object.keys(JSON.parse(row.data)).sort(),['declaredAt','id','service']);
 const retainedErasureFences=sql('SELECT id,epoch FROM oc_erasure_fences ORDER BY id')
 await m.close();await m.command(['export','--output',later,'--non-interactive']);
 // A valid-checksum archive containing a current fence and an older erased row
 // is held-data input, not a mocked importer. Build it through the export CLI.
 sql("INSERT INTO oc_changes(id,ordinal,data) VALUES('"+erasedChange.id+"',(SELECT COALESCE(MAX(ordinal),-1)+1 FROM oc_changes),'"+JSON.stringify(erasedChange).replaceAll("'","''")+"')");
 await rm(corrupt,{force:true});await m.command(['export','--output',corrupt,'--non-interactive']);
 sql("DELETE FROM oc_changes WHERE id='"+erasedChange.id+"'");
 await m.command(['reset','--yes','--non-interactive']);
 await m.command(['import','--input',corrupt,'--yes','--non-interactive'],1);
 assert.equal(sql('SELECT COUNT(*) AS n FROM oc_changes')[0].n,0,'current metadata cannot authorize an erased row in a portable archive');

 await m.command(['import','--input',archive,'--journal',later,'--yes','--non-interactive'],4)
 assert.ok(Object.values(sql('SELECT (SELECT COUNT(*) FROM move_in_objects) AS imported,(SELECT COUNT(*) FROM ik_jobs) AS jobs,(SELECT COUNT(*) FROM oc_api_clients) AS clients,(SELECT COUNT(*) FROM oc_api_endpoints) AS endpoints,(SELECT COUNT(*) FROM oc_api_operations) AS operations,(SELECT COUNT(*) FROM oc_api_outbox) AS outbox')[0]).every(count=>count===0),'the refused older archive restores no import or automation record')
 await m.command(['import','--input',later,'--yes','--non-interactive'])
 assert.equal(sql("SELECT COUNT(*) AS n FROM oc_incidents WHERE id='"+erasedNativeIncident.id+"'")[0].n,0);assert.equal(sql("SELECT COUNT(*) AS n FROM oc_intake_sources WHERE id='"+erasedNativeSource+"'")[0].n,0);assert.equal(JSON.parse(sql("SELECT data FROM oc_members WHERE id='"+erasedNative.id+"'")[0].data).name,'Erased member');
 assert.deepEqual(sql("SELECT data FROM oc_events WHERE json_extract(data,'$.service')='synthetic-oncall-437' ORDER BY ordinal").map(row=>JSON.parse(row.data)),groupedAfterErasure,'portable receiving preserves original grouping ids, versions and explanations without replay');
 assert.deepEqual(sql('SELECT id,data FROM oc_erased_report_cases ORDER BY id'),retainedReportCases,'portable restore retains anonymous erased declaration denominators exactly');
 console.log('OC-040 incident/member/integration portable erasure: later journal rejects the older installation archive; current import preserves anonymous member and absence of incident/key');
 assert.ok(retainedErasureFences.length);assert.deepEqual(sql('SELECT id,epoch FROM oc_erasure_fences ORDER BY id'),retainedErasureFences,'current installation archive preserves every durable subject erasure fence exactly')
 assert.ok(!sql('SELECT data FROM oc_api_clients UNION ALL SELECT data FROM oc_api_endpoints').some(row=>row.data.includes('alice@example.test')),'erased automation labels stay absent after current portable restore')
 assert.equal(sql("SELECT COUNT(*) AS n FROM move_in_objects WHERE id='alice@example.test'")[0].n,0)
 assert.equal(sql("SELECT COUNT(*) AS n FROM ik_jobs WHERE plan_json LIKE '%alice@example.test%'")[0].n,0)
 assert.equal(sql("SELECT COUNT(*) AS n FROM oc_changes WHERE id='"+erasedChange.id+"'")[0].n,0,'OC-040 current portable restore cannot resurrect an erased change');
 const retainedWorkflows=sql('SELECT data FROM oc_incidents').map(row=>JSON.parse(row.data))
 for(const id of [incident.id,portableMergeTarget.id,portableMergeSource.id,portableSplit.id])assert.deepEqual(retainedWorkflows.find(i=>i.id===id),prior.incidents.find(i=>i.id===id),'OC-050 templates, completed checklists, merge aliases and split provenance survive portable restore and erasure')
 console.log('PASS OC-050 transfer: full template snapshots with completed checklist attribution and merged/split provenance survive checkpoint, portable inactive restore, erasure and current archive import without replay or authority. Paging remains OFF.')
 if(transferPart==='all')await restoreClaimAndRoster(member.id)
 await m.command(['reset','--yes','--non-interactive'])
 await recordHealthOutcome('local','tests/transfer.mjs: managed installation transfer',{
  commands:m.commandOutcomes,
  populatedRestore:'passed',inactiveAuthority:'passed',erasureFences:'passed',
  invalidArchiveRefusals:'passed',currentArchiveRetainsErasure:true,
 })
 console.log('OC-041 accepted state and its audit entry commit together, survive subject erasure and export without secrets; OC-052 all current durable categories restore inactive without authority or replay: nonempty refusal, invalid-input rollback, full relational/history/journal restore, credential exclusion, paused timer, explicit new-owner mapping and held approval')
 }
}finally{await m.close();await rm(answers,{force:true});await rm(archive,{force:true});await rm(corrupt,{force:true});await rm(invalidRecords,{force:true});await rm(later,{force:true})}
