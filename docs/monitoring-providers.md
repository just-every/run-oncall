# Monitoring provider receivers

Oncall receives authenticated Prometheus Alertmanager, Grafana unified alerting, Datadog, Cloudflare Notifications, Pingdom and Sentry webhooks. Each source binds to one service or to a routed key. Adding a source leaves your paging settings unchanged. To page by email, configure the installation’s mail sender, assign the responder on the service rota and save a matching [email notification rule](paging.md). For an owner-only relay, use the installation owner and their verified address. Critical triggers normally use high urgency. Check the scheduled delivery result under **Who this alert goes to** and confirm receipt independently. Keep your existing pager until you have verified delivery and recovery.

## Configure Alertmanager, Grafana or Datadog

As an administrator, open **Settings → Integrations**. Choose **Add integration** when sources already exist, then **Alertmanager**, **Grafana** or **Datadog**. Enter **Name**, choose **Service** when there is more than one, then press **Create source**. Copy the generated **Private key** into your provider or use **Show key** as an administrator later. Choose **Open source** to inspect the source and its **Provider setup** reference. Send to `https://YOUR_ONCALL_HOST/api/monitoring/SOURCE_ID` with `Authorization: Bearer YOUR_PRIVATE_KEY` and JSON content type. The provider and service binding remain fixed; use the source’s **Source actions → Rotate key → Rotate key now** to replace its key. **Revoke key → Revoke key now** ends admission on the next request. Archives exclude credentials and restore sources inactive.

For several services, create a routed integration key under **Routing → Add routed key**, choose the monitoring provider and allowed services, then publish rules. Alertmanager and Grafana rules can read each alert’s `labels.*` and `annotations.*`, plus `commonLabels.*` and `groupLabels.*`. Datadog rules can read `tags.team` from `team:payments` tags. Rule selection precedes per-service identity and coordination policy; a record-unrouted catch-all retains unmatched evidence for review.

On the source page, expand **Send a test event** and choose **Send test event** to submit a real local request to this receiver. Its response proves local admission with that credential. External sender acceptance requires the provider’s own test/send door and an actual firing and recovery rule; it is not inferred from this check.

## Direct notifications

In **Settings → Integrations**, create one source per destination and choose its service. Give each a distinct name and key, even for two destinations at the same provider. For several services, use **Routing → Add routed key**, select the services and publish rules before enabling the sender. Your company's agent can make the Cloudflare or Pingdom address for one service and [give it to you to paste](agents.md#connect-a-service-that-already-sends-alerts). Leave sensitive data out of check, policy and rule names. Oncall keeps bounded names and selected identifiers for routing and receipts. It discards descriptions, check parameters and exception bodies.

These three receivers require complete JSON at the displayed HTTPS endpoint. They return 202 for admitted events, including repeats and unrouted receipts. Check the receipt and destination alert before relying on the route. A recognized setup test returns 200 with no alert. Invalid input, unsupported shapes and failed authentication return an error and create no alert. A provider can time out or miss a transition. Keep your existing pager until you verify each route and its recovery behavior independently.

### Cloudflare Notifications

Create a [generic webhook](https://developers.cloudflare.com/notifications/get-started/configure-webhooks/) with the displayed URL and the Oncall key in **Secret**. Select it on the relevant policies. Webhooks are available on all plans. Confirm the specific notification type is available and the endpoint resolves publicly on port 443.

Oncall checks the Cloudflare secret header and accepts [generic notifications](https://developers.cloudflare.com/notifications/reference/webhook-payload-schema/) with a name, text, data object, Unix time, alert type and correlation ID. A start opens or updates that correlation and an explicit end recovers it. Route on `alert_type` or the optional `policy_id`. Text-only alerts and notifications missing correlation or state are unsupported. The documented greeting is a setup test. Without an end event, follow up manually.

### Pingdom

Under [Integrations](https://documentation.solarwinds.com/en/success_center/pingdom/content/topics/webhooks-or-slack-integration.htm), add a webhook. Replace the template’s key placeholder with the Oncall private key, then select that integration on each check. This URL authorizes delivery. Keep it out of logs, tickets and screenshots. Use only where query strings can be omitted from access logs.

Use [state changes](https://www.pingdom.com/resources/webhooks/), one per request. Uptime checks use UP and DOWN. Transactions use SUCCESS and FAILING. Route on `check_type` or `check_id`. Each failure starts or updates the open outage for that check. The reverse transition recovers it. Older unseen changes are refused. Empty-probe transaction tests are refused. There is no outage ID, so a missed recovery can join consecutive outages. Check the timeline manually after a delivery gap. BeepManager and bundled alerts are unsupported.

### Sentry

Create an [internal integration](https://docs.sentry.io/integrations/integration-platform/internal-integration/) per source using the URL shown on the form. Keep the form open. Enable alert rule actions, enter the integration’s **Client Secret** in Oncall, then select the action in the intended rules. No API token is required. Confirm access to the integration and rule type. Sentry [signs the exact request bytes](https://docs.sentry.io/integrations/integration-platform/webhooks/) and expects a response within one second.

- [Issue alerts](https://docs.sentry.io/integrations/integration-platform/webhooks/issue-alerts/) send triggered events only. Different events on one issue update one alert. Track resolution manually. Ordinary issue subscriptions are unsupported.
- [Metric alerts](https://docs.sentry.io/integrations/integration-platform/webhooks/metric-alerts/) use warning, critical and resolved. Each distinct action on a metric incident is recorded once. Only resolved recovers it. When no close time is supplied the source time shown is the incident start.

Route on `resource` (`event_alert` or `metric_alert`), `issue_id` or `rule_id`. Replacing a Sentry secret requires the new value from Sentry. It cannot be read back here.

### Stop a receiver

Revoke the key in **Source actions** or the routed key’s controls. Remove the destination or action from the provider’s policies, checks or rules. Review outstanding alerts separately. Revocation keeps history and does not recover alerts or resolve incidents.

## Prometheus Alertmanager

Use a `webhook_configs` receiver with `send_resolved: true`, `max_alerts: 0` and bearer authorization in `http_config`. Keep the default version 4 webhook JSON. Oncall splits `alerts[]` into one event per alert, using each alert’s own `status`, `fingerprint` and `startsAt`. It retains bounded labels, annotations, diagnostic links and envelope provenance. A firing alert’s estimated `endsAt` does not prove recovery.

Fingerprint identifies the alert; source start time identifies its generation. Retry and group reordering reuse the same receipt. When a person closed the alert or resolved its incident and the same notification comes again, it opens a new alert with ` [again 2]` after its generation, and pages. Changed annotations or values create another observation of the same generation. Recovery before trigger leaves a recovered tombstone, and a delayed recovery for an old start time never closes a newer outage. Source recovery never resolves a human incident.

Use `amtool alert add` or the real monitoring rule to exercise the notification pipeline, then verify firing and resolved receipts in Oncall. [Alertmanager configuration](https://prometheus.io/docs/alerting/latest/configuration/#webhook_config) and [notification field semantics](https://prometheus.io/docs/alerting/latest/notifications/) describe the provider protocol.

## Grafana unified alerting

Create a Webhook contact point with the receiver URL and bearer Authorization. Use its default version 1 JSON, **Max Alerts = 0**, and leave **Disable resolved message** off. Alert identity includes `orgId`, fingerprint and source start time. Each alert’s own status controls trigger/recovery; a mixed group can include resolved members while its envelope remains firing. Values and dashboard/panel/silence links are bounded, stored as text and never fetched.

Use **Test → Send test notification**, then fire and recover a real alert rule. Bearer authentication is always required. Administrators can additionally configure **Grafana signature check** for a local Grafana integration, including a routed key. Generate or enter a secret, copy it to Grafana’s HMAC Signature setting, then save. It is shown only before saving, sealed with installation-local AES-GCM, never returned or exported, and removed with the local bearer on revoke or restore. Saving again rotates it immediately; stale revisions are refused. Disabling the setting explicitly returns to bearer-only authentication.

Protocol assumption **unverified against a live Grafana sender**: `X-Grafana-Alerting-Signature` is hex HMAC-SHA256 of the exact body. If `X-Grafana-Alerting-Timestamp` is present, the signed string is `timestamp + ":" + body`, with epoch seconds within five minutes. Without that optional header the raw body is signed and no delivery-freshness claim is made. A configured secret makes a missing or mismatched signature a named 401 rejection; an invalid/stale timestamp is a separate named 401 rejection. Rejections retain diagnostics without alerts. Verification streams the complete body before bounded parsing, including oversized input. Signature rotation is fenced again at admission commit. The local receiver check must also supply a signing secret when configured. The dated real-provider test/send and firing/recovery journeys for Datadog, Alertmanager and Grafana remain gaps; Datadog requires an owner account and a provider-reachable deployment. See [Grafana’s webhook schema and authentication](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/).

## Datadog webhooks

Configure a webhook with the receiver URL, JSON content type and the bearer Authorization header. Use an explicit JSON template mapping these fields to Datadog’s documented variables:

| JSON field | Datadog variable |
| --- | --- |
| `id` | `$ID` |
| `alert_id` | `$ALERT_ID` |
| `alert_cycle_key` | `$ALERT_CYCLE_KEY` |
| `alert_scope` | `$ALERT_SCOPE` (empty for an ungrouped monitor) |
| `alert_transition` | `$ALERT_TRANSITION` |
| `date` | `$DATE` (Unix milliseconds) |
| `alert_type`, `alert_priority` | `$ALERT_TYPE`, `$ALERT_PRIORITY` |
| `tags` | `$TAGS` as comma-separated text |
| `title`, `body`, `link` | `$EVENT_TITLE`, `$TEXT_ONLY_MSG`, `$LINK` |

Use the provider’s JSON escaping/template controls for string values. A notification is one event; Datadog sends individual notifications for its monitor groups. Monitor plus scope identifies the alert, and the cycle key identifies its generation. Only the explicit `Recovered` transition recovers it. No-data and unknown transitions remain critical triggers; missing identity fields produce an incomplete-intake diagnostic rather than an invented cycle. Use **Test Notifications**, then fire and recover the real monitor. See [Datadog webhook variables and delivery behavior](https://docs.datadoghq.com/integrations/webhooks/).

## Incomplete input and custody

Monitoring receivers read up to **2 MiB** of structured JSON; incumbent-compatible endpoints read **512 KiB**. The transport is drained and SHA-256 hashed while only the bounded prefix is retained in memory. A 300 KiB group of 200 alerts is exercised locally with an owner-configured allowance large enough for all 200 new events. Storage capacity still applies to the complete installation; a request that would exceed it is explicitly refused without a partial commit.

For Alertmanager, Grafana and Datadog, authenticated oversized, malformed or upstream-truncated input retains complete readable alert members and a critical **Incomplete intake** record. Its evidence includes total bytes, SHA-256, a bounded readable-identity list, unread bytes and the number of omitted alerts, or **unknown** when it cannot be measured. A routed key sends the incomplete record to its catch-all, or retains it unrouted. The integration owner receives a durable internal audit notice. The response is `202` with a truncation flag. No raw body is saved, and long context has visible truncation/original-byte markers. Unauthenticated input creates no alert and leaves a bounded rejection diagnostic.

The incomplete record is coordination evidence. On a service it is a high-urgency alert, so it **pages like any other alert when [paging](paging.md) is configured**. No external notice goes to the integration owner. Native Events API input retains a 64 KiB parse/evidence bound; authenticated incomplete input keeps an exact base64 prefix and returns 202. HTTP service and routed keys default to 600 authenticated requests and 120 new events per rolling minute, with independent key-record accounting and actual-expiry Retry-After; see [allowances](routed-intake.md#per-key-allowances). Email keeps its separate 60-new-receipt allowance. Live provider sends, production paging, team privacy and reference-load capacity remain unproven or incomplete. Native and portable archives retain provider metadata, generations, routing and incomplete evidence, with all receiving credentials excluded.

Authenticated incomplete intake keeps a high-urgency alert even when a routed key records unmatched input in its unrouted queue. Readable members still follow the published routing rules. The queue alert records a user-targeted page obligation for the integration owner, while service alerts record their service-policy obligation. These records message nobody themselves. An alert without a service never pages; a service alert follows the service's [paging setup](paging.md). Alerts, evidence and obligations travel together through archive, checkpoint and portable recovery without credentials or resumed sends.
