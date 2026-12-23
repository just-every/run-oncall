import {createSign,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const account='123456789012',region='us-east-1';
/** The AWS side of one synthetic topic: its certificate, its signed messages and its CloudWatch alarm. */
export async function snsSigner() {
 const scratch=await mkdtemp(join(tmpdir(),'oncall-sns-'));
 let privateKey,certificate;
 try {
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(scratch,'private.pem'),'-out',join(scratch,'cert.pem'),'-subj','/CN=synthetic-oncall-sns','-days','2'],{stdio:'ignore'});
  privateKey=await readFile(join(scratch,'private.pem'),'utf8');certificate=await readFile(join(scratch,'cert.pem'),'utf8');
 } finally {await rm(scratch,{recursive:true,force:true});}
 const host=`sns.${region}.amazonaws.com`,topic=`arn:aws:sns:${region}:${account}:synthetic-oncall-1`,now=Date.now();
 function signed(Type,overrides={}) {
  const Token='synthetic-oncall-token',SubscribeURL='https://'+host+'/?'+new URLSearchParams({Action:'ConfirmSubscription',TopicArn:topic,Token});
  const message={Type,MessageId:'synthetic-oncall-'+randomBytes(8).toString('hex'),TopicArn:topic,Timestamp:new Date().toISOString(),Message:Type==='Notification'?'{}':'Synthetic subscription confirmation',SignatureVersion:'2',SigningCertURL:'https://'+host+'/SimpleNotificationService-synthetic.pem',...(Type==='Notification'?{}:{SubscribeURL,Token}),...overrides};
  const fields=Type==='Notification'?['Message','MessageId',...(message.Subject!==undefined?['Subject']:[]),'Timestamp','TopicArn','Type']:['Message','MessageId','SubscribeURL','Timestamp','Token','TopicArn','Type'];
  message.Signature=createSign(message.SignatureVersion==='1'?'RSA-SHA1':'RSA-SHA256').update(fields.map(name=>name+'\n'+message[name]+'\n').join('')).sign(privateKey,'base64');
  return message;
 }
 const alarm=(state,offset=0,overrides={},envelope={})=>signed('Notification',{Message:JSON.stringify({AlarmName:'synthetic-oncall-cpu',AlarmDescription:'Synthetic CPU saturation',AlarmArn:'arn:aws:cloudwatch:us-east-1:'+account+':alarm:synthetic-oncall-cpu',NewStateValue:state,NewStateReason:'Synthetic threshold transition',StateChangeTime:new Date(now+offset).toISOString().replace('Z','+0000'),Region:'US East (N. Virginia)',AWSAccountId:account,Trigger:{Dimensions:[{name:'InstanceId',value:'synthetic-oncall-1'}]},...overrides}),...envelope});
 /** What the regional AWS host answers, or null for a request it does not serve. */
 const edge=request=>{
  const url=new URL(request.url);
  if(url.hostname!==host)return null;
  if(url.pathname==='/SimpleNotificationService-synthetic.pem')return new Response(certificate);
  return url.pathname==='/'&&url.searchParams.get('Action')==='ConfirmSubscription'?new Response('<ConfirmSubscriptionResponse/>'):null;
 };
 return {host,topic,account,region,now,certificate,signed,alarm,edge};
}
