# Move a PagerDuty account into Oncall

An installation administrator can adopt a saved PagerDuty account from **Settings → Move in**. The first review inventories the file and imports it paused. Reconcile that import, choose **Preview workspace adoption**, review the receiving member for each PagerDuty user, inspect the counts and differences, and check the active rules of linked responders before choosing **Adopt workspace records**. Imported notification rules start held. Existing rules can page the primary on a live rota by email even without a policy when mail is connected. The resulting records appear in Team, Services, On call, Incidents, member notification preferences and internal Status. The same page lets the administrator inspect the original values for each source record.

## Move through the agent door

On a Business-paired installation, use `oncall.imports.pagerduty` with `imports:write` and an active administrator as sponsor. The final `account-adopt` action also requires `access:write` and current company policy authorization for the `access` class in the `widens` direction. Its measure counts every user in the reviewed source, including linked or inactive profiles. Review the proposed membership, team access and active status subscriptions against that bound. The agent door uses the installation’s Business policy and signed agent identity. The separate grant endpoint at `/api/rer/import/*` uses owner-claim trust and its own import settings.

Call the tool with `action`, `input` and a unique `idempotency_key` for each call. Stop and reconcile an uncertain result before taking another step.

| `action` | `input` | Read from the answer |
| --- | --- | --- |
| `uploads` | One chunk of the file, with the fields below | `uploadId`, then `complete` |
| `plan` | `uploadId` | `planId`, `fingerprint`, `counts`, `items` |
| `apply` | `planId`, and the plan’s `fingerprint` as `reviewedFingerprint` | `job.state`. Repeat the same input with a new key until it is `completed`. |
| `reconcile` | `planId` | `ok` |
| `account-preview` | `planId`, `reviewedFingerprint`, `peopleLinks` | `workspaceFingerprint`, `peopleLinks`, `people`, `differences` |
| `account-adopt` | `planId`, `reviewedFingerprint`, and the preview’s `workspaceFingerprint` and `peopleLinks` | `applied` counts. `alreadyAdopted` is `false` the first time and `true` for a repeat. |

`peopleLinks` maps a PagerDuty user ID to an existing Oncall member ID. Pass the links supplied in the Business hand-off, or `{}` to link nobody. A preview can also run before `apply`. Take a fresh one before `account-adopt` when the workspace has changed.

### Upload the file

Send the saved JSON file as it is, up to 512 KiB. Cut its bytes into chunks of 65,536. The last chunk can be shorter, and a file of that size or less is one chunk. Every `uploads` call needs all of these fields.

| Field | Value |
| --- | --- |
| `name` | File name, such as `account.json` |
| `bundleSha256` | SHA-256 of the whole file in lower-case hex |
| `totalBytes` | Size of the whole file in bytes |
| `totalChunks` | `totalBytes` divided by 65,536, rounded up |
| `index` | Which chunk this is, counting from 0 |
| `chunkSha256` | SHA-256 of this chunk’s bytes before base64, in lower-case hex |
| `base64` | This chunk’s bytes in standard base64, with padding and no line breaks |
| `uploadId` | Leave it out of the first call. Every later call sends the ID that call returned. |

The first four values stay the same in every call. For a 13-byte file that holds `{"users":[]}` and a line break, the only call is:

```json
{
  "action": "uploads",
  "input": {
    "name": "account.json",
    "bundleSha256": "91e8a8d5a0c478de27b68edfe999a1126b3b5680158fdbd1999b9dab39d646b0",
    "totalBytes": 13,
    "totalChunks": 1,
    "index": 0,
    "chunkSha256": "91e8a8d5a0c478de27b68edfe999a1126b3b5680158fdbd1999b9dab39d646b0",
    "base64": "eyJ1c2VycyI6W119Cg=="
  },
  "idempotency_key": "account-upload-0"
}
```

To see which chunks have arrived, call `uploads` with only `uploadId`. When `complete` is true, call `plan`. A refused call says in `reason` which field is wrong and what it should hold.

## Review a retained account

Use this path when the original account has never been adopted and each later checked import added only distinct schedules. Keep the existing administrator, installation and import permissions. For a previously adopted account, go straight to [receiver review](#route-a-reviewed-alert-source). Leave the files and schedules in place.

1. As the importing administrator, read `GET /api/move-in/jobs?vendor=pagerduty`. Alternatively use signed `oncall.imports.read` with both `imports:read` and `imports:write` where imports are already permitted. Match the original completed account job to the reviewed file and receipt. Check the subsequent schedule jobs too. Stop if a job needs checking, evidence is missing, another file is pending or the history is ambiguous.
2. Take `planId` from the **account** job’s `door.planId` and `reviewedFingerprint` from its `door.fingerprint`. The job ID, namespace and schedule receipt cannot substitute. Include the agreed `peopleLinks` mapping of exact PagerDuty user IDs to existing member IDs. Use `{}` for no links. Omitting the mapping requests automatic proposals from verified claims.
3. Call `oncall.imports.pagerduty` with `action` set to `account-preview`, those three fields in `input` and a fresh `idempotency_key`. In an administrator session, use same-origin JSON `POST /api/operator/import/account-preview` with `X-Import-Source: pagerduty` and just the input object as the body. File grants under `/api/rer/import` do not authorize workspace review or adoption.
4. Compare `retained.accountSha256` with the original file digest, `retained.headPlanId` and `retained.headFingerprint` with the latest schedule receipt, and `retained.scheduleImports` with the journal. Match every `retained.integrations` pair to the intended integration and service. Decide each provider separately. Review `people`, `peopleLinks`, access, counts, direct policies, subscription changes and differences against the saved file. The proposal covers the original file alone. Later schedules keep their current state. Stop on a discrepancy.
5. Only after explicit approval, send `account-adopt` by the same route. Use the original pair, exact returned `peopleLinks` and fresh `workspaceFingerprint`. For Business keep the same sponsor, agent, client and consent, meet the access policy above and use a separate key. For an administrator session the path is `/api/operator/import/account-adopt`. Check the receipt, member links and latest schedule before preparing routes. Leave notification rules held and direct escalation paused.

A change of head, including a new import followed by Undo, requires fresh review and approval. A conflicting account update, overlapping schedule, detached history or altered target stops this path. Keep the evidence and seek authorized reconciliation. Never reimport or edit the journal to make a review pass.

## Route a reviewed alert source

An authorized Business agent can finish the Oncall side of a move through MCP. Keep the same active administrator sponsor and an installation already open for imports. Finish reconciliation and account adoption first. The upload and adoption do not open any receivers. Leave the direct policy paused while preparing its routes.

Keep the original account plan receipt. If a later import has completed, a signed-in administrator can retrieve it from `GET /api/move-in/jobs?vendor=pagerduty`. Match the completed account job to the reviewed file and adoption record. Use that job’s `door.planId` and `door.fingerprint` as `planId` and `reviewedFingerprint`. Use the exact integration ID from the reviewed file and the native service ID (`pagerduty:` followed by the parent service ID). Stop if the origin is uncertain.

A completed, checked schedule catch-up can omit both rows. Keep using the adopted account tuple for review, binding, cancellation and lookup. A pending or unchecked import, missing history or a conflicting integration or service blocks the request, even if the change was rejected. Review again after a head change and obtain fresh approval. Undo proceeds newest first and an adopted account stays protected. For an unadopted original see [retained account review](#review-a-retained-account). Do not reimport the account or edit records to prepare a receiver.

1. Ask the company which provider corresponds to each source ID. Use the saved integration's exact ID and its parent service ID. Never match on display names. Use only a reviewed Pingdom, Cloudflare or Sentry integration. Generic Events API, email, missing or conflicting parent references and other providers need their own supported intake. This operation does not translate provider-side filters or event orchestration.
2. Call `oncall.integrations.review_receiver` with `imports:write` and `integrations:read`. Send the original account `planId`, `reviewedFingerprint`, `integration` (original ID), `service` (adopted native ID) and `provider` (`pingdom`, `cloudflare` or `sentry`). A saved route returns its status, revision, endpoint and latest rule version. Respect its current status. Do not recreate, rotate or re-enable a retired live receiver.
   To stage a new route, discover boolean `activate` and optional `credential` first. Call `oncall.integrations.bind_receiver` with the same tuple, `imports:write` and `endpoints:write`, revision zero, explicit `activate: false`, no credential and a fresh idempotency key. Read it back. Require `staged: true`, `active: false`, the intended route and revision one. Stop on any discrepancy. Staging stores no verifier. The same access and live authorization apply.
   After cancelling an unused preparation, review the same integration again in the original authorization context. Require `canRestage: true`, `active: false` and `staged: false`. Use the current revision, a fresh idempotency key and `activate: false` without a credential. Confirm the same receiver and route at the next revision. If the evidence is missing, expired or uncertain, stop. Never reset the revision, edit records or reuse an earlier approval. Both write scopes and the same access and live policy apply. A portable restore cannot establish eligibility. Use only the latest preparation for encryption.
3. A new or staged route gives a short-lived public key. The manager supplies a distinct new webhook key or the Sentry signing secret from company custody. Encrypt locally with RSA-OAEP and SHA-256. Use 32–200 characters. Never include plaintext in tool arguments or output. The following Web Crypto function takes the preparation and the secret in memory. The preparation expires in 15 minutes and belongs only to this agent, plan and binding.

```js
async function wrapReceiverKey({publicKey, envelope}, value) {
  const spki = Uint8Array.from(atob(publicKey), ch => ch.charCodeAt(0))
  const key = await crypto.subtle.importKey('spki', spki,
    {name: 'RSA-OAEP', hash: 'SHA-256'}, false, ['encrypt'])
  const bytes = await crypto.subtle.encrypt({name: 'RSA-OAEP'}, key,
    new TextEncoder().encode(value))
  return {envelope, ciphertext: btoa(String.fromCharCode(...new Uint8Array(bytes)))}
}
```

4. Call `oncall.integrations.bind_receiver` with `imports:write` and `endpoints:write`. Supply the same five fields, the current staged revision (or zero for direct creation), explicit `activate: true`, the returned object as `credential` and a fresh `idempotency_key`. Access widening and live policy apply. For Pingdom and Cloudflare the manager may instead supply `credential` containing only `sha256`, the lowercase hex digest of a high-entropy key held separately. Digest-only keys have no admin readback. Sentry always requires encrypted input.
5. Read back the route. Its scope contains just the adopted service. A rule matches the severity present on every normalized notification. There is no fallback service. `oncall.integrations.read` lists the receiver under `intake:<id>`. Idempotent replay requires the same key and identical arguments. Reconcile an uncertain result by reading first.
6. The manager configures the provider separately using the returned endpoint. Pingdom uses the key query parameter, Cloudflare the CF-Webhook-Auth header and Sentry its own signature. Keep credentials in company custody. No tool here contacts the provider or proves the provider has switched over.

### Lost response or retirement

Retain the original idempotency key, action and five reviewed fields before sending. If the reply is lost, use only `review_receiver` with those fields and `lookup` containing `key` and `action` (`stage`, `activate` or `revoke`). Keep the same installation, sponsor, agent, client and consent. Do not resend the mutation or credential. Compare `outcome` with `current` separately. A confirmed decision names the committed receiver and revision, even after a later revocation. Missing, expired or erased results can be indeterminate. A matching route alone proves no particular attempt. Stop and seek authorized reconciliation if uncertain. Local results expire within 30 days. Older operations may have no result.

For one current active or staged route, review again and pass its `revoke` fields unchanged to `oncall.integrations.revoke_receiver` with both write scopes and a fresh idempotency key. Read again to verify the higher revision and inactive state. `oncall.integrations.read_receiver_access` accepts that same target to check current grants. This retires local admission without recalling earlier work or changing paging. A native administrator can still revoke from Routing when imports are closed. In Routing a prepared receiver shows only **Cancel prepared receiver**. Generic key rotation and rule publication are refused while a receiver is prepared, and rotation is refused once a receiver is cancelled or retired; an active receiver keeps both. Erasing the integration (`/api/erasure/intake/:id` or `oncall.privacy.erase`) also removes its preparation, saved results, receiver audit entries and the agent calls that name it, with counts in the receipt.

## Configure member notifications

Use `oncall.policies.read_notifications` with `policies:read` and the native `member` ID. Check the contact IDs, channels, held rules and revision. Addresses are omitted. Use `oncall.policies.add_notifications` with `policies:write` only for approved additions. Standard, sensitive and live policy apply. Include `member`, current `revision`, `idempotency_key`, the explicit boolean `texting` decision, `contacts` and `rules`. For example, the following addition uses an existing email contact.

```json
{
  "contacts": [],
  "rules": [{"id":"urgent","contact":"work","delayMinutes":0,"urgency":"high"}],
  "texting": false
}
```

New contacts require `id`, `label`, `type`, `address` and `countryCode`. Use a null country code for email, national digits and a numeric calling code for phone or SMS. Use the company's actual decision for each member. Existing rules remain in place. A held destination cannot be activated by adding another rule for it. Re-read the member before continuing. No test message is sent. The direct policy still requires an independent activation with all assignments and a texting choice.

## Run from a local checkout

Use the company's own saved responses. The [Aster Quay fixture](../tests/fixtures/pagerduty-aster-quay.json) is a synthetic example. Keep the file on the owner's machine. From a configured checkout with Node 22 and the pinned dependencies installed, run the following commands. The setup answers file lives inside the checkout and contains `{"OWNER_EMAIL":"owner@aster-quay.example.com"}` for this example. See [unattended setup](getting-started.md#explicit-and-unattended-setup) for the answers format.

```sh
rer install
rer setup --answers .seed/local-answers.json --non-interactive
rer export --output exports/before-pagerduty.rer
rer run --script node_modules/@playwright/test/cli.js install chromium
rer dev --detach --host localhost >/dev/null
node scripts/move-pagerduty.mjs account.json --preview < .rer/local/open-url > preview.json
# To link a person whose mailbox differs, save {"PAGERDUTY_ID":"ONCALL_MEMBER_ID"}
# in people-links.json and review a new preview for those links.
node scripts/move-pagerduty.mjs account.json --preview people-links.json < .rer/local/open-url > preview.json
node scripts/move-pagerduty.mjs account.json --apply preview.json < .rer/local/open-url
node scripts/move-pagerduty.mjs account.json --apply preview.json < .rer/local/open-url
rer dev --stop
```

The script reads the private local owner link on standard input, uses the same checksummed file and reconciliation requests as the saved-file screen and returns JSON. Review `people` (source user and proposed receiving member), `byKind` (input), `applied` (including new member count) and `differences` (kind, ID, field and reason). Oncall proposes a link when one verified mailbox matches one member, and never proposes the same member for two PagerDuty users. An explicit `peopleLinks` map supplies the full set of links for that move. Only a current PagerDuty user can be linked: a deleted or deactivated user, or one who has not accepted an invitation, is refused by ID and becomes an inactive profile instead. Missing or removed members are named in the refusal. A repeat returns `alreadyAdopted: true`. The saved preview binds the write to the reviewed file and workspace revisions. If the workspace changes, preview it again before applying. Native workspace and paging data commit together. Reviewed adoption refuses conflicting native IDs, including an amended file that would replace adopted records. Restore the pre-move installation archive into an empty destination for a full rollback. Do not redeploy Oncall 0.5.54 or earlier over an adopted workspace: those versions do not know that imported rules are held and would page with them. The journal's guarded undo refuses removal of adopted records.

## Assemble the saved file

Each top-level collection contains complete PagerDuty REST response pages or detail wrappers. Save every page, including the last one. Older files that mix a partial list with individual details can still be staged. Workspace adoption requires the terminal list page. Use the original IDs in references. For collection responses that omit their parent, supply a separate `_bindings` array, for example `{"pointer":"/members/0/members/0","parentKind":"teams","parentId":"PTM0000"}`. Bind contact methods and rules to users, rosters to teams, overrides to schedules, integrations to services, logs to incidents and subscribers to business services. For audit history use the `records` array from `/audit/records`. For detail schedules include layers and the final schedule over a representative period, spanning an offset change where applicable. The built-in provider reader exports a smaller scheduling subset. The account file can contain up to 500 source records and 512 KiB. Duplicate IDs, dangling references, secret fields and incomplete pagination can reject the file. The agent never needs source-provider credentials to use the saved-file command.

The fixture uses the public [PagerDuty REST schema](https://github.com/PagerDuty/api-schema/blob/229d990fd0c8916df2254340088a3e559afc055e/reference/REST/openapiv3.json). Every name, destination, incident and link in it is invented. No attachment downloads, invitations, provider calls or delivery tests are part of adoption.

## Field disposition

This table covers the fields in the fixture and the supported transformations. The administrator who applied the import can inspect retained source fields in **Move in → Saved PagerDuty account → Load saved account**. A native count includes represented relationships such as an audit deletion, team membership or override. Input and native counts therefore describe different things.

| Source | Workspace representation | Retained source fields and limits |
| --- | --- | --- |
| Users and deletion audit | A reviewed link keeps the receiving member's ID, name and role. The stable user ID otherwise becomes `pagerduty:<id>`, with an ID suffix on the name for namesakes. Owner/admin becomes admin, user (Manager) and limited_user (Responder) become responder, observer/read-only becomes viewer. An outstanding invitation, known deletion/suspension or unsupported role stays inactive. Restricted Access and Limited Stakeholder (read_only_limited_user) are scoped to teams, objects or status pages, so each stays an inactive viewer with that reason. A deletion audit uses `action` and `root_resource.id/type`. | Primary mailbox guards identity collisions. Original mailbox, job title, personal time zone, audit execution time and method remain inspectable. An administrator can set an active member’s installation-local password under Team. Subscriptions take effect independently of sign-in. Source passwords, sessions and SSO grants do not transfer. |
| Optional SCIM Users pages | Supply complete SCIM ListResponse pages under `scim_users`. A unique canonical `userName` joins to the REST mailbox. An explicit active flag can confirm a profile when invitation status is absent. Suspension, deletion and pending invitations take precedence. A missing or ambiguous directory match leaves the member and their subscription inactive. | SCIM identifiers, display names, roles, schemas and metadata stay in saved custody. Directory records alone grant no access. |
| Teams and member pages | Team ID and name, exact exported roster, active managers from member roles. User team references can supply the roster when member pages are absent. | Team description remains in the source. A private team or an unspecified visibility refuses adoption because the native team would be visible. Team-level privileges beyond recorded management cannot be reproduced. |
| Contacts and notification rules | ID, type, label, address, numeric calling code, rule ID, contact reference, high/low urgency and delay in minutes. Source enabled/blacklisted and person state determine rule eligibility. Imported rules are held until the member turns them on under Team. Existing rules on a linked member keep their settings. | Disabled or blacklisted destinations remain recorded without an operative rule. Inactive users retain the rule in source custody. Unavailable channel or rule types receive a reason. Short-email formatting and separate status-update notification rules stay with the original contact or person. Provider verification and live deliverability do not transfer. |
| Schedules and layers | ID, name, IANA zone, layer ID/name, start/end, ordered user IDs, elapsed rotation interval and virtual start. Last applicable source layer has precedence. Whole-hour daily or weekly restrictions preserve local weekday and hours, including after a clock change. Multi-restriction layers split into equivalent windows. | Rendered entries compare the proposed rota to source coverage over the supplied window. Sub-day turns, unsupported restriction shapes, divergent coverage or insufficient clock-change evidence leave the schedule in the journal. No backup is inferred. |
| Overrides | Source ID, bound schedule, person, inclusive start and exclusive end. Timestamps become UTC instants. | Missing or ambiguous parent relationships cannot be assigned across multiple rotas. |
| Escalation policies | Stable policy ID, service links, one or two sequential steps targeting the same rota, with minutes converted to seconds. | Policy name and per-step IDs stay in the saved record. Direct-user policies use the separate review below. A policy that pages a rota and a named person stays out, and everything else comes in. The preview and the receipt name it with the reason. Until you replace it, its services page only the rota, once. To replace it, edit the rota under **On call**, choose **Different backup order** and add the person as backup. Then set the waits for the service under **Paging policy** on the rota’s page. |
| Technical services and integrations | Service ID/name and sole owning team. Resolved policy/rota links drive service coverage. Integrations retain source ID, type, service and definition in the paused inventory. | Native environment is labelled PagerDuty. Service description, provider status, grouping, timers and other provider settings stay in the source. Multiple owning teams leave the native team unassigned. Integration credentials and source endpoints do not transfer. |
| Maintenance windows | ID, description, source creator as queue owner, service IDs, start and end become an all-severity suppression policy on each affected service. Inside the window alerts are recorded and page nobody. Before and after it the policy matches nothing, so the service's rota and escalation decide; an alert that has had no all-clear when the window ends pages whoever is on call within a minute. Windows imported by an earlier version work the same way. | Sequence numbers and team references stay in the source. A missing eligible owner or an occupied suppression selector leaves the window in the journal. |
| Incidents | Stable ID, title, service, creation time, urgency and assignments. Triggered becomes declared. Acknowledged and resolved carry. A single assignee remains assigned. Multiple assignees become responders. Resolved incidents use their original incident URL for recovery evidence. | Provider incident number, body, priority, policy and team references, status-change/update/resolution times and individual assignment timestamps remain in the source. Native severity defaults to informational. Resolved records without an evidence link stay in the journal. |
| Timeline and attachments | Stable event ID, event type, person, timestamp and note or summary become chronologically ordered native incident entries. Unicode and long notes retain their text. | Channel metadata, context link labels and URLs remain as source fields. Attachment bytes are unavailable. Unmatched system actors stay in the journal to preserve attribution. |
| Business services, dependencies and subscribers | Name/ID, owning team, uniquely matched point of contact, explicit technical dependencies and individual subscribers. Active people arrive subscribed. Inactive people have an inactive subscription. Absent subscribers receive none. | PagerDuty supplies subscriber ID/type without channel or consent timestamp. Oncall records the import time, administrator and email channel. It sends no notice. Incident subscriptions, indirect status, subscription provenance, status-update rules and team subscriptions remain inspectable in the saved account. Team subscribers stay in the source because expanding the team would invent individual preferences. |
| Response wrappers and other fields | Endpoint bindings resolve parent IDs. Type tags distinguish resource and reference kinds. Pagination verifies completeness. | Provider-only fields and collection metadata remain in source custody. Source references capture links without fetching them. Mapping differences name unsupported records and fields. |

## Direct escalation to people

Use the account file and workspace review above. Supply each service with its escalation policy reference, and the policy with the same set of service references. Include the users and their current status, ordered rules and explicit `num_loops`. Oncall binds IDs from the reviewed file to the receiving members shown in the preview. A missing or conflicting service reference, repeated person within one level or unavailable responder blocks adoption. The same responder can appear again on a later level.

In **Settings → Move in**, check **Direct escalation** after adoption. It starts paused. Each level can name up to 20 people and wait 1–1,440 whole minutes. Oncall supports up to 20 levels and 0–9 additional passes. A [PagerDuty rule](https://github.com/PagerDuty/api-schema/blob/main/reference/REST/openapiv3.json) can specify `assign_to_everyone` or `round_robin`. The export may omit this field. The company must then choose the assignment for each group before activation.

- **Notify everyone** uses each listed person's enabled rules at that level. Oncall keeps a single primary assignee when the first level names one person. Later recipients can also appear as incident responders.
- **Round robin** selects one responder each time the level is reached, across all linked services. Oncall starts at the first listed person. It cannot import the provider's current position. Review the displayed next responder.

Choose **Review activation** and check the services, then confirm only when ready. This applies to new alerts without a separate owner assignment. Resolve any existing rota policy conflict first. Acknowledgment, resolution, recovery or **Pause direct escalation** stops later steps. A missed level does not send late pages. An unavailable recipient receives no page. The scheduled task checks enabled rules for the alert urgency within each wait. Imported rules stay held until the member enables them. Sender configuration and recipient restrictions still apply.

The signed import tool reports these bindings in `directPolicies` on workspace preview and first adoption. Import never enables them. An authorized agent can [enable or pause a direct escalation](agents.md#enable-or-pause-a-direct-escalation) separately using the company's assignments and explicit texting decision. The existing administrator screen also shows the saved texting choice. Standalone paused policies and shift-based schedule references remain separate. For a file already adopted on an older release, replay returns the original completion indicator and does not rewrite the workspace.

## Local rehearsal

On 2 December 2026 a configured Oncall installation processed 260 synthetic records. Dev startup, first owner access, dry run, adoption, repeat and browser checks took 105 seconds with rer 0.2.175. Adoption itself took 33.73 seconds and replay took 1.99 seconds. A fresh owner browser opened Team, Services, an imported incident, On call and internal Status. A separate subscriber signed in with a newly provisioned local password and saw their existing email subscription. The test suite checks all member identities and subscription states, the New York fall-back boundary, rollback and replay. [Rehearsal counts and spot checks](../evidence/pagerduty-aster-quay.json) · [Worker integration test](../tests/pagerduty-workspace.mjs)

Directory records use the [PagerDuty SCIM Users response format](https://github.com/PagerDuty/api-schema/blob/main/reference/scim/openapiv3.json).

The [Meridian Glassworks fixture](../tests/fixtures/meridian-pagerduty.json) exercises 485 source records, including a private team, directory ambiguity, former timeline authors and incident subscriptions. The saved-account browser checks five records field for field. Whole-workspace adoption refuses the private team to preserve its access boundary.
