import { compatiblePath, monitoringPath } from './intake/paths';
// Consume bounded API transport bytes before asynchronous authority/storage.
// The outer workerd proxy must not lose an unread upload when an early denial
// returns. Preserve the exact bytes for scoped raw-body HMAC admission.
const maximum=1000000+5*1024*1024+1024
// Public intake reads before it can authenticate. Its hard ceiling sits well
// above every provider's retained bound (2 MiB) so authenticated oversized
// input still gets its incomplete-intake custody, while no caller can make the
// Worker hash or hold more than this.
const intakeMaximum=8*1024*1024
const tooLarge=()=>Response.json({error:'Request too large'},{status:413,headers:{'Cache-Control':'no-store'}})

/** Retain at most `limit` bytes. An oversized upload within the transport
 * ceiling can finish without buffering, so the client receives its 413. */
export async function boundedRequest(request:Request,limit:number,transportLimit=limit):Promise<Request|Response>{
 if(!request.body)return request
 const declared=Number(request.headers.get('content-length')??0)
 if(declared>transportLimit){await request.body.cancel();return tooLarge()}
 const reader=request.body.getReader(),chunks:Uint8Array[]=[];let length=0
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength
   if(length>transportLimit){await reader.cancel();return tooLarge()}
   if(declared>limit||length>limit)chunks.length=0
   else chunks.push(value)
  }
 }finally{reader.releaseLock()}
 if(declared>limit||length>limit)return tooLarge()
 const bytes=new Uint8Array(length);let offset=0
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
 return new Request(request,{body:bytes.buffer})
}

export async function receivedRequest(request:Request):Promise<Request|Response>{
 const path=new URL(request.url).pathname
 if(compatiblePath(path)||monitoringPath(path)||path.startsWith('/api/ingress/'))return boundedRequest(request,intakeMaximum)
 if(!path.startsWith('/api/')&&path!=='/v2/change/enqueue')return request
 return boundedRequest(request,maximum,intakeMaximum)
}
