import { openCredential, sealCredential, sourceCustody } from '../changes/credentials'
import { intakeHash } from '../intake/credentials'
import { ToolRefusal } from '../modules/agent-door/index'
import { refuseKeyEcho } from '../native-sources'

// The manager can encrypt a provider-issued signing secret locally. The tool
// journal sees ciphertext only. The short-lived private key never leaves
// installation custody in plaintext, and cannot be used on another binding.
const custody = {...sourceCustody,label:'oncall-receiver-envelope-v1'}
const algorithm = {name:'RSA-OAEP',hash:'SHA-256'}
const encode = (bytes:ArrayBuffer)=>btoa(String.fromCharCode(...new Uint8Array(bytes)))
const decode = (text:string)=>Uint8Array.from(atob(text),ch=>ch.charCodeAt(0))
export async function prepareReceiver(secret:string, binding:string, now:number) {
  const keys=await crypto.subtle.generateKey({...algorithm,modulusLength:3072,publicExponent:new Uint8Array([1,0,1])},true,['encrypt','decrypt'])
  const expires=now+15*60_000
  const key=encode(await crypto.subtle.exportKey('pkcs8',keys.privateKey))
  const envelope=await sealCredential(JSON.stringify({key,binding,expires}),secret,custody)
  return {expires,envelope,publicKey:encode(await crypto.subtle.exportKey('spki',keys.publicKey))}
}

export type Credential={sha256:string}|{envelope:string;ciphertext:string}
export async function receiveCredential(input:Credential,secret:string,binding:string,now:number,signing:boolean,definition:string) {
  if ('sha256' in input) {
    if (signing) throw new ToolRefusal('invalid_arguments')
    return {digest:input.sha256,sealed:null}
  }
  let value:string
  try {
    const held=JSON.parse(await openCredential(input.envelope,secret,custody))
    if (held.binding!==binding || held.expires<=now) throw new Error()
    const key=await crypto.subtle.importKey('pkcs8',decode(held.key),algorithm,false,['decrypt'])
    value=new TextDecoder('utf-8',{fatal:true}).decode(await crypto.subtle.decrypt({name:'RSA-OAEP'},key,decode(input.ciphertext)))
    if (value.length<32 || value.length>200 || value!==value.trim()) throw new Error()
    refuseKeyEcho([definition],value)
  } catch {
    throw new ToolRefusal('invalid_arguments')
  }
  return {digest:await intakeHash(value),sealed:await sealCredential(value,secret,sourceCustody)}
}
