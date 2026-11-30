# Redesign plan: from "AI team console" to "AI company that does what you say"

Status: **draft for owner review** (2026-11-30). Nothing below is built yet unless marked *exists*.

## 1. The goal, in one paragraph

The owner describes an outcome in plain words ("run a job-application company for me", "build and launch a
landing page", "research Indian B2B SaaS and send me a weekly brief"). The platform turns it into a **company**:
a plan with milestones, a team of agents with real personas and rules, a schedule, approval boundaries and
reports. It then **starts working by itself** and keeps going inside the owner's working hours (up to 24/7),
waits honestly when it needs something, tells the owner when it is unhealthy, and never claims work it did not
do. Everything durable lives in git/GitHub; secrets and browser sessions stay on the machine.

## 2. What exists today (verified 2026-11-30)

Verified by running `main` (`ca256b6`) in a scratch workspace with local Ollama `qwen2.5:7b`:

| Area | State |
|---|---|
| Tests | 401 pytest + 15 Node UI checks pass |
| Team, projects, tasks, rooms, DMs, threads | Work through API and console |
| Work session → real file → git commit → review → accept | Works |
| 🔴 approval → execute once; duplicate blocked; reject writes nothing | Works |
| Report, search, health page, audit log, pause | Work |
| Providers | Claude CLI, Codex, OpenCode, Anthropic/OpenAI-compatible, Ollama, Gemini, Bedrock, OpenRouter, Groq, Mistral adapters exist; only Ollama verified today (Claude login on this machine is expired) |
| GitHub | Workspace is a git repo; optional GitHub Project mirror of shared tasks; push off by default |
| Telegram / Slack | Implemented, simulated tests only, never live-verified |

Shape of the code: ~14k lines Python. `server.py` (2.4k lines) and `runtime.py` (2.1k) carry most logic; the
whole console is a single 281 KB `console.html`. Storage is files + git, no database.

## 3. Prioritized problem list

**P0 — blocks the goal**

| # | Problem | Impact | Likely cause | Fix |
|---|---|---|---|---|
| 1 | Agents have no way to act on the outside world. Actions are only `create_task`, `update_task`, `write_file`, `message_agent`, `post_group`, `post_room`, `run_code` | "Do any work" is impossible; agents can only write files about work | Product was scoped as a coordination layer | A **tool layer**: web search/fetch, HTTP APIs, isolated browser, email/calendar drafts, each with a permission level and audit (M3, M4) |
| 2 | No "say a goal → company starts" flow. Team, project, plan and schedule are created by hand in separate screens | The core promise doesn't exist | Studio, project plans and scheduling were built separately | **Company bootstrap**: goal → proposed charter, team, personas, plan, schedule, rules → owner reviews once → starts (M2) |
| 3 | Agent reports can be false. The work digest said "failed to write the README" when it was written, and "created notes.md" while it was still waiting for approval | Breaks the honesty requirement; owner can't trust summaries | Digest is model prose, not derived from recorded results | Build digests/reports from action results and task records; model only phrases them; claims link to evidence (M1) |
| 4 | Health checks say "logged in" while every Claude call fails (expired OAuth). `doctor`, `connection check` and Health → AI models all green | Company silently stops working | Checks read local login state, never probe | Real probes on a schedule + on first failure; owner alert with the exact fix; pause that agent's work instead of failing every turn (M1) |
| 5 | No continuous operation. Work only happens in configured `work_sessions` times or when messaged | Not autonomous; nothing happens between sessions | Scheduler is time-slot based | **Work loop** per agent inside working hours (incl. 24/7), with budgets, backoff and waiting states (M2) |

**P1 — needed for a dependable product**

| # | Problem | Fix |
|---|---|---|
| 6 | Agents don't always do what was asked (asked to write a file → created a task; called a rejection an "approval") | Structured action protocol with validation + retry, per-model prompt tuning, eval suite of instruction-following scenarios (M1) |
| 7 | Task states are `todo/doing/review/blocked/done/cut`; no `planned/ready/waiting-input` | Extend state machine; "waiting" always names what/who/until when (M2) |
| 8 | Rules exist only as charter prose and 🟢/🟡/🔴 action levels | Explicit, versioned **rules** (company → project → agent) checked before actions, with conflict order (M2) |
| 9 | Pause doesn't stop an in-flight model turn; its reply posts after pause | Cancel token checked before posting/applying actions (M1) |
| 10 | GitHub is a mirror, not the source of truth; token lacks `read:project`; auto push off | Private GitHub repo per company as durable store (auto push), GitHub Project as the board, local working copy for speed (M5) |
| 11 | Agent-to-agent review not configurable; only the owner reviews | Review rules: agent reviewer, then owner where required (M2) |
| 12 | Notifications go only to Telegram/Slack/console; health incidents not classified | Notification center + channels + frequency settings (M6) |
| 13 | Console is one 281 KB file; redesign is impractical in it | New frontend (M7) |

**P2 — quality**

14. PDFs/Office/images are download-only for agents · 15. Crashed coding runs lack a pre-start ledger ·
16. Telegram/Slack never live-tested · 17. PAUSED badge overlaps the breadcrumb at ~800 px ·
18. `server.py`/`runtime.py` too large to change safely.

## 4. Direction (keep vs. change)

**Keep:** files + git storage, the approval/execution-record system, audit log, rooms model, provider adapters,
the test suite. These are the hard, already-correct parts.

**Change:**
- Split `runtime.py` into `engine/` (work loop, dispatch), `tools/` (one module per tool with a permission
  level), `company/` (bootstrap, rules, schedules); `server.py` into route modules.
- Every agent output that claims something must reference an action result id. Reports render from records.
- New console as a separate frontend built into static assets shipped in the package (no build step for users).

## 5. Milestones

Each milestone ends with: tests, a live run in a scratch company, and a short report (changed / verified /
still open / next).

| M | Scope | Done when |
|---|---|---|
| **M1 Trust foundations** | Evidence-based digests/reports (#3); real provider probes + expiry alerts + auto-pause of broken agent (#4); cancel in-flight turns on pause (#9); action-protocol validation + instruction-following eval set (#6) | A run with an expired login alerts the owner within one check; digests never contradict the task log in the eval set |
| **M2 Company engine** | Goal → company bootstrap (#2); continuous work loop with working hours/24×7 and budgets (#5); new task states + waiting (#7); rules engine (#8); agent review (#11) | From one sentence, a company is proposed, approved and runs for an hour unattended in a scratch workspace, producing reviewed outputs |
| **M3 Tools layer** | Web search/fetch, HTTP API tool with stored credentials, file reading for PDF/Office/images (#14), email/calendar *draft* tools; per-agent tool grants | An agent completes a research task with cited sources; a 🔴 external send waits for approval |
| **M4 Browser agent** | Playwright with a dedicated persistent profile per integration (separate from your Chrome), owner logs in once by hand, live view + stop button, every step logged, consequential clicks go through approvals | An agent completes a read-only flow on a site you authorized, in its own profile, while your normal browser is untouched |
| **M5 GitHub as source of truth** | Company repo auto-pushed; GitHub Project board as the task view; config history; export/import/restore (#10) | Delete the local copy, restore from GitHub, company resumes with tasks/rules/plan intact |
| **M6 Notifications & health** | Notification center, channels, frequency; incident levels; live Telegram/Slack verification (#12, #16) | Health incident reaches your phone; quiet hours respected |
| **M7 New console** | Goal/plan view, team, board, approvals, integrations, schedules, reports, health — rebuilt (#13, #17) | All flows above usable from the UI on desktop and phone |

Order (updated 2026-11-30 at the owner's request): **M7 new console first** — a complete visual redesign from
sign-in to every screen — with M4 (isolated browser) in parallel; then M1, M2, M3, M5, M6.

M7 approach: React + TypeScript + Vite app in `web/`, built into `james_monitoring/web/` (committed, shipped in
the package, so users never need Node). Served at `/`; the old console stays at `/classic` until every screen
is replaced, then it is removed. Same API and key auth — no backend behaviour changes in M7 except a real
sign-in page (key/link entry, remembered per browser) instead of only `?k=` in the URL.

## 6. Boundaries (stated plainly)

- **Browser work** uses an isolated profile that you log into yourself, in a visible window you can stop. It
  will not bypass CAPTCHAs, bot detection or a site's terms, and will not fake "human" behaviour to avoid being
  detected. Some sites (Handshake, LinkedIn) restrict automation in their terms; each one is evaluated before
  it is supported.
- **Claude subscription** works only through the official `claude` CLI login. When it expires, the platform
  alerts you; it cannot log in for you.
- **24/7** needs the machine (or a server) running and model capacity/budget; the platform will show when
  it is idle because of limits rather than pretend to work.
- Consequential actions (send, apply, buy, publish, delete) always follow the approval rules you set.

## 7. Owner decisions (2026-11-30)

1. **Evolve this codebase.**
2. **Local git working copy, auto-pushed to a private GitHub repo, GitHub Project as the board.**
3. **New separate frontend**, built to static files shipped in the package.
4. **General-purpose, not one vertical.** Any kind of work is set up through one standard project intake
   (section 8) that the platform uses to analyze, hire and assign.
5. **All browser work is isolated** — its own browser and profile per integration, never the owner's Chrome, so
   the owner keeps working undisturbed. The browser track (M4) starts in parallel with M1/M2, not after M3.

## 8. Project intake format

Every project starts from `projects/<id>/brief.md` in the company repo. The owner can write it, or James fills
it by interviewing the owner in chat and the owner approves it. Bootstrap refuses to hire or plan until the
required fields are present; anything unknown is recorded as an open question, not guessed.

```markdown
---
id: job-search-2027            # slug
owner: pankaj
status: draft | approved
working_hours: "Mon-Sat 09:00-21:00 Asia/Kolkata" | "24x7"
budget: { daily_tokens: 2000000, monthly_usd: 0 }
approval_default: red          # green | yellow | red for anything not covered by rules
report: { every: daily, at: "19:00", channels: [console, telegram] }
---

## Outcome            (required) What is true when this project is done. Measurable.
## Why                (required) Who it is for and why it matters; what "good" looks like.
## Scope              (required) In scope / out of scope.
## Deliverables       (required) Each one: name, format, where it goes, acceptance criteria.
## Deadlines          Milestones with dates, or "ongoing".
## Inputs             Docs, files, links, data, prior work the team may use.
## Accounts & access  Each service: what for, how (API / isolated browser / none), read or act,
                      which actions need approval. Credentials are entered in Settings, never here.
## Rules              Must / must-not for this project (tone, sources, brands, people not to contact…).
## Stakeholders       Who reviews what; who the team may contact externally (default: nobody).
## Constraints        Budget, tools allowed/forbidden, data that must not leave the machine.
## Open questions     Filled by James during intake; bootstrap waits on blocking ones.
```

From an approved brief, bootstrap produces — all as reviewable files, nothing hired until approved:

```
projects/<id>/
  brief.md            the intake above
  plan.md             milestones → deliverables → tasks with Done means and dependencies
  team.md             proposed roles, why each is needed, model per role, tool grants
  rules.md            project rules (company rules apply first; agent rules last)
  schedule.yaml       working hours, recurring tasks, report times
  decisions/          owner decisions with dates
  outputs/            deliverables, each linked from its task
  reports/            generated from task records
team/<agent>/persona.md, memory.md, log.md
```

Analysis checklist James runs on every brief (the "requirements gathering criteria"):
outcome measurable? · each deliverable has acceptance criteria? · every external service has an access path
and an approval level? · any action that affects money, people or public content is 🔴? · skills needed →
roles (no role without a deliverable) · one owner per deliverable · review path for every deliverable ·
budget fits plan · blocking open questions = 0 before start.
