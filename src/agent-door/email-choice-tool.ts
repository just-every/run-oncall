import type {Bindings} from '../auth.server'
import {choiceTarget,day,optedOut,sendEmailChoice} from '../family/response-operations/on-call-notifications/consent'
import {notificationRulesView} from '../family/response-operations/on-call-notifications/rules'
import {pagingMailMode} from '../mail.server.mjs'
import {ToolRefusal,type ToolContext,type ToolDefinition} from '../modules/agent-door/index'
import {nativeAccess,nativeAudit,nativeCall} from './native'
import {policyExecutionAccess} from './policy-access'
import {input,peopleFacts,string} from './read-tools'

type Args=Record<string,unknown>
export const emailChoice='oncall.policies.request_email_choice'
const next:Record<string,string>={
  not_a_team_recipient:'The installation owner is paged at the verified owner address and needs no opt-in. Otherwise the owner has not finished claiming this installation.',
  address_not_confirmed_in_business:'In Business, propose this exact address with team.contact.ask. The owner allows it and the recipient confirms it. Then call this again with a new idempotency key.',
  already_asked:'A request from the last 24 hours is still open. Ask the person to look for it, then read oncall.policies.read_notifications. rules[].enabled turns true when they accept.',
  already_on:'This person has already opted in. Check them with oncall.policies.read_rota.',
  recipient_opted_out:'This person chose to stop pages. Do not ask again. If they change their mind, an administrator sends a new request in Settings → Team.',
  mail_outcome_unknown:'The mail sender did not confirm the request. It may have arrived. Ask the person before trying again after 24 hours.',
}
const refuse=(reason:string):never=>{throw new ToolRefusal(reason==='revision_conflict'?reason:'email_choice_unavailable',reason,next[reason]?{reason,next:next[reason]}:{})}

/** Asks only. The person turns the rule on, or not, from their own mailbox. */
export function emailChoiceTool(env:Bindings):ToolDefinition {
  // The company's own mail service pages without a choice. There the same mailbox link lets later page mails sign the person in.
  const own=pagingMailMode(env)==='any'
  async function plan(args:Args,ctx:ToolContext,run=false) {
    const access=run?await policyExecutionAccess(env,ctx,'policies:write'):await nativeAccess(env,ctx,'policies:write',undefined,true)
    const {state}=access,member=String(args.member),person=state.members.find(m=>m.id===member&&m.active&&!m.erased)
    if(!person)throw new ToolRefusal('not_found')
    const view=notificationRulesView(state,member)
    if(view.revision!==args.revision)throw new ToolRefusal('revision_conflict','revision_conflict',{current_revision:view.revision})
    const {address}=choiceTarget(state,member,String(args.rule),view.revision)
    if(optedOut(state,member))refuse('recipient_opted_out')
    return {access,person,address}
  }
  return {
    name:emailChoice,title:own?'Ask a person to confirm the mailbox their pages go to':'Ask a person to opt in to email pages',scope:'policies:write',readOnly:false,classes:['external','sensitive'],clauses:['OC-027','OC-038'],untrusted:true,
    description:(own?'Send one private link to the address on an immediate high-urgency email rule, so that a Responder with no password can confirm they read that mailbox, within 24 hours. This installation pages with the company’s own mail service, which needs no opt-in. Once they confirm, the private link in each page mail signs them in once, so they can answer.'
      :'Send one private opt-in link to the address on an immediate high-urgency email rule. Needed on the Business mail sender, which pages a teammate only after they turn the rule on from their own mailbox within 24 hours.')+' Use the member, rule ID and revision from oncall.policies.read_notifications. This never turns a rule on and never returns the link. Returns requested false when '+(own?'the person already has a password or company sign-in, or is not a Responder.':'this installation’s sender needs no opt-in.'),
    inputSchema:input({member:string,rule:string,revision:{type:'integer',minimum:1}},['member','rule','revision']),outputSchema:{type:'object'},
    target:async args=>({kind:'member',id:String(args.member)}),
    classify:(args,ctx,completed)=>nativeCall(async()=>{if(completed)return [...completed];await plan(args,ctx);return [{class:'external',facts:{measure:1,counterparty:'known'}},...peopleFacts]}),
    summary:(args,ctx)=>nativeCall(async()=>{const {person,address}=await plan(args,ctx)
      return {target:{id:person.id,name:person.name},items:own
        ?['Mail one private link to '+address,'Only the recipient can confirm, within 24 hours. From then on each page mail to that address signs them in once as a Responder','They can also stop their pages with it. No page is sent']
        :['Mail one private opt-in link to '+address,'Only the recipient can turn email pages on, within 24 hours','No page is sent and no sign-in is created']}}),
    run:(args,ctx)=>nativeCall(async()=>{
      const {access,person,address}=await plan(args,ctx,true),rule=String(args.rule)
      nativeAudit(env,ctx,'agent-email-choice',person.id)
      const reason=await sendEmailChoice(env,access.state,{member:person.id,rule,revision:Number(args.revision),address},access.guard,day)
      if(reason==='no_choice_needed')return {result:{member:person.id,rule,requested:false,reason,next:'Check who can be reached with oncall.policies.read_rota.'}}
      if(reason)refuse(reason)
      return {result:{member:person.id,rule,requested:true,expiresInHours:24,
        next:own?'Mail acceptance is not a confirmation. Read oncall.policies.read_rota until this person’s signIn is true. Pages go out meanwhile, but this person cannot sign in to answer them.'
          :'Pages come from the address that sent this mail, so the person can let it make a sound at night. Mail acceptance is not an opt-in. Read oncall.policies.read_notifications until rules[].enabled is true, then save the escalation with oncall.policies.save_rota.'}}
    }),
  }
}
