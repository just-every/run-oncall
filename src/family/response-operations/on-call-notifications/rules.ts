import {checkDestinations} from './destinations.ts';
import {fail,type State} from '../domain.ts';
import type {ScheduleRecord} from '../../../schedule-coordination/model.ts';

/** Saved notification destinations and their rule delays. */
export type Contact = {id:string;type:'email'|'phone'|'sms';label:string;address:string;countryCode:number|null};
export type NotificationRule = {id:string;contact:string;delayMinutes:number;urgency:'high'|'low';enabled?:boolean};
export type NotificationRules = {contacts:Contact[];rules:NotificationRule[]};
export const notificationRulesKind = 'notification-rules';
const identity = /^[A-Za-z0-9_.:-]{1,100}$/;
const exact = (value:any,keys:string[],name:string) => {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))fail(`Invalid ${name} fields; expected ${keys.join(', ')}`);
  return value;
};

export function validateNotificationRules(input:any):NotificationRules {
  const v = exact(input,['contacts','rules'],'notification rules');
  if(!Array.isArray(v.contacts)||v.contacts.length>20)fail('Contacts must be a list of at most 20');
  if(!Array.isArray(v.rules)||v.rules.length>40)fail('Notification rules must be a list of at most 40');
  const contacts:Contact[] = v.contacts.map((raw:any) => {
    const c = exact(raw,['id','type','label','address','countryCode'],'contact');
    if(typeof c.id!=='string'||!identity.test(c.id))fail('Contact ID must be 1–100 letters, digits, _ . : or -');
    if(!['email','phone','sms'].includes(c.type))fail('Contact type must be email, phone or sms');
    if(typeof c.label!=='string'||!c.label.trim()||c.label.length>100)fail('Contact label must be 1–100 characters');
    if(typeof c.address!=='string')fail('Contact address is required');
    if(c.type==='email'){
      if(c.countryCode!==null||c.address.length>320||!/^[^\s@]+@[^\s@]+$/.test(c.address))fail('Email contacts need one address with @ and countryCode null');
    } else if(!(c.type==='sms'&&c.address===''&&c.countryCode===null)&&(!Number.isSafeInteger(c.countryCode)||c.countryCode<1||c.countryCode>999||!/^[0-9]{4,14}$/.test(c.address)||String(c.countryCode).length+c.address.length>15))
      fail('Phone and SMS contacts need a numeric country calling code and national digits (E.164, at most 15 digits)');
    return {id:c.id,type:c.type,label:c.label.trim(),address:c.address,countryCode:c.countryCode};
  });
  if(new Set(contacts.map(c=>c.id)).size!==contacts.length)fail('Contact IDs must be unique');
  const rules:NotificationRule[] = v.rules.map((raw:any) => {
    const keys=['id','contact','delayMinutes','urgency'];
    if(raw && Object.hasOwn(raw,'enabled'))keys.push('enabled');
    const r = exact(raw,keys,'notification rule');
    if(keys.includes('enabled')&&typeof r.enabled!=='boolean')fail('Choose whether the notification rule is on');
    if(typeof r.id!=='string'||!identity.test(r.id))fail('Rule ID must be 1–100 letters, digits, _ . : or -');
    if(!contacts.some(c=>c.id===r.contact))fail('Each rule must reference one of this member\'s contacts');
    if(!Number.isSafeInteger(r.delayMinutes)||r.delayMinutes<0||r.delayMinutes>1440)fail('Rule delay must be 0–1440 minutes');
    if(!['high','low'].includes(r.urgency))fail('Rule urgency must be high or low');
    return {id:r.id,contact:r.contact,delayMinutes:r.delayMinutes,urgency:r.urgency,...(r.enabled===undefined?{}:{enabled:r.enabled})};
  });
  if(new Set(rules.map(r=>r.id)).size!==rules.length)fail('Rule IDs must be unique');
  return {contacts,rules};
}
export const notificationRulesRecord = (state:State,member:string):ScheduleRecord|undefined =>
  state.scheduleRecords?.find(r=>r.kind===notificationRulesKind&&r.member===member);
export function memberNotificationRules(state:State,member:string):NotificationRules {
  const row = notificationRulesRecord(state,member);
  if(!row?.active)return {contacts:[],rules:[]};
  const {contacts,rules}=row.data as NotificationRules;
  return {contacts,rules:rules.filter(rule=>rule.enabled!==false)};
}
export function notificationRulesView(state:State,member:string) {
  const row = notificationRulesRecord(state,member);
  return {member,revision:row?.revision??0,at:row?.at??null,active:row?.active??false,...structuredClone((row?.data as NotificationRules | undefined)??{contacts:[],rules:[]}),
    verified:false};
}
/** Person/admin-authored replacement of one member's complete set, bound to its revision. */
export function writeNotificationRules(state:State,actor:{id:string;role:string;machine?:true},memberId:string,input:any,at:string) {
  if((actor.role!=='admin'&&actor.id!==memberId)||actor.machine)fail('Current admin required',403);
  const member = state.members.find(m=>m.id===memberId&&!m.erased);
  if(!member)fail('Unknown member',404);
  const v = exact(input,['revision','contacts','rules'],'notification rules request');
  const row = notificationRulesRecord(state,member.id);
  if(!Number.isSafeInteger(v.revision)||v.revision!==(row?.revision??0))fail('Notification rules changed; reload and retry',409);
  const data = validateNotificationRules({contacts:v.contacts,rules:v.rules});
  const held = new Set((row?.data as NotificationRules | undefined)?.rules.filter(rule=>rule.enabled===false).map(rule=>rule.id));
  // A recovered set is inactive. Saving it again brings every rule back off;
  // only the member's own save may turn a rule on explicitly.
  const reviving = !!row && !row.active;
  for(const rule of data.rules) {
    if(reviving && (rule.enabled===undefined || actor.id!==memberId))rule.enabled=false;
    if(!held.has(rule.id))continue;
    if(rule.enabled===true && actor.id!==memberId)fail('Only this member can turn on their held notification rule',403);
    if(rule.enabled===undefined)rule.enabled=false;
  }
  checkDestinations(notificationRulesView(state,member.id),data,actor.id===member.id);
  if(row){row.data=data;row.revision++;row.at=at;row.active=true;}
  else {
    const records = state.scheduleRecords ??= [];
    if(records.length>=10000)fail('Schedule coordination history capacity reached',429);
    records.push({id:'notification-rules:'+member.id,kind:notificationRulesKind,member:member.id,active:true,revision:1,at,data});
  }
  state.audit.push({id:crypto.randomUUID(),at,actor:actor.id,kind:notificationRulesKind,text:`Notification rules for member ${member.id}: ${data.contacts.length} contacts, ${data.rules.length} rules`});
  return notificationRulesView(state,member.id);
}
