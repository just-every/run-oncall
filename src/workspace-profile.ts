import {fail,type State} from './family/response-operations/domain.ts';

/** Product bounds the intake budget derives from. The receipt count binds first. */
export const intakeReceiptCapacity=10000;
const nativePrefixBytes=65536,detailsBytes=8192,evidenceBytes=7000;
// Event, alert, owner-notice audit rows and routing explanation of one receipt.
const generatedBytes=24576;
// A policy-created incident may copy 30 bounded 500-code-unit runbook steps,
// a 300-unit title, 3000-unit explanation and bounded identity/provenance fields.
// JSON escapes require at most six bytes per code unit. These are intake custody.
const templateSnapshotBytes=30*(500*6+100*6+128)+20*100*6+3*300*6+1000*6+3000*6+4096;
const responseGenerationBytes=templateSnapshotBytes+30*(500*6+32)+300*6+3000*6+12*200*6+4096;
export const encodedPrefixBytes=(bytes:number)=>Math.ceil(Math.min(nativePrefixBytes,bytes)/3)*4;
// One native receipt keeps its prefix, details and the evidence twice (details and incomplete).
export const intakeReceiptFootprint=encodedPrefixBytes(nativePrefixBytes)+detailsBytes+2*evidenceBytes+generatedBytes+responseGenerationBytes;
export const intakeBudgetBytes=intakeReceiptCapacity*intakeReceiptFootprint;

const isIntakeAudit=(row:State['audit'][number])=>row.actor.startsWith('source:');
// Custody sources are created only by native incomplete intake (src/native-incomplete.ts).
const isNativeCustody=(source:{id:string;name:string})=>source.id.startsWith('native:')&&source.name.startsWith('Native incomplete: ');

/** The 1 MB authored profile measures human-authored records only. Machine-ingested
 * records (events, alerts, receipts, their audit rows including rate notices, and
 * native custody sources) are charged to intake accounting, and received mail to
 * its own allocation, so no sender can make a human write fail. Delivery history and idempotency receipts retain their own
 * field and identity checks without consuming authored space. */
export function authoredWorkspace(state:State) {
 const {apiOutbox,apiOperations,events,alerts,intakeReceipts,emailReceipts,emailQuarantine,emailSamples,...workspace}=state;
 const incidents=state.incidents.map(incident=>{
  const timeline=incident.timeline.filter(entry=>!entry.actor.startsWith('source:'));
  if(incident.automaticDeclaration)return {id:incident.id,timeline,actions:incident.actions};
  const {sourceRecovery,sourceRecoveryHistory,...authored}=incident;return {...authored,timeline};
 });
 return {...workspace,incidents,intakeSources:state.intakeSources?.filter(source=>!isNativeCustody(source)),audit:state.audit.filter(row=>!isIntakeAudit(row))};
}

/** What the authored records may hold in all, and the collections that never count towards it. */
export const authoredLimit=1000000;
export const unmeasured=['apiOutbox','apiOperations','events','alerts','intakeReceipts','emailReceipts','emailQuarantine','emailSamples'];
export const authoredBytes=(state:State)=>new TextEncoder().encode(JSON.stringify(authoredWorkspace(state))).length;

/** Bytes held for intake custody: stored records plus each native prefix kept in its own table. */
export function intakeBytes(state:State):number {
 const json=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).length;
 const prefixes=(state.intakeReceipts??[]).reduce((sum,receipt)=>receipt.provider==='native'&&receipt.incomplete?sum+encodedPrefixBytes(receipt.incomplete.bytes):sum,0);
 const response=state.incidents.map(incident=>incident.automaticDeclaration?incident:{sourceRecovery:incident.sourceRecovery,sourceRecoveryHistory:incident.sourceRecoveryHistory,timeline:incident.timeline.filter(entry=>entry.actor.startsWith('source:'))});
 return json(response)+json(state.events)+json(state.alerts)+json(state.intakeReceipts??[])+json(state.intakeSources?.filter(isNativeCustody)??[])+json(state.audit.filter(isIntakeAudit))+prefixes;
}

/** Received mail (receipts, quarantine and saved samples) is untrusted custody with its own 1 MB allocation. */
export function checkEmailCustody(state:State) {
 if(new TextEncoder().encode(JSON.stringify([state.emailReceipts??[],state.emailQuarantine??[],state.emailSamples??[]])).length>1000000)fail('Email storage capacity reached; export or erase saved mail before extending it',429);
}

/** The derived budget holds the full receipt capacity; this is the capacity refusal, never a smaller limit. */
export function checkIntakeBudget(state:State) {
 if(intakeBytes(state)>intakeBudgetBytes)fail('Local intake receipt capacity reached; export before extending capacity',429);
}
