**Yes, an owner can now decide on this dry run whether Oncall would have asked the right person in time, but not whether a mail would wake them. The worst untrue thing it said: from an imported PagerDuty export, "No acknowledgement was recorded" for all 46 incidents, and the old service better on 2. It was better on 12 others, and the two it named were neither.**

## Right and wrong, by verdict

Sixty-two invented incidents, each also sent to a running Oncall to learn what it really does. Each cell is right of all.

| Said by the dry run | Old better | Ours better | Same | Nobody can tell | All |
|---|---|---|---|---|---|
| First run, import (46 incidents) | 0 of 12 | 0 of 2 | 0 of 29 | 1 of 3 | **1 of 46** |
| First run, events the company's agent built | 11 of 13 | 0 of 2 | 16 of 39 | 4 of 8 | **31 of 62** |
| After the cures, import and events alike | 13 of 13 | 0 of 2 | 39 of 39 | 6 of 8 | **58 of 62** |
| My eight new cases, given once | 3 of 4 | 0 of 1 | 3 of 3 | none | **6 of 8** |

The two misses among the eight showed two more causes. With those mended it is 7 of 8, but that second count proves little. The 62 were in front of me while I mended, so the eight are the fairer number.

The 31 differences of the first run: the dry run was wrong in 25. Its words misled the agent in 2 (an unsaved log had to be sent as "0 messages"; an incident with no service was given one). In 2 nobody can know from an export. In 2, the fax gateway, the examination was too careful. The agent, shown 12 examples, guessed the rest and got 28 of 62.

**The three suspicions about `askedLonger` were all true.** A missing count was read as zero: 30 October 03:25 came out "same". Messages were compared with pages per channel: four late answers were called PagerDuty's although it had gone quiet too. And "same" was said because the first person matched, though nobody was being asked any more, in that same 30 October case.

## Causes, places and commits

| Cause | Place in `src/dry-run/` | Commit |
|---|---|---|
| Longer asking judged by counts, not by when the old pager last asked | `report.ts`, `replay.ts` | `c2b2a54` |
| An imported log was not matched to its incident | `events.ts` | `e5d9d37` |
| A gap in the record was read as "nobody answered" | `events.ts` | `e5f8f29` |
| An alert closed by hand was treated as cleared, so its repeat seemed to page | `replay.ts` | `53a1442` |
| Channels this installation cannot send by were assumed | `replay.ts` | `38b98ea` |
| A rota change inside the period lost its date | `replay.ts` | `5a64850` |
| Judged by who comes first today, not by who had been asked by then | `report.ts` | `f7c2ba8`, `56d5d0c` |
| Losses beyond the 12 examples were not counted | `report.ts` | `e7484be` |
| Shorter steps in Oncall were called a loss | `report.ts` | `21f5476` |
| An answer that ran out in PagerDuty was read as final | `events.ts`, `report.ts` | `cd3a2e6` |

**It sends and changes nothing.** I compared all 201 tables before and after two dry runs and half an hour of the minute job. No message or other request left. The only new or changed rows were its own answer and the usual record of an agent call. `oa_limits` changes without a dry run too.

## Still different from the truth

- Fax gateway, twice: the truth says there is nothing to compare. I kept "old service better", because Oncall would tell nobody.
- 17 October 20:31 and 3 November 04:18: arguably Oncall's gain. It says "same", because an export does not show who had left or when the old steps ended.
- "Billing queue stuck", of my eight: Oncall would have asked another person, so it says nobody can tell, and why.

## What an owner still cannot learn

Whether mail wakes people as a call does, and whether it arrives. Who was on call then: it uses today's rota. Whether a monitor sent a clear after a close by hand. Anything about an incident whose log is missing or cut off.

## Not tried, and one thing to know

- `owner-before.md` was written by a fresh agent. The agent that was to write the second page was stopped before it began, so **I wrote `owner-after.md`**, from the mended answers but knowing the truth. No fresh reader has tested the new words.
- Not tried: a real export, a service other than PagerDuty, more than 46 incidents, a side-by-side run, the full test suite.
- Live paging, not changed: a fault that returns after its alert was closed by hand, or after its steps ran out, pages nobody until the monitor clears it. A rule delay longer than its step is dropped without a word.
