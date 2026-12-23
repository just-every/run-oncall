import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {readdir,mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {extname,join,resolve} from 'node:path'
import {fixtureDatabase} from './fixture-database.mjs'
import {spawn,execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {createServer} from 'node:net'
import {randomBytes,randomInt,createHash} from 'node:crypto'
import http from 'node:http'
import {workerDiagnostics} from './diagnostics.mjs'
// automation-runtime: part of this public journey.
const require=createRequire(import.meta.url),wrangler=require.resolve('wrangler/package.json');
const {Miniflare,convertV4MiniflareOptions}=await import(pathToFileURL(createRequire(wrangler).resolve('miniflare')));
const {unstable_splitSqlQuery:split}=require('wrangler');
const walk=async dir=>(await Promise.all((await readdir(dir,{withFileTypes:true})).map(e=>e.isDirectory()?walk(join(dir,e.name)):[join(dir,e.name)]))).flat();
const types={'.js':'ESModule','.mjs':'ESModule','.cjs':'CommonJS','.wasm':'CompiledWasm','.bin':'Data','.txt':'Text','.html':'Text','.sql':'Text'};

// A Worker keeps one port across its stops and restarts. A port the system picks
// (listen on 0) can go to any outgoing connection while the Worker is down, so
// take one below the range systems pick from (32768 on Linux, 49152 on macOS).
export async function workerPort() {
 for(;;){
  const port=20000+randomInt(12000),socket=createServer();
  const free=await new Promise((r,fail)=>{socket.once('error',error=>error.code==='EADDRINUSE'?r(false):fail(error));socket.listen(port,'127.0.0.1',()=>r(true));});
  if(!free)continue;
  await new Promise(r=>socket.close(r));return port;
 }
}

export function fixtureDurableObjects(config) {
 const sqlite=new Set((config.migrations??[]).flatMap(migration=>migration.new_sqlite_classes??[]));
 return Object.fromEntries((config.durable_objects?.bindings??[]).filter(binding=>!binding.script_name).map(binding=>[
  binding.name,{className:binding.class_name,useSQLite:sqlite.has(binding.class_name)},
 ]));
}

function workspaceFixture(main, {clock=false,initialTime,fetchSource='',workspaceSource='',requestOrigin,d1PlacementMeta,d1Clock=false} = {}) {
 const entry=JSON.stringify('./'+main);
 // Clock, outbound fetch and measurement controls must run in the same object
 // as application requests and scheduled work. Origin and placement metadata are ingress controls.
 const clockSource=clock?`
const RealDate=Date;
let at=${JSON.stringify(initialTime??null)};
globalThis.Date=class extends RealDate {
 constructor(...args){super(...(args.length?args:[at??RealDate.now()]));}
 static now(){return at??RealDate.now();}
};
`:'';
 const clockControl=clock?`
  if(path==='/__test_clock'){
   const value=await request.text();
   at=value==='real'?null:Number(value);
   return new Response('clock injected');
  }
`:'';
 const providerControls=fetchSource?`
  if(path==='/__provider_control'){
   const input=await request.json();
   providerMode=input.mode??'normal';
   providerCalls=[];
   pkceChallenge=input.challenge??pkceChallenge;
   return Response.json({ok:true});
  }
  if(path==='/__provider_calls')return Response.json({calls:providerCalls,pkceValid,revoked});
  if(path==='/__provider_cron'){
   await this.runScheduled();
   return Response.json({ok:true});
  }
`:'';
 const originRewrite=requestOrigin?`
 {
 const url=new URL(request.url),canonical=new URL(${JSON.stringify(requestOrigin)});
 url.protocol=canonical.protocol;
 url.host=canonical.host;
 url.port=canonical.port;
 const headers=new Headers(request.headers);
 headers.set('host',canonical.host);
 request=new Request(url,new Request(request,{headers}));
 }
`:'';
 const placementBinding=d1PlacementMeta?`
 const db=env.DB;
 env={...env,DB:{prepare(sql){
  const statement=db.prepare(sql);
  return {async run(){
   const result=await statement.run();
   return {...result,meta:{...result.meta,...${JSON.stringify(d1PlacementMeta)}}};
  }};
 }}};
`:'';
 const ingress=requestOrigin||d1PlacementMeta?`
export default {...app,fetch(request,env,ctx){
 ${originRewrite}
 ${placementBinding}
 return app.fetch(request,env,ctx);
}};
`:'export default app;';
 return `import app, {OncallWorkspace} from ${entry};
export * from ${entry};
${clockSource}
${fetchSource}
class WorkspaceControls extends OncallWorkspace {
 ${d1Clock?`
 constructor(state, env){
  const db=env.DB;
  const clocked=new Proxy(db,{get(target,key){
   if(key==='prepare')return sql=>target.prepare(sql.replaceAll('unixepoch()',String(Math.floor(Date.now()/1000))));
   const value=Reflect.get(target,key,target);
   return typeof value==='function'?value.bind(target):value;
  }});
  super(state,{...env,DB:clocked});
 }`:''}
 async fetch(request){
  const path=new URL(request.url).pathname;
  ${clockControl}
  ${providerControls}
  return super.fetch(request);
 }
}
${workspaceSource||'const FixtureWorkspace=WorkspaceControls;'}
export {FixtureWorkspace as OncallWorkspace};
${ingress}`;
}

export function recordOwnedProcesses() {
 const rows=execFileSync('ps',['-A','-o','pid=,ppid=,comm='],{encoding:'utf8'}).trim().split('\n').map(line=>line.trim().split(/\s+/,3));
 const owned=new Set([String(process.pid)]);let found=true;
 while(found){found=false;for(const [pid,parent] of rows)if(owned.has(parent)&&!owned.has(pid)){owned.add(pid);found=true;}}
 console.log('Owned runtime processes',JSON.stringify(rows.filter(([pid])=>owned.has(pid))));
}
export async function automationRuntime(edge=()=>new Response('refused',{status:403}),native={}) {
 const outbound=[],receive=edge;
 edge=async request=>{
  const entry={url:request.url,method:request.method};outbound.push(entry);
  entry.body=await request.clone().text();
  return receive(request);
 };
 const directory=await mkdtemp(join(tmpdir(),'oncall-automation-'));
 let buildRoot=resolve(native.buildRoot??'dist'),build,config,modules;
 async function loadBuild(){
  build=join(buildRoot,'server');config=JSON.parse(await readFile(join(build,'wrangler.json'),'utf8'));
  const entry=join(build,config.main);
  modules=[entry,...(await walk(build)).filter(p=>p!==entry&&types[extname(p)])].map(path=>({type:types[extname(path)],path}));
  if(native.clock!==undefined)modules.unshift({type:'ESModule',path:join(build,'.automation-clock.mjs'),contents:workspaceFixture(config.main,{clock:true,initialTime:native.clock,requestOrigin:native.requestOrigin,d1Clock:native.d1Clock})});
 }
 await loadBuild();
 let port=await workerPort();
 const secret=randomBytes(32).toString('hex');let mf,db,origin='http://127.0.0.1:'+port;
 const options=()=>convertV4MiniflareOptions({host:'127.0.0.1',port,cf:false,unsafeTriggerHandlers:true,resourcePersistencePath:join(directory,'data'),workers:[{name:'app',modules,modulesRoot:build,compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags,bindings:{SESSION_SECRET:secret,AUTH_LOCAL:'true',AUTH_ORIGIN:origin,OWNER_EMAIL:'synthetic-oncall-owner@example.test',...(native.bindings?.(origin)??{})},d1Databases:{DB:'automation-db'},durableObjects:fixtureDurableObjects(config),outboundService:edge,...(config.assets?{assets:{directory:join(buildRoot,'client'),binding:'ASSETS',routerConfig:{has_user_worker:true,invoke_user_worker_ahead_of_assets:true}}}:{})}]});
 async function start(){
  // A probe port can be claimed before workerd binds it. Retry only that startup
  // collision, before any request or assertion; all other failures remain fatal.
  for(let attempt=0;attempt<3;attempt++){
   mf=new Miniflare(options());
   try{origin=(await mf.ready).origin;db=await mf.getD1Database('DB','app');recordOwnedProcesses();return;}
   catch(error){await mf.dispose().catch(()=>{});if(error.code!=='ERR_ADDRESS_IN_USE'||attempt===2)throw error;port=await workerPort();origin='http://127.0.0.1:'+port;}
  }
 }
 await start();
 const applyMigration=async path=>db.batch(split(await readFile(path,'utf8')).map(q=>db.prepare(q)));
 const migrations=native.migrations??'migrations/core';
 for(const name of (await readdir(migrations)).filter(n=>n.endsWith('.sql')).sort())await applyMigration(join(migrations,name));
 return {get db(){return db;},get origin(){return origin;},get mf(){return mf;},applyMigration,
  async useBuild(path){await mf.dispose();buildRoot=resolve(path);await loadBuild();await start();},
  outboundRequests:async()=>structuredClone(outbound),async time(at){if(native.clock===undefined)throw Error('Clock not injected');const response=await fetch(origin+'/__test_clock',{method:'POST',body:at===null?'real':String(at)});if(!response.ok)throw Error('Clock injection failed');},async restart(){await mf.dispose();await start();},async close(){await mf.dispose();await rm(directory,{recursive:true,force:true});},async request(path,data,cookie='',headers={}){const response=await fetch(origin+path,{method:data===undefined?'GET':'POST',headers:{origin,'content-type':'application/json',cookie,...headers},...(data===undefined?{}:{body:JSON.stringify(data)})});return {status:response.status,value:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};}};
}


// Fail only the audit insert that would commit a rule workflow declaration.
export const ruleDeclarationAuditFault = {
 install: "CREATE TRIGGER synthetic_oncall_450_step BEFORE INSERT ON oc_admin_audit WHEN NEW.kind='triage.workflow-declare' AND NEW.workspace_after>NEW.workspace_before BEGIN SELECT RAISE(ABORT,'synthetic-oncall-450'); END",
 remove: 'DROP TRIGGER synthetic_oncall_450_step',
};

// runtime-held-workspace: part of this public journey.
// Hand-authored held installation data, deliberately ordered differently from
// entity IDs. The migration must preserve every array, nested snapshot and entry.
export function heldWorkspace() {
  const at = n => `2026-10-01T00:00:${String(n).padStart(2, '0')}.000Z`;
  const members = [
    { id: 'prior-admin', name: 'Prior Operator', role: 'admin', active: true },
    { id: 'z-responder', name: 'Held Responder', role: 'responder', active: true },
    { id: 'a-viewer', name: 'Held Viewer', role: 'viewer', active: false },
  ];
  const services = ['z', 'a', 'm'].map((key, index) => ({
    id: index === 0 ? 'prior-service' : `${key}-service`, name: `${key} held service`,
    environment: index === 1 ? 'staging' : 'production', owner: 'z-responder',
    runbook: [`${key} original instruction`, `${key} retain evidence`], pager: '',
  }));
  const policies = services.map((service, index) => ({
    id: ['z-policy', 'a-policy', 'm-policy'][index], version: index + 2,
    service: service.id, severity: '*', action: 'route', owner: 'z-responder', reason: 'Held routing instruction',
  }));
  const events = services.flatMap((service, index) => ['trigger', 'recover'].map((intent, n) => ({
    source: 'held-monitor', eventId: `${service.id}-${intent}`, service: service.id, environment: service.environment,
    key: 'held-key', generation: 'held-generation', intent, severity: 'warning', title: 'Held event title',
    observedAt: at(index * 2 + n), evidence: 'https://example.test/held-evidence',
    id: `${['z', 'a', 'm'][index]}-event-${n}`, acceptedAt: at(index * 2 + n),
    decision: { policy: policies[index].id, version: policies[index].version, action: 'route', owner: 'z-responder', reason: 'Held routing instruction' },
    routingSnapshot: { policies: structuredClone(policies), members: structuredClone(members), evaluatedAt: at(index * 2 + n) },
  })));
  const alerts = services.map((service, index) => ({
    id: `${['z', 'a', 'm'][index]}-alert`, source: 'held-monitor', service: service.id, environment: service.environment,
    key: 'held-key', generation: 'held-generation', state: 'recovered',
    events: events.filter(event => event.service === service.id).map(event => event.id), owner: 'z-responder', suppressed: false,
  }));
  const incidents = services.map((service, index) => ({
    id: `${['z', 'a', 'm'][index]}-incident`, title: 'Held incident', service: service.id, severity: 'warning', state: 'resolved',
    commander: 'z-responder', revision: 6, createdAt: at(0), alerts: [alerts[index].id],
    timeline: ['declared', 'transition', 'action', 'transition', 'transition', 'review'].map((kind, n) => ({
      id: `${service.id}-${['z', 'a', 'y', 'b', 'x', 'c'][n]}-history`, at: at(n), actor: n === 0 ? 'prior-admin' : 'z-responder', kind, text: `Held ${kind} entry ${n}`,
    })),
    runbook: [{ text: `${service.id} copied instruction`, done: true }, { text: 'Copied uncompleted instruction', done: false }],
    actions: [{ id: `${service.id}-z-action`, title: 'Retained open follow-up', owner: 'z-responder', due: '2026-10-20', done: false, evidence: '' },
      { id: `${service.id}-a-action`, title: 'Retained completed follow-up', owner: 'prior-admin', due: '2026-10-02', done: true, evidence: 'https://example.test/follow-up' }],
    recovery: 'https://example.test/recovery', review: 'Held review remains editable',
  }));
  const audit = ['z', 'a', 'm'].map((key, index) => ({ id: `${key}-audit`, at: at(index), actor: 'prior-admin', kind: 'service', text: `Held ${key} service change` }));
  return { schemaVersion: 1, revision: 3, members, services, policies, events, alerts, incidents, audit };
}


// Compare retained rows directly: exporting some categories itself appends audit.
// The readers' change log and stored copy (oc_read_*) are derived, not records.
export function durableSnapshot(w) {
 const names=w.sql("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' AND name NOT IN ('oc_read_changes','oc_read_snapshot') ORDER BY name").map(row=>row.name)
 return Object.fromEntries(w.statements(names.map(name=>'SELECT * FROM "'+name.replaceAll('"','""')+'"').join(';')).map((rows,index)=>[names[index],rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]))
}

export async function localWorker(bindings = {}, {persistTo,clock=false,fetchSource='',workspaceSource='',outboundLedger=false,requestOrigin,d1PlacementMeta} = {}) {
 const dir=await mkdtemp(join(tmpdir(),'oncall-flow-')),port=await workerPort()
 const persist=persistTo??dir;
 const ledger=outboundLedger?join(dir,'outbound.jsonl'):'';
 if(ledger)await writeFile(ledger,'',{mode:0o600});
 const origin=`http://127.0.0.1:${port}`,secret=()=>randomBytes(32).toString('hex')
 const vars={AUTH_LOCAL:'true',AUTH_ORIGIN:origin,OWNER_EMAIL:'owner@example.test',SESSION_SECRET:secret(),SETUP_TOKEN:secret(),MAIL_FROM:'auth@localhost.test',RER_DEV_KEY:secret(),...bindings}
 const structuredVars=Object.fromEntries(Object.entries(bindings).filter(([,value])=>value!==null&&typeof value==='object'));
 await writeFile(join(dir,'local.env'),Object.entries(vars).filter(([key])=>!Object.hasOwn(structuredVars,key)).map(([k,v])=>`${k}=${v}`).join('\n'),{mode:0o600})
 const cli='node_modules/wrangler/bin/wrangler.js',env={...process.env,CI:'true',WRANGLER_SEND_METRICS:'false',CLOUDFLARE_INCLUDE_PROCESS_ENV:'false',CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV:'true'}
 const statements=command=>fixtureDatabase(persist,command)
 const sql=command=>statements(command)[0]
 execFileSync(process.execPath,[cli,'d1','migrations','apply','DB','--local','--persist-to',persist],{env,stdio:'ignore'})
 let config='dist/server/wrangler.json',clockFiles=[];
 // A hosted fixture terminates TLS at this local test edge and forwards its
 // canonical origin. Application host, Origin, cookie and authority checks still run.
 if(clock||fetchSource||workspaceSource||requestOrigin||d1PlacementMeta||Object.keys(structuredVars).length){
  const name='.test-clock-'+randomBytes(8).toString('hex'),wrapper=resolve('dist/server',name+'.js');
  config=resolve('dist/server',name+'.json');clockFiles=[wrapper,config];
  const built=JSON.parse(await readFile('dist/server/wrangler.json','utf8'));
  await writeFile(wrapper,workspaceFixture(built.main,{clock,fetchSource,workspaceSource,requestOrigin,d1PlacementMeta}));
  await writeFile(config,JSON.stringify({...built,vars:{...built.vars,...structuredVars},main:name+'.js'}));
 }
 let worker,diagnostics,logLines=''
 let failureHandler
 const stop=async()=>{if(worker&&worker.exitCode===null){worker.kill('SIGTERM');await new Promise(r=>worker.once('exit',r))}}
 const start=async()=>{
  diagnostics=workerDiagnostics({...env,...vars})
  worker=spawn(process.execPath,['tests/worker-server.mjs',config,persist,String(port),join(dir,'local.env'),ledger],{env,stdio:['ignore','pipe','pipe']})
  let startupError;worker.once('error',error=>{startupError=error;diagnostics.report('startup process error')})
  diagnostics.attach(worker.stdout,'stdout');diagnostics.attach(worker.stderr,'stderr');for(const stream of [worker.stdout,worker.stderr])stream.on('data',chunk=>{logLines+=chunk.toString()})
  for(let n=0;n<240;n++){if(startupError)throw Error('Worker process could not start');if(worker.exitCode!==null){diagnostics.report('startup exited');throw Error('Worker exited before readiness')};try{if((await fetch(origin+'/health')).ok)return}catch{}await new Promise(r=>setTimeout(r,250))}
  diagnostics.report('startup readiness failed');throw Error('Worker readiness failed')
 }
 // Each request opens its own connection: a pooled one the local Worker closed while the test read D1 would fail the next request before it is sent.
 const request=(path,input,cookie,extraHeaders={})=>new Promise((resolve,reject)=>{
  const transportFailure=error=>{diagnostics.report('HTTP transport failed');reject(error)}
  const body=input===undefined?undefined:Buffer.from(JSON.stringify(input))
  const sent=http.request(origin+path,{method:body?'POST':'GET',agent:false,headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{}),...(body?{'content-length':body.length}:{}),...extraHeaders}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',transportFailure);res.on('end',()=>{
    const raw=Buffer.concat(chunks).toString('utf8'),headers=new Headers();let value;try{value=JSON.parse(raw)}catch{value=raw}
    for(const [name,v] of Object.entries(res.headers))for(const item of [v].flat())headers.append(name,item)
    resolve({status:res.statusCode,value,cookie:headers.getSetCookie().map(c=>c.split(';')[0]).join('; '),headers})
   })
  })
  sent.on('error',transportFailure);sent.end(body)
 })
 // A sender's raw body (string or bytes) takes its own connection for the same reason, as does the injected clock.
 const send=(path,raw,headers={},method='POST')=>new Promise((resolve,reject)=>{
  const transportFailure=error=>{diagnostics.report('HTTP transport failed');reject(error)}
  const body=raw===undefined?undefined:Buffer.from(raw)
  const sent=http.request(origin+path,{method,agent:false,headers:{...headers,...(body?{'content-length':body.length}:{})}},res=>{
   const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',transportFailure);res.on('end',()=>{
    const text=Buffer.concat(chunks).toString('utf8'),received=new Headers();let value;try{value=JSON.parse(text)}catch{value=text}
    for(const [name,v] of Object.entries(res.headers))for(const item of [v].flat())received.append(name,item)
    resolve({status:res.statusCode,value,headers:received})
   })
  })
  sent.on('error',transportFailure);sent.end(body)
 })
 try{await start()}catch(error){await stop();await rm(dir,{recursive:true,force:true});throw error}
 failureHandler=()=>diagnostics.report('test failure')
 process.once('uncaughtExceptionMonitor',failureHandler)
 process.once('exit',code=>{if(code!==0)failureHandler()})
 return {origin,vars,sql,statements,request,send,start,stop,logs:()=>logLines,outboundRequests:async()=>{if(!ledger)throw Error('Outbound ledger not enabled');return (await readFile(ledger,'utf8')).split('\n').filter(Boolean).map(line=>JSON.parse(line));},time:async at=>{if(!clock)throw Error('Clock not injected');const r=await send('/__test_clock',at===null?'real':String(at));if(r.status<200||r.status>=300)throw Error('Clock injection failed');},close:async()=>{await stop();await rm(dir,{recursive:true,force:true});for(const file of clockFiles)await rm(file,{force:true});}}
}

// The move-in screen's transport: the owner-session import door, one namespace per vendor. preview uploads the
// original bytes in 64 KiB checksummed chunks and plans them (the server plans a catch-up where the source holds an import);
// apply and undo repeat bounded steps until the job stops moving. Each returns the last {status,value} response.
export function ownerDoor(w,cookie) {
 const call=(vendor,action,body,as=cookie)=>w.request('/api/operator/import/'+action,body,as,{'X-Import-Source':vendor})
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
 async function preview(vendor,source,as=cookie,name=vendor+'-export.json') {
  const bytes=Buffer.from(source),totalChunks=Math.ceil(bytes.length/65536)
  let uploadId
  for(let index=0;index<totalChunks;index++) {
   const chunk=bytes.subarray(index*65536,(index+1)*65536)
   const uploaded=await call(vendor,'uploads',{uploadId,name,bundleSha256:hash(bytes),totalBytes:bytes.length,totalChunks,index,chunkSha256:hash(chunk),base64:chunk.toString('base64')},as)
   if(uploaded.status!==200)return uploaded
   uploadId=uploaded.value.uploadId
  }
  return call(vendor,'plan',{uploadId},as)
 }
 async function until(vendor,action,body,moving,as) {
  let response
  do response=await call(vendor,action,body,as)
  while(response.status===200&&moving.includes(response.value.job?.state))
  return response
 }
 return {call,preview,
  apply:(vendor,plan,as=cookie)=>until(vendor,'apply',{planId:plan.planId,reviewedFingerprint:plan.fingerprint},['queued','applying'],as),
  undo:(vendor,planId,as=cookie)=>until(vendor,'undo',{planId},['undoing','rolling_back'],as)}
}
