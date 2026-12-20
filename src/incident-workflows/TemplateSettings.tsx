import type {Member, Service, State} from '../family/response-operations/domain';
import {SponsoredAgents} from '../incident/ChecklistAccess';
import {Form} from '../forms';
import {templateDecision} from './template-access';
import {autosaveRequest} from '../app/autosave/useAutosave';
import {usePolicyDraft} from '../services/usePolicyDraft';
import {PolicyPublication} from '../services/PolicyPublication';
import {DraftComparison, DraftStorageFeedback} from '../services/DraftComparison';
import {TemplateFields, type TemplateDraft} from '../services/sections/TemplateSection';
import './workflows.css';
type Props = {state: State; service: Service; member: Member; busy: boolean; send: (command: any) => Promise<any>; refresh?: () => Promise<void>};
function TemplateAccess({state, service, member, busy, send}: Props) {
  const current = templateDecision(state, service);
  const choose = (agent: string | null) => send({type:'template-delegate', service:service.id, workspaceRevision:state.revision, agent});
  return <div className="checklist-access">
    {current && <>
      <p>Template publisher · {current.checklistAgent} for {state.members.find(row => row.id === current.actor)?.name}</p>
      <button type="button" className="quiet" disabled={busy} onClick={() => void choose(null)}>Withdraw template access</button>
    </>}
    <details>
      <summary>{current ? 'Change template publisher' : 'Delegate template publication'}</summary>
      <p>Choose one agent you sponsor to publish templates for future incidents on {service.name}. Company policy and template write access still apply. Existing incidents stay unchanged. Checklist progress requires separate access. Nothing runs or pages anyone.</p>
      <Form busy={busy} label="Authorize publisher" onSubmit={({agent}) => choose(agent)}>
        <label className="field">Publisher agent ID<input name="agent" list="template-publishers" required maxLength={200} autoComplete="off"/></label>
        <SponsoredAgents id="template-publishers" state={state} service={service} actor={member} permission="templates:write"/>
      </Form>
    </details>
  </div>;
}

export function ServiceTemplateSettings(props: Props) {
  const {state, service, member, refresh} = props;
  const current = service.incidentTemplates?.at(-1), version = current?.version ?? 0, admin = member.active && member.role === 'admin' && !member.machine;
  const saved: TemplateDraft = {severityWording: current?.severityWording ?? {critical:'critical', warning:'warning', info:'info'}, impactPrompt: current?.impactPrompt ?? 'What is affected?', incidentTypes: current?.incidentTypes ?? [], checklist: current?.checklist ?? []};
  const draft = usePolicyDraft('template', service.id, version, saved, !!admin);
  return <section className="incident-workflows" aria-label={'Incident template for ' + service.name}>
    {admin && <TemplateAccess {...props}/>}
    <DraftComparison stale={draft.stale} baseVersion={draft.baseVersion} currentVersion={version} useMine={draft.useMine}><TemplateFields value={saved} change={() => {}} readOnly/></DraftComparison>
    <form onSubmit={event => event.preventDefault()}><TemplateFields value={admin ? draft.value : saved} change={draft.change} readOnly={!admin}/>
      {admin && <PolicyPublication dirty={draft.dirty} stale={draft.stale} version={version + 1} publish={async reason => {
        const result = await autosaveRequest('/api/command', {type:'service-template', service:service.id, baseVersion:draft.baseVersion, ...draft.value, incidentTypes:draft.value.incidentTypes.map(value => value.trim()).filter(Boolean), reason});
        await refresh?.(); draft.published(); return result;
      }}/>}
      <DraftStorageFeedback failed={draft.storageFailed} retry={draft.retryStorage}/>
    </form>
    <details className="service-policy-history"><summary>Template history ({service.incidentTemplates?.length ?? 0})</summary>{service.incidentTemplates?.slice().reverse().map(template => <article key={template.version}><h4>Version {template.version}</h4><p>{template.reason} · {template.sponsor
        ? template.by + ' for ' + (state.members.find(person => person.id === template.sponsor)?.name ?? 'Former member')
        : state.members.find(person => person.id === template.by)?.name ?? 'Former member'}</p><TemplateFields value={template} change={() => {}} readOnly/></article>)}</details>
  </section>;
}
