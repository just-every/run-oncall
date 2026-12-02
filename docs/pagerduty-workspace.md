# Move a PagerDuty account into Oncall

An installation administrator can adopt a saved PagerDuty account from **Settings → Move in**. The first review inventories the file and imports it paused. Reconcile that import, choose **Preview workspace adoption**, inspect the counts and differences, then choose **Adopt workspace records**. The resulting records appear in Team, Services, On call, Incidents, member notification preferences and internal Status. The same page lets the administrator inspect the original values for each source record.

## Run it as the company's agent

Use the company's own saved responses. The [Aster Quay fixture](../tests/fixtures/pagerduty-aster-quay.json) is a synthetic example. Keep the file on the owner's machine. From a configured checkout with Node 22 and the pinned dependencies installed, run the following commands. The setup answers file lives inside the checkout and contains `{"OWNER_EMAIL":"owner@aster-quay.example.com"}` for this example. See [unattended setup](getting-started.md#explicit-and-unattended-setup) for the answers format.

```sh
rer install
rer setup --answers .seed/local-answers.json --non-interactive
rer export --output exports/before-pagerduty.rer
rer run --script node_modules/@playwright/test/cli.js install chromium
rer dev --detach --host localhost >/dev/null
node scripts/move-pagerduty.mjs account.json --preview < .rer/local/open-url > preview.json
# Read the counts and differences in preview.json before applying.
node scripts/move-pagerduty.mjs account.json --apply preview.json < .rer/local/open-url
node scripts/move-pagerduty.mjs account.json --apply preview.json < .rer/local/open-url
rer dev --stop
```

The script reads the private local owner link on standard input, uses the same checksummed file and reconciliation requests as the saved-file screen and returns JSON. Review `byKind` (input), `applied` (represented source records) and `differences` (kind, ID, field and reason). A repeat returns `alreadyAdopted: true`. The saved preview binds the write to the reviewed file and workspace revisions. If the workspace changes, preview it again before applying. Native workspace and paging data commit together. Reviewed adoption refuses conflicting native IDs, including an amended file that would replace adopted records. Restore the pre-move installation archive into an empty destination for a full rollback. The journal's guarded undo refuses removal of adopted records.

## Assemble the saved file

Each top-level collection contains complete PagerDuty REST response pages or detail wrappers. Save every page, including the last one. Use the original IDs in references. For collection responses that omit their parent, supply a separate `_bindings` array, for example `{"pointer":"/members/0/members/0","parentKind":"teams","parentId":"PTM0000"}`. Bind contact methods and rules to users, rosters to teams, overrides to schedules, integrations to services, logs to incidents and subscribers to business services. For audit history use the `records` array from `/audit/records`. For detail schedules include layers and the final schedule over a representative period, spanning an offset change where applicable. The built-in provider reader exports a smaller scheduling subset. The account file can contain up to 500 source records and 512 KiB. Duplicate IDs, dangling references, secret fields and incomplete pagination can reject the file. The agent never needs source-provider credentials to use the saved-file command.

The fixture uses the public [PagerDuty REST schema](https://github.com/PagerDuty/api-schema/blob/229d990fd0c8916df2254340088a3e559afc055e/reference/REST/openapiv3.json). Every name, destination, incident and link in it is invented. No attachment downloads, invitations, provider calls or delivery tests are part of adoption.

## Field disposition

This table covers the fields in the fixture and the supported transformations. An administrator can inspect retained source fields in **Move in → Saved PagerDuty account → Load saved account**. A native count includes represented relationships such as an audit deletion, team membership or override. Input and native counts therefore describe different things.

| Source | Workspace representation | Retained source fields and limits |
| --- | --- | --- |
| Users and deletion audit | Stable user ID becomes `pagerduty:<id>`. Name carries, with an ID suffix for namesakes. Owner/admin becomes admin, user becomes responder, observer/read-only becomes viewer. An outstanding invitation, known deletion/suspension or unsupported role stays inactive. A deletion audit uses `action` and `root_resource.id/type`. | Primary mailbox guards identity collisions. Original mailbox, personal time zone, audit execution time and method remain inspectable. An administrator can set an active member’s installation-local password under Team. Subscriptions take effect independently of sign-in. Source passwords, sessions and SSO grants do not transfer. |
| Optional SCIM Users pages | Supply complete SCIM ListResponse pages under `scim_users`. A unique canonical `userName` joins to the REST mailbox. An explicit active flag can confirm a profile when invitation status is absent. Suspension, deletion and pending invitations take precedence. A missing or ambiguous directory match leaves the member and their subscription inactive. | SCIM identifiers, roles and metadata stay in saved custody. Directory records alone grant no access. |
| Teams and member pages | Team ID and name, exact exported roster, active managers from member roles. User team references can supply the roster when member pages are absent. | Team description remains in the source. A private team or an unspecified visibility refuses adoption because the native team would be visible. Team-level privileges beyond recorded management cannot be reproduced. |
| Contacts and notification rules | ID, type, label, address, numeric calling code, rule ID, contact reference, high/low urgency and delay in minutes. Source enabled/blacklisted and person state determine rule eligibility. | Disabled or blacklisted destinations remain recorded without an operative rule. Inactive users retain the rule in source custody. Unavailable channel or rule types receive a reason. Provider verification and live deliverability do not transfer. |
| Schedules and layers | ID, name, IANA zone, layer ID/name, start/end, ordered user IDs, elapsed rotation interval and virtual start. Last applicable source layer has precedence. Whole-hour daily or weekly restrictions preserve local weekday and hours, including after a clock change. Multi-restriction layers split into equivalent windows. | Rendered entries compare the proposed rota to source coverage over the supplied window. Sub-day turns, unsupported restriction shapes, divergent coverage or insufficient clock-change evidence leave the schedule in the journal. No backup is inferred. |
| Overrides | Source ID, bound schedule, person, inclusive start and exclusive end. Timestamps become UTC instants. | Missing or ambiguous parent relationships cannot be assigned across multiple rotas. |
| Escalation policies | Stable policy ID, service links, one or two sequential steps targeting the same rota, with minutes converted to seconds. | Policy name and per-step IDs stay in the saved record. Loops, parallel/direct-user targets and assignment strategies have no equivalent here. The receipt identifies refused policies. |
| Technical services and integrations | Service ID/name and sole owning team. Resolved policy/rota links drive service coverage. Integrations retain source ID, type, service and definition in the paused inventory. | Native environment is labelled PagerDuty. Service description, provider status, grouping, timers and other provider settings stay in the source. Multiple owning teams leave the native team unassigned. Integration credentials and source endpoints do not transfer. |
| Maintenance windows | ID, description, source creator as queue owner, service IDs, start and end become an all-severity suppression policy on each affected service. | Missing eligible owner or an occupied suppression selector leaves the window in the journal. |
| Incidents | Stable ID, title, service, creation time, urgency and assignments. Triggered becomes declared. Acknowledged and resolved carry. A single assignee remains assigned. Multiple assignees become responders. Resolved incidents use their original incident URL for recovery evidence. | Provider incident number and individual assignment timestamps remain in the source. Native severity defaults to informational. Resolved records without an evidence link stay in the journal. |
| Timeline and attachments | Stable event ID, event type, person, timestamp and note or summary become chronologically ordered native incident entries. Unicode and long notes retain their text. | Channel metadata, context link labels and URLs remain as source fields. Attachment bytes are unavailable. Unmatched system actors stay in the journal to preserve attribution. |
| Business services, dependencies and subscribers | Name/ID, owning team, uniquely matched point of contact, explicit technical dependencies and individual subscribers. Active people arrive subscribed. Inactive people have an inactive subscription. Absent subscribers receive none. | PagerDuty supplies subscriber ID/type without channel or consent timestamp. Oncall records the import time, administrator and email channel. It sends no notice. Incident subscriptions, status-update rules and team subscriptions remain inspectable in the saved account. Team subscribers stay in the source because expanding the team would invent individual preferences. |
| Response wrappers and other fields | Endpoint bindings resolve parent IDs. Type tags distinguish resource and reference kinds. Pagination verifies completeness. | Provider-only fields and collection metadata remain in source custody. Source references capture links without fetching them. Mapping differences name unsupported records and fields. |

## Local rehearsal

On 2 December 2026 a configured Oncall installation processed 260 synthetic records. Dev startup, first owner access, dry run, adoption, repeat and browser checks took 103.8 seconds. Adoption itself took 39.36 seconds. A fresh owner browser opened Team, Services, an imported incident, On call and internal Status. The test suite checks all member identities and subscription states, the New York fall-back boundary, rollback and replay. [Rehearsal counts and spot checks](../evidence/pagerduty-aster-quay.json) · [Worker integration test](../tests/pagerduty-workspace.mjs)

Directory records use the [PagerDuty SCIM Users response format](https://github.com/PagerDuty/api-schema/blob/main/reference/scim/openapiv3.json).

The [Meridian Glassworks fixture](../tests/fixtures/meridian-pagerduty.json) exercises 485 source records, including a private team, directory ambiguity, former timeline authors and incident subscriptions. The saved-account browser checks five records field for field. Whole-workspace adoption refuses the private team to preserve its access boundary.
