# Response reports and human review

Reviews brings retained response timings, generated review material and open improvements together. Every current workspace member can read the same report and material; responders and administrators can record a human review or accept follow-up evidence. Workspace-wide roles apply. Private-team scoping is not implemented.

## Read a response report

Open **Reviews → Response numbers**. For a completed week, choose **Two dates** under **Period**, set **Service** and **Time zone**, then enter Monday as **From date** and the following Monday as **Until date (excluded)**. **Last 7 days** starts at local midnight seven days ago and includes today up to the request. To compare the preceding week, move both dates back seven calendar days in the same zone.

With **Two dates**, the report counts **declarations** from the first local midnight inclusive to the second exclusive. **How these are counted** shows the exact UTC bounds `[from,to)` and observation time. The maximum range is 366 elapsed days. An incident declared at 23:59 on Sunday counts that week even if its first acknowledgment came at 00:01 on Monday. The two minutes count once observed. An incident declared at midnight belongs to the next week.

The observation time limits timing and load calculations. Replaying an earlier observation does not reconstruct the workspace as it was then. A later first acknowledgment remains unknown at that point and adds nothing to responder load. **Incidents in this period** shows the retained records in their current state, including open work.

Acknowledgment runs from declaration to the first explicit acknowledgment. Resolution runs from declaration to final resolution. Recovery timing uses the last immutable human recovery evidence after any relapse into mitigation. It is a human attestation, not independent telemetry verification, also when the person relied on the recovery a monitoring source reported. A resolved incident without acknowledgment has unknown acknowledgment time. Structured lifecycle records identify their source entry. Earlier text-only transitions are labeled legacy-derived; a current recovery link cannot prove evidence existed at an earlier legacy transition.

**Source-reported recovery** measures time from declaration to the last all-clear Oncall accepted across the incident’s linked monitoring alerts, including repeats. It stays censored while any monitor alert is active and unknown without linked monitors. Requested pages do not count. In the API and CSV, `sourceRecovery.sourceAt` is that acceptance time and `sourceRecovery.sourceEntryId` identifies the report. A repeat can move this number even when the incident’s all-clear marker stays put. For [recoveries during a shift](agents.md#which-alerts-recovered-during-a-shift), count each alert generation’s first accepted clear instead.

### Reconcile the screen and CSV

1. Choose **Export CSV** on the report you read. Match `cohortFrom`, `cohortTo`, `cohortService`, `generatedAt`, `revision` and `schedulingRevision` before comparing runs. The last two identify the workspace and scheduling snapshots. Each schedule also has its own revision.
2. Count only `recordType=incident` rows. The **measured**, **censored** and **unknown** times in `mtta.status` add up to the incident total. One declaration still waiting and one resolution without acknowledgment give two incidents with **no acknowledgement entry**. Their times are censored and unknown respectively. **Acknowledgement state unknown** in load counts erased cases and first acknowledgments dated after the observation.
3. Average only **measured** `mtta.seconds`. For nearest-rank p95, sort the measured seconds and take position `ceil(0.95 × measured count)`, counting from one. Use 0.5 and 0.9 for p50 and p90. Distribution buckets exclude the upper edge. Repeat with `mttr` for resolution. Check source entry IDs and times against the incident timeline.

The screen shows seconds below a minute, then minutes or hours to one decimal place. Censored bounds round down. Never average rounded display values or replace a blank with zero.

`GET /api/reports/response` and `/api/reports/response.csv` share `from`, `to` and `service`. The UI CSV link binds `at` to the displayed observation time, `revision` to its workspace revision and `schedulingRevision` to its schedules. A changed workspace returns a refusal requiring report refresh rather than silently exporting a different snapshot. CSV cells are quoted and formula-leading input is escaped. Current membership is checked on both doors.

**Repeat and noisy alerts** count alerts with a trigger in the cohort range, suppressed alerts included, and rank the source/service/keys that repeat or open more than one generation.

### Check scheduled load

**Load by scheduled coverage** uses elapsed time in the period up to the observation, with the current [rota](schedules.md), overrides and membership. These hours describe scheduled duty. They cannot establish hours worked or team load. Later changes can recompute past coverage. Reviews reads every rota. An agent whose access covers only some services can report fewer hours and more answers outside coverage, and its answer says so in [`load.mayUndercount`](agents.md#read-analytics). If a schedule change blocks the CSV, refresh the report and compare the revisions again.

In New York the shift from 22:00 on 2 November to 06:00 on 3 November 2030 spans nine hours. The repeated hour counts twice. A shared shift covers each listed service, but overlapping time counts once per responder in each role.

| CSV row | How to reproduce `per24PrimaryHours` |
| --- | --- |
| `responder-load` | `loadAcknowledgements × 86400 / scheduledPrimarySeconds` |
| `service-load` | `loadIncidents × 86400 / scheduledPrimarySeconds` |

Use raw seconds. The CSV keeps the full rate and the screen rounds it to two decimals. No primary hours means no rate. A small positive rate appears as `<0.01`. Shares use one decimal place, with `<0.1%` and `>99.9%` for shares close to either end. **Load to coverage** divides acknowledgment share by primary-hour share. A value above one means a greater share of acknowledgments than of primary hours.

Backup duty counts for coverage at the instant of acknowledgment, even outside the declaration period, but adds no primary hours. **Outside scheduled coverage** means neither role covered that responder for that service at that instant. An explicit acknowledgment without a usable time can count toward load without supplying a measured duration or an outside-coverage finding.

An acknowledgment that an agent recorded is shown as the agent's, with the responder it named. In load it counts for that responder and separately as by an agent. The time is when the agent recorded it, so it is not that person's response time. Records from before agents had to name a responder say that no responder is named; they are given to nobody. An incident split from an acknowledged one keeps the acknowledgment of its source. The CSV carries the same facts in its last columns: `acknowledgedBy` (`person`, `agent` or `unknown`), `acknowledgedByAgentName`, `acknowledgedForId`, `acknowledgedForName` and `loadAcknowledgedByAgent`.

This report does not measure pages, delivery, escalation or reassignment latency, or after-hours work. Agents can read who was paged and who answered in the [pages view](agents.md#read-analytics). Accepted pages are not delivery evidence. Synthetic paging never supplies those numbers. Imported-history provenance is not available. Report definitions and missing evidence are visible in the app and API.

## Generate material, then assess it

Open **Generated review material and human acceptance** for an incident. Oncall assembles linked source observations, literal attributed timeline assertions, response timing source entries, recent service/dependency changes and follow-ups. Every record retains source IDs and timestamps. Missing delivery, investigation and chat/bridge context is stated. Changes near the incident are context, never automatically a cause. Links grant no access and are not fetched.

For a resolved incident, write a human-assessed root cause, impact and review, then explicitly confirm the current material revision. The server checks both incident and workspace revisions again, including source observations and dependency/change context. A newly admitted source event invalidates the old material even when the incident revision did not change. Acceptance records the person, time and both material revisions. The accepted root cause, impact and review are also retained as an immutable timeline snapshot. Later incident changes leave the earlier acceptance visible as an earlier revision. Generated material is never automatically copied into an accepted assessment.

Editing an accepted assessment saves a draft and clears its current acceptance. The earlier accepted root cause, impact and review stay in the immutable timeline. Accept the correction explicitly against newly loaded incident and workspace revisions; the next acceptance records the current human actor and appends another snapshot. A revoked reviewer can neither read the private material nor correct or accept it.

[Authorized agents](agents.md#coordinate-and-review-an-incident) can draft or explicitly accept a review under company policy. A correction preserves prior snapshots. Generated material identifies agent assertions, and the timeline records who acted, for whom and who approved the call. An agent’s recovery claim remains separate from measured human recovery. Incident review never completes a follow-up.

## Follow required improvements

Follow-ups have P1/P2/P3 priority, owner, a UTC calendar due date, a manual escalation contact and completion policy. They sort open first, then priority and due date. The due date runs through its full UTC day; overdue begins at 00:00 UTC the next day. Existing records retain their original evidence-completion behavior and are labeled legacy when attribution or policy was not recorded.

Resolving an incident leaves its open critical follow-ups intact, including their owner, due date, escalation contact and completion policy. Generated review material continues to list that work.

When adding a follow-up, open **More options → Completion policy**. P1, P2 and P3 all offer the same choices. Changing priority preserves your selection. The saved choice applies to later submissions, including work already awaiting acceptance.

- **Human review** is the default. An HTTP(S) evidence URL leaves the work open. A signed-in responder or administrator must separately choose **Accept completion** and record a reason. The submission and the person's acceptance retain their own attribution and times.
- **Evidence** completes the record on submission of an HTTP(S) evidence URL. The submitter and time are recorded. [Authorized agents](agents.md#record-follow-up-evidence) can submit under either policy. An agent's completion is an automation claim.

Oncall retains the link without fetching it. Completion runs no production action, sends no page and leaves independent incident review unchanged. Neither a quiet alert nor a remote ticket can complete the work.

Automatic reminders, overdue escalation, recurring review and Jira/Linear/GitHub/GitLab synchronization are not implemented. The manual escalation contact is retained for human coordination, with no outgoing messages. Native archives, recovery checkpoints and portable transfers retain review, follow-up and structured lifecycle records; restored source definitions and execution authorities remain inactive under the archive policy.

Explicit incident erasure retains an anonymous declaration case (random independent ID, service and declaration time only). The report and CSV include it with all durations unknown, without a drilldown or original incident identity. Erased responder load remains under “Erased member”; missing coverage produces no invented rate. Current archive/checkpoint restore must retain these cases. Earlier erasures cannot be reconstructed.

## Reversing the change safely

Before undoing delegated reviews, pause agents, stop writers and verify an archive and a full installation backup on an isolated copy. Check all accepted snapshots and API receipts, including retained incidents and revoked clients. The earlier reader can reject agent acceptances and more than 1,000 receipts. Disable the new write offers in a forward change while retaining compatible validation, readback, migration 0190 and the receipt history. Do not rewrite actors, reopen completed follow-ups, convert approvals or roll back live data to an earlier backup.

Version 0.5.77 rejects archives containing **any** P1 follow-up with `completionPolicy: "evidence"`, open or complete. It also rejects new submission events with a follow-up ID at any priority. Before reverting, pause agents, stop other writers and keep a verified backup of the current installation plus its protected archive. Inspect every incident's `actions`, including resolved and merged incidents. Test restoration on an isolated compatible build and compare policies, evidence, attribution, pending work and timeline history.

If either kind of record exists, keep the compatible reader and validator. To stop new use, revert only creation and the corresponding UI and tool offers in a forward fix. Continue honoring the saved policy for existing records. Do not relabel them, invent a human acceptance, delete history or replace current data with an older backup. Use unmodified 0.5.77 only after verifying compatibility and lossless readback in isolation. Keep the current backup until reconciliation is complete.
