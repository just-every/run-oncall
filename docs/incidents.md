# Incidents and alerts

When something breaks, Oncall gives the people on call one shared place to coordinate: the incident, its runbook, every decision on its timeline and the follow-ups afterwards.

## Services first

Under **Services**, an admin adds each system your team owns with **Service name**, **Environment**, **Service owner** and its **Runbook steps (one per line)**. You can also keep a link to the service in your existing pager.

## Declare an incident

On **Incidents**, press **Declare incident** and give it an **Incident title**, the **Service** and a **Severity** (critical, warning or info). Open **More options** to name responders, choose an incident type, page urgency or priority, and write the **Customer impact and current evidence**. Viewers can read incidents but not declare them.

The service's runbook is copied into the incident when you declare it. Editing the service later never rewrites the instructions an incident started with.

## Work the incident

- **Runbook checklist**: tick each step as it is done.
- **Evidence and decisions**: the timeline. Every change and every **Add timeline note** is kept in order with who made it. Nothing is edited or deleted afterwards.
- **Lead and Assignee**: the Lead directs the response team; the Assignee owns the incident work. Choose either person in the incident header. **Acknowledge** makes you the Assignee and keeps the chosen Lead. If the Lead is unassigned, you become Lead too. Role changes appear in plain words on the timeline.
- **Current response**: **Record transition** moves the incident on. Declared becomes acknowledged, then mitigating or recovered, then resolved. Recovered needs evidence. Resolved needs the incident to have recovered first and a sentence on what happened. When every linked monitoring alert has reported its own recovery, that report is the evidence: the incident says which source reported it and when, and **Mark recovered** needs nothing else. Without such a report, or when the same alert fails again or you moved the incident back to mitigating, Oncall asks for a recovery evidence link: a web address that shows it works again, such as a dashboard. Without one, use the address of the recovered alert in Oncall.
- **Follow-up owners**: give each improvement action an owner and a due date. Completing one needs an evidence link.

If two people change the same incident at once, the second change is refused with a clear message instead of overwriting the first. Reload, then try again.

## Reviews

When an incident is resolved, **Reviews** keeps its postincident review (impact, contributing factors, response lessons and what to verify next) beside its open follow-ups.

## Alerts and events

**Alerts** collects signals from your own monitoring. An admin adds an **Events API** source under **Settings → Integrations**, scoped to a service. That key can only send signals: it cannot read anything in Oncall.

Signals are kept as they arrive, and repeats of the same alert are grouped. An alert never declares an incident on its own: a responder decides, with **Declare incident from alert**. If the service [pages once for an outage](paging.md#one-page-for-an-outage), the incident takes the other open alerts of that outage with it, and one that opens later joins it.

The link in a page opens the alert. Press **Acknowledge** there to take it. Nobody further down the escalation is paged, and the alert shows who acknowledged it and when. It needs no incident. When the alert already belongs to a declared incident, the same button acknowledges that incident.

## Send an alert event

This release accepts scoped alert intake on the local app or your hosted HTTPS app. Accepting an event records it. When [paging](paging.md) is configured, a new alert also pages the person on call under their own notification rules, on the next scheduled minute; without a mail sender or text relay, and on your own computer, nobody is messaged. Open **Settings → Integrations** as an administrator. Choose **Add integration** when sources already exist, then **Events API**. Enter **Name**, choose **Service** when there is more than one, select **Authentication** (**Bearer token** or **HMAC signature**) and press **Create source**. The confirmation has the **Private key**, ingress URL and a runnable sample request. Oncall makes the last part of the URL from the name, for example `Checkout-monitoring`, and adds a number when the name is already in use. On the source page, **Show key** lets a current administrator view and copy the same key again; each view is audited before it is returned. Other roles cannot reveal it. Key values stay out of audit, ordinary reads and archives. Older digest-only keys require one explicit rotation before readback is available. The source’s **Source actions → Rotate key → Rotate key now** replaces the credential; copy the replacement when shown. **Revoke key → Revoke key now** ends admission. Source credentials are excluded from archives and cannot read workspace data or act as a person.

Send `POST /api/ingress/SOURCE` with a JSON object, at most 65,536 bytes (64 KiB). Replace `SOURCE` with the URL-encoded Source ID. The exact body keys are:

| JSON key | Required value |
| --- | --- |
| `source` | Source ID or the displayed name on that source’s Settings → Integrations page; nonblank string, max 100 characters. Names are accepted only for the source in the URL and stored under its existing ID, so old senders and retries keep working. |
| `eventId` | Unique event identity within this source; nonblank string, max 200 characters. Use a new ID for each observation, including recovery. |
| `service` | Omit this field for a source linked to one service, as in the sample below. To select a service for a credential scoped to several services, provide its authorized internal ID (up to 100 characters). |
| `environment` | Exact environment recorded on that service, such as `production`; nonblank string, max 100 characters. |
| `key` | Deduplication key for the alert, scoped to source/service/environment; nonblank string, max 200 characters. The field is exactly `key`. |
| `generation` | Lifecycle identity, shared by a trigger and its recovery; nonblank string, max 100 characters. Use a new generation when the alert fires again after recovery; a trigger that repeats a recovered generation is stored, reopens nothing and pages nobody. When a person closed the alert or resolved its incident before any recovery, the next trigger opens a new alert with ` [again 2]` after the generation, and pages. Keep sending your own generation; its recovery closes the newest one. A recovery with an old generation is refused with `409` while a newer one is open. |
| `intent` | Exactly `trigger` or `recover`. |
| `severity` | Exactly `critical`, `warning` or `info`, including on recovery events. |
| `title` | Nonblank string, max 300 characters, including on recovery events. |
| `observedAt` | Valid timestamp; use ISO 8601 UTC, for example `2026-10-15T07:00:00.000Z`. Stored in canonical UTC form. |
| `evidence` | Optional HTTP(S) URL, max 2,000 characters; omit it or use `""` when there is no link. It must be absolute. On a trigger a wrong link is dropped and the alert is kept; on a recovery it is refused. |

A recovery that Oncall can read but that has a wrong field gets `400`. The answer names the field and its right form, nothing changes and nobody is paged. Correct it and send it again. A trigger with a wrong field still pages, as an incomplete-intake alert.

Text values are trimmed; their limits apply before trimming. Unknown fields are discarded, so include all context you need in these supported fields.

For credentials scoped to several services, find the service ID at the end of the address of **Settings → Services → the service**, or in the `services` list returned by `/api/state` in a signed-in browser.

For a source configured as **Bearer token**, set `ONCALL_ORIGIN` to your hosted HTTPS app origin or the local app's printed origin, `ONCALL_SOURCE_ID` to the last part of the sample URL, `ONCALL_SOURCE_NAME` to the name on the source page and `ONCALL_SOURCE_KEY` to the private credential in your shell. For a source linked to one service in `production`:

```sh
curl --fail-with-body "${ONCALL_ORIGIN}/api/ingress/${ONCALL_SOURCE_ID}" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer ${ONCALL_SOURCE_KEY}" \
  --data-binary @- <<JSON
{
  "source": "${ONCALL_SOURCE_NAME}",
  "eventId": "checkout-latency-001-trigger",
  "environment": "production",
  "key": "checkout-latency",
  "generation": "checkout-latency-001",
  "intent": "trigger",
  "severity": "warning",
  "title": "Checkout latency above 2 seconds",
  "observedAt": "2026-10-15T07:00:00.000Z",
  "evidence": ""
}
JSON
```

Use the actual observation time for your own signal. To recover it, send the same `source`, `environment`, `key` and `generation` with `intent: "recover"`, a new `eventId` and the recovery observation time. Keep the same `service` if you supplied one. Recovery closes only that lifecycle and never resolves an incident. Recovery arriving before its trigger keeps that generation recovered; reopening requires a new generation.

For **HMAC signature** mode, replace the bearer header with `x-oncall-timestamp` (decimal Unix seconds within five minutes of the server's clock) and `x-oncall-signature` (lowercase hexadecimal HMAC-SHA256 using the source key over `timestamp + "." + exact request body`). Sign the same UTF-8 bytes you send, including any whitespace or trailing newline. A bearer token does not authenticate a source configured for HMAC.

A new event returns **201**; an identical retry of the same `source` + `eventId` returns the original receipt with **200** and `duplicate: true`. Changed normalized content under that identity returns **409**. Successful receipts contain only `duplicate`, `id`, `eventId`, `service`, `observedAt` and `acceptedAt`; they prove storage, not paging or delivery. A mismatched environment returns **400**. When only `evidence` is unusable, such as a relative path, the event is accepted without the link and the answer adds `evidenceOmitted` with the reason; send the corrected link under a new `eventId` with the same `key` and `generation`. Any other missing or invalid field returns **202** with `truncation: true` and opens a high-urgency incomplete-intake alert that can page, so check for it. Other refusals are invalid credentials **401**, an unauthorized service **403**, an oversized body **413**, and the 10,000-event capacity limit **429**. Do not retry a changed event under an already used ID. The 10,000-receipt count is a local limit; it becomes a hosted capacity only under OC-073.

## Routing and replay

**Routing** holds the rules that say who owns a signal: for a service and severity, route it to an owner, or suppress it with a reason. A rule for a specific severity wins over one for all severities, and every change is a new version. Suppression never deletes the signal.

**Historical vs proposed replay** compares how past signals were routed with how today's rules would route them. It only reads: nothing is created or sent. The **Event JSON array** accepts up to 200 objects with the signal keys above; it starts with recent accepted events. Results show the historical and proposed action, responder name, reason and policy version for each event. Historical names come from the saved snapshot.

## Triage a response queue

Incidents supports search across the title, declaration summary, notes, service and linked alert deduplication keys. Expand **Filter and sort incidents** for lifecycle, severity, urgency, priority, service, assignee and created/updated time ranges. The start is inclusive and the end is exclusive; browser time inputs use your local zone. **Assigned to me** refers to the response assignee, independently of the commander. Older incidents use their commander until an explicit assignment is made. Unset urgency is shown as high for critical incidents and low otherwise; changing severity preserves the current urgency. These coordination labels do not activate paging.

Filters live in the URL and survive reload, sharing and browser back/forward. Save up to 20 personal views. `GET /api/triage` accepts `q`, `status`, `severity`, `urgency`, `priority`, `service`, `assignee`, `mine=true`, `createdAfter`, `createdBefore`, `updatedAfter`, `updatedBefore` and `sort=created|updated|urgency|priority`. API timestamps include a timezone. `limit` is 1–100 and `nextCursor` continues a stable workspace snapshot; a concurrent change refuses the cursor with 409 so the caller can reload. These APIs require a current member session and follow the current workspace-wide access model. Team-private triage and alert-only bulk actions are not implemented.

Select up to 500 incidents individually, or select all matching after the displayed count (at most 1,000). Bulk acknowledge, reassign, priority, urgency and resolution return a result for every incident. A stale revision or refused state does not roll back other items. Resolution requires a summary, and a recovery evidence URL for every selected declared incident whose monitoring sources have not reported recovery; this is an attributed human attestation. Leave the URL empty to use the reported recoveries; an incident without one is then refused. Open follow-ups remain. Snooze, merge and mobile/chat bulk flows are not implemented.

`POST /api/triage/bulk` accepts an `operationId`, `action`, `items: [{id, revision}]`, and `reason`; resolution also requires `evidence` unless the incident's sources reported its recovery, reassignment uses `member` (or null), and the label actions use `priority` or `urgency`. Each item commits independently with current authority and the selected revision. The server processes a small bounded portion per request and returns cumulative `results`, `remaining` and `interrupted`; while `remaining` is positive and `interrupted` is false, continue with the exact same request and operation ID. The web interface does this as one action. An interrupted operation stays visible and resumes only when explicitly submitted again. This keeps each invocation within [D1’s query limits](https://developers.cloudflare.com/d1/platform/limits/). Keep and replay the same operation ID and exact content after an interrupted request: previously committed results are returned without another change. Reusing the identity with different content conflicts. For `allMatching: true`, include the query, `confirmedCount`, `workspaceRevision` and the complete matching item/revision list. The current count and snapshot must still match on first admission. Storage remains bounded by the installation's documented workspace profile; capacity failures are explicit per-item outcomes.

The response ownership section assigns/transfers commander, scribe, communications and assignee to active responders, or leaves a role explicitly unassigned. These incident responsibilities never grant administrator or responder permissions. Every role/priority/urgency/severity change is saved against the incident revision you saw. Each has an optional reason field that is kept in the timeline; lowering urgency from high to low asks for a reason before it saves. The timeline retains previous/new ownership, actor and bulk operation ID. Native archive/checkpoint and portable export include saved views, bulk outcomes and these response fields; restoring them does not start paging. The additive migration leaves held incident JSON and historical ordering unchanged.

## Email alerts and source recovery

**Settings → Integrations → Add integration → Email** (or **Email** directly when the source list is empty) creates a service-scoped address with a versioned mode and trigger/resolve rules. [Set up Cloudflare Email Routing and email modes](compatible-intake.md#integration-email). Email intake is off until `INBOUND_EMAIL_DOMAIN` is configured. The private address is intake authority; the From address grants no account authority.

Repeated subject-mode failures append to one derived generation and one recorded obligation. A custom `FAILED: (\S+)` trigger and `OK: (\S+)` resolve can both capture group 1: `FAILED: nightly-db` and `OK: nightly-db` act on the same key; `nightly-web` stays separate. Activity explains each mode, rule version, extracted key and outcome. Recovery says **stopped by source recovery** with its email receipt, and stops pages that have not gone out yet. A declared incident remains open for the responder's recovery evidence and resolution summary.

For native Events API HMAC requests, save your JSON as `event.json`, export the scoped source key privately as `ONCALL_SOURCE_KEY` (with `ONCALL_ORIGIN` and `ONCALL_SOURCE_ID` set as above), and sign the exact bytes sent. This uses curl, OpenSSL and standard shell tools on macOS, Linux or WSL; no global Node is needed. Check `curl --version` and `openssl version` first:

```sh
ONCALL_TIMESTAMP=$(date +%s)
ONCALL_SIGNATURE=$(
  { printf '%s.' "$ONCALL_TIMESTAMP"; cat event.json; } |
    openssl dgst -sha256 -hmac "${ONCALL_SOURCE_KEY:?Set ONCALL_SOURCE_KEY privately first}" -binary |
    od -An -v -tx1 | tr -d ' \n'
)
curl --fail-with-body "${ONCALL_ORIGIN}/api/ingress/${ONCALL_SOURCE_ID}" \
  -H 'Content-Type: application/json' \
  -H "x-oncall-timestamp: ${ONCALL_TIMESTAMP}" \
  -H "x-oncall-signature: ${ONCALL_SIGNATURE}" \
  --data-binary @event.json
```

The timestamp must be within five minutes. Rotate or revoke the source under **Settings → Integrations → your source → Source actions**; a rotated-out signature or bearer key stops working immediately. The stable `source` + `eventId` retry identity and explicit native `generation` differ from email's Message-ID retry identity and derived generations. Native JSON parsing and retained incomplete evidence are bounded to 64 KiB; authenticated oversized or unparseable input returns 202 with `truncation: true` and a high-urgency incomplete receipt. The prefix is stored as base64 bytes and never trusted as a structured event. A sole-service key uses that service; a multi-service key records unrouted custody and an administrator notice. Native routed keys use their published catch-all. Each HTTP service or routed key defaults to 600 authenticated requests and 120 newly admitted events per rolling minute. Rotation preserves usage; duplicate requests still count, while an existing event retry and further observations grouped into an existing generation use no new-event slot. Throttling precedes any grouped custody change. See [key allowance accounting](routed-intake.md#per-key-allowances). The 10,000-event/receipt and workspace capacities are separate storage bounds. Email keeps its own 60-new-receipt allowance. A receipt confirms stored coordination state, never provider delivery or paging. The 10,000-receipt count is a local limit; it becomes a hosted capacity only under OC-073.

A service’s versioned response policy defaults to alert-only and silent recovery. Administrators can select automatic incident declaration by urgency, severity or the matched service orchestration policy. Each generation keeps its response decision. Native, compatible, monitoring and email recovery stop that generation’s recorded obligation with the recovery receipt, without a human summary. The obligation itself messages nobody. Pages belong to the alert's own [notification run](paging.md): recovery stops the ones that have not gone out and cannot recall one already accepted. A recovered-notice policy records a non-automatic obligation labelled “no sender until OC-026”; it does not invent notified recipients. A declared incident stays open when all linked alerts recover, marked “all alerts recovered — awaiting resolution”, with a non-automatic commander reminder labelled “no timer until OC-027”. Its human resolution still requires summary and evidence. An unrouted incomplete alert can be declared manually only after a human explicitly selects a service within the key’s scope. These policies, receipts and reminders remain historical through inactive archive and checkpoint recovery; they restore no credentials or resumed sends.

Incident workflows retain the target ID when related incidents merge; source IDs become aliases, and their original roles, runbooks, checklists and timelines remain visible with who merged, when and why. Open follow-ups keep their original source custody and remain editable from the target’s retained-source panel, without duplicating a remediation obligation. Splitting selected alert groups creates a separate incident in the same response state and records both sides of the decision. Each declaration keeps its service template version, severity wording, impact prompt, incident type and response checklist. Publishing a new version leaves existing incidents unchanged. All versions and item changes are retained within the workspace storage limit.

### Delegate alert grouping

As an administrator, open **Settings → Services → select the service → Alert grouping delegation**. Choose **Delegate alert grouping**. Enter the ID of an admitted agent you sponsor, or choose your service account. Use an agent ID only. The agent needs both `incidents:read` and `grouping:write`. For a new local client, choose **Correct alert grouping through MCP**. Existing clients and grants receive no grouping permission automatically.

By default, a source must have 1–200 alerts to merge. To include manually declared incidents with no alerts and sources with more than 200 alerts, check **Allow whole incident merges**. Select **Authorize grouping**. This allows the agent to move the entire reviewed source into one open incident in the same service. Split still requires 1–200 selected alerts. Earlier designations keep their limits. To opt in or narrow access, authorize a new choice, even for the same agent.

Only one designation is current per service. **Change grouping agent** replaces it. **Withdraw grouping access** ends it immediately. Withdrawing access, revoking the client, removing the administrator's authority or restoring a checkpoint requires a fresh designation for future changes. Older pending requests cannot use a replacement designation. Read both timelines before correcting a grouping. An authorized person can still merge or split manually. A [compensating change](agents.md#correct-alert-grouping) keeps the original decision and reason visible.

To stop whole merges on the same store, withdraw the designation or replace it with the option cleared. Review pending work and reconcile committed receipts before resuming. For a code rollback after opt-in, keep the readers for the new designation history and disable new whole grants and writes in a compatible patch. Earlier validators can reject the new audit field. Preserve both stores, approvals, aliases and prior deliveries. Never rewind records or resend deliveries.

### Delegate template publication

As a current administrator, open **Settings → Services → select the service → Incident template → Delegate template publication**. Enter the ID of an admitted agent you sponsor, or select your active service account with **Incident templates → Read and change** for this service. Never enter a credential. Choose **Authorize publisher**. This designates one publisher for this service. It works even before the first template exists. [The agent guide](agents.md#publish-a-template-for-future-incidents) explains reading the current version and publishing under company policy.

Use **Change template publisher** to replace the agent or **Withdraw template access** to stop future edits. Administrators can still publish manually. Template history keeps earlier versions, authors and sponsors. To undo a definition while keeping the store, publish the desired earlier contents as a new version with a reason. Existing incidents keep the version they captured. Native, checkpoint and portable restores retain history and clear the designation. Authorize again only after reviewing the restored service and policy.

Publication and checklist progress have separate grants. Leading an incident or recording progress grants no access to future templates. Publication runs no instructions and sends no pages.

### Delegate response checklist updates

The current **Lead** (incident commander) controls the response checklist. Open **Runbook → Delegate checklist updates** and choose an agent you sponsor. Use the ID of an agent already admitted here or an active service account with incident write access for this service. Never enter a credential.

Choose the scope under **Applies to**, then select **Delegate updates**.

- **This incident only** is the default. You can name a different agent here or withdraw access just for this incident. Either decision takes priority over a continuing choice, even if you later change that choice.
- **Continue when I lead** applies to eligible open checklists you lead on the named service and new incidents there when you take first command. An administrator can also set this for their own command under **Settings → Services → select the service → Continuing checklist delegation**. A choice on one service never covers another service, a mixed-service merge or a split.

You can always record progress yourself while leading. **Withdraw continuing delegation** in Runbook or the service settings stops that choice across open and future incidents. Separate incident choices stay in place. Use **Withdraw for this incident** or **Withdraw delegation** to keep a single incident human-only. Withdrawal preserves progress and history.

Changing the lead or losing command when a snooze or acknowledgment timeout expires ends access on that incident. Taking command back does not revive it. Make a fresh choice if needed. Native, checkpoint and portable restores keep the history and require fresh delegation.

Each [agent update](agents.md#record-response-checklist-progress) records the agent, sponsoring lead and any approvers. It runs no step, sends no page, supplies no recovery evidence and cannot accept a follow-up.

### Page the person on call

Use this when you know something is wrong and no check has said so. Declaring an incident messages nobody. To reach a person, open the declared incident and choose **Page who is on call**, or tick **Page who is on call now** when you declare it. An agent calls [`oncall.incidents.page`](agents.md#page-the-person-on-call).

The page follows the service's saved rota and escalation, like an alert. It uses the same mail and text sender, notification rules, urgency rules and limits. It asks at high urgency unless the incident is set to low. The primary is messaged first. If nobody acknowledges the incident, the next saved step goes to the backup. The message links to the incident. Acknowledging the incident stops anything not yet sent.

The page tells you what happened. It names who is being paged and when the backup follows, or says why nobody is: no one is on call, nobody can be reached, no sender is configured, or a coordination rule is holding notifications. In those cases nothing is kept that could send later. Asking twice sends once. If a page reached somebody and ended unanswered, Oncall does not start it again; contact the person directly.

A page is kept as an alert linked to the incident, with source `page:incident`. It is not counted as an open alert and is not evidence that the service recovered. A restored archive keeps the record and never sends it.

### Internal status and recorded obligations

The Internal status panel models a business service with an owning-team label, supporting technical services and an active responder/admin as communications owner. Server writes derive operational, degraded or major-outage status from open supporting incidents and, when enabled, high-urgency alerts, including direct technical dependencies. The communications owner or an admin may set a separate, reasoned override or clear it. Explicitly subscribed users receive a recorded impact obligation containing only the business-service name and derived status, with no raw alert text; its chosen channel is a setting, and it has no sender or automatic delivery. No approved internal-update source exists yet. These records remain internal, never publish to Lamp, and restore inactive with stopped notice records and no restored authority. Team/channel/email-list subscriptions, private teams, mobile and actual email/push/chat delivery remain gaps.

Manual pages in the incident form record the creator, urgency, optional priority and description, and named responders or an existing escalation policy. Each intended target is a recorded obligation that messages nobody by itself. To send a message, [page the person on call](#page-the-person-on-call). The service's versioned user-assignment setting defaults to escalation to its own policy after ten minutes; repeat and escalation are recorded settings only. A missing policy remains an operator-visible gap. Responders and admins can request users or policies on an open incident; each request is accepted or declined independently, without acknowledging the primary incident. Declines record a requester notice, and resolution or the requester's cancellation ends pending work. Viewers and stakeholders cannot create pages or requests. Named users and policies on a manual page are recorded only: a page goes to whoever the service's own rota and escalation select. Mobile, chat, team permissions and standby remain unavailable.

Manual-page refresh receipts retain only an incident ID and return its current authorized state. These local receipts do not transfer in an archive or checkpoint; the incident retains its operation identity. Restored active manual obligations and pending responder requests are held without sender authority, while completed outcomes remain unchanged.

An acknowledged incident can be snoozed for 1–1,440 minutes in the incident panel, `/api/command`, or the scoped OC-053 incident API. The server stores an absolute due time and attributed history. Admins version each service’s acknowledgment timeout (0 means off; otherwise 1–1,440 minutes), which starts on the next acknowledgment. Snooze replaces that timeout. The scheduled handler re-triggers once and records a non-automatic obligation for current coverage. It messages nobody, even when paging is configured. Missing coverage is an operator-visible failure. Resolution, source recovery and explicit cancellation end pending deadlines. Restored deadlines remain held and never resume automatically. Escalation, delivery, measured lateness and standby remain separate gaps.

### Recorded coordination workflows

For up to 25 selected service-bound alerts, choose **Declare incidents and record notifications** in bulk actions. Compare the ordered steps without durable or permanent-audit writes, then apply. Each declaration copies the current service template and checklist; its copy stays frozen. The next step records an OC-068 responder obligation with no sender, automatic action or paging delivery.

Each invocation commits at most two steps. Reload to inspect saved progress and explicitly resume as the current author. Completed and refused steps are retained; stale incident/alert state refuses. A failed audit rolls back the step and progress while retaining an interrupted/uncertain execution outcome. Recipient erasure removes the saved plan and its local copies and fences its identity against restore or reuse. Broader workflows and generalized severity transformations remain unproved.
