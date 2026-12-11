# Getting started

Oncall runs on your own computer first. Open a terminal (on a Mac, Terminal in Applications → Utilities; on Windows, your WSL2 distribution), copy this line into it and press Enter:

<!-- rer:local-recipe -->
```sh
ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' https://github.com/just-every/run-oncall/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG" && mkdir run-oncall && cd run-oncall && git init -q && git remote add origin https://github.com/just-every/run-oncall && git fetch --quiet --depth 1 origin tag "$ONCALL_TAG" && git checkout --quiet --detach "refs/tags/$ONCALL_TAG" && curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev --host localhost
```

Already have Node 22 or later?

```sh
ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' https://github.com/just-every/run-oncall/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG" && mkdir run-oncall && cd run-oncall && git init -q && git remote add origin https://github.com/just-every/run-oncall && git fetch --quiet --depth 1 origin tag "$ONCALL_TAG" && git checkout --quiet --detach "refs/tags/$ONCALL_TAG" && npx -y @runeditrun/rer dev --host localhost
```

macOS, Linux or Windows with WSL2. git is required; rer brings Node and pnpm.
<!-- /rer:local-recipe -->

The line clones the latest published Oncall release into a `run-oncall` folder, installs `rer` and the app's dependencies, prepares the local database and a local owner, and starts Oncall. On a busy Mac, the first local start can take several minutes. `rer dev` prints progress every 20 seconds and tells you how long to allow. Wait for the private `RER_OPEN` link in the terminal, then open it on the same computer. Treat it like a password. The link opens the configured owner's workspace. This free copy runs only on your computer and sends no email.

After the first start, check the install with one schedule that has the owner on it: add a service under **Settings → Services**, choose **On call → New rota**, keep the owner as the primary person, set **Starts** to a time that has already passed and choose **Create rota**. **On call** then shows the owner as on call now. Known accessibility gap: below 900 px wide, including 390 px, the side rail is hidden and the installation name shows in the top bar, which is a plain `div` with no landmark role, so a screen reader cannot jump to it by landmark.

The following examples use `"$HOME/.local/bin/rer"`. If you started with Node, use `npx -y @runeditrun/rer` in its place.

If you used the installer, restart with `cd run-oncall && "$HOME/.local/bin/rer" dev --host localhost`. If you used the Node alternative, restart with `cd run-oncall && npx -y @runeditrun/rer dev --host localhost`.

For Assisted, Managed and the walkthrough for your own Cloudflare account, see [Put Oncall online](https://run-oncall.com/docs/hosting).

On an alert page, **Who this alert goes to** shows its assigned responder, the backup on the rota now and the recorded notification rules in due-time order, including each step's wait and whether the alert is waiting, due, answered or closed. The backup shown now may differ from a past recipient; the recorded rules and contacts remain the ones held for that run even if you edit today's settings. With a mail sender, due email rules can page the assigned responder. The delivery log shows what Oncall sent or refused. If no rule matched, **Add one** opens **Settings → Team**. — Run Edit Run fleet (sd), 17 November 2026.

## Sign in with a local passkey

On releases with local passkeys, open the private `RER_OPEN` link to enter Oncall as the owner. In Oncall, open your account menu (inside **Menu** on a phone), then choose **Sign-in settings → Enroll passkey** and follow your browser’s prompt. On a later visit to your `http://localhost` address, choose **Sign in → Sign in with a passkey**.

If your running address uses `127.0.0.1`, run `"$HOME/.local/bin/rer" dev --stop` and then `"$HOME/.local/bin/rer" dev --host localhost` in the same checkout. Open the new `RER_OPEN` link. The checkout keeps your schedules and incidents. If your passkey is unavailable, open the private link printed by `"$HOME/.local/bin/rer" dev --host localhost` to get back in.

## Sign-in emails on your computer

`"$HOME/.local/bin/rer" dev --as signed-out` selects the signed-out persona. The compatibility flag `"$HOME/.local/bin/rer" dev --login` still opens automatic owner entry. Ordinary `/signin` email sign-in sends only through a configured remote mail provider with real credentials; no sender is configured by default. The app does not capture mail or print sign-in tokens. Use a real owner mailbox for that flow. After delivery is configured, request an email link on the sign-in page, open the email on the same device and press **Confirm**. The default `rer dev` owner entry above needs no email delivery.

## Stop and start again

Stop the background server with the command below. For a foreground run, Ctrl-C also works:

```sh
"$HOME/.local/bin/rer" dev --stop
```

Your schedules, incidents and team stay in the folder until you [export them](data.md) or reset the installation.

From the same folder, restart with the command above for the installer or Node. If the saved port is in use, run the `"$HOME/.local/bin/rer" setup --port N` command printed in the error, then restart. Your data stays in the same folder.

## Explicit and unattended setup

To choose a real owner mailbox before the first launch, clone the tagged release from the command above, enter `run-oncall`, then run `"$HOME/.local/bin/rer" setup` (it asks for your owner email in an interactive terminal). Or, from the checkout, one verb at a time:

```sh
"$HOME/.local/bin/rer" install
"$HOME/.local/bin/rer" setup --owner-email you@example.com
"$HOME/.local/bin/rer" dev --host localhost
```

`rer install` fetches the locked dependencies. `rer setup` builds the app, applies local migrations and prepares the owner, keeping private settings inside the checkout and out of Git. Setup prints a loopback address such as `RER_SETUP_READY http://127.0.0.1:8790` and stops its temporary app. To open Oncall locally, run `"$HOME/.local/bin/rer" dev --host localhost` and open the private `RER_OPEN` link that `rer dev` prints. Repeating setup preserves the existing owner and data.

In an interactive terminal, `rer setup` can ask for your owner email instead of receiving `--owner-email`. Piping an email to stdin does not answer setup. For unattended use, create an owner-only JSON file, for example `.seed/local-answers.json` containing `{"OWNER_EMAIL":"you@example.com"}`, then run:

```sh
chmod 600 .seed/local-answers.json
"$HOME/.local/bin/rer" install
"$HOME/.local/bin/rer" setup --answers .seed/local-answers.json --non-interactive
"$HOME/.local/bin/rer" dev --host localhost
```

The answers object uses the exact field names in `rer-setup.json`. Other fields have defaults or managed generated values; missing required answers cause a refusal naming those fields. Keep the file out of Git and never put secret answers in command arguments.

To prepare the first services and on-call coverage before anyone signs in, give the agent the owner's name and email, the company profile and its service list in the same private answers file.

```json
{
  "OWNER_EMAIL": "riley@cedarferry.example",
  "displayName": "Riley Park",
  "MAIL_PROVIDER": "development",
  "company": {
    "name": "Cedar Ferry Operations",
    "timeZone": "America/Denver",
    "services": [
      {"name": "Harbor telemetry", "environment": "production", "runbook": ["Check the harbor dashboard"]}
    ]
  }
}
```

On a fresh installation the owner claim creates the owner's workspace membership. Each supplied service gets a weekly rota in the company's time zone starting at setup, with the owner as primary. With no other people listed, the backup slot stays open. The service environment defaults to `production`. Use `"services": []` for a workspace without services, for example before an import. Setup retries preserve existing members, services and rotas. Paging stays off. The private owner link opens **On call**. A company agent needs no owner password or later browser session to prepare this workspace. The signed Business settings and policy doors can then use the claimed owner as sponsor. After an installation archive import, supply the exact archived member ID in `company.restoreAdministratorId` to bind the configured owner to that administrator during setup.

To prepare local team sign-ins in the same run, add the top-level secret field `ONCALL_MEMBERS` to the private answers file. Its value is a JSON string containing a list like the one below. Each password belongs to a new workspace account. Keep the answers file mode 0600 and outside Git.

```json
[{"name":"Telemetry responder","role":"responder","password":"<new private workspace password>"}]
```

The installer creates accounts through the protected member API. If a unique active roster member has the same name and role, setup adds the login to that member. Teammates can immediately use their name and password at `/signin/local`. Repeating the answers verifies the existing login and role. A conflict stops setup and preserves the existing account. The credential stays out of the build, Worker settings and remembered answers.

For existing team accounts, include `"peopleLinks": [{"businessId": "business-person-id", "memberId": "oncall-member-id"}]` inside `company`. Use the IDs from the Business roster and the native workspace. The next signed Business roster revision applies the pairs. Accounts must already be active, have a local credential and hold a compatible role. The signed response reports a conflict for an unavailable account or role mismatch. You can supply new pairs by rerunning setup before the next roster revision.

Every command, flag and what it changes is in the [command reference](../RUN-LOCALLY.md). `rer describe` prints the same from the folder you are in.

### First rota from company answers

Give setup the owner's mailbox and the people who share on-call coverage in a private answers file.

```json
{
  "OWNER_EMAIL": "cameron@example.com",
  "company": {
    "name": "Harbor Instruments",
    "timeZone": "America/Denver",
    "website": "https://harbor.example.com",
    "people": [
      {"name": "Morgan Cole", "email": "morgan@example.com"},
      {"name": "Cameron Lee", "email": "cameron@example.com"}
    ]
  }
}
```

Run `rer setup --answers .seed/company-answers.json --non-interactive` and then `rer dev`. The signed-out lobby shows the installation name. The private owner link opens **On call** with the current primary, backup and next handover.

On an empty installation, setup creates a service named for the company and a weekly rota with handovers at noon in the company's time zone. The claimed owner goes first. A matching mailbox supplies the owner's name while it is still the unconfirmed default. The remaining people rotate in answer order, with the next person on backup. Setup keeps distinct mailboxes as separate responders and shortens roster names over 100 characters. With no people supplied, the owner covers the rota alone. If the company name is omitted, the service is called Operations. The escalation waits three minutes for primary and five minutes for backup when present. The owner’s claimed mailbox and each supplied responder email become work-email contacts with an immediate high-urgency rule. An existing set of contact preferences takes precedence, including an explicitly empty set. People without a supplied email still rotate. Setup leaves sign-in, email verification, sender configuration and text paging to their existing controls.

Setup preserves an existing service, roster, escalation or restored workspace. Later edits to the seeded rota survive another setup. Hours and offers have no effect on coverage.

## Update, host and remove

### Later local updates

From your existing checkout, stop the local servers, back up, and switch to the latest published release. Export refuses while the app runs, so stop it first.

```sh
"$HOME/.local/bin/rer" dev --stop
"$HOME/.local/bin/rer" preview --stop
"$HOME/.local/bin/rer" export --output exports/before-update.rer
ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' https://github.com/just-every/run-oncall/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG" &&
git fetch --depth 1 origin tag "$ONCALL_TAG" &&
git checkout --detach "refs/tags/$ONCALL_TAG" &&
"$HOME/.local/bin/rer" dev --host localhost
```

This restarts the updated local app, applies migrations and keeps your owner, schedules and incidents. `rer` uses the new checkout's pinned toolchain. Do not reset to upgrade.

### From 0.1.0

Stop the old servers before switching releases. 0.1.0 uses the checkout's runner, which the update removes.

```sh
node scripts/rer.mjs dev --stop
node scripts/rer.mjs preview --stop
```

Then [switch this checkout to the latest published release](#later-local-updates).

With Node 22 or later, you can use `npx -y @runeditrun/rer` in place of each `rer` command.

The update applies Oncall's additive migrations. Your data, owner and password accounts are kept; people who sign in with a workspace password sign in once more after updating to 0.3.0. Do not reset to upgrade.

## Host for your team

Compare the shared [hosting options](https://run-oncall.com/docs/hosting), or follow the Oncall-specific deployment details below.

Release 1 supports hosted incident coordination alongside your team's existing pager. Coordination does not need an independent standby. Email paging uses your mail sender, and optional text-message paging is off by default. See [Paging](paging.md). Keep the pager's routes and notification settings in place.

**Hosting is in `v0.3.0` and later.** Start with email off using your Cloudflare account. First prepare the owner in a separate checkout. Install `rer` first if you have not used the installer above. It provides its own Node and pnpm.

```sh
curl -fsSL https://runeditrun.com/install.sh | sh
ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' https://github.com/just-every/run-oncall/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG" &&
mkdir oncall-hosted && cd oncall-hosted && git init -q &&
git remote add origin https://github.com/just-every/run-oncall &&
git fetch --quiet --depth 1 origin tag "$ONCALL_TAG" &&
git checkout --quiet --detach "refs/tags/$ONCALL_TAG" &&
"$HOME/.local/bin/rer" install &&
MAIL_PROVIDER=development "$HOME/.local/bin/rer" setup --owner-email you@example.com
```

Already running Oncall locally from `run-oncall`? Keep that folder and its data, and use the fresh `oncall-hosted` checkout above for hosting. Hosting never uploads local records. See [Transfer local coordination records to hosting](data.md#transfer-local-coordination-records-to-hosting) before planning a move; [Export and restore](data.md) explains local backup and recovery.

Replace `you@example.com` with your owner email. `MAIL_PROVIDER=development` prepares the owner locally without sending email. Setup prints `RER_SETUP_READY` followed by a loopback address, stops its temporary app and tells you to run `rer dev` for local access. For hosting, continue with the Cloudflare steps below. Set `MAIL_PROVIDER=none` in the private deploy file and run `rer signin` after deployment to get your hosted owner link.

The examples use the named environment `production`. Choose the environment once and use the same `--environment NAME` for deployment, sign-in, updates and removal. Each name has its own hosted resources and deployment record; omitting the flag selects `production`. Names start with a lowercase letter and contain lowercase letters, digits and single hyphens, up to 32 characters.

### 1. Get your Cloudflare account ID and token

Use the Cloudflare account where you want the app and its database to live. You need an account member who can grant the permissions below. No domain purchase or DNS transfer is needed for the default `workers.dev` app address.

- **`CLOUDFLARE_ACCOUNT_ID` identifies the destination account.** In the [Cloudflare dashboard](https://dash.cloudflare.com/), select that account, open **Workers & Pages**, find **Account Details**, and copy **Account ID**. This is the 32-character account ID, not a zone ID. Cloudflare also offers **Search → Copy account ID**. See [Cloudflare's account-ID instructions](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/).
- **`CLOUDFLARE_API_TOKEN` authorizes deployment and removal.** Open your profile menu → **My Profile → API Tokens → Create Token → Create Custom Token → Get started**. Name it for this installation. Add the two permission rows below and set **Account Resources → Include → Specific account → your destination account**. Choose **Continue to summary → Create Token**, then copy the token secret immediately into your password manager or the private file in step 2; it is shown once. See [Cloudflare's token creation guide](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/).

| Permission row | Why this deployment needs it |
| --- | --- |
| **Account → Workers Scripts → Edit** | Upload the app and assets, read deployment identity, manage Worker secrets and its `workers.dev` route, and delete/read back the Worker. |
| **Account → D1 → Edit** | Create, read and migrate the hosted database, issue owner recovery grants, and delete/read back the database. |

These are the minimum permission groups for this checkout's `deploy.json`: one Worker with assets and one D1 database. `Edit` includes the reads needed for ownership checks and removal; API reference pages also call it `Write`. This scope list covers the deploy implementation's Worker and D1 requests through deployment, sign-in and removal. There are no declared queues, R2 buckets, KV namespaces or custom domains in this deployment. The broader **Edit Cloudflare Workers** template includes unrelated permissions and does not supply D1 automatically. See the official [Worker upload API](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/), [D1 creation API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/create/) and [token permission reference](https://developers.cloudflare.com/fundamentals/api/reference/permissions/).

In **Workers & Pages**, also confirm that the account has a **Your subdomain** value ending in `workers.dev`; complete Cloudflare's first-use Workers onboarding if prompted. `rer` reads this existing account subdomain and enables the app's route; it does not create the account subdomain. Existing accounts can use **Change** next to **Your subdomain**. See [Cloudflare's `workers.dev` configuration](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/).

### 2. Save credentials in a private file

The following macOS/Linux/WSL shell commands create a file outside the checkout, readable and writable only by your user (`0600`). The creation step refuses to overwrite an existing file. Run it once, then use your editor to replace the placeholders with the copied values; do not paste real secrets into shell commands or shared logs.

```sh
mkdir -p "$HOME/.config/oncall"
chmod 700 "$HOME/.config/oncall"
(
  umask 077
  set -C
  cat > "$HOME/.config/oncall/production.env" <<'ENV'
CLOUDFLARE_ACCOUNT_ID=replace-with-account-id
CLOUDFLARE_API_TOKEN=replace-with-token-secret
MAIL_PROVIDER=none
ENV
)
chmod 600 "$HOME/.config/oncall/production.env"
vi "$HOME/.config/oncall/production.env"
```

In `vi`, press `i` to edit, replace the two Cloudflare placeholders with the values you copied, then press Escape, type `:wq` and press Enter to save and close. Use your preferred local editor in place of `vi` if you already have one. Save one `KEY=VALUE` per line, without spaces around `=`, `export`, shell substitutions or inline comments. Blank lines and lines beginning with `#` are allowed. One pair of double quotes around a value is accepted; single quotes are literal. Values are read as text, not executed by a shell. The file must be owned by your user, be a regular file with one hard link, and have no group/other permissions; symlinks are refused. Keep it outside Git and keep private backups of both credentials and this checkout's deployment records.

`--env-file` accepts an absolute path or a path relative to the checkout. If a credential helper already set Cloudflare variables in your shell, unset them before running deploy with the private file. For the variables above, run `unset CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_API_TOKEN`. Rer refuses the duplicate sources even when the values match. Use this separate file rather than the local `.dev.vars`: local development keys are refused for deployment. You do not need to invent `OWNER_EMAIL`, `SESSION_SECRET` or `SETUP_TOKEN` entries here: `rer` uses the setup owner and generates new hosted secrets where needed, then retires the one-time setup token.

Mail is optional. Choose one option in your deploy file:

1. **With email off**, keep `MAIL_PROVIDER=none` and leave the sender and all mail credentials unset. After deploying, use [owner access without email](#owner-access-without-email).
2. **With email links**, set `MAIL_PROVIDER=sendgrid` and add `SENDGRID_API_KEY` and a verified `MAIL_FROM`. Use a real owner mailbox you can open. See [SendGrid setup](#get-a-sendgrid-key-and-verified-sender-for-email-links).
3. **With sign-in links and pages for the owner only**, set the email-link inputs above and add `MAIL_RECIPIENTS=owner`. See [Mail the owner only](#mail-the-owner-only).

### 3. Deploy and test sign-in

If a server is running in the hosting checkout, stop it with `"$HOME/.local/bin/rer" dev --stop` for development or `"$HOME/.local/bin/rer" preview --stop` for preview. Ctrl-C also stops a foreground server. A deploy dry run also refuses while a local server is running.

From the hosting checkout, run:

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --dry-run
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env"
```

Check each result:

1. **Dry run:** expect exit 0 once the local validation and build pass. It makes no Cloudflare requests and leaves the hosted deployment unchanged. Target credentials, permissions, secrets and mail delivery are unchecked.
2. **Real deployment:** exits successfully and returns an HTTPS `workers.dev` app address. It creates the Worker and D1 database, applies migrations, verifies deployment identity at `/health`, claims the owner automatically and retires its setup token. There is no setup token to copy or delete. Opening `/health` at that address should return HTTP 200.
3. **Owner access:** with email off, run [`rer signin`](#owner-access-without-email), open the private URL and press **Confirm**. With email links enabled, open the app address, enter the owner email, press **Email a sign-in link**, then open the email on the same device and press **Confirm**.

If Cloudflare refuses a request, read the named permission/provider error, confirm the account ID, token account restriction, expiration and the two permission rows, then repeat the same command. For `workers-subdomain-missing`, finish the account's Workers onboarding first. If mail is not received, check the actual mailbox's spam folder, sender verification and the key's Mail Send permission; also check that SendGrid has enabled your account to send. The app does not capture mail or print email sign-in tokens.

Local `RER_OPEN` owner entry does not work on the hosted app. Team members created by an admin use their workspace name and password at `/signin/local`; Oncall sends no invitations. Anonymous first-admin bootstrap is restricted to the local loopback app. See [Team and sign-in](team.md).

Hosted D1 and your local database are separate stores. Deploy does not upload local schedules or incidents. The maintained `rer export` and `rer import` commands operate on local data; they do not transfer records to or from the hosted installation.

### Owner access without email

With email off, or to recover access when email is unavailable, run this from the checkout that deployed that environment, using the same Cloudflare credentials:

```sh
"$HOME/.local/bin/rer" signin --environment production --env-file "$HOME/.config/oncall/production.env"
```

`rer signin` writes a single-use grant for the recorded owner. It prints a one-time sign-in notice, the private URL on its own line with no `RER_OPEN` prefix, then `signin: complete (exit 0)`. Open the URL privately within 15 minutes and press **Confirm**. Its use is audited. Keep the URL out of logs, chat and files.

For Business agent setup, pass only the printed URL as `sign_in` in `session.report`. If the command reports no completed deployment, check the environment name and use the original deploying checkout.

### Mail the owner only

For email pages, save a matching email rule for the owner’s verified installation address. See [Paging](paging.md#email-paging).

Set `MAIL_RECIPIENTS=owner` to limit sign-in links and email pages to the installation owner (`OWNER_EMAIL`). On the sign-in page, enter the owner address and press **Email a sign-in link**. The link works once and expires in 15 minutes. Requests with other addresses receive the same response, with no link created. Invitations remain unavailable in this mode. The default, `any`, keeps ordinary mail. Any other value turns mail off. If the link does not arrive, [owner access without email](#owner-access-without-email) still works.

To switch an installation you already deployed, put the four settings in the private file, one per line, with your own sender and key:

```text
MAIL_PROVIDER=sendgrid
MAIL_FROM=oncall@example.com
SENDGRID_API_KEY=replace-with-key
MAIL_RECIPIENTS=owner
```

Then set all four on the Worker as one change:

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --set-secret MAIL_PROVIDER,MAIL_FROM,SENDGRID_API_KEY,MAIL_RECIPIENTS
```

Keep the key in the private file, never on the command line. To go back to email off, follow [Hosted coordination with email off](#hosted-coordination-with-email-off) and unset `MAIL_RECIPIENTS` with the sending inputs.

### Get a SendGrid key and verified sender for email links

For email-link sign-in, use a SendGrid account enabled for sending. Complete its account verification and two-factor authentication prompts. See [SendGrid account verification](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/verifying-your-account).

**`MAIL_FROM` is the sender address recipients see**, for example `oncall@example.com`. It is separate from the owner's recipient mailbox and must be verified in the same SendGrid account as the key:

- For a team installation, open the [SendGrid console](https://app.sendgrid.com/) → **Settings → Sender Authentication → Domain Authentication → Get Started**. Select your DNS host, choose whether to brand links, enter the domain you send from, then continue to the DNS records. Add the exact records SendGrid gives you at your DNS provider. Return to SendGrid and click **Verify**; wait until verification succeeds. Set `MAIL_FROM` to an address on that exact authenticated domain. See [SendGrid's domain authentication guide](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/how-to-set-up-domain-authentication).
- For an initial test using a mailbox you control, use **Settings → Sender Authentication → Single Sender Verification → Verify a Single Sender**. Fill in the sender details, including **From Email Address**, click **Create**, then open the verification email in that mailbox and follow its link. Set `MAIL_FROM` to that exact address. Complete domain authentication before production sending, as SendGrid recommends. See [single sender verification](https://www.twilio.com/docs/sendgrid/ui/sending-email/sender-verification) and [sender identity requirements](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/sender-identity).

**`SENDGRID_API_KEY` authorizes sign-in mail.** In SendGrid, open **Settings → API Keys → Create API Key**. Name it for Oncall, select **Custom Access** (also called **Restricted Access**), and enable **Mail Send → Mail Send → Full Access** only (`mail.send`). Leave **Scheduled Sends** and other groups at **No Access**. Click **Create & View**, then copy the complete API key into your password manager or the private file below; it is displayed once. This app submits to `/v3/mail/send` and needs no template, contacts or API-key-management permissions. See [SendGrid API key creation](https://www.twilio.com/docs/sendgrid/ui/account-and-settings/api-keys) and its [Mail Send permission guidance](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/quickstart-go).

### Update a hosted installation

Before upgrading and before every hosted mutation, retry or restore, follow the [hosted recovery checks](#hosted-worker-recovery). Stop unless the first rer on the job’s PATH is a qualified released launcher and matches the executable below. A secret change rules out returning to the previous Worker.

Keep this checkout's `.rer/deploy/` records. Immediately before a hosted upgrade, take a D1 Time Travel bookmark and record the serving Worker version and bindings. Keep the publisher’s trial-copy upgrade and undo results. Use the bookmark for preflight and reserve portable exports for off-host moves. A schema trial cannot establish secret continuity.

Switch to the latest published release and deploy to the same environment with the same private file.

```sh
ONCALL_TAG=$(curl -fsS -o /dev/null -w '%{redirect_url}\n' https://github.com/just-every/run-oncall/releases/latest | sed -nE 's|^.*/releases/tag/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p') && test -n "$ONCALL_TAG" &&
git fetch --depth 1 origin tag "$ONCALL_TAG" &&
git checkout --detach "refs/tags/$ONCALL_TAG" &&
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env"
```

The command updates the hosted app and applies migrations, keeping its owner, schedules and incidents. Do not reset to upgrade. Existing hosted secrets are preserved by normal deployment, so editing the private file alone does not rotate them, and a mail key already bound on the Worker need not be in the file. Keep `MAIL_PROVIDER` and `MAIL_FROM` in it. To replace the mail key or sender, update the private file and explicitly change the affected Worker secret:

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --set-secret MAIL_API_KEY
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --set-secret MAIL_FROM
```

`MAIL_API_KEY` uses the same-named file entry; `SENDGRID_API_KEY` is also supported as a native SendGrid binding. Use `--set-secret SENDGRID_API_KEY` when replacing that native key. `MAIL_FROM` comes from the same-named file entry. Run only the change you need, repeat the real email sign-in test, then revoke an old SendGrid key after its replacement works.

An existing deployment inherits its bound `MAIL_PROVIDER` secret during a normal redeploy. To change the mail selection, including turning mail on or off, update `MAIL_PROVIDER` in your environment or private file and explicitly replace that secret. For example, after editing `$HOME/.config/oncall/production.env`, run:

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --set-secret MAIL_PROVIDER
```

— sd, 2026-11-15

### Hosted Worker recovery

This guidance supersedes older hosted recovery instructions, including linked releases, signed update notes and handoffs. Use earlier notes only for required forward steps.

Before upgrading and before every hosted mutation, retry or restore, verify that the first rer on the actual job PATH is a released launcher independently qualified for secret inheritance checks. Stop if you cannot verify that launcher and invoke that same executable. A checkout pin alone is insufficient. Check `command -v rer` and `rer --version` in that job.

Never restore from a pre-fix receipt with opaque secrets, even if you believe nothing changed. Installing a newer launcher later cannot supply missing upload proof.

Use only supported recovery after a completed deployment. Match the signed sources and deployment receipt to this environment’s serving and pre-upgrade Worker version IDs. Require upload acknowledgement that the serving version inherited every secret from that exact predecessor without replacement. Before each attempt, confirm the versions are still adjacent in provider history, settings and bindings are unchanged, D1 is the same and the predecessor supports the current schema.

On refusal, mismatch, interruption or missing proof, stop. Preserve the serving Worker, settings, data, receipt, journal and private backups. Refer privately to the deployment maintainer. Never switch versions manually, detach consumers or redeploy an old checkout. Keep the forward migrations and ledger. D1 restore requires owner authorization and discards subsequent writes.

### Remove a hosted installation

Removal deletes the hosted database and its records. Keep the deployment record and use the same account, credentials and named environment:

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" --remove --yes
```

This deletes only what that environment's deployment record says `rer` created, then reads back that every recorded resource is absent. Successful removal requires that empty readback; a successful DELETE alone is insufficient. The command exits successfully only after that verification. If removal refuses or readback fails, retain the records, address the reported cause and rerun the same removal command. Your local folder and local data stay. Provider API tokens and SendGrid sender identities are not deleted by this command; revoke installation-specific credentials in their provider consoles when no longer needed.


### Hosted coordination with email off

Choose `MAIL_PROVIDER=none` deliberately in the environment or the private
0600 file passed with `--env-file`. Leave `MAIL_FROM`, `MAIL_API_KEY`,
`SENDGRID_API_KEY`, `RESEND_API_KEY`, relay, account and DKIM inputs unset.
A missing provider or a deferred choice does not turn email off. Check the plan
with `"$HOME/.local/bin/rer" deploy --dry-run --env-file PATH` before deploying to your own account.

With email off, the owner runs `"$HOME/.local/bin/rer" signin --environment production` from the
checkout that deployed this environment, using its Cloudflare account credentials
and its private recorded deployment. Rer checks the recorded app Worker, account,
project, environment and ownership receipt against the live deployment before
issuing the [private URL described above](#owner-access-without-email). Keep that link private. Use the original deploying checkout and its recorded environment.

Email sign-in links and invitations return `503 mail_unavailable`. Existing
workspace members can still use their installation-local passwords. Schedules,
incident coordination and public pages keep working; notifications remain recorded
without a sender and paging stays OFF. This makes no delivery guarantee.

To enable mail, choose `sendgrid`, `resend`, `cloudflare` or `rer` and supply
`MAIL_FROM` and `MAIL_API_KEY`. The direct providers also accept their native
`SENDGRID_API_KEY` or `RESEND_API_KEY`. Cloudflare also requires
`MAIL_ACCOUNT_ID`; managed mail requires `MAIL_RELAY_URL`. Enabled providers
with missing inputs refuse. Remove old bound sending secrets explicitly with
`"$HOME/.local/bin/rer" deploy --environment production --unset-secret NAME` before switching
an existing deployment off; a new selection does not remove old secrets.

— Run Edit Run fleet, 2026-11-15

The name saved by setup in `src/branding.json` appears in signed-in tab titles and beside the Oncall mark on phones, or below it in the desktop rail, including Settings. An installation without a saved name uses Oncall.

`GET /health` includes `buildVersion` from the compiled package version and `deployment.sourceSha` from the deploy binding, falling back to the checkout commit captured when Vite starts or builds. The source is null only if neither is known. Fingerprint and deployment version bindings keep their existing meaning; storage failures still return 503 with the same build identity, and health does not prove pager coverage. These fields contain public build identity only.

— Run Edit Run fleet, 2026-11-17

Choose the name your team sees when setup asks **What should we call this?** You can change it later in **Settings → General**. The saved name appears in the header, browser tab and both sign-in pages; without a saved name, they show Oncall. (sd, 17 November 2026.)

When a service has an acknowledgment timeout and its response policy declares an incident, the clock starts when the incident is declared. If nobody acknowledges in time, the incident, its linked alert, On call and Reviews retain the missed time and who was on call at that deadline. A later acknowledgment keeps the missed response visible for review. Expiry records a response obligation only; paging stays off, so continue using your existing pager. — Run Edit Run fleet, 17 November 2026.
