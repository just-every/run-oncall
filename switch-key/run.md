# Is the dry run right? How to check it on another commit

An owner decides to leave PagerDuty on what `oncall.history.dry_run` says. This folder holds saved incidents whose right answer is known, because each was also sent to a running Oncall at its own time. Every company, person, address and number is invented. Nothing here reaches a provider: the Worker runs locally and its network edge is captured.

| File | What it is |
| --- | --- |
| `make-histories.mjs` | Writes the three PagerDuty exports: 46 incidents, 2 incidents, and 14 that are damaged as a hand-saved export is |
| `setting.json` | How Marrowby Freight set up Oncall: people, rules, rotas and steps |
| `truth.json` | For each incident, which service did better and why, with what each really did |
| `eight/` | Eight incidents of a second company, each of another kind, with their own setting and truth |
| `load.mjs` | Opens a built checkout and puts the company in it through the product's own HTTP doors |
| `measure.mjs` | Sends the incidents to that Oncall and writes down whom it reached and when |
| `convert.mjs` | What a careful agent would send as `events`, from the export alone |
| `compare.mjs` | Gives the histories to the dry run and counts right and wrong by verdict |

The exports are generated because they are 600 KB as files. The same bytes come out every time. `sha256sum` begins `1c167fb0`, `31ab9045` and `a81cf308` for the three `pagerduty.json` files, `9d1a1000` for `history-3/pagerduty-importable.json`, and `e594b853` for the eight.

## Run it

Build the commit you want to judge with the pinned Node.js and pnpm, then from its root:

```sh
node switch-key/make-histories.mjs
node switch-key/eight/make-eight.mjs
node switch-key/compare.mjs . /tmp/said
node switch-key/compare.mjs . /tmp/said-eight switch-key/eight
```

`compare.mjs` takes about two minutes, most of it the import of the first history. It prints each difference and keeps the full answers in the folder you name. To judge a commit without this folder, build it anywhere and give its path in place of `.`.

`history-3/pagerduty-importable.json` is the third export without the two faults for which the import refuses a whole file.

## Measure the truth again

Do this when live paging itself has changed, because then the truth may have changed too:

```sh
node switch-key/measure.mjs .
KEY=switch-key/eight node switch-key/measure.mjs . history-1
```

It writes `measured/`, which holds the messages that really left, minute by minute. The verdicts in `truth.json` were written by hand from it. They follow the principles at the top of that file. "arguable" marks the ones a fair second reader might judge otherwise.

Do not commit `history-*/` or `measured/`.
