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

## Not built yet

SQLite FTS retrieval over all memory, embeddings, and weekly consolidation of duplicate/contradictory memories.
