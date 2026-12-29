# Incoming shift check

Open **On call → check the next scheduled run** and read the first sentence after **Refresh readiness**. A failed or skipped page can lead to another check even with zero retries. Inspect **Alerts → Who this alert goes to** for the page log. Keep the existing pager responsible. The saved schedule alone cannot rule out early contact.

## Local observations

The comparison uses a disposable local D1 store, the emitted Worker and Chromium at 390 × 844. The clock is fixed at 30 seconds past a minute. One recorded primary page failed 30 seconds earlier. The five-minute primary wait started one minute before the observation. There are no queued retries or response events.

| Observation | Parent `f975f4fc` | Candidate |
| --- | --- | --- |
| Saved alert check | One later, zero due through the next minute | Same |
| Failure with a text relay configured | “No waiting pages or response events are due by the next minute.” | “1 alert may be checked again after a failed or skipped page. The next run could page another responder early.” |
| Same primary marked accepted | Same quiet first line | Zero rechecks, same quiet first line |
| Bad text retry time, one valid email retry due now | Both channels unknown | HTTP 503, email due now, text timing unknown |
| One queued event changing to sending | Combining the earlier queue count with a later backlog read could show both | One observation shows either queued or sending. A sending claim has an unknown outcome. |

In one run the next minute was 08:53:00 UTC and the saved second step was 08:56:30 UTC. The existing `untoldPages` read found one record. Applying `endStepWait` only to an in-memory copy moved the backup step 210 seconds earlier. Marking the fictional row `sent` removed the candidate. A failed and a skipped record for the same alert counted once. The ten-minute cutoff includes the exact boundary and excludes a failure one millisecond older.

With both channels off the panel still describes the recheck and states that paging is off. A missing recheck source leaves the saved schedule and retry counts visible with HTTP 503. The test also reverses the malformed channel and checks for an owner text due at the next minute. A fixture update during refresh leaves exactly one event across the two panel totals.

## Repeat without a scheduled run

Use this candidate checkout with the pinned Node 22.20.0, frozen pnpm 10.12.4 install, local Chromium and the Cloud reaper. From the repository root, the comparison below builds a detached copy of the parent with the same dependencies. It never changes the current branch. To check only the candidate, omit the parent setup and the final path argument to the browser test.

```sh
(
  set -eu
  export PATH="$HOME/.toolchain/node_modules/.bin:$PATH" COREPACK_HOME="$HOME/.corepack"
  export npm_config_ignore_scripts=false WRANGLER_SEND_METRICS=false
  export ONCALL_CHROMIUM_PATH="$(command -v chromium)"
  parent="$(mktemp -d "$HOME/shift-parent.XXXXXXXX")"
  git worktree add --detach "$parent" f975f4fcb6c1aa1209e7873e245874320ff1e3dc
  remove_shift_parent() {
    if [ -L "$parent/node_modules" ]; then unlink "$parent/node_modules"; fi
    git worktree remove "$parent"
  }
  trap remove_shift_parent EXIT
  ln -s "$PWD/node_modules" "$parent/node_modules"
  (cd "$parent" && "$HOME/reap" corepack pnpm@10.12.4 exec vite build)
  "$HOME/reap" corepack pnpm@10.12.4 exec vite build
  "$HOME/reap" node tests/shift-start.mjs "$parent/dist"
  "$HOME/reap" corepack pnpm@10.12.4 run typecheck
  "$HOME/reap" node src/base/contract-docs.mjs check
  "$HOME/reap" node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check
)
```

The test loads the parent on the candidate's store, then reloads the candidate. Rollback restores the misleading first line. Returning to the candidate restores the warning. The alert, saved deadline, page log, outbox and audit rows stay identical. There is no migration or configuration change. The test host closes its disposable store and browser on exit.

The browser test includes 2,048 old failures and 2,048 sent or terminal events. An additional local D1 measurement added 50,000 old failed or skipped pages for other alerts and 50,000 sent or terminal events. With the same pending work, the four scheduled-contact reads reported 26 rows read and zero written both times. The query plans used the existing open-page, alert, due-event and sending-lease indexes. This measurement covers only the panel projection on these fixtures.

No scheduled job, outbound operation or provider was used. Browser and Worker external request counts were zero. Actual run time, final eligibility, recipient, attempts, provider acceptance, delivery and acknowledgment remain unknown. The count is a reason to check the alert. It cannot establish that a backup will be contacted.
