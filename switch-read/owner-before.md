# Should we switch from PagerDuty to Oncall?

**Not yet. Keep PagerDuty as the pager.** On our own history Oncall, as set up today, would have missed or given up on incidents that PagerDuty got answered. It would also have reached everyone but you by email only. PagerDuty mostly rang, texted or pushed to phones.

I replayed our three exports through Oncall's dry run, which applies today's setup to past incidents and sends nothing.

| Export | Dry run's result |
|---|---|
| 1: 13 Oct – 11 Nov, 46 incidents | Oncall pages somebody for 41, is too late for 2 and reaches nobody for 3. PagerDuty did better on 16; I count 15 (see below). |
| 2: 28 Oct and 4 Nov, 2 incidents | One the same. PagerDuty better on the other. |
| 3: 14 Oct – 10 Nov, 13 incidents replayed | Oncall pages somebody for all 13, none marked better for PagerDuty. **Don't rely on this one:** the file holds 14 of 212 incidents, several damaged. |

**Where PagerDuty did better** (dates in UTC)
- **Oncall stopped asking before anyone answered: 11 incidents.** Checkout 20 and 29 Oct, 4 and 7 Nov; tracking 26 and 30 Oct, 6 Nov; labels 28 Oct, 8 Nov; depot scanners 18 Oct; stuck invoice run 24 Oct. The worst was "Checkout down in two regions" (29 Oct): Oncall stops after 20 minutes, and Farah answered PagerDuty after 52.
- **Depot gates: 2.** Goran has only a phone number, which Oncall cannot call, and Hana's rule was never turned on. For "Gate 3 will not open" (27 Oct), nobody would have been paged. For "Gate 2 stuck open" (8 Nov), only Edwin could be reached; Hana was the one who answered.
- **Fax gateway: 2** (17 Oct, 3 Nov). Oncall has no such service, so the alarms would not arrive.
- **Stock sync, 15 Oct: 1.** Dina's low-urgency email waits 10 minutes in Oncall; Dina answered PagerDuty in 6.

**Where Oncall may have done better: 2 incidents**
- "Checkout certificate rejected" (30 Oct) and "Invoice emails bouncing" (6 Nov). PagerDuty's log shows no message to anyone, and they were answered after 43 and 62 minutes. Oncall's rules would have sent an email within about a minute.
- This is my reading. The dry run scored the invoice one for PagerDuty, because it counted two hand-overs that sent no message.
- Oncall also sends fewer messages (108 against 193 in export 1). I don't count that as a win, since much of the gap is stopping sooner and using fewer channels.

**What we cannot tell**
- Whether an email would have woken anyone. The dry run assumes people answer exactly when they did with PagerDuty, so even its "same" results are untested, above all at night.
- Whether Oncall's messages would be delivered.
- Who would have answered when Oncall starts with a different person, or when nobody answered PagerDuty either.
- The dry run lists only 12 incidents per export. For the other 34 in export 1, I applied its rules by hand; my count matches its total of 16.

**Before we look again**
1. Give everyone a way to be woken. Today Oncall has no phone calls, and its texts reach only you. **If that cannot change, I would not switch.**
2. Make checkout, tracking, labels and invoicing keep asking until someone answers.
3. Fix the gates: a contact Oncall can use for Goran, and Hana's rule turned on.
4. Add the fax gateway, or decide to retire it. Remove Dina's 10-minute delay. Add Dina to the last label step, as in PagerDuty.
5. Export all 212 incidents for export 3, rerun the dry run, then run both side by side with PagerDuty in charge.
