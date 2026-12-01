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

/** Read at most `limit` bytes of the body, stopping the stream at the ceiling. */
export async function boundedRequest(request:Request,limit:number):Promise<Request|Response>{
 if(!request.body)return request
 if(Number(request.headers.get('content-length')??0)>limit){await request.body.cancel();return tooLarge()}
 const reader=request.body.getReader(),chunks:Uint8Array[]=[];let length=0
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength
   if(length>limit){await reader.cancel();return tooLarge()}
   chunks.push(value)
  }
 }finally{reader.releaseLock()}
 const bytes=new Uint8Array(length);let offset=0
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength}
 return new Request(request,{body:bytes.buffer})
}

export async function receivedRequest(request:Request):Promise<Request|Response>{
 const path=new URL(request.url).pathname
 if(compatiblePath(path)||monitoringPath(path)||path.startsWith('/api/ingress/'))return boundedRequest(request,intakeMaximum)
 if(!path.startsWith('/api/')&&path!=='/v2/change/enqueue')return request
 return boundedRequest(request,maximum)
}
