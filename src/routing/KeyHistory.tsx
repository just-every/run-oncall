import type {State} from '../family/response-operations/domain';
import type {IntakeSource} from '../intake/model';
import {shortTime} from '../integrations/catalog';
import {agentOpener,keyCloser,lastReceived} from './key-opener';

/** Who opened this key, when it last brought something in and who closed it. */
export function KeyHistory({state,source}:{state:State;source:IntakeSource}) {
  const person=(id?:string)=>state.members.find(member=>member.id===id)?.name??'Unavailable member';
  const by=(agent?:{agent:{name:string};for:{name:string}})=>agent&&agent.agent.name+' for '+agent.for.name;
  const last=lastReceived(state,source.id),closed=source.active?undefined:keyCloser(state,source.id);
  return <p>Opened by {by(agentOpener(state,source.id)?.agent)??person(source.createdBy)} · {last?'Last used '+shortTime(last):'Nothing received yet'}
    {closed&&<> · Revoked by {by(closed.metadata?.agent)??person(closed.actor)} {shortTime(closed.at)}</>}</p>;
}
