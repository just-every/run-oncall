/** The services whose alerts Oncall takes at an address with a key Oncall makes. Sentry makes its own secret, so a person enters that one. */
export const addressProviders=['cloudflare','sns','pagerduty','opsgenie','splunk','alertmanager','grafana','datadog','pingdom'] as const;
export type AddressProvider=typeof addressProviders[number];
/** `url` alone is enough when `secret` is null: the key is part of it. */
export type SenderAddress={url:string;secret:{field:string;value:string}|null;paste:string};

export const snsPath=(id:string,key:string)=>'/api/sns/'+encodeURIComponent(id)+'/'+encodeURIComponent(key);
const monitoring=(id:string)=>'/api/monitoring/'+encodeURIComponent(id);

/** Where another service sends its alerts, and where a person puts each part of it there. */
export function senderAddress(provider:AddressProvider,id:string,key:string,origin:string):SenderAddress {
  const at=(path:string,secret:SenderAddress['secret'],paste:string)=>({url:origin+path,secret,paste});
  const header=(value:string)=>({field:'Authorization header',value});
  switch(provider) {
    case 'cloudflare':return at(monitoring(id),{field:'Secret',value:key},'In Cloudflare, open Notifications, Destinations, and create a webhook. Paste url into URL and the secret into Secret, save, then select the webhook on each notification policy.');
    case 'sns':return at(snsPath(id,key),null,'In Amazon SNS, open the topic and create a subscription: protocol HTTPS, endpoint url, raw message delivery off. Oncall confirms the subscription by itself. Then select the topic as the action of each CloudWatch alarm, for ALARM and for OK.');
    case 'pagerduty':return at('/v2/enqueue',{field:'routing_key in the request body',value:key},'In the tool that sends PagerDuty events, replace the PagerDuty events address with url and the integration key with the secret.');
    case 'opsgenie':return at('/v2/alerts',header('GenieKey '+key),'In the tool that sends Opsgenie alerts, replace the Opsgenie address with url and the API key with the part of the secret after GenieKey.');
    case 'splunk':return at('/integrations/generic/20131114/alert/'+encodeURIComponent(key)+'/oncall',null,'In the tool that sends to Splunk On-Call, replace the REST endpoint with url.');
    case 'alertmanager':return at(monitoring(id),header('Bearer '+key),'In Alertmanager, add a webhook_configs receiver with url, send_resolved: true, max_alerts: 0 and the key after Bearer as the bearer credentials of http_config.');
    case 'grafana':return at(monitoring(id),header('Bearer '+key),'In Grafana, add a Webhook contact point with url, Authorization scheme Bearer and the key after Bearer as its credentials. Set Max alerts to 0 and leave resolved messages on.');
    case 'datadog':return at(monitoring(id),header('Bearer '+key),'In Datadog, add a webhook with url, the secret as its Authorization header in Custom headers and the payload from the Oncall monitoring guide.');
    case 'pingdom':return at(monitoring(id)+'?key='+encodeURIComponent(key),null,'In Pingdom, add a webhook with url under Integrations and select it on each check.');
  }
}
