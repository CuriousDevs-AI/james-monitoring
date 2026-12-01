# Work platforms: what Foundry integrates, and how (research as of 2026-12-01)

Foundry finds paid work and delivers it with AI teammates — **only through channels the platform allows**. Account
bans cost more than any lead, so the rule is: official API/MCP or feed, human confirmation for every proposal,
message or money action, and **no AI on platforms that forbid it**. Terms change often; each connector records
the terms version/date it was built against. Re-check quarterly.

## Integration modes

| Mode | Meaning |
|---|---|
| **A — API/MCP** | Read via the official API/MCP; writes are drafts the founder confirms (then sent through the official channel) |
| **B — Assisted** | No usable write API: agents draft, the founder copies and sends it on the platform ("Copy & open") |
| **C — Feed** | Read-only official feed/API; attribution kept, no re-publishing, expired jobs dropped |
| **D — Tracker** | The platform forbids outside AI on the work: Foundry only tracks applications, tasks, hours and payouts |

## Freelance marketplaces

| Platform | Mode | Notes (sources in the 2026-12-01 research notes) |
|---|---|---|
| **Upwork** | A (MCP) once connected, else B | Official MCP (`mcp.upwork.com`): find jobs, job details, rate insights, messages, **draft → confirm** for proposals/messages. Agent output must be labelled; agent actions (Connects) are charged to you; contracts and payments stay on Upwork. No scraping or proposal spam, even with an API key. Scheduled hunts use it only with the explicit `upwork_auto` opt-in. |
| **Contra** | A (MCP) once connected, else B | Official MCP with 60+ tools (proposals, invoices, payment links, messaging), every write prepare-and-confirm (drafts expire in 15 min). Best fit for invoices / payment links. |
| **Freelancer.com** | A (API), run as human-approved | Full REST API + sandbox (search, bids, milestones, messages); Foundry syncs bids, awards and project messages and posts approved replies (see below). ToS §33 requires written permission for automated access incl. the API → personal use with per-bid approval; ask Freelancer for permission before heavier use. Scheduled hunts search it only with the explicit `freelancer_auto` opt-in (default off; "Hunt now" may); its Vault entry is reserved for Foundry (agents can't `call_api` it). |
| **Fiverr** | B | No public API. Agents draft gig copy, buyer replies and deliverables; generic/unedited AI output fails Fiverr's quality bar. |
| **PeoplePerHour** | B | No public API; proposals cost credits. Drafts only. |

## AI-training / expert task platforms — tracker only (D)

| Platform | Why |
|---|---|
| **Handshake AI** | External AI tools "strictly prohibited" for task work (incl. ideation/editing). |
| **Outlier (Scale AI)** | No third-party tools/automation; screen monitoring detects external AI use. |
| **Mercor** | Only grammar help allowed; AI-produced submissions are flagged. |
| **DataAnnotation, Alignerr, micro1** | No public AI policy found — treated as prohibited. |

Foundry tracks applications, assessments, claimed tasks, hours, quality scores and payouts for these, and **refuses
to generate task submissions** for them (enforced in code: a project linked to a tracker-only platform cannot run
model work on its tasks).

## Open job & project feeds (C)

| Feed | Access | Terms to honour |
|---|---|---|
| **RemoteOK** | `GET https://remoteok.com/api` | Link back to the job and name RemoteOK |
| **Remotive** | `GET https://remotive.com/api/remote-jobs` | 24h delay; attribution; don't resubmit to other boards |
| **Himalayas** | `GET https://himalayas.app/jobs/api` | Keep the application link unchanged; attribution; drop expired jobs |
| **Hacker News "Who is hiring"** | Algolia `hn.algolia.com/api/v1` | Link to the HN comment |
| **Algora bounties** | Public bounty listing | Delivery is a merged PR on the issue's repo |

## Freelancer.com conversations and awards (`james_monitoring/connectors/freelancer.py`)

Built against the official REST API / `freelancer-sdk-python` (endpoints below); personal use, every outward
message approved by the founder.

- **Sync (read-only)** for leads in `sent` / `conversation`: `GET /users/0.1/self/`, the founder's bids
  (`GET /projects/0.1/bids/?bidders[]=<self>&projects[]=…`), project status (`GET /projects/0.1/projects/?projects[]=…`),
  project threads (`GET /messages/0.1/threads/?contexts[]=…&context_type=project`) and their messages
  (`GET /messages/0.1/messages/?threads[]=…`). Uses the Vault entry with **read** access, so it never spends a
  grant given for a bid or a reply (under "every use" a sync needs its own read approval).
- **Awarded** bid (`award_status` awarded, or pending = awaiting your acceptance) → an owner-only Inbox approval
  (`award`) "You won X — start the project?"; approving runs the won → project flow once (brief, team, then the
  usual project start request). **Rejected / revoked / retracted** bids and **closed / awarded-elsewhere**
  projects close the lead as `lost` with the reason.
- **Messages** are appended to the lead's thread (dedupe by message id, last 100 kept). A new client message
  that awaits an answer auto-drafts a reply (`client_reply` in the Inbox) unless a reply is still pending; at most
  `daily_proposals` automatic reply drafts per day.
- Every Freelancer.com request goes through the agent tools' pinned opener (`tools/web.py`): validated public IP,
  no environment proxies, redirects never followed (the OAuth header never reaches another host). Leads added by an
  admin need the numeric project id, and a bid/reply is refused before any execution record if the project/thread id
  isn't numeric.
- **Approved replies** are posted to the project thread (`POST /messages/0.1/threads/<id>/messages/`, form field
  `message`) exactly once with an execution record; a failed send is "uncertain" and never retried. Other
  platforms keep "copy and send".
- **Scheduling**: a sync step runs after each scheduled hunt only when the Freelancer.com entry is set **and**
  `freelancer_auto` is on; "Sync now" (`{action:"sync"}`) may run any time. At most 20 API requests per sync,
  20 leads per sync, and a lead is re-read at most every 15 minutes.
- Field names (`award_status`, `sub_status`, `frontend_project_status`, thread `context`, message `from_user`)
  follow the API's JSON; the SDK doesn't pin their values, so re-check against a sandbox account before relying on
  heavier use.

## Pipeline Foundry models

`found → qualified → proposal_drafted → proposal_approved → sent → conversation → offer → won → project (delivery)
→ delivered → paid`, plus `lost / skipped`. Every arrow that touches the platform or a client is a draft the
founder approves; a won opportunity becomes a Foundry project through the normal start approval.

## Upwork and Contra MCP connectors (implemented 2026-12-01)

**Unverified:** we have no real Upwork or Contra credentials. The connectors were built from the platforms' public
descriptions and tested only against a local fake MCP server. Tool names, argument names, result shapes and even
the server URLs may differ from what is live — which is why nothing is hard-wired (below). Use **Test connection**
first and send us the tool list if it doesn't match.

What is built (`james_monitoring/connectors/`):

* `mcp.py` — a dependency-free MCP client over **Streamable HTTP** (JSON-RPC 2.0 POSTs; `application/json` and
  `text/event-stream` answers; `Mcp-Session-Id` kept; `initialize` → `notifications/initialized` → `tools/list`
  (paginated) → `tools/call`). https only, no credentials in the URL, every connection pinned to a validated public IP
  (the agent tools' rules in `tools/web.py`), no proxies, **redirects never followed**, 30 s timeout, 2 MB per answer.
* Auth is `Authorization: Bearer <token>`; the token comes **only** from `Runtime.vault_use` on the Vault entry the
  founder chose (`upwork_entry` / `contra_entry`). Like the Freelancer.com entry, it becomes a **system entry**: agents
  can't reach it through `call_api`/`deploy`. The token is scrubbed from every error (also its JSON-escaped,
  URL-encoded and base64 forms) and never written to results or the audit log. Each connector is **bound to its
  platform's hosts** (Upwork: `upwork.com` and subdomains; Contra: `contra.com`): any other URL is refused on save and
  again in the connector layer before the token is read. Searches and connection tests use read access; a send uses act access (so an every-use grant for a
  send is never spent by a search).
* Tools are **discovered at runtime** (`tools/list`) and matched to Foundry's operations with a small alias table
  (`upwork.py`, `contra.py`; a platform prefix like `upwork_find_jobs` also matches). The **draft** step matches only
  draft/prepare-named tools by exact name (never `submit_*`/`apply_*`/`create_proposal`) and never a tool annotated
  `destructiveHint: true`; the **confirm** tool is matched by exact name from the draft tool's family (e.g.
  `create_proposal_draft` → `confirm_proposal_draft`/`confirm_draft`), the generic `confirm` only when it's the only
  confirm tool. Arguments are filled from each
  tool's input schema. If the server's tools don't match, the error lists them: "this server's tools don't match what
  Foundry expects: …".
* **Hunting:** `search` (Upwork `find_jobs`, Contra `search_jobs`, or aliases) → opportunity rows (`platform`, ext id,
  title, client, link, description, budget). "Hunt now" may search; scheduled hunts search Upwork only with
  `upwork_auto` and Contra only with `contra_auto` (both default off).
* **Proposals:** Foundry still drafts the text itself (`draft_proposal`) and files it in the Inbox. When the founder
  approves it in the console, Foundry calls the platform's draft tool (Upwork `create_proposal_draft`/…, Contra
  `prepare_proposal`/…) and then its confirm tool (`confirm_draft` / `confirm_proposal`) — the founder's approval
  **is** the confirmation, and preparing + confirming in one step keeps Contra's 15-minute expiry harmless. Recorded
  exactly once like the Freelancer.com bid: the Vault is settled first (`vault_ready`), the tools and the confirm
  tool's draft-id argument are resolved before anything is written (a mismatch leaves the proposal pending), and the
  execution is recorded **before the draft tool** — any failure from there on is "uncertain" (the founder settles it
  from the lead; nothing is retried).
* **Pinned approvals (all platforms):** at draft time the request stores a `send_hash` (platform, job id, the final
  text including the Upwork label, amount, days; for a Freelancer.com reply the thread id) and its details show that
  exact text. Editing the text/terms while the request is pending rejects it and files a new one; every send path
  recomputes the hash right before sending and refuses on a mismatch ("changed since you approved — review the new
  request"). Proposal, reply and award requests are visible to the owner and admins only.
* **Labelling:** every proposal sent through the Upwork connector ends with the profile's `ai_label` (default
  "Drafted with AI assistance, reviewed by me.", editable in Opportunities → Setup).
* **Settings** (Opportunities → Setup → Official connectors): `upwork_mcp_url` (default `https://mcp.upwork.com/mcp`
  — may differ, editable), `upwork_entry`, `upwork_auto`, `contra_mcp_url` (no default: paste Contra's), `contra_entry`,
  `contra_auto`, `ai_label`. A platform is **API** only when both its URL and entry are set; otherwise it stays
  **Assisted**. Only the owner can change the connector URLs, Vault entries, the `*_auto` opt-ins, the AI label and the
  hunter, or test a connection; changing a connector URL revokes the entry's Vault approvals (it stays reserved).
* **Test connection:** `POST /api/opportunities {action: "test_connector", platform}` runs `initialize` + `tools/list`
  (no tool call) and returns the tool names and which ones Foundry would use.

Not built: client replies and messages through the connectors (still copy-and-send), Upwork rate insights, Contra
invoices / payment links, OAuth "connect" buttons (the founder pastes a token into the Vault), and showing the Connects
cost before approval.
