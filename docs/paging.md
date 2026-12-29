# Paging

Oncall pages by mail and text and makes no telephone calls. Run it beside a pager that rings until your company is content without one.

A [hosted installation](getting-started.md#host-for-your-team) can use a mail sender for email pages and a separate relay for texts to the owner. Turning off email leaves text rules and [response events](response-api.md) unchanged. Before a shift or after an update, [check what could go out](readiness.md#before-your-shift).

## Before your first night

Oncall does not watch your site itself. You need a monitor that notices a fault and [sends Oncall an alert](incidents.md#send-an-alert-event).

1. Host Oncall with a mail sender. SendGrid, Resend and Cloudflare can page everyone on the rota. With `MAIL_RECIPIENTS=owner` only the owner is paged.
2. In **Settings → Team**, give each person an email contact and a high-urgency rule with zero delay. Oncall cannot make phone calls: a phone rule is kept but sends nothing. Saving a rule says when it cannot send, and **On call** and **Settings → Team** name everyone on a rota, or with a rule of their own, who cannot be paged today.
3. On the rota page, open **Paging policy**. Set in seconds how long Oncall waits for the first person, then choose **Page the backup after these waits**. Without an escalation policy, an otherwise unassigned alert can still email the primary on duty through matching rules. It does not advance to the backup.
4. Rehearse with a **critical** event: a warning has low urgency and does not use a high-urgency rule. Watch the mail arrive on each phone, open its link there and sign in. Let the first person stay silent once, so you see the backup's page too.
5. Rehearse once while people sleep, in a week they have agreed to. A mail that rings by day may not wake somebody at night, and Oncall has nothing louder. Somebody it does not wake should not be first or second at night: keep a pager that calls for those nights. Let a [monitor outside Oncall](#watch-oncall-from-outside) call somebody when nobody answers.

The minute job checks due pages. Each matching email rule can start a page. Someone who sleeps heavily can be [mailed again](#mail-somebody-again-until-they-answer). If the backup stays silent too, the run ends and nobody else is paged until the rota changes hands. Let the sender's mail ring at night in your phone's own settings.

## Answer a page

Open the link in the mail and sign in if asked. A sign-in with a workspace password lasts 12 hours, so keep the password on your phone. You arrive at the alert. Press **Acknowledge**: your name and the time appear there, and nobody else is paged for it. You do not need an incident for that. Declare one when the work needs notes, a lead or a review.

In the morning, the alert under **Alerts** shows who was paged and when, who acknowledged and when it recovered.

## Email paging

Oncall uses the installation's configured mail sender. In **Settings → Team**, add the on-call person's email contact, then save a notification rule for that contact with the alert urgency and delay you want. A critical alert is high urgency by default. Assign the responder through the service's rota or routing. No text-message sender or switch is needed for email.

With SendGrid, Resend or Cloudflare and `MAIL_RECIPIENTS=owner`, the active owner must use `OWNER_EMAIL` and confirm a sign-in link or complete a verified managed claim. With unrestricted mail the rule uses the saved address.

### Business email and consent

With `MAIL_PROVIDER=rer`, leave the stock `MAIL_RECIPIENTS=owner` setting in place. Sign-in mail stays limited to the owner. Email paging can reach the active installation owner at the verified `OWNER_EMAIL` and eligible team responders who opt in. Text stays owner-only.

1. The owner saves their own email rule. For a teammate, propose the exact email address in the same Business using `team.contact.ask`. The owner allows it and the recipient confirms it. This establishes relay permission only.
2. Use an active responder or administrator. An agent can use `oncall.responders.create` with the required sponsor statement. That creates a held immediate high-urgency rule with no password. For an existing member, save an email contact and a high-urgency rule with zero delay. Keep any imported rules held until the person chooses.
3. In **Settings → Team**, open **Contact methods and notification rules** for that person. The member or an administrator can select **Request email opt-in** on the saved rule. This sends one request to that mailbox. The equivalent authenticated request is `POST /api/members/:id/request-email-choice` with the current rule ID and revision, for example `{"rule":"page-1","revision":1}`. An agent can send the same request with `oncall.policies.request_email_choice`, at most once every 24 hours and never after the person stops pages. A 202 confirms relay acceptance only.
4. The recipient opens the private link and selects **Turn on email pages** within 24 hours. Opening the link alone changes nothing. The choice covers that rule and the person's [later high-urgency rules](#mail-somebody-again-until-they-answer) for the same contact, and the page says when each would send. The link itself grants no sign-in or workspace access. Keep the link to **Stop email pages**, including after the opt-in window. Stopping retires the link. A new request cannot turn the rule on.
5. When a page arrives, a Responder with no password and no company sign-in follows **Sign in and open** in the mail and presses **Sign in and open the alert**. That signs them in on that device for 12 hours with a Responder's rights. Each link works once, within 12 hours, and only while that address is still opted in. The next page brings a new link. **Open alert** below it is the ordinary link, for a device that is already signed in. Everyone else gets only that link and signs in as before.
6. Check `oncall.policies.read_rota`. Its `now` says who a new alert of each severity would page, how and when, also for a rota with no saved escalation. `save_rota` checks both levels and refuses unreachable people unless you explicitly name them in `acceptUnreachable`. That exception saves coverage only. A direct group uses its own levels as described below.

Oncall checks the exact address with the Business relay when requesting consent, activating, checking rota reach and before each page. A missing or uncertain answer, Stop, revocation or a changed destination prevents handoff. When the relay gives no answer before a page (no connection, a reply that breaks off, HTTP 429 or a 5xx status), that page is held with `attempts: 0` and status `retry`, and Oncall [tries again](#when-a-page-does-not-go-out). The relay makes the final decision. Editing the member or their notification set retires mailbox choices for that person. Changing the installation, owner address or sender credential requires fresh choices too. A restored archive cannot grant consent. A page already handed to the relay cannot be recalled.

### Sign in from a page with your own mail service

With SendGrid, Resend or Cloudflare and unrestricted mail, a saved high-urgency rule pages its address at once. No opt-in is needed. That mail does not sign anyone in: Oncall knows only that somebody typed the address. A Responder with no password and no company sign-in is therefore paged and cannot open the alert. An administrator sees each such person under **Paged but cannot sign in**, on **On call** and in **Settings → Team**. An agent sees `signIn: false` in `oncall.policies.read_rota`.

There are two ways to let that person in before their first shift:

* Select **Ask … to confirm** there, or **Ask to confirm mailbox** on their rule in **Settings → Team**. An agent can use `oncall.policies.request_email_choice`. The person opens the private link in their own mailbox and selects **Confirm this mailbox** within 24 hours. From then on every high-urgency page mail to that contact carries **Sign in and open**, with the limits described in step 5 above. The same link stops their pages.
* Set a password for them under **Member actions → Reset password**, and give it to them yourself.

Pages keep going out while a request is open. Changing the person, their contacts or their rules retires the confirmation, and they appear in the list again. A new mail key or sender address does not. Nothing is sent, and no page changes, until somebody asks.

### What the settings report

`GET /health` and `GET /api/paging/channels` report `email: "team"` for the configured Business sender. This describes capability only.

The line at the top of every page reports coverage for a new high-urgency alert, as do [Readiness](readiness.md) and `GET /api/paging/standing`. For earlier alerts, retries and independent response events, [check the next scheduled run](readiness.md#before-your-shift). Oncall works out coverage service by service.

| What Oncall finds | What the line says |
| --- | --- |
| Nobody on call can be paged for any service | No service shows a reachable responder for a new high-urgency alert. Keep your other pager. |
| Some services reach nobody now | Keep your other pager for those services, by name. |
| A service reaches somebody, and nobody has answered a page yet | Keep your other pager for that service, by name. |
| Somebody Oncall paged has answered for every service | Oncall pages people, by which channel, and how long ago the oldest answer was. |

A page counts as answered when its sender accepted it and the person it went to acknowledged the alert or its incident themselves. An agent's acknowledgment does not count. Changing the escalation of a service asks for a new test. An answered page shows that the way worked that day. It does not measure delivery, and Oncall sends mail and texts only: it never phones. When to give up the other pager stays your decision.

The scheduled job checks due rules and [waiting retries](#when-a-page-does-not-go-out) each minute. Page retries use Oncall's own timing regardless of the retry wait and maximum attempts saved with an escalation policy. When an alert's email and text rules have the same due time, email goes first. A saved escalation policy controls when the next step begins and whether it pages the primary again or the backup. It can also name [one more person](#name-one-more-person-when-nobody-answers). When the rota changes hands while an alert is open and unanswered, also after its last step, the person who is first on call from then on is paged once. That covers alerts the rota pages, not one that a rule or a person gave to somebody by name, and nobody whom the same alert already paged or pages at a step still to come. A dry run leaves these pages out. Rules whose delay falls outside their step are skipped. When there is no saved policy, the assigned person's matching rules run as one step. When a later trigger raises an open alert from low to high urgency, the high-urgency rules start from that trigger, at the first step of the same escalation policy. Low-urgency pages already sent stay in the log and pending ones stop. An acknowledged, resolved or recovered alert gets no new pages. Acknowledgment, resolution or source recovery stops later pages. The email contains the alert title, service, urgency, a link to the alert and the evidence link its source sent, if any. Someone without a sign-in can still open that evidence where the other tool allows it. The alert's delivery log shows the provider outcome, including refusal or failure.

### Name one more person when nobody answers

A rota escalation pages the primary, then the backup, and then it ends. To add one named person after them, open the rota from **On call**, open **Paging policy** and choose who under **If nobody has answered, page**. An agent sets the same person with `thirdStep` in `oncall.policies.save_rota`.

* Oncall pages that person when the backup wait ends and nobody has acknowledged. Their own notification rules apply, for as long again as the backup wait. Then the escalation ends.
* It stays the same person whoever is on call. Choose an active responder or administrator, and ask them first.
* **Nobody else** takes the step away. Escalations saved without a person work as before, and no update adds one.
* An alert that is already being escalated keeps the steps it started with.
* When that person is deactivated or becomes a viewer, the third step records that nobody could be paged. Erasing them removes the step.
* It needs a second step, so an escalation with only a primary step cannot have one.

An earlier version of Oncall does not know this step: see [what to do before you put one back](going-back.md#put-back-an-earlier-version-of-oncall).

### Mail somebody again until they answer

Each email rule sends one mail. Give a person high-urgency rules with delays of 0, 2 and 4 minutes for the same email contact, and Oncall mails them three times unless somebody acknowledges first. The delays count from the start of their step, so a backup with the same rules gets theirs after the primary wait. A rule whose delay is as long as the step's wait, or longer, is skipped. With [one page for an outage](#one-page-for-an-outage), the later mails go out once for the whole outage.

Add the two later rules in **Settings → Team**. An agent reads the revision and the contact ID with `oncall.policies.read_notifications`, then calls `oncall.policies.add_notifications` once:

```json
{
  "member": "pat",
  "revision": 1,
  "texting": false,
  "contacts": [],
  "rules": [
    {"id": "page-2", "contact": "email-1", "delayMinutes": 2, "urgency": "high", "enabled": false},
    {"id": "page-3", "contact": "email-1", "delayMinutes": 4, "urgency": "high", "enabled": false}
  ],
  "idempotency_key": "pat-mail-again-1"
}
```

With Business mail a teammate then has to agree. **If they had opted in before, their pages stop until they do**, so ask at once. Select **Request email opt-in** on the immediate rule, or call `oncall.policies.request_email_choice` with that rule and the revision from the last answer:

```json
{"member": "pat", "rule": "page-1", "revision": 2, "idempotency_key": "pat-ask-1"}
```

The mail and its page say when Oncall would mail them: at once, and again after 2 and 4 minutes while nobody has answered. The person presses **Turn on email pages** once, which turns on all three rules. **Stop email pages** turns all three off, and any change of their rules or address ends the choice. The installation owner needs no opt-in: they save and turn on their own rules in **Settings → Team**.

With your own mail service, leave `enabled` out and the mails start without a choice. If the person has no password, [ask them to confirm the mailbox](#sign-in-from-a-page-with-your-own-mail-service) afterwards, so that each mail can sign them in.

### One page for an outage

When a site goes down, several checks of one service often fail together. With **Alerts that page together** on the service page, an administrator chooses that alerts which open within 5, 10, 15, 30 or 60 minutes of the first one page a person once and are answered once. A service added in the app starts with 15 minutes, as does the first service of a new installation. Services that existed before this setting, and services that an import, the API or an agent creates, page for every alert until somebody chooses otherwise. The alert page says so when two alerts opened close together. A change applies to alerts that open after it.

- **What belongs together.** Alerts of the same service, for the same person or group, that open within the chosen time while something of the outage is still open. If the service also groups alerts by label, the label must match. A muted, held or lowered alert never joins, and neither does a page somebody asked for. When Oncall is not sure, it pages.
- **What is sent.** One email and one text per rule. Both name everything that is down; the text lists as many as fit and counts the rest. An alert that opens after them is news: the person gets an **Oncall update** by email, or one more text if texts are all they have. If one check ends before the others, the next step names what is still down. A page that failed spares nobody the next one.
- **What an answer covers.** Acknowledging an alert or its incident can also answer other open alerts in the same paging group and stop their escalation. Alerts in a separate declared incident still need their own answer. An alert that joins later is answered too, and joins the incident if there is one. When that person has no email rule for the alert's urgency, an alert that joins later pages as usual.
- **Who is told of it.** The person at work gets an email that starts with **Oncall update**, and no text, for each alert of the outage that no message had named to them. When that mail cannot go, because their mailbox is not [confirmed](#business-email-and-consent), the address is refused or no mail service is connected, the answer no longer covers the alert. The alert is open again and pages from the next minute: the same person by text if they have one, otherwise the next person of the escalation, each with the whole wait. An update that only waits for the mail service has failed when it has waited as long as the escalation waits for its first person, or 5 minutes without an escalation. Until then the mail may still come before anybody else could answer; after that somebody else hears of it sooner. The mail stays owed as a page. The answer stays when somebody else was told of the alert and the person who answered has no other way, and when they acknowledged an incident that already listed it when they opened it.
- **What pages again.** An alert with a higher severity, urgency or priority than the one that was answered, because the answer was given to a smaller problem. An alert that was answered along with others and then becomes worse than that also pages again. So does anything that opens after the outage is over, after the chosen time, or on another service, and an alert that opens more than five minutes after the last page when nobody answered and the escalation has ended.

The section **Down together** on the alert page lists the alerts of the outage and who answered them. In this history, **Over since** is the earliest of the alert’s first accepted all-clear, a person closing the alert or resolution of a linked incident. A repeat cannot bridge a gap after every alert ended. A different alert still open can keep the outage going within the grouping window.

When grouping alerts for paging and shared answers, Oncall uses the last accepted all-clear. A repeat can therefore change which alerts share an answer without changing the history. For an alert outside an incident, **Down together** can tell you that your answer covers only this alert or link to another alert that shares the answer, even when there’s no history list. Resolving one alert does not resolve or answer the others.

When two alerts belong to the same declared incident, **Acknowledge** on either alert acknowledges that incident. **Down together** links to the incident and shows its linked alert count. A repeat all-clear can move the alerts into separate paging groups without removing them from the incident.

An earlier version of Oncall does not know this setting: see [what to do before you put one back](going-back.md#put-back-an-earlier-version-of-oncall).

### When a page does not go out

A page marked `retry` is waiting. It can have zero attempts, a failed attempt or an unknown outcome. If the sender's answer was lost, the page may already have arrived. With its channel off, a page can stay in the store until the channel returns. Oncall checks eligibility again before trying it. The escalation can advance or end while the page waits. A retry can still go to someone whose shift has ended, even when the new primary gets a separate page.

What waits for one person about one alert, or about [one outage](#one-page-for-an-outage), goes out as one page, whatever it waits for. The worst alert leads it, and a page of a later step goes instead of an earlier one. The page is tried on its own clock, and a new alert of the same outage joins it. A new alert that is worse is sent at once.

| What the mail service or the text relay did | What Oncall does |
| --- | --- |
| Took the message | The log records sender acceptance. Delivery to a person is still unconfirmed. |
| Answered with an error (a 5xx status), asked Oncall to slow down (429), or the Business relay gave no answer about the address | Tries again the next minute. When the text relay names a time, Oncall waits until then. |
| Gave no answer after the message was handed over: a time-out (also one reported by a gateway, HTTP 504 or 524 from the text relay), a lost connection, a missing receipt, or Oncall was interrupted | Tries again after 1 minute, then after 2, then every 5 minutes. A text goes every 30 minutes [after its first hour](#a-text-whose-answer-is-lost). The first message may have arrived, so somebody can get the page twice. That is a smaller harm than nobody hearing. |
| Refused the address, the number, the sender or the key | Does not try again. The page log gives the reason. |

#### A text whose answer is lost

A text costs money and wakes people, and the relay cannot tell a copy from a new text. So a text that may have arrived is sent again only while no other message about its alert is known to have reached the same person. An owner with an email rule and a text rule therefore gets no second text once the mail went out. With texts alone, copies are possible until somebody answers. If the relay delivers every text and each of its answers is lost, one alert brings about 14 texts in its first hour and then one every 30 minutes, until somebody acknowledges it, it recovers, or 24 hours are over. Several alerts at once bring more: each has its own texts, unless they [page together](#one-page-for-an-outage). A new alert, another person and an escalation that starts again after a hold begin at the first pace. Once the relay answers again, a text that waits for its half hour still goes out at that time, up to 30 minutes later. A text that the relay turned away with an error surely never left and keeps being tried every minute.

A step in which nobody can be told ends at once, and the next person is paged the next minute instead of after the saved wait. That happens when:

- nobody is on call for the step, or the person named for it can no longer be paged;
- the person has no notification rule for the alert's urgency, has not opted in to email pages, or has stopped them;
- nothing here can send to their contact, such as a phone number;
- their first rule comes later than the wait of the step;
- the mail service refused their page, or the text relay refused their text.

The saved wait stays when a page was sent, may have arrived or is still being tried, by mail or by text, and when another rule of that person is still to come in the step. It also stays when nobody is backup yet but somebody is by the time it ends. The last step always keeps its time, because nobody follows it. If nobody was reached by then, it also waits for a [rule that comes later](#when-nobody-could-be-told), whichever step that rule belonged to.

Waiting pages stop at once when the alert is acknowledged, closed or recovered, when its pages are put on hold (the end of the hold pages again) or its urgency changes, or when the person may no longer be paged. Oncall gives up after 24 hours. An earlier version of Oncall gives most of them up: see [what to do before you put one back](going-back.md#put-back-an-earlier-version-of-oncall).

During an outage Oncall asks the mail service with one waiting page each minute and, as soon as it answers, sends the others whose time to be tried again has come. It asks the text relay in the same way. Every try counts towards the limit of 500 email pages and 100 texts an hour. Waiting pages can use at most 400 and 80 of them, so a new alarm is not held back. A page that finds the hour used up waits too, and goes out when the next hour begins. One page for an outage counts as one.

If the minute job itself stands still, for example because the database does not answer, everybody whose time came meanwhile is paged as soon as it runs again, once each.

The alert page names each person who is not paged yet, or not paged at all, and the page log says why. Every page email says when paging began. If the text relay is connected, the installation owner gets texts about it, as the next paragraph says. Without the text relay the owner is not told, and **Settings → Readiness** says so beforehand.

The owner gets a text when an email page has waited for more than a minute or the mail service refused it. While pages still wait and nobody has answered, it comes again after 5 and after 10 minutes, and then no more. It does not come again about an alert that the owner was paged for by text. A new urgent alert that waits as well is another trouble: it brings one more text that names it, at least 10 minutes after the last one. If mail works and stops again within an hour of the last text, only such an alert brings a new text until that hour is over. A text that the relay refused is tried again after 10 minutes. If it is not known whether a text arrived, it does not come again by itself. When a gateway reports that the relay's answer came too late, the owner's text goes up to three times about the same alerts and then once an hour. A different text, at most once an hour, says when [nobody could be told of an alert](#when-nobody-could-be-told). An alert whose page still waits is not in that one.

Every try of an email carries the same delivery ID. What that does about a double depends on the mail service:

| `MAIL_PROVIDER` | Same page handed over twice |
| --- | --- |
| `resend` | Resend drops the second copy for 24 hours. |
| `sendgrid` | Two mails. SendGrid records the ID but does not use it to drop a copy. |
| `cloudflare` | Two mails. |
| `rer` | Two mails. |

When a page carries a private sign-in link, each try brings a new one. The newest link works even if an earlier one was used, and using it ends the earlier ones.

### When nobody could be told

A rule that comes later than the wait of its step is normally left out, because the next person has been asked by then. An escalation that has reached nobody does not end while the people it asked have such a rule: its last step goes on until that rule has been used. A rule for a channel that is off is not waited for.

When an escalation has ended, its alert still waits for somebody and no message named it to anybody, the **Alerts** list and the alert say that nobody was reached. They also say whether Oncall still tries. An agent reads the same words in `nobodyReached`. This happens when every address is refused or not [confirmed](#business-email-and-consent), nobody on the escalation has a rule for the alert's urgency, or nobody is on call.

If the text relay is connected, the installation owner then gets a text that says so, with the number of alerts and a link to the first. It covers what ended in the last two hours, and what ends within an hour of such a text waits for the next one. Oncall leaves out a low-urgency alert that nobody has a rule for, an alert on hold and one that somebody has answered. The owner needs a [confirmed mobile](#text-message-paging), but no text rule.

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

### Watch Oncall from outside

Oncall cannot tell anybody that it has stopped. Let a monitor that does not page through Oncall ask it every minute:

1. An administrator opens **Settings → Readiness** and presses **Show address** under **Watch Oncall from outside**. An agent with an active administrator sponsor, access to all services and `integrations:read` can read the same address, even with a [Look only key](agents.md#let-your-own-agent-in-with-a-key). Use `oncall.automation.read` and `kind` set to `monitor`.
2. In the monitor, make a check that requests this address with a plain `GET` and looks for the word `pages-ok` in the answer.
3. Let it alarm when it gets no answer, a status other than 200, or an answer without that word.

Anyone with the address can read these checks without signing in. Keep it in the monitor only and redact request paths from logs. Stopping an agent key cannot recall an address it already read. **Renew address** ends the old one at once: put the new one in the monitor straight away, because a wrong or old address answers 404 and says nothing. Restoring an archive ends it too, and [versions before 0.5.93](going-back.md#put-back-an-earlier-version-of-oncall) cannot answer it. The public `GET /health` says only whether Oncall and its storage answer.

The answer names two troubles, `pagesLate` and `pagesUnanswered`. A monitor that can keep two checks can look for `"pagesLate":false` in one and `"pagesUnanswered":false` in the other, on the same address.

`pages-unanswered` means an active high-urgency alert still needs somebody. The check counts it when the escalation ends, including when an imported escalation stops mid-run because it was paused or changed. If the final step has nobody left to tell and no page went out, the check can alarm three minutes after the run started, even during a long final wait. If no run started at all, for example because nobody is on duty, no rule matches or no sender is connected, the check gives it three minutes from becoming urgent. Repeats do not extend the wait. A paused import on its own raises no alarm. An unassigned alert that arrived while its direct escalation was already paused stays quiet. A real alert from a live source still counts while a schedule sits in the import journal.

An active quiet time, suppression, low urgency, acknowledgment or closure keeps an alert out of this count. A pending rule, a later step or time for an answer to a sent page still gets its normal wait. Open the alert, find someone to take it and check the rota, rules and sender. A page may never have left.

`pages-late` means a due job or an attempt still waiting for a sender has been waiting at least three minutes. Check every service. This answer takes precedence when both checks alarm.

**`pages-ok` means neither check sees trouble right now.** It cannot tell you that a sender is working, a person is reachable or a page arrived. With nothing due even a stopped sender can look healthy. Keep an independent way to wake people and test it.

### Answer while mail is stuck

Somebody who hears of an alert another way can still press **Acknowledge** in Oncall. That stops every page that waits for it, so nobody is woken later by a mail for an alert that is taken. If nobody presses, the waiting pages go to everyone the escalation has passed as soon as the mail service answers again.

Pressing needs a sign-in that does not come by mail. A sign-in link from **Email a sign-in link** or from a page mail is stuck too. Two ways work:

* A device that signed in from a page mail within the last 12 hours, or with a password.
* A workspace password. An administrator sets it in **Settings → Team**, under **Member actions → Reset password**. The person opens `/signin/local` on the installation and types their name as Oncall shows it, and the password. From then on their page mails carry the ordinary link only and no longer sign them in by themselves, so they need the password at hand for every page.

Try it once by day before you rely on it.

### Diagnose a missing page

A healthy `GET /health` confirms storage availability. To check delivery, find the incident and linked alert in `GET /api/state`. Inspect `GET /api/on-call/notifications?incident=<id>` and `GET /api/paging/channels` with a workspace session. Compare the run's rule records with its page log for **each** member.

| Observation | What to check |
| --- | --- |
| A rule record says **Not sent** | Nothing here could send it, and the record says why: a phone rule, or no mail or text sender. Add an email rule in **Settings → Team**, or connect a sender. |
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

Open **Who this alert goes to** on the alert. Texts include the alert title, service, urgency and link, or the titles of all alerts that [page together](#one-page-for-an-outage). The run records what happened to each text rule.

| Relay response | What it means |
|---|---|
| `202` | The relay queued the text. Oncall shows the last four digits of the destination when provided. |
| `409` | The owner needs to confirm a mobile in the platform's **Account** settings. The next person is paged without waiting. |
| `403` | The relay refused the recipient. The next person is paged without waiting. |
| `429` | The relay limited the send. The text waits until the time in a valid `Retry-After`, otherwise until the next minute. |
| `503` | The relay is in trouble, or texts are not set up on the platform yet. The text waits and is tried again each minute. |
| No answer | The text may have arrived. It is [tried again](#a-text-whose-answer-is-lost) at longer intervals. |

Acknowledgment, resolution or source recovery stops further pages, also those that wait. So does turning the text rule off. A queued text still requires delivery and the responder's acknowledgment.
