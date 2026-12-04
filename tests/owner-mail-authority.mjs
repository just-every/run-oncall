import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { localWorker, durableSnapshot } from './worker.mjs';
import { mailProofSignature } from '../src/modules/operator-auth/mail-proof.mjs';

const origin = 'https://oncall-mail.example.test', owner = 'owner@example.test';
const relay = 'https://relay.example.test/api/managed-mail/send';
const account = 'a'.repeat(32);
const cloudflare = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/email/sending/send';
const issuer = 'https://business.example.test', kid = 'synthetic-business';
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');

export function ownerMailFixture() {
 const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
 const installationId = randomUUID(), fingerprint = randomBytes(32).toString('hex'), versionId = randomUUID();
 const bindings = { AUTH_LOCAL:'false', AUTH_ORIGIN:origin, OWNER_EMAIL:owner, MAIL_RECIPIENTS:'owner',
  SESSION_SECRET:randomBytes(32).toString('hex'), SETUP_TOKEN:randomBytes(32).toString('hex'),
  RER_OWNER_CLAIM_ISSUER:issuer, RER_OWNER_CLAIM_INSTALLATION_ID:installationId,
  RER_OWNER_CLAIM_PUBLIC_KEYS:JSON.stringify({[kid]:publicKey.export({format:'jwk'})}),
  RER_DEPLOY_FINGERPRINT:fingerprint, RER_VERSION:{id:versionId} };
 async function start(mode, persistTo) {
  const endpoint = mode === 'cloudflare' ? cloudflare : relay;
  const fetchSource = `
let providerMode='normal',providerCalls=[],pkceChallenge='',pkceValid=true,revoked=false;
globalThis.fetch=async(input,init)=>{
 const request=new Request(input,init);
 if(request.method!=='POST'||request.url!==${JSON.stringify(endpoint)})throw Error('Unexpected provider request');
 const body=await request.json(), recipients=[body.to].flat().concat(body.cc??[],body.bcc??[]);
 const id='<synthetic-'+(providerCalls.length+1)+'@mail.example.test>';
 providerCalls.push({recipients,id,link:body.text.split('\\n').at(-1)});
 return ${JSON.stringify(mode)}==='cloudflare'
  ? Response.json({success:true,errors:[],result:{message_id:id,delivered:recipients,queued:[],permanent_bounces:[]}})
  : Response.json({messageId:id},{status:202});
};`;
  const transport = mode === 'none' ? {MAIL_FROM:''} : {MAIL_FROM:'Oncall <oncall@example.test>',
   MAIL_API_KEY:'synthetic-mail-key', ...(mode==='rer'?{MAIL_RELAY_URL:relay}:{MAIL_ACCOUNT_ID:account})};
  const w = await localWorker({...bindings,MAIL_PROVIDER:mode,...transport},
   {requestOrigin:origin,fetchSource,persistTo,outboundLedger:true});
  const headers = {origin,'CF-Connecting-IP':'192.0.2.13'};
  const request = (path,data,cookie,extra) => w.request(path,data,cookie,{...headers,...extra});
  const calls = async () => (await request('/__provider_calls')).value.calls;
  async function claim() {
   const now = Math.floor(Date.now()/1000);
   const payload = {v:1,iss:issuer,aud:origin,installationId,email:owner,jti:randomUUID(),iat:now,exp:now+300};
   const signed = encode({alg:'ES256',typ:'rer-owner-claim+jwt',kid})+'.'+encode(payload);
   const token = signed+'.'+sign('sha256',Buffer.from(signed),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
   const result = await request('/auth/owner-claim',{token,displayName:'Synthetic Oncall owner'});
   assert.equal(result.status,303,'signed Business owner claim');
   return result.cookie;
  }
  async function ask() {
   const before = (await calls()).length;
   const result = await w.send('/auth/magic-link',new URLSearchParams({email:owner}).toString(),
    {...headers,'content-type':'application/x-www-form-urlencoded'});
   assert.equal(result.status,303);
   const sent = (await calls()).slice(before);
   assert.equal(sent.length,1);
   assert.deepEqual(sent[0].recipients,[owner]);
   const url = new URL(sent[0].link);
   assert.equal(url.origin+url.pathname,origin+'/auth/confirm');
   return url.searchParams.get('token');
  }
  async function confirm(token) {
   const result = await request('/auth/confirm',{token});
   assert.equal(result.status,303,'mailed confirmation signs in the owner');
   return result.cookie;
  }
  async function probe() {
   const nonce = randomBytes(32).toString('base64url'), expiresAt = Date.now()+55_000;
   const signature = await mailProofSignature(bindings.SESSION_SECRET,{origin,fingerprint,versionId,nonce,expiresAt});
   return () => request('/auth/rer-mail-proof',{nonce,expiresAt,signature},undefined,{'rer-mail-proof':'rer-mail-proof/1'});
  }
  async function sender(expected) {
   const send = await probe(), before = (await calls()).length;
   const result = await send();
   assert.equal(result.status,200,'signed sender proof');
   assert.equal(result.value.status,expected);
   const sent = (await calls()).slice(before);
   if(expected==='accepted') {
    assert.equal(sent.length,1);
    assert.deepEqual(sent[0].recipients,[owner]);
    assert.equal(result.value.mode,mode);
    assert.equal(result.value.providerMessageId,sent[0].id);
    assert.equal((await send()).status,403,'spent proof');
    assert.equal((await calls()).length,before+1);
   } else assert.equal(sent.length,0,'no sender delivery');
  }
  const rows = () => w.statements('SELECT * FROM oa_owner_mailboxes; SELECT * FROM oa_local_mail_authority');
  return {...w,request,claim,ask,confirm,sender,rows};
 }
 return {start};
}

export async function ownerMailAuthority() {
 for(const mode of ['rer','cloudflare']) {
  const w=await ownerMailFixture().start(mode);
  try {
   const claimCookie=await w.claim();
   const original=(await w.request('/auth/session',undefined,claimCookie)).value.operator;
   assert.deepEqual(w.rows(),[[],[]]);
   await w.sender('unverified');
   const token=await w.ask();
   await w.sender('unverified');
   const cookie=await w.confirm(token);
   const version={operator_id:original.id,operator_version:original.version};
   const authorized=[[{...version,email:owner}],[version]];
   assert.deepEqual(w.rows(),authorized);
   await w.sender('accepted');
   const req=(path,data)=>w.request(path,data,cookie);
   const member=(await req('/api/session')).value.member;
   const service={type:'service',id:'mail-recovery',name:'Synthetic recovery service',
    environment:'test',owner:member.id,runbook:['Verify owner access'],pager:''};
   assert.equal((await req('/api/command',service)).status,200);
   const state=(await req('/api/state')).value;
   const before=durableSnapshot(w);
   assert.ok(before.oc_owner_claims.some(c=>c.completed===1)&&before.oa_limits.some(r=>r.key.startsWith('mail-proof:')));
   assert.ok(before.oc_admin_audit.length,'there is retained product audit before erasure');
   const refused=await req('/api/erasure/member/'+member.id,{workspaceRevision:state.revision,
    confirmation:'erase '+member.id,identitiesReviewed:true,importedPeople:[]});
   assert.equal(refused.status,409);
   assert.match(refused.value.error,/AUTH-ERASURE-001/);
   assert.ok(isDeepStrictEqual(durableSnapshot(w),before),'owner refusal preserves all durable records');
   const recovery=mode==='rer', label=recovery?'checkpoint':'archive';
   const exported=await req(recovery?'/api/recovery/checkpoint':'/api/archive');
   assert.equal(exported.status,200);
   assert.doesNotMatch(JSON.stringify(exported.value),/oa_(?:owner_mailboxes|local_mail_authority)/);
   const path=recovery?'/api/recovery/restore':'/api/restore';
   assert.ok((await req(path,{mode:'replace',[label]:{}})).status>=400);
   assert.deepEqual(w.rows(),authorized);
   assert.equal((await req(path,{mode:'replace',[label]:exported.value})).status,200);
   assert.deepEqual(w.rows(),[[],[]]);
   await w.sender('unverified');
   await w.confirm(await w.ask());
   assert.deepEqual(w.rows(),authorized);
   await w.sender('accepted');
   assert.deepEqual(await w.outboundRequests(),[],'all mail stayed at the synthetic network edge');
   console.log('PASS '+mode+': Business claim and pending mail refused; confirmation, matched receipt, single send; owner erasure 409 preserved durable records; '+label+' restore cleared both rows; fresh same-owner confirmation restored sender');
  } finally { await w.close(); }
 }
}
