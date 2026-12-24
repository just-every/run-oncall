import { auditRefusalCommitted } from './audit-store';
import { Fault, type State } from './family/response-operations/domain';
import { workspaceWrite } from './workspace-store';

export type WriteGuard = { sql: string; values: (string | number | null)[] };

/** Another write came first, so nothing was saved. Reading again tells whether that write touched the same record. */
export class WorkspaceMoved extends Fault {
 constructor(message='Workspace changed. Reload and retry.') {super(409,message);}
}

/** Whether a person's answer that lost to another write is read and saved again. The pause keeps people who answer together from meeting again. */
export async function answerAgain(error:unknown,attempt:number) {
 if(!(error instanceof WorkspaceMoved)||attempt>=8)return false;
 await new Promise(resolve=>setTimeout(resolve,Math.random()*attempt*50));
 return true;
}

export async function saveWorkspace(db:D1Database,state:State,revision:number,authority:WriteGuard, extra?:(token:string)=>D1PreparedStatement[], alarm=false) {
 const token=crypto.randomUUID();
 const result=await db.batch([...workspaceWrite(db,state,revision,authority,token,alarm),...(extra?.(token)??[])]);
 if(result[0].meta.changes!==1){auditRefusalCommitted(db);throw new WorkspaceMoved();}
}
