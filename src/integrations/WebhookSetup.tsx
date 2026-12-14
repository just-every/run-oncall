import type {WebhookProvider} from '../monitoring/types';

export function ClientSecret({value, change}: {value: string; change: (value: string) => void}) {
  return <label className="field">Sentry client secret
    <input type="password" required minLength={32} maxLength={200} autoComplete="off" value={value} onChange={e => change(e.target.value)} />
  </label>;
}

export function WebhookSetup({provider, id, active = true, creating = false}: {provider: WebhookProvider; id: string; active?: boolean; creating?: boolean}) {
  const url = window.location.origin + '/api/monitoring/' + encodeURIComponent(id);
  return <>
    {active && <>
      <label className="field">{provider === 'pingdom' ? 'Webhook URL template' : 'Webhook URL'}
        <input readOnly value={url + (provider === 'pingdom' ? '?key=YOUR_PRIVATE_KEY' : '')} onFocus={e => e.currentTarget.select()} />
      </label>
      {provider === 'cloudflare' && <p>In Notifications, create a generic webhook. Paste the private key into Secret and select this destination on each policy. Only correlated start and end events are supported.</p>}
      {provider === 'pingdom' && <p>Replace YOUR_PRIVATE_KEY with the private key. Keep the full URL private and omit query strings from access logs. In Pingdom, add a webhook under Integrations and select it on each uptime or transaction check. State changes open and recover alerts.</p>}
      {provider === 'sentry' && (creating
        ? <p>Keep this form open. Create a separate internal integration in Sentry with this URL, enable alert rule actions and enter its client secret below.</p>
        : <p>Select this integration as an action on each Sentry alert rule. Metric alerts can resolve automatically. Issue alerts need manual follow-up.</p>)}
    </>}
    {!creating && <p>{active ? 'To stop delivery, revoke this key and remove' : 'Delivery is off. Remove'} {provider === 'sentry' ? 'the action from your Sentry rules.' : provider === 'pingdom' ? 'the webhook from your Pingdom checks.' : 'the destination from your notification policies.'} Accepted records stay in Oncall.</p>}
  </>;
}
