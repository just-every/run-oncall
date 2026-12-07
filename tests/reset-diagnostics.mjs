// Diagnostic only (sd-oncall-cloud-browser-1): explain a transport reset from the local Worker.
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {redact} from './diagnostics.mjs'
const read=path=>{try{return readFileSync(path,'utf8').trim()}catch(error){return 'unreadable '+error.code}}
const run=(cmd,args)=>{try{return execFileSync(cmd,args,{encoding:'utf8',timeout:10000}).trim()}catch(error){return 'failed '+(error.code??error.status)}}
export function memorySnapshot(label){
 console.log('RESET-DIAG memory',label,JSON.stringify({at:new Date().toISOString(),current:read('/sys/fs/cgroup/memory.current'),peak:read('/sys/fs/cgroup/memory.peak'),max:read('/sys/fs/cgroup/memory.max'),events:read('/sys/fs/cgroup/memory.events'),meminfo:read('/proc/meminfo').split('\n').slice(0,3).join('; ')}))
}
export async function explainReset(error,{path,context,worker}){
 console.log('RESET-DIAG failure',JSON.stringify({at:new Date().toISOString(),path,code:error.code,message:error.message.split('\n')[0]}))
 memorySnapshot('at-failure')
 console.log('RESET-DIAG processes\n'+run('ps',['-eo','pid,ppid,rss,vsz,etime,stat,comm']))
 console.log('RESET-DIAG dmesg\n'+run('sh',['-c','dmesg 2>&1 | tail -30']))
 for(const attempt of ['health','retry']){
  try{
   const response=attempt==='health'?await fetch(worker.origin+'/health'):await context.request.get(path)
   console.log('RESET-DIAG',attempt,response.status??response.status())
  }catch(next){console.log('RESET-DIAG',attempt,'failed',next.code??next.cause?.code,String(next.message).split('\n')[0])}
 }
 console.log('RESET-DIAG worker output tail\n'+redact(worker.logs().slice(-12000),{...process.env,...worker.vars}))
}
