# Go back to your other pager

For an owner who wants the other pager to wake people again, for one service or for all, and for the agent that helps. Oncall stays on until the end. An agent cannot see or change the other pager or your monitors through Oncall: use their own tools, or ask the person who can.

**An alarm is open now?** First find out who has it, and ask everybody on call to watch both tools. If nobody does, ask who takes it, and record that person in Oncall (`oncall.incidents.declare` with the alert, then `oncall.incidents.acknowledge`). **Pages fail to arrive right now?** Then do steps 1 to 4 for tonight's shift and the monitor that matters most, and the rest afterwards.

1. **Check that the other contract is alive.** Read its end date and its notice date, and look whether its people, phone numbers and integrations are still there. If it has ended, or ends soon, the owner extends it before anybody touches a monitor. If it cannot be extended, or the product itself is closing (Opsgenie is [announced to shut down on 5 April 2027](move-in.md)), stop here: stay on Oncall until another pager is ready, and go back to that one.
2. **Compare who is on duty in both, then tell people.** Put Oncall's coverage for the next two weeks (`oncall.schedules.read`, then `oncall.schedules.coverage`; or the **On call** page) beside the other pager's rota. Swaps and new colleagues since you moved are in Oncall only. The owner decides each difference and the other rota is corrected, with a working phone number for everybody on duty. Then tell everyone on call which service changes when, what will wake them, and that both tools may page them for the same alarm for a while.
3. **Send an open alarm to both until it is over.** Read `oncall.alerts.list`. The other pager has never heard of an alarm that is already open: a person opens it there by hand and gives it to whoever has it. The monitor's recovery closes the alert in Oncall. It does not reliably close one opened by hand, so a person closes that one after the recovery.
4. **Move one monitor at a time, and test each.** `oncall.integrations.read` lists what sends to Oncall. Add the other pager to the monitor as a second destination and keep Oncall as the first. Say that a test is coming, then send one alarm marked as a test, as severe as the real ones (a warning may page nobody) and under a name of its own, so that it touches no real alarm. Go on to the next monitor when the person on duty has acknowledged the test in the other pager and its recovery has closed it in both.
5. **Leave Oncall as it is until the owner has decided.** Keep its sources, rotas, page rules and people, and keep every monitor sending to both. Do not quieten its alerts to avoid double pages. The owner decides, in writing, after the other pager has woken somebody for every monitor. A decision from before the tests does not count.
6. **After that decision,** remove Oncall from one monitor at a time, and only while it has no open alarm. A person finishes the open incidents and closes the sources under **Settings → Integrations**; an agent can close those it opened itself with `oncall.integrations.revoke_source`. If only one service goes back, stop there: with nothing sending to it, its rota can stay, and the other services are not touched. If all of them do, an administrator [exports everything](data.md#export-everything) before Oncall is removed.

## How long to keep the other contract

**You are going back:** it must not end. Look up the notice date today, because it can be much earlier than the end date, and extend first.

**You are moving in:** keep it alive so that this way back exists. Let it end only when all of this is true:

- the line at the top of every Oncall page [no longer asks you to keep the other pager](paging.md#what-the-settings-report) for any service. An agent reads the same words under `pagerCoverage` in `oncall.analytics.read` with `view` set to `readiness`;
- everyone on the rota has been on duty for one full turn with Oncall and has answered a page from it. For somebody who is only ever the backup, let the first person leave a test unanswered;
- no alarm that began in the other pager is still open;
- the owner has said so, in writing.

Put the notice date in a calendar, a month ahead. If one of these is still missing on that day, extend the contract.

## Put back an earlier version of Oncall

Starting a different version on the same store makes no paging attempt by itself. The next scheduled run can still retry an earlier page. Even with paging off, queued response events can go to approved integrations. Before switching versions, [check the waiting work in Readiness](readiness.md#before-your-shift).

**Back to 0.5.103** requires no migration. Going back is for inspection. Stop Oncall and take a consistent backup. Open the complete signed 0.5.103 release on a stopped, isolated copy of the latest stores and bindings, with paging off. Keep all later answers, pages, schedules and keys. Do not restore old data over them, replay events or resend pages. Go forward to 0.5.104 or a repair on the latest state before you resume.

**Going back does not undo keys or the policy.** If the first key started the default policy, 0.5.103 keeps it in force and that key goes on working, also to page people. Before you go back, open **Agents**, read the policy, and stop each key you do not want or pause all agents. The old fault returns: on a fresh installation a first key made with 0.5.103 shows no tools until you save the answers.

**Back to 0.5.102** requires no migration. Stop Oncall and take a consistent backup. Try the complete signed 0.5.102 release on an isolated copy first, with paging off, then run it on the same stores and bindings. Keep all later answers, pages and schedules. Do not restore old data over them, replay events or resend pages. Reports and alert pages will again credit the wrong person after a shared answer has ended, and show retried pages at their first attempt. Save any shift report you need first. New comparisons use the old rules again. Cover you already saved keeps its exact times.

**Back to 0.5.101** requires no migration. Run the complete signed 0.5.101 release on the same stores and bindings. Refresh open clients. The next-run panel disappears. Check unanswered alerts and page logs for failures or skips and have an administrator inspect the integration outbox. Pending work can still run. Keep saved answers and schedules. Do not restore old data, replay events or resend pages.

**Back to 0.5.100** requires no migration. Run 0.5.100 on the same stores and bindings. Keep saved answers, monitor events and rota edits. Check incident links and each open alert after answering. The older grouping can misstate who still needs an answer. Use the first accepted clear per alert generation for shifts and verify repeated rota times in UTC. Do not rewind data, repeat imports, replay acknowledgements or resend pages.

**Back to 0.5.99** requires no migration. Keep the same stores and bindings. The saved rota still includes later changes to cover. The swap card shows only what was accepted, so check the rota timeline or calendar for the person on duty and any gaps. When a clock hour repeats, compare the offsets. Do not rewind the stores, repeat imports or resend pages.

**Back to 0.5.98** requires no migration. Run it on the same stores. Saved dry runs from both versions stay readable. The unsaved comparison in `oncall.analytics.read` is unavailable, and a new replay can credit a page scheduled after the person answered. Keep the original history and use 0.5.99 or later to check those counts. Pending pages, rotas and incidents stay as they are. Do not rewind the stores or repeat an import.

**Back to 0.5.97:** nothing has to be done first. There is no migration, and rotas, incidents, pages that wait and every figure stay as they are. In 0.5.97 an agent that asks `oncall.schedules.read` for the second service of a shared rota gets no rota, so do not read an empty list as nobody on duty: look at **On call**. An agent with access to only some services can again report too few scheduled hours without saying so.

**Back to 0.5.96:** nothing has to be done first. There is no migration, and rotas, incidents and pages that wait stay as they are. Only the figures in **Reviews → Response numbers** change until the next update. For a rota that covers several services, 0.5.96 gives the hours to the first service only and counts answers for the others as outside coverage. A report as of an earlier moment also counts answers that came later. Do not compare its load figures with an export from 0.5.97.

**Back to 0.5.95:** nothing has to be done first. There is no migration, saved rotas stay as they are and pages that wait are still sent. Incidents that rose by themselves stay readable. A schedule change you were reviewing has to be reviewed again. Until the next update, 0.5.95 tells you less about who comes next:

- **Next hand-over** can name a time when only another layer opens and the same person stays on, or a midnight at which nobody changes. It does not warn that a gap comes first. Read the timeline and **Gaps this week** for the real change.
- When a layer starts or ends in an hour that the clocks skip or repeat, the timeline, the gaps, the preview and the calendar feed can be wrong for up to a day. **Now** is right. If an alert is unanswered at that moment, the person who takes over can be paged up to a day late, so tell them yourself.

**Back to 0.5.94:** there is no migration, and pages that wait are still sent. First check in Oncall which pages wait and who has each open alert. An incident can now rise to high by itself, and plain 0.5.94 does not know that entry on its timeline. It still pages and shows the incident, but it refuses to make or restore a checkpoint, to restore an archive, to erase a record or to bring over a PagerDuty account. So build 0.5.94 with this addition, in a separate checkout, before you need it:

```sh
git checkout 8fd7a3675171aee440281746c5539d75f61d7d64
git checkout v0.5.95 -- src/response-policy/archive.ts
```

In `src/response-policy/model.ts`, put `export` in front of `const raisedHigh` and add this line below that function:

```ts
export const urgencyRaiseText = 'A new trigger raised the opening alert and this incident from low to high urgency.';
```

Run `pnpm install --frozen-lockfile`, then `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock`, commit the change and deploy it to the same stores with the same settings. Do not restore the backup, repeat an import or send a page again. Risen incidents stay high until a person changes them, and that change is kept when you update again. A new critical raises its alert but no longer the incident, so filter **Alerts** by high urgency as well.

Every earlier version below has the same limit once an incident has risen by itself. Go back to 0.5.94 with this addition and stay there if you can.

**Back to 0.5.93** — Run that version against the same stores and bindings. There is no migration. Keep your monitor on the same address. Check urgent alerts by hand because that version can miss an unanswered alert when no escalation started. Key permissions and paging stay the same. A live rota can still page without a policy. Going back does not undo adoption.

**Back to 0.5.92:** nothing has to be done first, and pages that wait are still sent. Four things change until the next update:

- The [address for a monitor outside Oncall](paging.md#watch-oncall-from-outside) no longer answers with `pages-ok`, so that monitor alarms. Let it ask `GET /health` for the time being. The same address works again after the update.
- An imported escalation forgets the people whose level passed while the minute job stood still, and a step in which nobody can be told keeps its whole wait.
- The owner gets one text, not three, while mail is silent.
- A text whose answer is lost goes every 5 minutes for as long as nobody answers, not every 30 minutes after the first hour. If a gateway reports the time-out, it goes every minute.

**Back to 0.5.91:** do step 3 below and leave out the other steps. 0.5.91 gives up a text that waits, and nobody is paged for it. Keys made at `/agents/keys` do not work there and work again after the next update, until their last day. Stop them first if you do not want that. 0.5.91 does not know the switch for records coming in under **Agents**, so look at **Allow Business imports** in the owner’s own settings once you are back.

**Back to 0.5.90 or earlier:** that version does not know some of what this one keeps. Before you install it, an administrator does these four things, in this order:

1. **Choose Nobody else as the third person on every rota.** Open the rota from **On call**, then **Paging policy**. The earlier version never pages that person, and refuses to export its paging records while one is named.
2. **Turn off one page for an outage on every service.** Set **Alerts that page together** on the service page to **Off: every alert pages by itself**. The earlier version pages once for every alert and refuses to prepare a handoff while the setting is on.
3. **Wait until no page is waiting.** **Settings → Readiness** shows none under **Pages waiting to be sent**, and no open alert is still being escalated. The earlier version gives up a page whose first try failed, sends what waits for the Business relay as one page for every alert, and pages no third person. It also counts an alert as answered with its outage when this version pages it again because the person who answered could not be told. If you cannot wait, tell those people yourself and acknowledge the alerts.
4. **Get people's records under 1 MB.** **Settings → Readiness** shows less than 100 per cent under **Room for people’s records**. Above it, the earlier version refuses more than this one does. [Export everything](data.md#export-everything), then erase what you no longer need under **Settings → Archive**.

Export a copy with the earlier version once it runs. It refuses to restore an archive that this version made while one of the first two settings was on, or that holds an alert which had a third step or an incident that a later alert of its outage joined. When updating again later, check pending work and choose both settings again.
