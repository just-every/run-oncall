# Paging

## Email paging

Oncall uses the installation's configured mail sender. In **Settings → Team**, add the on-call person's email contact, then save a notification rule for that contact with the alert urgency and delay you want. A critical alert is high urgency by default. Assign the responder through the service's rota or routing. No text-message sender or switch is needed for email.

With SendGrid, Resend or Cloudflare and `MAIL_RECIPIENTS=owner`, the active owner must use `OWNER_EMAIL` and confirm a sign-in link or complete a verified managed claim. With unrestricted mail the rule uses the saved address.

### Business email and consent

With `MAIL_PROVIDER=rer`, leave the stock `MAIL_RECIPIENTS=owner` setting in place. Sign-in mail stays limited to the owner. Email paging can reach the active installation owner at the verified `OWNER_EMAIL` and eligible team responders who opt in. Text stays owner-only.

1. The owner saves their own email rule. For a teammate, propose the exact email address in the same Business using `team.contact.ask`. The owner allows it and the recipient confirms it. This establishes relay permission only.
2. Use an active responder or administrator. An agent can use `oncall.responders.create` with the required sponsor statement. That creates a held immediate high-urgency rule with no password. For an existing member, save an email contact and a high-urgency rule with zero delay. Keep any imported rules held until the person chooses.
3. In **Settings → Team**, open **Contact methods and notification rules** for that person. The member or an administrator can select **Request email opt-in** on the saved rule. This sends one request to that mailbox. The equivalent authenticated request is `POST /api/members/:id/request-email-choice` with the current rule ID and revision, for example `{"rule":"page-1","revision":1}`. An agent can send the same request with `oncall.policies.request_email_choice`, at most once every 24 hours and never after the person stops pages. A 202 confirms relay acceptance only.
4. The recipient opens the private link and selects **Turn on email pages** within 24 hours. Opening the link alone changes nothing. The choice enables only immediate high-urgency email for that rule. The link itself grants no sign-in or workspace access. Keep the link to **Stop email pages**, including after the opt-in window. Stopping retires the link. A new request cannot turn the rule on.
5. When a page arrives, a Responder with no password and no company sign-in follows **Sign in and open** in the mail and presses **Sign in and open the alert**. That signs them in on that device for 12 hours with a Responder's rights. Each link works once, within 12 hours, and only while that address is still opted in. The next page brings a new link. **Open alert** below it is the ordinary link, for a device that is already signed in. Everyone else gets only that link and signs in as before.
5. Check `oncall.policies.read_rota`. Its `now` says who a new alert of each severity would page, how and when, also for a rota with no saved escalation. `save_rota` checks both levels and refuses unreachable people unless you explicitly name them in `acceptUnreachable`. That exception saves coverage only. A direct group uses its own levels as described below.

Oncall checks the exact address with the Business relay when requesting consent, activating, checking rota reach and before each page. A missing or uncertain answer, Stop, revocation or a changed destination prevents handoff. The relay makes the final decision. Editing the member or their notification set retires mailbox choices for that person. Changing the installation, owner address or sender credential requires fresh choices too. A restored archive cannot grant consent. A page already handed to the relay cannot be recalled.

### Sign in from a page with your own mail service

With SendGrid, Resend or Cloudflare and unrestricted mail, a saved high-urgency rule pages its address at once. No opt-in is needed. That mail does not sign anyone in: Oncall knows only that somebody typed the address. A Responder with no password and no company sign-in is therefore paged and cannot open the alert. An administrator sees each such person under **Paged but cannot sign in**, on **On call** and in **Settings → Team**. An agent sees `signIn: false` in `oncall.policies.read_rota`.

There are two ways to let that person in before their first shift:

* Select **Ask … to confirm** there, or **Ask to confirm mailbox** on their rule in **Settings → Team**. An agent can use `oncall.policies.request_email_choice`. The person opens the private link in their own mailbox and selects **Confirm this mailbox** within 24 hours. From then on every page mail for that rule carries **Sign in and open**, with the limits described in step 5 above. The same link stops their pages.
* Set a password for them under **Member actions → Reset password**, and give it to them yourself.

Pages keep going out while a request is open. Changing the person, their contacts or their rules retires the confirmation, and they appear in the list again. A new mail key or sender address does not. Nothing is sent, and no page changes, until somebody asks.

### What the settings report

`GET /health` and `GET /api/paging/channels` report `email: "team"` for the configured Business sender. This describes capability only.

The line at the top of every page says who wakes people here, and [Readiness](readiness.md) and `GET /api/paging/standing` report the same. Oncall works it out from what it can do now, service by service:

| What Oncall finds | What the line says |
| --- | --- |
| Nobody on call can be paged for any service | Oncall cannot page anybody yet. Keep your other pager. |
| Some services reach nobody now | Keep your other pager for those services, by name. |
| A service reaches somebody, and nobody has answered a page yet | Keep your other pager for that service, by name. |
| Somebody Oncall paged has answered for every service | Oncall pages people, by which channel, and how long ago the oldest answer was. |

A page counts as answered when its sender accepted it and the person it went to acknowledged the alert or its incident themselves. An agent's acknowledgment does not count. Changing the escalation of a service asks for a new test. An answered page shows that the way worked that day. It does not measure delivery, and Oncall sends mail and texts only: it never phones. When to give up the other pager stays your decision.

The scheduled job processes due email rules once. When an alert's email and text rules have the same due time, email goes first. A saved escalation policy controls when the next step begins and whether it pages the primary again or the backup. It can also name [one more person](#name-one-more-person-when-nobody-answers). Rules whose delay falls outside their step are skipped. When there is no saved policy, the assigned person's matching rules run as one step. When a later trigger raises an open alert from low to high urgency, the high-urgency rules start from that trigger, at the first step of the same escalation policy. Low-urgency pages already sent stay in the log and pending ones stop. An acknowledged, resolved or recovered alert gets no new pages. Acknowledgment, resolution or source recovery stops later pages. The email contains the alert title, service, urgency, a link to the alert and the evidence link its source sent, if any. Someone without a sign-in can still open that evidence where the other tool allows it. The alert's delivery log shows the provider outcome, including refusal or failure.

### Name one more person when nobody answers

A rota escalation pages the primary, then the backup, and then it ends. To add one named person after them, open the rota from **On call**, open **Paging policy** and choose who under **If nobody has answered, page**. An agent sets the same person with `thirdStep` in `oncall.policies.save_rota`.

* Oncall pages that person when the backup wait ends and nobody has acknowledged. Their own notification rules apply, for as long again as the backup wait. Then the escalation ends.
* It stays the same person whoever is on call. Choose an active responder or administrator, and ask them first.
* **Nobody else** takes the step away. Escalations saved without a person work as before, and no update adds one.
* An alert that is already being escalated keeps the steps it started with.
* When that person is deactivated or becomes a viewer, the third step records that nobody could be paged. Erasing them removes the step.
* It needs a second step, so an escalation with only a primary step cannot have one.

Before you go back to a version of Oncall without this step, choose **Nobody else** on every rota. An older version refuses an archive that holds a third step, including the record of an alert that used one.

### Page about an incident no check caught

A responder or an agent can [page the person on call](incidents.md#page-the-person-on-call) about a declared incident. The page uses the rules, sender, consent and limits on this page. Read its run and page log on the incident, or with `GET /api/on-call/notifications?incident=<id>`.

### Check a two-responder incident

To page two people at the first scheduled opportunity, use one active [direct escalation](pagerduty-workspace.md#direct-escalation-to-people) level with **Notify everyone** (`assign_to_everyone`). Put both active responders on that level. Each needs an enabled high-urgency rule with zero delay and a distinct email address. The sender must support both recipients. Setting `MAIL_RECIPIENTS=any` cannot bypass Business permission or paging consent.

The local [two-responder exercise](../tests/two-responders.mjs) uses a synthetic saved file with one service, a four-minute level and one extra pass. It reviews and adopts the file, enables the policy, sets the service response to **Declare an incident** and submits a fresh critical event without a separate owner assignment. Intake queues the pages. The next scheduled pass inside the level attempts both.

From a clean checkout with the pinned tools and dependencies installed, run the following commands.

```sh
node scripts/build-exporter.mjs && pnpm exec vite build && node scripts/deployment-spec.mjs
timeout 120 node tests/two-responders.mjs
```

The exercise uses the emitted Worker, migrated local D1 and a controlled clock. Miniflare intercepts outbound requests. The simulated Business relay checks exact destinations and captures the opt-in message. Only the two loopback listeners receive page submissions. The exercise checks the actual addresses, alert links and receipt IDs across duplicate intake, overlapping scheduled passes and a restart. It sends no mail. The incident stays declared until an explicit acknowledgment stops the repeat.

### Diagnose a missing page

A healthy `GET /health` confirms storage availability. To check delivery, find the incident and linked alert in `GET /api/state`. Inspect `GET /api/on-call/notifications?incident=<id>` and `GET /api/paging/channels` with a workspace session. Compare the run's rule records with its page log for **each** member.

| Observation | What to check |
| --- | --- |
| No run or no matching rule | Check the active service binding, assignment, urgency and each member's enabled rules. Adoption leaves direct policies paused. Imported rules stay held until the member enables them. |
| Two rule records, no pages | Check for `sender: none`, future due times, a missed direct level or a stopped run. A rule record alone cannot confirm a handoff. |
| One page, second member skipped with zero attempts | Read the refusal detail. Check the responder’s opt-in, current rule, address and Business permission. |
| Only the primary at step one | A rota with `secondStep=backup` waits until `secondStepAt`. The exercise checks the backup at 300 seconds and verifies that earlier acknowledgment prevents it. Round robin also picks one person per level. |
| Two requests, one failed | Inspect each result. The Resend adapter in the exercise requires a receipt ID even on HTTP 200. An email 429 leaves a failed attempt. A configured repeat opens a new step for both people if still unanswered. |

If both eligible rules were due in the same active level and one request is missing, retain the redacted event, alert and incident IDs, policy revision, member and rule IDs, due times, scheduled pass times, page IDs, attempts, outcomes and stop times. Compare these with independent receiver timestamps and receipt IDs. Distinguish a missing handoff from a receiver refusal. Sender acceptance alone establishes neither inbox delivery nor human acknowledgment.

## Text-message paging

Text-message paging is off by default. Use the Business platform's `mail.sender` settings for your Oncall installation. Add the returned `TEXT_RELAY_URL` alongside `MAIL_PROVIDER=rer`, `MAIL_FROM` and `MAIL_RELAY_URL` and use the same `MAIL_API_KEY` for both channels. Keep the key in your private deployment environment file with mode `0600`. Use that file for the [initial deploy](getting-started.md#host-for-your-team). For an existing deployment with managed mail, update the text relay and key bindings with the command below.

```sh
"$HOME/.local/bin/rer" deploy --environment production --env-file "$HOME/.config/oncall/production.env" \
  --set-secret TEXT_RELAY_URL,MAIL_API_KEY
```

In the platform's **Account** settings, the owner adds and confirms their mobile. In Oncall, assign the owner through the service's rota or routing. Under **Settings → Team → Contact methods and notification rules**, add an SMS contact method and save a rule for it after the owner's email rule. Choose the same alert urgency and a delay at least as long as the email delay if you want email first. The notification rule selects the channel and the platform supplies the confirmed destination. The scheduled job sends only when the installation owner is the selected responder. Phone and SMS numbers saved in Oncall cannot authorize a destination.

### Read the outcome

Open **Who this alert goes to** on the alert. Texts include the alert title, service, urgency and link. The run records what happened to each text rule.

| Relay response | What it means |
|---|---|
| `202` | The relay queued the text. Oncall shows the last four digits of the destination when provided. |
| `409` | The owner needs to confirm a mobile in the platform's **Account** settings. |
| `403` | The relay refused the recipient. |
| `429` | The relay limited the send. Oncall follows a valid `Retry-After` once on a subsequent scheduled pass if the alert is still open and the escalation step and owner are still current. |
| `503` | Texts are not set up on the platform yet. |

Acknowledgment, resolution or source recovery stops further pages and cancels any scheduled retry. A queued text still requires delivery and the responder's acknowledgment.
