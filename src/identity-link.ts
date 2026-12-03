import { operatorAuth,runtimeBindings } from './auth.server'
import { fail, Fault } from './family/response-operations/domain'

export class RestoreMappingRefused extends Fault {
 constructor() {
  super(409,'Mapping refused. Keep held password access; only an unlinked credential-free restore can map an archived administrator.')
 }
}

// Both listing and linking check the same current authority in their SQL
// statement. A session checked before a concurrent revocation is not enough.
const vacant = 'NOT EXISTS(SELECT 1 FROM credentials) AND NOT EXISTS(SELECT 1 FROM operator_members)'
const activeAdmin = `json_extract(data,'$.id')=id AND json_extract(data,'$.active')=1 AND json_extract(data,'$.role')='admin'
 AND COALESCE(json_extract(data,'$.erased'),0)=0 AND COALESCE(json_extract(data,'$.machine'),0)=0`
const sessionProof = `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
 WHERE s.id=? AND s.operator_id=? AND s.revoked_at IS NULL AND s.expires_at>?
 AND s.operator_version=o.version AND o.role='owner' AND o.status='active')`
const mappingGate = `${vacant} AND ${sessionProof}`

async function installationOwner(c:any) {
 const native=await operatorAuth(runtimeBindings(c.env)).getSession(c.req.raw)
 if(!native||native.operator.role!=='owner')fail('Sign in as the installation owner first',401)
 return native
}

/** Minimal read door for an owner who cannot yet read workspace state. The
 * left join distinguishes an admitted empty list from a refused mapping gate. */
export async function restoredAdministrators(c:any) {
 const native=await installationOwner(c)
 const {results}=await c.env.DB.prepare(`SELECT m.id,json_extract(m.data,'$.name') AS name
 FROM (SELECT 1 WHERE ${mappingGate}) admitted
 LEFT JOIN oc_members m ON ${activeAdmin}
 ORDER BY name COLLATE NOCASE,m.id`).bind(native.id,native.operator.id,Date.now()).all()
 if(!results.length)fail('Administrator selection is only available for an unlinked credential-free restore.',409)
 return c.json({administrators:results.filter((row:{id:string|null})=>row.id!==null)})
}

/** Explicit owner mapping after a credential-free portable restore. Held
 * password installations cannot be claimed through this door. */
export async function linkRestoredOwner(c:any,input:any) {
 const native=await installationOwner(c)
 if(input===null||typeof input!=='object'||Array.isArray(input)||input.confirm!==true||typeof input.adminMapping!=='string')fail('Confirm an archived administrator identity')
 await bindRestoredAdministrator(c.env.DB, native.operator.id, input.adminMapping, input.displayName, sessionProof,
  now => [native.id, native.operator.id, now])
 return c.json({linked:true})
}

/** The verified claim and browser session supply different proofs. Both must
 * select one active human administrator in a credential-free, unlinked store. */
export async function bindRestoredAdministrator(db:D1Database, operator:string, member:string, displayName:unknown,
 proof:string, values:(now:number)=>(string|number)[]) {
 const gate = `${vacant} AND ${proof}`
 const eligible = `id=? AND ${activeAdmin}`
 const archived=await db.prepare(`SELECT json_extract(data,'$.name') AS name FROM oc_members WHERE ${eligible} AND ${gate}`)
   .bind(member,...values(Date.now())).first<{name:string}>()
 if(!archived)throw new RestoreMappingRefused()
 const name=displayName===undefined?archived.name:displayName
 if(typeof name!=='string'||!name.trim()||name.length>120||/[\x00-\x1f]/.test(name))fail('Enter a name between 1 and 120 characters')
 const selected=`EXISTS(SELECT 1 FROM oc_members WHERE ${eligible} AND json_extract(data,'$.name')=?)`
 const now=Date.now(), args=[member,archived.name,...values(now)]
 const results=await db.batch([
  db.prepare(`UPDATE oa_operators SET display_name=? WHERE id=? AND ${selected} AND ${gate}`)
   .bind(name.trim(),operator,...args),
  db.prepare(`INSERT INTO operator_members(operator_id,member_id) SELECT ?,? WHERE ${selected} AND ${gate}
   AND EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND display_name=?)`)
   .bind(operator,member,...args,operator,name.trim()),
  db.prepare(`INSERT OR IGNORE INTO oa_first_run(singleton,completed_by,completed_at) SELECT 1,?,? WHERE EXISTS(SELECT 1 FROM operator_members WHERE operator_id=? AND member_id=?)`)
   .bind(operator,now,operator,member),
 ])
 if(results.slice(0,2).some(result=>result.meta.changes!==1))throw new RestoreMappingRefused()
}
