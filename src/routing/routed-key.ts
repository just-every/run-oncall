import {runtimeBindings,type Bindings} from '../auth.server';
import {sealCredential,sourceCustody} from '../changes/credentials';
import {intakeHash} from '../intake/credentials.ts';
import type {SnsConfiguration} from '../intake/sns-config';
import {routingRules} from './definition.ts';
import type {RoutingDefinition} from './types.ts';

// What a routed key is and how its secret is kept, whoever opens it: an administrator in Settings or the company's agent.

export function newRouting(scope:string[],owner:string,publisher:string,at:string,rules:unknown,catchAll:unknown,team?:string):RoutingDefinition {
  return {...(team?{team}:{}),scope,owner,versions:[{version:1,...routingRules(scope,rules,catchAll),publishedBy:publisher,publishedAt:at}]};
}
/** A new or replaced key needs AWS to confirm its new endpoint. */
export function awaitingConfirmation({account,region,topic,lastNotification}:SnsConfiguration):SnsConfiguration {
  return {account,region,topic,status:'awaiting confirmation',...(lastNotification?{lastNotification}:{})};
}
export const newKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
export async function routedKeyCustody(env:Bindings,key:string) {
  const [digest,sealed]=await Promise.all([intakeHash(key),sealCredential(key,runtimeBindings(env).SESSION_SECRET,sourceCustody)]);
  return {digest,sealed};
}
/** Saves the key only with the workspace write that carries `token`. */
export function storeRoutedKey(db:D1Database,source:string,key:{digest:string;sealed:string},signed:boolean,token:string) {
  return db.prepare('INSERT INTO oc_intake_credentials(source,key_digest,signing_custody,key_custody) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM workspace_control WHERE write_token=?) ON CONFLICT(source) DO UPDATE SET key_digest=excluded.key_digest,signing_custody=excluded.signing_custody,key_custody=excluded.key_custody')
    .bind(source,key.digest,signed?key.sealed:null,key.sealed,token);
}
