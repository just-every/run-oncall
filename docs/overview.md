# Overview

Oncall keeps your team's rota in one calm place: who is on call now, who is next, and exactly when they hand over. It also gives you a shared room for incidents, so the people on call can coordinate, write down what they decided and follow up afterwards.

Oncall is 100% free and open source under the MIT license. You run it yourself, and your data stays in your own installation.

## What it keeps

- **On call.** A primary and a backup rotation for each service, in the schedule's own time zone, with hand-overs at a set local time. Swaps cover a few hours without touching the rotation. See [Schedules and hand-overs](schedules.md).
- **Now and next.** For each role, who is on call now, who takes over next and when. Your shifts can go into your own calendar through a private feed.
- **Incidents.** Declare one, follow its runbook, add timeline notes, move it from declared to resolved, and give every follow-up an owner and a due date. See [Incidents and alerts](incidents.md).
- **Alerts and events.** Signals from your monitoring stay separate from incidents, so a noisy alert never declares an incident on its own.
- **Your team.** Admins, responders and viewers, each with what they need and no more. See [Team and sign-in](team.md).

## Beside your pager

Out of the box Oncall messages nobody, and a copy on your own computer never does. Once you configure a mail sender or text relay it can [page the person on call](paging.md) by email, or the owner by text. It never calls. Keep your pager to wake people until you have seen those pages arrive; Oncall keeps your rota, alerts and incident notes beside it. In Settings > Services, changing the default response saves and applies it to new alerts; response rules can override that default. The applied value appears in the Response heading, and Response history keeps who changed each version. A failed save says the change is not in effect yet. [What Oncall does not do](limits.md) lists the delivery limits. — Run Edit Run fleet, 17 November 2026.

If your rota lives in Opsgenie or PagerDuty today, you can bring it across from saved export files. See [Move in from Opsgenie or PagerDuty](move-in.md).

## Where to go next

1. [Getting started](getting-started.md) Oncall on your own computer, or [host coordination for your team](getting-started.md#host-for-your-team) in your own Cloudflare account.
2. [Sign in](team.md) to open the configured workspace.
3. Add a service, then [set the rotation](schedules.md#set-the-rotation).
4. Add your team and decide who can change what.
