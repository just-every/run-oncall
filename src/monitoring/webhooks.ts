import {fail, type State} from '../family/response-operations/domain';
import {isRecord, monitoringHash, monitoringSanitizer} from './sanitize';
import type {MonitoringEvent, WebhookProvider} from './types';

type Data = Record<string, unknown>;
type Notice = {
  identity: unknown[];
  generation: string;
  delivery: unknown[];
  title: string;
  observedAt: string;
  fields: Data;
  recover: boolean;
  warning?: boolean;
};

const invalid = (): never => fail('Unsupported or invalid monitoring notification');
const object = (v: unknown) => isRecord(v) ? v : invalid();
const name = (v: unknown) => typeof v === 'string' && v.trim() && v.length <= 512 ? v.trim() : invalid();
const id = (v: unknown) => typeof v === 'string' && /^[1-9]\d{0,24}$/.test(v) ? v : invalid();
const uuid = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v) ? v : invalid();
function epoch(v: unknown, fractional = false) {
  if (typeof v !== 'number' || !(v > 0 && v < 253402300800) || (!fractional && !Number.isInteger(v))) return invalid();
  return new Date(v * 1000).toISOString();
}

function cloudflare(body: Data): Notice {
  const {alert_event, alert_type, alert_correlation_id, ts} = body;
  if (alert_event !== 'ALERT_STATE_EVENT_START' && alert_event !== 'ALERT_STATE_EVENT_END') return invalid();
  const recover = alert_event === 'ALERT_STATE_EVENT_END';
  const type = name(alert_type);
  if (!/^[a-z0-9_]{1,128}$/.test(type)) return invalid();
  object(body.data);
  if (typeof body.text !== 'string' || !body.text.trim()) return invalid();
  const cloudflareId = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{32}$/i.test(value) ? value : uuid(value);
  const policy = body.policy_id === undefined ? undefined : cloudflareId(body.policy_id);
  const correlation = cloudflareId(alert_correlation_id);
  return {
    identity: [type, correlation], generation: correlation,
    delivery: [alert_event, ts], observedAt: epoch(ts), recover,
    title: name(body.name) + (recover ? ' ended' : ' started'),
    fields: {alert_type: type, alert_event, ...(policy ? {policy_id: policy} : {})},
  };
}

// My Pingdom's transaction tests can include a state transition but no probe data.
const emptyProbe = (probe: unknown) => !isRecord(probe) || !Object.keys(probe).length;
const uptimeTypes = ['HTTP','HTTP_CUSTOM','PORT_TCP','PING','DNS','UDP','SMTP','POP3','IMAP'];
function pingdom(body: Data): Notice {
  const {check_id, current_state, previous_state, state_changed_timestamp} = body;
  const type = name(body.check_type);
  if (typeof check_id !== 'number' || !Number.isSafeInteger(check_id) || check_id < 1 ||
      (type !== 'TRANSACTION' && !uptimeTypes.includes(type)) || body.description === 'test' ||
      (('first_probe' in body || 'second_probe' in body) && emptyProbe(body.first_probe) && emptyProbe(body.second_probe))) return invalid();
  const [up, down] = type === 'TRANSACTION' ? ['SUCCESS','FAILING'] : ['UP','DOWN'];
  const recover = current_state === up;
  if (recover ? previous_state !== down : current_state !== down || previous_state !== up) return invalid();
  const observedAt = epoch(state_changed_timestamp);
  return {
    identity: [type, check_id], generation: observedAt, delivery: [observedAt, current_state],
    observedAt, recover, title: name(body.check_name) + ' · ' + current_state,
    fields: {check_id: String(check_id), check_type: type, current_state},
  };
}

function sentry(body: Data, resource: string): Notice {
  const installation = uuid(object(body.installation).uuid);
  const data = object(body.data), action = body.action;
  if (resource === 'event_alert' && action === 'triggered') {
    const event = object(data.event), issue = id(event.issue_id);
    if (typeof event.event_id !== 'string' || !/^[0-9a-f]{32}$/i.test(event.event_id)) return invalid();
    return {
      identity: [resource, installation, issue], generation: issue, delivery: [event.event_id],
      title: name(data.triggered_rule) + ' · issue ' + issue, observedAt: epoch(event.timestamp, true),
      fields: {resource, issue_id: issue, action}, recover: false,
    };
  }
  if (resource !== 'metric_alert' || (action !== 'critical' && action !== 'warning' && action !== 'resolved')) return invalid();
  const metric = object(data.metric_alert), rule = object(metric.alert_rule), ruleId = id(rule.id);
  const generation = id(metric.id), recover = action === 'resolved';
  // Even a resolved notification can have a null date_closed. Never infer status from it.
  const start = metricTime(metric.date_started);
  const observedAt = recover && metric.date_closed != null ? metricTime(metric.date_closed) : start;
  if (observedAt < start) return invalid();
  return {
    identity: [resource, installation, ruleId], generation, delivery: [generation, action],
    title: name(rule.name) + ' · ' + action, observedAt,
    fields: {resource, rule_id: ruleId, action}, recover, warning: action === 'warning',
  };
}

function metricTime(timestamp: unknown) {
  if (typeof timestamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(timestamp) ||
      !Number.isFinite(Date.parse(timestamp)) || new Date(timestamp).toISOString().slice(0,19) !== timestamp.slice(0,19)) return invalid();
  return new Date(timestamp).toISOString();
}

export async function webhookEvent(provider: WebhookProvider, payload: unknown, resource: string, secret: string,
                                   state: State, source: string): Promise<MonitoringEvent> {
  const body = object(payload);
  const notice = provider === 'cloudflare' ? cloudflare(body) : provider === 'pingdom' ? pingdom(body) : sentry(body, resource);
  const key = provider + ':' + await monitoringHash(notice.identity);
  const eventId = provider + ':' + await monitoringHash([key, ...notice.delivery]);
  let generation = notice.generation;
  if (provider === 'pingdom') {
    // Pingdom provides transition time, but no outage ID. Keep one open generation
    // per check and reject older unseen transitions before they affect a later outage.
    const history = state.intakeReceipts?.filter(r => r.source === source && r.key === key && !r.routing?.readmission);
    const previous = history?.at(-1), repeat = history?.find(r => r.monitoring?.eventId === eventId);
    if (repeat) generation = repeat.monitoring!.sourceGeneration;
    else if (previous?.observedAt) {
      if (notice.observedAt <= previous.observedAt) fail('Out-of-order Pingdom transition');
      if (previous.action === 'trigger') generation = previous.monitoring!.sourceGeneration;
    }
  }
  const safe = monitoringSanitizer(secret);
  const details = safe.clean(notice.fields) as Data;
  const title = safe.bound(notice.title, 300);
  const severity = notice.warning ? 'warning' : 'critical';
  return {eventId, key, generation, intent: notice.recover ? 'recover' : 'trigger', severity, title,
    observedAt: notice.observedAt, details, links: [], routingInput: {...details, severity}, truncated: safe.truncated};
}
