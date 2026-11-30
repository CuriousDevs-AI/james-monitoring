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
| **Upwork** | A (MCP) | Official MCP (`mcp.upwork.com`): find jobs, job details, rate insights, messages, **draft → confirm** for proposals/messages. Agent output must be labelled; agent actions (Connects) are charged to you; contracts and payments stay on Upwork. No scraping or proposal spam, even with an API key. |
| **Contra** | A (MCP) | Official MCP with 60+ tools (proposals, invoices, payment links, messaging), every write prepare-and-confirm (drafts expire in 15 min). Best fit for invoices / payment links. |
| **Freelancer.com** | A (API), run as human-approved | Full REST API + sandbox (search, bids, milestones, messages). ToS §33 requires written permission for automated access incl. the API → personal use with per-bid approval; ask Freelancer for permission before heavier use. Scheduled hunts search it only with the explicit `freelancer_auto` opt-in (default off; "Hunt now" may); its Vault entry is reserved for Foundry (agents can't `call_api` it). |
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

## Pipeline Foundry models

`found → qualified → proposal_drafted → proposal_approved → sent → conversation → offer → won → project (delivery)
→ delivered → paid`, plus `lost / skipped`. Every arrow that touches the platform or a client is a draft the
founder approves; a won opportunity becomes a Foundry project through the normal start approval.
