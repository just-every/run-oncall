# Run it locally

Install the `rer` command once:

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
```

Or use `npm install -g @runeditrun/rer`. You need Git and Node 22 or later, on macOS, Linux or Windows with WSL2; `rer` provides the checkout's pinned Node and pnpm tooling.

From this checkout:

```sh
rer dev
```

`rer dev` installs everything, creates a local development owner and prints a private `RER_OPEN` link that opens as that owner. On first launch, `/setup` confirms the read-only owner details; later launches open the app directly. For a real mailbox, run `rer install` then `rer setup --owner-email you@example.com` before the first `rer dev`. Unattended setup uses a private answers file (`rer setup --answers PATH --non-interactive`); see [Getting started](docs/getting-started.md#explicit-and-unattended-setup). Setup's temporary app stops before the command exits; run `rer dev` to keep serving the app.

After the first start, check the install with one schedule that has the owner on it: add a service under **Settings → Services**, choose **On call → New rota**, keep the owner as the primary person, set **Starts** to a time that has already passed and choose **Create rota**. **On call** then shows the owner as on call now. Known accessibility gap: below 900 px wide, including 390 px, the side rail is hidden and the installation name shows in the top bar, which is a plain `div` with no landmark role, so a screen reader cannot jump to it by landmark.

`rer dev --as signed-out` selects the signed-out persona. The compatibility flag `rer dev --login` still opens automatic owner entry. Ordinary `/signin` email sign-in sends only through a configured remote mail provider with real credentials; no sender is configured by default. The app does not capture mail or print sign-in tokens. Stop with Ctrl-C or `rer dev --stop`; stop preview with `rer preview --stop` before building or verifying.

```sh
rer build
rer preview
rer verify
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes
rer reset --yes
rer deploy --dry-run
rer describe
rer check
```

Export includes supported durable records and the import journal, excluding sessions and dev credentials. Import requires an empty destination and explicit confirmation. Reset deletes local data and owner settings. A deploy dry run builds and validates a local plan without credentials or Cloudflare requests and changes nothing remotely. It does not check target secrets, deployment permissions, remote readiness or mail delivery. Release 1 supports hosted incident coordination alongside your existing pager. Paging is off by default. Coordination can run without an independent standby. See [Getting started](docs/getting-started.md#host-for-your-team) for `rer deploy`, required mail configuration and removal. Use `describe` for flags and `doctor` for missing local prerequisites.

To prove the hosted tool's mail once, run `rer signin --mail` from the checkout that deployed it: it asks the tool, through its own sign-in door, for the owner's sign-in mail and prints the tool's answer.

Read CONTRACT.md and ACCEPTANCE.md. This seed owns UI, API, storage, authentication and migration integration. Keep the visual language in BRAND.md and the real controls. Current-member authority is checked inside server handlers and import SQL transactions. On local and hosted apps, the configured owner uses native email links when mail is enabled or guarded rer signin when mail is explicitly off, while admin-created team members sign in at `/signin/local` with an installation-local workspace name and password. Oncall sends no invitations. Only anonymous first-admin bootstrap at `/api/setup` remains loopback-only. No private Start transport is used; the Start document is a shell and private data uses protected HTTP APIs. New transports require unauthenticated, expired, revoked and valid-session proof.

Keep released migrations immutable. New migrations must prove held-data upgrades. Never special-case inputs, weaken tests or create application mocks/fallbacks. Tests guard user-visible flows through emitted Worker HTTP or browser doors; data import/restore and authority require malformed-input, revocation, concurrency and rollback proof. Replace obsolete tests explicitly and report them. No pin tests. Run the tests you touched and the typecheck, then `rer verify` before proposing a change. Run one heavy job at a time, keep at least 15 GiB of disk free, and stop every process you start. Never print secrets.

Owner direction dated 16 October 2026 lifts the hosted Hold for release 1 coordination beside the existing pager. Coordination deployment has no standby prerequisite. An actual account operation still needs authorization for the account and operation; use the operator's Cloudflare credentials and record commands and results without secrets. Hosted email-link sign-in requires configured remote mail; explicit MAIL_PROVIDER=none uses guarded rer signin with the deploying credentials and recorded deployment, and `rer deploy` claims the owner automatically and retires the setup token. Removal uses the same Cloudflare credentials and `rer deploy --remove --yes`, with empty provider readback.

Optional SMS paging uses the Business platform relay with `TEXT_RELAY_URL` and the same relay `MAIL_API_KEY`. The scheduled job follows saved rule delays, sends email first when both channels share a due time, and omits `to` when the selected responder is the owner. The owner confirms their mobile in the relay Account. Tests may use a local network-edge recorder or approved stage test credentials. Live provider setup and owner confirmation require their own authorization. Keep the existing pager authoritative and keep synthetic receipts out of delivery evidence. See [Paging](docs/paging.md).

## Contract documents

CONTRACT.md is the only acceptance text and status source, written to the RER contract standard. ACCEPTANCE.md, docs/CLAIMS.md and the Status summary rows are generated from it; never edit them by hand. After any CONTRACT.md change, run the generator, then `node src/base/contract-docs.mjs check`, and regenerate the source lock last. Landers regenerate after a rebase:

Lander-Regenerate: node src/base/contract-docs.mjs write
Lander-Regenerate: node src/base/contract-docs.mjs check
Lander-Regenerate: node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock

The historical edition-authoring 1.1.0 snapshot remains in `scripts/edition-authoring/`. After adopting the package pin, regenerate the source lock with the pinned package that Verify uses: `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock`, then run that same tool's `check`. Its toolchain identity must agree with the installed package.

## Upstream module documentation

Documentation under `src/base/` and `src/modules/` is carried with copied upstream source. Its test paths and commands describe the upstream module trees; those test directories are not shipped in this edition. For local verification, use this checkout's `package.json` scripts and files under the root `tests/` directory.

`rer verify` runs the complete suite. `pnpm test:flows` selects the HTTP and checkpoint journeys; `pnpm test:browser` selects the two desktop browser journeys and the managed installation journey with its 390-wide smoke. Both group commands build and typecheck first. CI shares its production build across the shards. The browser shard runs the core product journey. The runtime shard also runs the independent member coordination journey and hosted verification. The hosted shard runs the product settings/documentation sweep and the independent agent browser journey. With no `ONCALL_PRODUCT_PART` selected, the product browser script still runs both product parts and the agent browser journey. Local browser group selection follows the plan’s browser lanes, separately from a shard’s need to install Chromium, so moving a browser part beside an HTTP lane preserves both `pnpm test:browser` and `pnpm test:flows` coverage. The agent journey runs through `tests/runtime.mjs` with `ONCALL_RUNTIME_PART=agents`; the intake shard keeps machine, email and routing coverage. With no runtime part selected, the runtime script still executes both machine and agent journeys.

## Shared file import door

PagerDuty, Opsgenie, Splunk On-Call, Jira Service Management Ops and Better Stack saved exports share the owner-session and opted-in signed Business door (`src/move-in/door.ts`, `owner-door.ts`). Upload/plan retain custody and bookkeeping but write zero native objects; fingerprint-reviewed apply/resume, native reconcile and newest-first undo use the same lineage. Business settings/key revocation belong to the installation owner; owner imports remain available with Business off. Extend `tests/import-door.mjs` rather than registering another journey. It proves synthetic bounded standing approval, replacement/reconcile/layered undo and refusal with paging OFF; it supplies no real-export, live-account, hosted receipt or browser-reconciliation claim. Preserve OC-038/OC-040 partial and OC-074 missing. See [MOVE-IN.md](MOVE-IN.md#optional-business-imports) for the five namespaces, custody/erasure and proof limits.
