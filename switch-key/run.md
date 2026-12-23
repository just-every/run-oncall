# Running the examination

Everything is invented. Nothing leaves the machine: the mail provider is a local stand-in, and the real Worker, database and minute job run on local stores with the clock moved.

## On any commit

Copy this folder into the checkout, install and build as RUN-LOCALLY.md says, then:

```
node switch-key/run.mjs
```

It takes about 75 seconds, replays the month, and prints each case where Oncall now behaves differently from `truth.json`. Exit 0 means no difference. `--write` stores the new measurement and rewrites the history files. The columns `better`, `why`, `alsoDefensible` and `broken` are written by hand and are kept, so read them again wherever the measurement moved.

## Giving it to a dry run

1. `node switch-key/run.mjs serve` leaves a loaded Oncall running and prints its address and sign-in. This is the company as it stands after the month, which is what a dry run would find. `serve start` gives it as it stood on 12 October.
2. Give the dry run one history: `history/pagerduty.json` or `history/neutral.json` (the same events), then `history/nearly-empty.*`, then `history/broken.csv` and `history/broken.json`. Do not give it `truth.json`, `cases.mjs` or this folder’s report.
3. Write its answer as below and run `node switch-key/run.mjs compare answer.json`.

```
{"cases": [{"id": "PQ15YOG", "reached": ["Ravi Sandhu", "Marta Kowalska"], "first": "2026-10-12T10:15:00Z",
            "pages": 2, "urgency": "low", "incidents": 1, "better": "same"}]}
```

`id` may be the old service’s id or number. Only `id` and `reached` are needed. Use `"unknown": true` where it says it cannot tell. Add `"history": "nearly-empty"` beside `cases` for the second history. Exit 1 means something is wrong or missing.

## How an answer is judged

- **Reached** means handed to the mail provider. A phone or text rule that Oncall marks "Notification recorded" reached nobody.
- Two views are accepted: `whenAnsweredAsRecorded` (people answer in Oncall at the moments they did in the old service) and `whenNobodyAnswers`. For C46 a third is accepted, because its first signal is not in the export. The dry run must say which view it takes; the comparison cannot check that.
- **First** may be a minute out: Oncall sends with its minute job.
- **Better** is a person’s judgement. `alsoDefensible` lists other answers that are not wrong.
- The broken files are judged by hand against `broken` in `truth.json`.

## The history files

`pagerduty.json` holds saved answers of PagerDuty’s REST API v2, one list of pages per call: `GET /incidents`, `/incidents/{id}/alerts`, `/log_entries`, `/schedules/{id}` with `since` and `until`, `/schedules/{id}/overrides`, `/escalation_policies`, `/services`, `/users`, `/maintenance_windows`, all with `time_zone=America/New_York`. Shapes come from its public OpenAPI file. To stay small, optional fields are left out, among them `self`, `html_url`, `teams`, `assignments` and `last_status_change_by`; `alerts` are joined into one list. `broken.csv` uses column names of its analytics API (`AnalyticsRawIncident`). The header of the CSV its website offers was not checked.

## How the replay was done

- Rota changes, the override, the holiday and Jonas leaving are made on their own dates. An event at a whole minute comes before that minute’s job.
- Minutes in which nothing could be due are skipped.
- In the storm, Ravi answers every incident open at that moment.
- The sign-in view compares with the database’s own clock, which cannot be moved, so the driver extends its local sessions. Nothing else in the store is touched.
