# What the live path does

Measured on 0d051af: 68 cases over 31 days at an invented company, each replayed twice, answered as recorded and never answered. The old service did better in 20, Oncall in 4, neither in 37, nobody can tell in 7. C55 is a reading; the rest were measured. The verdicts are one person’s judgement.

## What an owner would not expect

- **A phone rule looks done and reaches nobody.** The record says "Notification recorded". Texts here do the same, as no relay is connected (C20, C24, C29, C36, C51).
- **The first answer ends paging for good.** No snooze, no timeout that asks again (C06, C41). After the backup there is no third person and no second round (C42).
- **One incident per alert.** Twenty alerts for one fault made twenty incidents and 30 emails, 60 if nobody answers (C13).
- **Low urgency also goes to the backup after five minutes**, and is not raised when support hours begin (C22, C33).
- **Pages leave with the minute job.** A fault or an answer inside the first minute sends nothing (C03, C39).
- **Incidents stay open after the monitor recovers.** With every old answer copied, 79 were still open at the end.

## Faults, each with its place and smallest cure (cures not tried)

1. **A new outage is silent if a person closed the last one** (C08). The alert stays active, so the same key counts as a repeat. `src/intake/lifecycle.ts:28`: do not treat an alert as open when all its incidents are resolved.
2. **An expired maintenance window still takes the pages** (C54). Every alert on that service goes to the window’s owner instead of the person on call. `src/family/response-operations/domain.ts:314`: outside the window, answer as if no rule matched. `docs/routed-intake.md` describes this routing, so it is a decision to change, not a slip.
3. **A fault that outlives its maintenance window never pages** (C46). Only an alert’s first signal can start paging. `src/response-policy/model.ts:62`, and line 243 of `on-call-notifications/model.ts`: also start when the alert has never had a run.
4. **A time without a zone turns a warning into an urgent page that never closes** (C12). `src/intake/providers.ts:24`: keep the event, use the arrival time and note it.
5. **"Notification recorded" for a channel with no sender.** `on-call-notifications/model.ts:83`: say "Not sent: no phone sender".

## Five cases a dry run is most likely to get wrong

1. **C08**: it sees a new incident in the old service and says Oncall would page. Oncall is silent.
2. **C54**: it reads the rota and names Noor. Oncall mails Ines.
3. **C24**: it counts "recorded" as reached. Nobody is reached.
4. **C14**: it uses today’s rota. Ravi, then Jonas, were on call; today’s rota gives others, and Oncall keeps only the latest one.
5. **C46**: the export lacks the first signal, so a page looks certain. It should say that signals inside a maintenance window are not in the file.

## Limits

- PagerDuty’s shapes come from its public OpenAPI file. How it behaves (low urgency does not escalate, urgency by severity, grouping) follows the invented settings and general knowledge; its help pages were not read.
- An email is counted as reaching a person even at night. Where that matters the verdict says so.
- The clock never drifts and the mail provider never fails here. Real delivery was not tested.
