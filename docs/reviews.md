# Response reports and human review

Reviews brings retained response timings, generated review material and open improvements together. Every current workspace member can read the same report and material; responders and administrators can record a human review or accept follow-up evidence. Workspace-wide roles apply. Private-team scoping is not implemented.

## Read a response report

Select an exact UTC declaration period and optionally a service. The cohort includes incidents created in `[from,to)`, regardless of current state or available metrics. The range can span up to 366 days. The displayed observation time bounds measured endpoints and censored lower bounds. Open/unacknowledged incidents stay visible; unknown times are never counted as zero or successful completions.

Acknowledgment runs from declaration to the first explicit acknowledgment. Resolution runs from declaration to final resolution. Recovery timing uses the last immutable human recovery evidence after any relapse into mitigation. It is a human attestation, not independent telemetry verification, also when the person relied on the recovery a monitoring source reported. Source-reported recovery runs from declaration to acceptance of the last recovery event reported by the sources of every linked alert; it is censored while a linked alert is active and unknown without linked alerts. A resolved incident without acknowledgment has unknown acknowledgment time. Structured lifecycle records identify their source entry. Earlier text-only transitions are labeled legacy-derived; a current recovery link cannot prove evidence existed at an earlier legacy transition.

Mean, nearest-rank p50/p90/p95 and distribution buckets use measured durations, alongside visible total/measured/censored/unknown counts. Incident drilldown and CSV retain source entry IDs, timestamps and reasons. Configuration changes cannot turn an unknown into a successful timing. Erased or removed history cannot be reconstructed; this report explicitly describes its current retained snapshot.

`GET /api/reports/response` and `/api/reports/response.csv` share `from`, `to` and `service`. The UI CSV link binds `at` to the displayed observation time, `revision` to its workspace revision and `schedulingRevision` to its schedules. A changed workspace returns a refusal requiring report refresh rather than silently exporting a different snapshot. CSV cells are quoted and formula-leading input is escaped. Current membership is checked on both doors.

**Repeat and noisy alerts** count alerts with a trigger in the cohort range, suppressed alerts included, and rank the source/service/keys that repeat or open more than one generation.

**Load by scheduled coverage** computes primary and backup hours per responder, and covered and uncovered primary hours per service, from the current revision of each schedule, its rotations and overrides, and current membership, up to the observation time. These are scheduled hours, not worked hours, and the schedule revisions used are listed; a later schedule change recomputes them, and the CSV binds `schedulingRevision` so a changed schedule refuses the export. Load is each incident's first explicit acknowledgment, normalized per 24 scheduled primary hours, with its share compared with the responder's share of primary hours. Acknowledgments made outside the responder's scheduled coverage are counted; a responder without primary hours gets no rate. Teams are not modeled, so load is by responder and service.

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
