# Long-running context and memory

How Foundry keeps AI teammates coherent over weeks without stuffing every prompt. Built from the 2026-12-01 research
(Anthropic context engineering and long-running harnesses, Factory missions, Letta, CrewAI, Zep, MINJA memory
poisoning, Chroma "context rot").

## Principles

1. **Files are the memory; the prompt is assembled.** Nothing important lives only in a chat transcript.
2. **Budget by model.** The prompt gets ~70% of the model's window (8k local models included), capped at 100k
   tokens even on huge windows — larger inputs measurably degrade reliability ("context rot").
3. **Essentials are never cut**: persona, action rules, the current task. Lower-priority sections (other projects,
   old chat, long boards) are trimmed from the oldest end first (`memory.fit`).
4. **Decisions and commitments survive verbatim**; chatter is summarised.
5. **Untrusted content never writes memory.** A turn that read web pages, search results, API answers or browser
   pages can't `remember` (blocked by the taint rule) — memory poisoning is a known attack.
6. **Independent verification.** Workers don't grade themselves: QA and manager reviews use the `review` model route
   with fresh context (engine.py).

## Layers

| Layer | Where | In every prompt? |
|---|---|---|
| Persona + rules | `team/<id>/persona.md`, charter | yes (essential) |
| Company knowledge | charter, decisions | yes, trimmed |
| Project brief + rules | `projects/<id>/brief.md`, project instructions | when working on that project |
| Agent memory (corrections, pinned) | `team/<id>/memory.md` | yes, newest first within budget |
| **Per-project agent memory** | `team/<id>/projects/<pid>.md` | only on that project — client A's facts never leak into client B |
| Task state | the task file (Goal, Done means, Output, Feedback, Log, estimates) | for the task being worked |
| **Rolling room summary** | `.jm/summaries/<room>.json` | for the room being answered |
| Recent turns | chat JSONL | last 8–20 turns |

## Rolling summaries

Folded in the background (the engine's flow tick), never mid-reply. Older messages beyond the recent window are
merged into the previous summary with fixed headings (Focus, Decisions, Commitments, Facts, Open questions); every
fact cites `[msg:N]`. `memory.verify_summary` then drops lines citing messages outside the covered range and lines
whose ids/numbers don't appear in the source text — cheap guards that keep small models from inventing facts. Raw
messages are kept, so a summary is an index, never the only copy. Each fold takes the OLDEST unsummarised messages
(up to 300, sized to the summariser model's prompt budget), so a busy room catches up in order; a failed fold makes
that room wait an hour, every attempt counts toward the per-tick room limit, and nothing is folded once the manager
is over the daily token cap. Within one priority, `memory.fit` trims the raw conversation before the summary.

## CLI agents with their own sessions

Claude Code / Codex sessions are keyed per person, room and purpose, and reset after 40 calls or 3 days (existing
policy). Foundry's files remain the source of truth; a reset never loses state because the next prompt is rebuilt
from them.

## Memory search (`memory_index.py`)

One SQLite index at `.jm/memory.db` (stdlib `sqlite3`, FTS5 with bm25 ranking; a plain table and a token scan when
the SQLite build has no FTS5). It covers agent memory (`team/<id>/memory.md`), per-project memory
(`team/<id>/projects/<pid>.md`), the charter and `decisions/`, project briefs (the project's description and
instructions, `projects/<pid>/`, `docs/<pid>/`), task titles/goals/outputs, rolling room summaries and chat
messages. It is only an index: files stay the source of truth.

- **Incremental.** Files are re-read only when their mtime/size changed, chat logs from the byte offset reached
  last time; deleted files drop out. A missing, corrupt or outdated database (schema version, or a change to the
  team, projects or assistants — scopes depend on them) is deleted and rebuilt.
- **Scoped.** Every row has a scope and a reader queries only its own (`scopes_for`): its own memory (never a
  teammate's), the company (charter, decisions, tasks without a project), the projects it is on, and the
  non-project rooms it sees (its 1:1, All hands; the manager also the backchannel and workers' 1:1s). On a
  project turn only that project is open (general rooms are left out too, as they may mention other clients) — client A's memory, room and tasks never come up on client B. The
  personal assistant's memory, 1:1 room and personal tasks are retrievable by the assistant alone (not even the
  manager).
- **`recall` action** — `{"type":"recall","query":"…","project":"<optional>"}`. Green and inline like `read_file`:
  the model gets the top hits with source refs (`memory team/riya/memory.md`, `msg p-shop#12`, `task T-007`,
  `decision decisions/…`, `summary of team`) and answers again. Internal content, so it does not taint the turn.
  A project other than the turn's own is refused; recalls are audited.
- **Automatic retrieval.** `_budgeted_context` adds "Relevant memory" (top 4 hits for the message + task title,
  excluding the room messages already in the prompt) as the lowest-priority section, so `memory.fit` cuts it
  first when the prompt is full.
- The console's `/api/search` is unchanged (plain file scan, live).

## Weekly consolidation (`memory.consolidate_memories`)

Runs in the engine's flow tick. Each memory file (an agent's `## Notes` — owner corrections are never touched — and
each per-project file) is tidied once a week (a failed pass retries the next day), at most two model calls per
tick, never once the model's owner is over the daily token cap. Files with fewer than 6 notes are skipped.

- The manager's planning model proposes merges of duplicates and flags contradictions (the personal assistant's
  memory is tidied by its own model — it never goes to the manager).
- **Verified like `verify_summary`:** a merged note may only use words, numbers and ids from the notes it replaces;
  anything else is rejected and the originals stay. Already-flagged conflicts are not merged.
- **Contradictions are not auto-resolved.** The newest wins (the older line is dropped) only when the model cites
  both lines and the one it calls newer carries a later date; otherwise both are kept, marked `[conflict]`, and
  the owner gets a note in the manager's (or assistant's) 1:1 to resolve it.
- Before writing, the file is backed up to `.jm/memory-backup/<id>-<date>.md` (`<id>-<project>-<date>.md` for
  project files); if the file changed while the model was thinking, nothing is written. Every pass is audited
  ("memory consolidated", with counts and the backup path).

## Not built yet

Embeddings / semantic search. No embedding endpoint is configured anywhere in Foundry today (the Ollama provider
is used for chat only), so retrieval is keyword-based (FTS5 bm25). Adding an optional Ollama `/api/embed`
re-ranker over the FTS hits would be the next step.
