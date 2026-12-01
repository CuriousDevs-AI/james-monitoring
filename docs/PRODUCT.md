# Foundry — product spec

Status: draft v1 (2026-11-30). Supersedes the UI parts of [REDESIGN.md](REDESIGN.md); the milestones there still
apply to the engine. "Today" = verified in the code on `redesign/new-console`.

**Foundry** is a self-hosted AI company. You sign in, set up your company once, hire AI teammates, and start
projects from a written brief. For each project an AI proposes the team and the plan, you review, you approve the
start, and the team works — at agent speed, synced to git, inside the rules and approvals you set. You can watch
who is working right now and on what, and every result links to evidence.

James stays the default name of the manager agent. The Python package and CLI (`james_monitoring`, `jm`) keep their
names for now; only the product and UI are called Foundry.

---

## 1. Navigation (sidebar)

```
[F] Foundry · <Company>              ← brand row; company switcher later
─ Search  ⌘K
HOME
  Mission control                    live: who's working, needs-you, health
  Inbox            (n)               approvals + reviews + mentions in one list
WORK
  Projects                           + list of active projects (status dot, live count)
  Tasks
  Chat
TEAM
  People                             humans + AI teammates
  Studio                             design & hire AI teammates
SETUP
  Models                             providers, local LLMs, role routing, tests
  Vault                              credentials & platform access (was Clients)
  Integrations                       GitHub, Slack, Telegram, Google, deploy
  Settings                           company, working hours, approvals policy, access
INSIGHTS
  Reports
  Activity                           audit log + live runs + health
──────────────
<you> · role                theme · sign out
```

Rules: counts only where action is needed (Inbox, a project with blockers). A running project shows a pulsing
dot with the number of agents working. Collapsible to icons on narrow screens; drawer on phones.

## 2. First run

1. **Sign in** — paste the link/key `jm run` prints. Key kept in this browser. (Built.)
2. **Setup wizard** (only when the company isn't configured), one screen per step, progress at top, every step
   skippable except 1–2:
   1. *Company* — company name, your name, timezone, **working hours** (e.g. Mon–Sat 09–21, or 24×7), goals.
   2. *Models* — auto-detect what's on this machine (Claude CLI, Codex CLI, OpenCode, Ollama + its pulled models,
      LM Studio / any OpenAI-compatible URL). Add API keys (stored in the Vault). Assign a model to each **role**:
      | Role | Used for | Today |
      |---|---|---|
      | Default / chat | DMs, rooms | `llm` |
      | Planner | project plans, team proposals | `model_routes.planning` |
      | Worker | task execution | `model_routes.work` |
      | Reviewer / judge | checking outputs against Done-means before a human sees them | **new** |
      | Researcher | web research with sources | **new** (M3 tools) |
      Each role: primary + up to 2 fallbacks; **Test** makes a real call and shows the reply.
   3. *Workspace & GitHub* — git identity, `gh` sign-in status, GitHub owner/org where project repos are created,
      auto-push on/off.
   4. *Manager* — name (James), persona preview, how often he reports.
   5. *Channels* (optional) — Telegram / Slack.
   6. *Done* → Mission control with a "Start your first project" card.

## 3. People & Studio

- **People** lists humans (owner, admins, members who sign in) and AI teammates in one place. Per person:
  kind (Human / AI), role, **status** (Working now · Idle · Waiting on you · Blocked · Paused · Model error),
  projects assigned, model. Nothing else on the list — details live in the profile.
- **Profile drawer** (AI): persona, standing rules, skills/tools, model per role, permissions, memory, live log,
  tasks, projects, token use. One persona per agent; on each project the agent also receives that project's role
  and binding instructions (today: `ProjectAgent.role/instructions`), so the same agent can work several projects.
- **Studio**: template gallery → persona/rules/skills/tools/model → try it (nothing saved) → Hire. Hiring writes
  an audit entry `hired <name> as <role>` and can require approval (policy, §6).

## 4. Projects

### 4.1 New project wizard

1. **Brief** — the intake format from REDESIGN.md §8 as a guided form (outcome, why, scope, deliverables with
   acceptance criteria, deadlines, inputs/links/files, accounts & access, rules, stakeholders, constraints).
   "Help me write it": James interviews you in a side chat and fills the fields. Required fields gate Next.
2. **Repository** — one of: *Create a new GitHub repo* (private, under the configured owner/org, via `gh`),
   *Use an existing repo* (URL; cloned locally), *No repo* (docs-only work kept in the company workspace).
   The project's brief, plan and a redacted view of its tasks (id, title, status, owner, priority, dependencies,
   estimate, Goal, Done means, Output — never feedback, work logs or private-assistant tasks) are committed under
   `.foundry/` on a separate branch, `foundry/state`. Foundry writes it with git plumbing under the same git lock
   the executor uses for merges, so the working tree, index, HEAD and main branch are never touched. Syncs are
   batched: only changes to what is mirrored (or to feedback) count — not run time or edit dates — the first
   change waits 60s, and a project gets at most one commit per 10 minutes unless a task just reached
   done/review/blocked. The branch stays local unless the project's push setting is on; then each sync runs
   `git push origin foundry/state`. For an existing repo, its default branch (origin/HEAD) becomes the
   project's main branch instead of assuming `main`.
3. **Models** — inherit company roles or override per project.
4. **Team** — **AI proposes the team**: roles needed, why, which existing teammate fits, which must be hired, and
   the model per role. You edit: swap people, remove roles, add your own. New hires are drafted in Studio format.
5. **Rules, approvals, schedule** — project rules, what needs approval here, working hours, report cadence,
   budget cap.
6. **Review & submit** → creates a **"Start project" approval** summarising brief, team, budget, schedule.
   On approve: draft hires are hired, people assigned, the planner produces the first plan (task drafts), and
   work starts at the next working-hours slot. On reject: back to the wizard with your note.

### 4.2 Inside a project (tabs)

- **Overview** — outcome, progress by milestone, ETA, blockers, needs-you.
- **Live** — every agent on the project: working / idle / waiting, current task and step, last log lines
  (streaming), elapsed time, tokens; recent commits/PRs; Stop / Pause per agent.
- **Board** — tasks; **Plan** — milestones and drafts from the planner (accept/edit).
- **Room** — project chat: you, invited humans and every agent on the project. Agents ask each other here.
- **Files & artifacts** — brief, docs, outputs, links; deploy previews.
- **Team**, **Settings**.

### 4.3 Planner and agent-speed timing

Each project has a planner (the lead agent; James by default). It turns the brief into milestones → tasks with
Done-means, owners and dependencies, and **estimates in agent time** (minutes/hours of run time, not human days).
Estimates are replaced by measured run times as work completes, and the ETA updates live. Due dates are derived
from working hours + queue + estimates, never typed in human-week units. Tasks and plan are written to the repo
and mirrored to the GitHub Project board.

## 5. Approvals (Inbox)

One inbox for everything waiting on a human: approvals, reviews, questions, mentions. The **policy editor** shows
approvals as flows — *what* triggers it, *who* decides, *what happens if nobody answers*:

| Trigger | Default |
|---|---|
| Start project, hire teammate, change budget | Ask me |
| External send (email/message/post), publish, deploy, purchase, delete data | Ask me, never auto-approve |
| Use a Vault credential for a write action | Ask me the first time per project |
| Run code / merge to main | Ask me |
| Internal work (tasks, docs, rooms) | Just do it |

Scopes as today: company → project → person → person-on-project (most specific wins).

## 6. Vault (replaces Clients)

Credentials for platforms the team may use, stored only in the secret store (macOS Keychain or `.env`), never in
git, never shown again after saving.

- Entry: platform, kind (API key, username+password, OAuth token, **browser session** = an isolated browser
  profile you logged into, see M4/`docs/BROWSER.md`), allowed projects, allowed agents, read-only vs act,
  approval rule, notes.
- Every use is audited (`vault: <agent> used <entry> on <project> for <action>`). Revoke = immediate.

## 7. Integrations

GitHub (repos, PRs, Project board) · Slack · Telegram · Google Sheets/Docs (read/write via OAuth or service
account in the Vault) · web search/fetch · deploy targets (GitHub Pages / Vercel / Netlify, via their CLI and a
Vault token) · isolated browser (M4). Each card: connected?, who can use it, last success, test button.

## 8. Mission control (home)

Top: company status line (agents working / idle / blocked, today's spend, next report). Then: Needs you (inbox
top 5), Live now (agents running with current task), Projects (progress + ETA), Health (models, channels, git,
disk), Recent outputs (artifacts with links).

## 9. Honesty rules (all screens)

Statuses come from recorded state (runs, tasks, commits), never from model prose. A green model badge only means
configured; only **Test** proves it answers. Reports link every claim to a task, commit or file.

---

## 10. Build phases

| Phase | Scope | Backend work |
|---|---|---|
| **P1** | Foundry branding, new sidebar & Mission control, classic console + clients removed, setup wizard with model roles & local-model detection, People with human/AI + live status | `reviewer` role route; status per member from turns/heartbeat; Ollama model listing |
| **P2** | New project wizard (brief → repo → models → AI team proposal → rules → start approval), Live tab, planner with agent-time estimates | `project_team_proposal`; `start_project` ask kind; repo create/clone via `gh`; estimates + measured run time on tasks; live run log API |
| **P3** | Vault, approval policy flows, Inbox | vault entries + scoped grants + audit; new ask kinds (hire, budget, vault use) |
| **P4** | Integrations (Google, deploy, web tools) + artifacts | tools layer (REDESIGN M3) — built: web_search, fetch_url, call_api via Vault, deploy, isolated browser merged; see [TOOLS.md](TOOLS.md) |

Each phase: tests, a real run in a scratch company, and a short report (built / verified / not verified).

---

## 11. Decisions taken from market research (2026-11-30)

Sources: Paperclip, Factory Missions, Devin, CrewAI AMP, Relevance AI Workforce, Linear agent protocol (links in
the research notes of the 2026-11-30 session). What we adopt:

1. **Agent states** — one fixed set everywhere: `working`, `idle`, `waiting_for_you`, `waiting_for_approval`,
   `blocked`, `error`, `paused`. Derived from runs/tasks/asks, never from model text.
2. **Blocked items carry a reason chip** (needs decision · waiting on another task · needs recovery · external
   wait · paused by owner), an **unblock owner** and **how long it has been stuck**.
3. **Plans and hires are approvals with "Request changes"** — states `pending → approved | rejected |
   changes_requested → resubmitted`. No tasks exist until the project plan is approved.
4. **Validation contract before work** — each milestone's Done-means become checkable assertions (id, how to check,
   evidence needed). The **Reviewer/judge** role (ideally a different model, fresh context) checks them before a
   human review; self-reported "done" never closes a task.
5. **Intake is a conversation** — the planner asks clarifying questions before proposing team and plan.
6. **Progress = milestones + checklist + elapsed agent time + spend.** Estimates are in agent run-time and are
   replaced by measured times; we show "≈ 40 min of agent work left", not human calendar weeks.
7. **Budgets** at company / project / agent; warn at 80%, pause only the scope at 100%; "Keep paused" or
   "Raise & resume", both audited. Subscription (unpriced) usage is shown as tokens, not dollars.
8. **Wake on events, not timers** — no idle heartbeat chatter; coalesce wake-ups; atomic task checkout so two
   agents never take the same task.
9. **Local models: capability check** — before a local/private model can hold a tool-using role (worker,
   researcher), a test confirms it follows the action format; otherwise it's limited to chat/drafting.
10. **Mission control top row**: agents working/paused/error · tasks in progress/blocked · spend vs budget ·
    waiting on you; red incident banner when a budget or model fails.
11. **Per-task timeline**: steps, durations, who acted, where a human stepped in.
12. **Stale detection**: an agent turn with no activity for N minutes is marked stale and surfaced, not hidden.
13. **Accountability**: every task has a human owner of record (you by default) even when an agent does the work.
