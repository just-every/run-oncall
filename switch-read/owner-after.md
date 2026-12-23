# Should we switch from PagerDuty to Oncall?

**Not yet.** Of our 46 incidents between 13 October and 11 November, PagerDuty did better on 14 and Oncall on none. For one nobody can tell. The other 31 would have gone the same. All 14 have causes we can fix, except that Oncall cannot ring a phone.

I gave our three PagerDuty exports to Oncall's dry run. It applies today's setup to past incidents and sends nothing.

| Export | Oncall would have paged somebody | PagerDuty did better | Oncall did better | Nobody can tell |
|---|---|---|---|---|
| 1: 46 incidents | 39, too late for 2, nobody for 5 | 14 | 0 | 1 |
| 2: 2 incidents | 2 | 1 | 0 | 0 |
| 3: 14 incidents, 12 usable | 12 | 0 | 0 | 3 |

Do not lean on export 3. It holds 14 of 212 incidents, and two of those do not say when they began or which service they were about.

**Where PagerDuty did better** (times in UTC)

- **It asked again after Oncall had stopped: 7.** Scanners 18 October; checkout 20 and 29 October and 7 November; invoices 24 October and 6 November; gate 2 on 8 November. On 29 October, with checkout down in two regions, Oncall stops after 20 minutes. Farah answered PagerDuty after 52. Export 2 has one more, on 4 November.
- **Oncall would have told nobody: 5.** Gate 3 on 27 October, because Goran has only a phone. The label printer on 4 November and the gift cards on 5 November, because the same fault had come before and its alert was still open. The fax gateway twice, because Oncall has no such service.
- **It asked the right person and Oncall did not, or too late: 2.** Dina is missing from the last label step (8 November). Dina's low-urgency mail waits 10 minutes, and Dina had answered after 6 (15 October).

**What nobody can tell**

- The checkout certificate on 30 October: the export has no messages for it.
- Whether a mail would wake us. The dry run assumes people answer when they did with PagerDuty, which mostly rang or pushed. So "the same" means the same person had been asked in time, and no more.
- Whether Oncall's mail would arrive, and who was really on call on those days. It used today's rota.
- Whether our monitors sent a clear after somebody closed an alert by hand. If they did, the printer and the gift cards would have paged.

**Before we look again**

1. Make checkout, invoicing, scanners and gates go on asking until somebody answers. Seven of the 14 go with that.
2. Give Goran a contact Oncall can use, and ask Hana to turn on the imported rule.
3. Add the fax gateway or retire it. Put Dina on the last label step and drop the 10-minute wait.
4. Let the monitor clear alerts, and do not rely on closing them by hand.
5. Run the dry run again, then both services side by side with PagerDuty in charge. Only that shows whether mail wakes people.
