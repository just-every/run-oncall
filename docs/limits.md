# What Oncall does not do

Oncall keeps your rota and your incident coordination. Some things it leaves to other tools on purpose, and it says so rather than pretending.

Start with the dated [US installation and dependency checklist](readiness.md#us-installation-and-dependency-checklist). It names the account, provider, native-device, standby and live-proof prerequisites and keeps unverified steps explicitly not done. Settings → Readiness shows the same read-only checklist beside this installation's release evidence.

## In a US emergency, call 911 directly

Oncall is not a 911 dispatch service. For a US emergency, **call 911** directly to reach US emergency services. Do not send the emergency to Oncall or wait for an Oncall alert, acknowledgment or responder.

## Paging alongside your existing pager

Paging is OFF by default. Your existing pager wakes people until you decide otherwise; every page of Oncall says for which services it is [still needed](paging.md#what-the-settings-report). With configured channels, saved notification rules can page the selected responder by email or the installation owner by text through the Business relay. Escalation uses the saved rule delays and policy. Voice calls, push notifications and independent standby are outside the available paging channels. See [Paging](paging.md).

## It does not decide for you

- An alert never declares an incident by itself; a responder does.
- A recovered alert never resolves an incident; resolving needs a person, a summary and recovery evidence. The recovery a monitoring source reported counts as that evidence.
- Coverage previews and the now-and-next view explain the schedule you configured. They are not proof that anyone was reached.

## It does not reach into your other accounts

Moving in from Opsgenie or PagerDuty reads schedules once, and only to read them. You can upload an export file you saved yourself; or give **Move in** a read-only key (or sign in to PagerDuty) and Oncall reads that account's schedules for that one import. The key stays in page and request memory and is never kept. Oncall changes nothing in those accounts and turns nothing on there. Imported schedules arrive paused for you to review. See [Move in from Opsgenie or PagerDuty](move-in.md) for exactly which rota shapes come across and which are named as differences.

## It does not call AI

Nothing you write in Oncall is sent to an AI model. Local development has no mail sender configured by default. Ordinary `/signin` email sign-in sends only through a configured remote mail provider with real credentials; the app does not capture mail or print sign-in tokens. The private `RER_OPEN` owner entry printed by `rer dev` needs no email delivery.

## Handoff exports stay unsent

On a normal installation with no approved response endpoint, incident coordination, handoff preparation and export make no outbound request. They create no paging receipt or production action and publish nothing to Lamp. An administrator-approved OC-053 response endpoint is a separate, explicitly authorized flow; it does not authorize AI calls, paging or publication.

The legacy incident draft remains explicitly review-required, including after someone reviews a separate authored handoff. Prepared copy cannot be exported until its exact copy and source versions have been reviewed. An eligible reviewed export is still unsent and not published; review grants no delivery authority. Evidence and impact source links retain their existing access checks: copying or exporting a link never grants its recipient access to private records.

## Hosted coordination keeps your existing pager

Run Oncall locally or host release 1 in your own Cloudflare account with `rer deploy`. It coordinates incidents alongside your existing pager. Paging is off by default and coordination can run without an independent standby. Hosted email-link sign-in requires a configured remote mail provider. See [Getting started](getting-started.md#host-for-your-team) for setup, deployment and removal. A local dry run does not establish hosted health or mail delivery.

## Availability and capacity are not guaranteed

There is no measured availability commitment for this release. A healthy web page or storage check does not prove that a responder can be reached. Independent standby is not built, and OC-064 reference-load capacity and paging timing remain unmeasured. Local intake limits and explicit refusals are storage safeguards, not measured paging capacity or an alternate delivery route. Keep your existing pager authoritative; if coordination is unavailable, use your team's existing incident communication process.

[Readiness](readiness.md) explains the current observations and their limits. Settings → Readiness shows the installed release identity and distinguishes local behavior from unproven live operation. Neither a local test nor a provider sandbox establishes live availability or authorizes cutover.

On Cloudflare, the Worker keeps an in-memory copy of workspace and paging records to reduce D1 reads. In a local V8 measurement it retained about 1.5 times the stored bytes. Rewriting the D1 read snapshot peaked at about 87 MB of heap above baseline with 90 days of history at 40 alerts per day. The Worker isolate limit is 128 MB. This was a local measurement and hosted memory use can vary.

## Regulated data needs agreements and validated controls

This release makes no HIPAA compliance or regulated-data suitability claim. Applicable regulated-data agreements and validated controls have not been established. Do not put protected health information or other regulated data into alerts, notes, runbooks or attachments. Use redacted incident descriptions and references that stay inside your separately authorized systems; a source link grants no access to those systems.

## What the dated evidence establishes

The [contract's field proof register](https://github.com/just-every/run-oncall/blob/main/CONTRACT.md#field-proof-register) records R-1 as passed on 2026-10-19 for a hosted coordination deployment, sign-in and removal, and R-2 as passed on 2026-10-21 for real inbound email intake and cleanup. These are dated prior observations, not a current deployment, outbound paging proof, an availability measurement or regulated-data validation.

R-5 carrier registration, R-6 live handset delivery and R-8 takeover and real-phone drills are **not run**. They do not become passing evidence because local coordination or intake works. The independent standby, live delivery and OC-064 reference-load measurements remain required before paging cutover; this page grants no provider, deployment or publication authorization.

## Related product boundaries

Oncall keeps incident-linked follow-ups; payroll, general work/project management and monitoring/observability are separate product boundaries. Related RunEditRun siblings are [Envelope](https://github.com/just-every/run-envelope) for the payroll boundary, [Pegboard](https://github.com/just-every/run-pegboard) for general work/project management, and [Porthole](https://github.com/just-every/run-porthole) for monitoring/observability. These links identify separate product scope; they make no capability, integration or readiness claim.

## Permanent audit and held history

[Permanent operational audit](audit.md) retains safe operation kinds, times, outcomes and permanent random labels. It is separate from incident timelines, imported records and other operational content. Removing an audit identity association does not erase all those records; their custody and erasure remain explicit and scoped.
