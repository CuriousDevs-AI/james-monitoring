# Getting started with Foundry

Foundry is a self-hosted AI company: you sign in, hire AI teammates, find paid work, and the team delivers it —
every outward step waits for your approval. This guide takes you from install to a delivered — and paid — client
project.

## 1. Run it

```bash
pip install -e ".[all]"
jm run            # prints http://localhost:8765/?k=<your key> — open it
```

First run shows the setup wizard: company, your work rhythm, an AI model (Claude/Codex CLI, OpenCode, Ollama, a
private OpenAI-compatible endpoint or an API key), workspace and the manager (James).

## 2. Models (Setup → Models)

Give each role a model: **Default** (chat), **Planner** (plans, team proposals, scoring leads), **Worker** (tasks),
**Reviewer** (QA — ideally a different model than the worker), **Researcher**. Press **Test** on each: a green badge
only means "configured". Local models must pass a test before they can do tool-using work.

The **Researcher** model runs the agents' `research` tool: it searches (Integrations → Web tools: Brave, Tavily or
SearXNG — without one, agents can only research the pages they're given), reads up to 3 pages (8 when thorough) and
returns an answer where every claim cites a page it actually read. With no Researcher model set it uses the Worker
model, else the default. Research counts toward the agent's daily token budget.

## 3. Turn on the engine (Settings → Company → Autonomy)

Pick an interval (e.g. 15 min) and working hours (or 24×7). Each tick: QA → manager → you reviews; empty boards are
refilled from the planner; idle teammates pick their next task. It respects each teammate's daily token budget.

## 4. Find work (Opportunities)

1. **Setup**: your headline, skills, keywords, rate, and *portfolio proof points* (the only things the hunter may
   cite). Pick a hunter (hire a "Business developer" in Studio) and sources:
   - **Feeds** (RemoteOK, Remotive, Himalayas, HN Who is hiring) — read-only, with attribution.
   - **Freelancer.com** — official API with your token in the Vault; bids go out only after your approval.
   - **Upwork, Contra, Fiverr, PeoplePerHour** — paste leads; Foundry drafts, you copy and send.
   - **Handshake AI, Outlier, Mercor, DataAnnotation, Alignerr** — tracking only: these forbid outside AI on the work.
2. **Hunt now** (or let it run every few hours): leads are scored 0–100 with red flags.
3. **Draft proposal** on a qualified lead → it lands in your **Inbox**. Edit, approve, then send (or the API sends
   it for Freelancer.com). A daily cap stops spam.
4. Client replied? Paste it → **Draft reply** → approve → send.
5. **Mark won** → Foundry writes a brief, proposes a team and files a **project start** request in your Inbox.

### Or start a project yourself (Projects → New project)

The wizard walks you through **Brief → Repository → Team → Review & send**. Stuck on the brief? **Help me write it**
opens a side chat where James (the manager's Planner model) asks one question at a time — a measurable outcome,
deliverables with acceptance criteria, access and approvals, constraints, deadlines — and suggests text for each
field. Every suggestion waits for **Accept**, **Edit** or **Skip**: nothing you typed is overwritten without your
click, and nothing is saved on the server until you send the project for approval. Tick the consent box first: the
Planner model reads the brief and your answers, and the chat uses James's daily token budget.

## 5. Deliver

Approve the start: teammates are hired, the repo is created/cloned, the planner drafts tasks (created automatically
for approved starts), and the team works. Finished tasks go **QA → manager → you**. When every deliverable looks
done, a **project delivery** request asks you to accept — or send it back with what's missing.

Watch it live on **Mission control** and each project's **Live** tab; everything is in **Activity**.

## 6. Get paid (Money — founder only)

When you accept the delivery of a project that came from a won lead, the project room suggests **Create the
invoice** — Foundry never creates or sends one on its own.

- **Invoices**: *New invoice* → pick the project to prefill line items from your unbilled billable time, the agreed
  price of the won lead, measured agent run time (only if you tick it, at your rate) and/or one line per delivered
  task — or start blank. Edit the client (*Bill to*), lines, tax and due date; numbers are `INV-YYYY-NNN`.
  **Open printable** shows a clean page — print it to PDF and send it yourself; add an https payment link (Stripe,
  Contra, PayPal) if you like. Then record what happened: **I sent it** → **Mark paid** (adds one payout to
  Earnings) or **Void** (frees its time for a new invoice).
- **Time**: log your own hours per project (billable or not, optional rate). Agent time is read from the tasks'
  measured run time and shown next to yours.
- **Earnings**: payouts, platform fees and refunds per platform — including tracker-only platforms (Handshake AI,
  Outlier, Mercor…) where you log payouts by hand. **Overview** shows this month, unpaid and overdue, per currency.

Money data stays in `.jm/money.json` (private, mode 0600, never in git).

## 7. Alerts

Foundry tells you when something needs you or is broken — once, not on every check. It watches: a model that keeps
failing (or failed the Models check), an expired Claude/Codex CLI sign-in or rejected key, an agent over its token
budget, a failed engine tick or a scheduled job waiting for your acknowledgement, approvals waiting too long (money,
bids, starts and deliveries sooner), tasks stuck in review/blocked, an active project not moving while the engine is
on, repo push/commit/GitHub sync failures, a connector's missing Vault credential, and low disk space.

- **Where**: always in the console — the bell, a red banner on **Mission control** for open critical alerts (with
  **Fix** and **Acknowledge**), and **Activity → Alerts** (filters, acknowledge, snooze, resolve). Critical and
  warning alerts also go to your Telegram/Slack (the manager's chat) when connected; info alerts stay in the console.
- **No spam**: each alert has a stable id; it notifies once, closes by itself when the problem clears, and doesn't
  ping again within the cooldown if it comes back. Critical alerts repeat every few hours until you acknowledge or
  snooze them. During quiet hours warnings wait until morning; critical ones ring unless you turn that off.
- **Daily digest** (optional): one message at the daily report time listing open warnings and info alerts.
- **Settings → Company → Alerts** (owner/admin): turn alert types on/off, set thresholds in hours, pick channels,
  quiet-hours behaviour and the digest. Stored under `alerts:` in `config.yaml`. Alert state lives in
  `.jm/alerts.json`; acknowledgements and snoozes are in the audit log.

## Safety you can rely on

- Nothing is sent, bid, published, deployed or spent without your approval in the console.
- Credentials live in the **Vault** (Keychain/.env), scoped to projects and agents; values are never shown again.
- Web/API content is untrusted: a turn that read it can't send or remember things without your review.
- See `docs/PLATFORMS.md`, `docs/TOOLS.md`, `docs/MEMORY.md`, `docs/BROWSER.md` and `docs/AUDIT-2026-12-01.md`.
