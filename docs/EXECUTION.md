# Approval execution and recovery

Human approval and successful execution are different facts. An approved request is not proof that a
message reached its destination or a background coding run finished.

## Covered in this increment

For approved requests of kind `action`, `merge` and `github_change`, James persists an execution attempt
before running the side effect. The attempt includes the approver, timestamp and hash of the request. Changes between
preflight and the durable write are refused. Action requests show the proposed action, destination and full
content in Details; requests exceeding the chat preview require console approval.

The execution record is stored in the ask's Markdown front matter, alongside its existing decision and
outcome. Atomic file replacement flushes both file contents and the containing directory on POSIX hosts.
A nonblocking local OS file lock prevents two runtimes/processes deciding the same request concurrently.
File locks require a POSIX host and a local filesystem with correct lock/fsync semantics; do not deploy this
on a shared/network filesystem or claim distributed exactly-once delivery.

- `started`: intent was persisted, but completion was not recorded. It may still be running, or the process
  may have stopped at any point. Never infer that no side effect happened.
- `succeeded`: the action handler returned successfully. For `run_code`, this means the background run was
  started, not that code passed tests, was merged, or was deployed.
- `uncertain`: execution raised or was cancelled. Partial/external effects may already have happened.
- `reconciled`: the owner checked external evidence and recorded the outcome. Reconciliation itself never
  executes the action, retries it, sends messages, or invokes an agent.

Any recorded attempt prevents re-approving/rejecting that same request through the normal decision route.
Interrupted and uncertain task-linked work is held in scheduling, dispatch and action checks until reconciled.
Unrelated one-off work remains available. Do not create a replacement request merely to bypass this hold.

GitHub proposals are checked against the current connection and task before the attempt is recorded.
Merge dependency checks also run first. Once a merge/proposal handler starts, an exception is conservatively
uncertain even if it may have failed before changing anything. There is no longer an instruction to blindly
approve the same failed merge again. Inspect the local repository/remote PR or task state and reconcile.
Cancelling a merge waits for its bounded git worker to exit before releasing the decision lock; cancelling
an asyncio task cannot stop an already-running thread. This may delay shutdown until command timeouts expire.
Reconciliation records evidence only: it does not repair task state, merge code or replay follow-up messages.

## Outward effects without their own approval

Green/yellow actions that reach outside Foundry do not pass through an approval, so they are recorded in a
separate execution journal, `.jm/effects.json` (runtime data, not committed, owner-only file mode, bounded:
unresolved records are always kept, only the latest 200 resolved ones). Journaled effects:

- `call_api` with a non-GET method (GETs are reads and run inline);
- `browser_click`, `browser_type` and `browser_submit`;
- `post_group` / `post_room` when a connected Telegram or Slack channel delivers that room (console-only rooms
  stay inside Foundry and are not journaled);
- closing a merge request's pull request after the owner rejects it.

A `started` record (kind, who, short description, destination, task, project, a hash of the exact effect) is
written before the effect, `succeeded` after the handler returns (`not_executed` when the browser refuses a
click before acting), and `uncertain` with the exception's type only when it raises or is cancelled. An
uncertain effect files an `effect_recovery` request with an uncertain execution record, which appears in
Execution recovery and holds its task like any other unresolved attempt. A `started` record left by a process
that is gone (crash, kill) is marked uncertain and gets the same recovery request when the runtime next starts.
While a record is unresolved, an identical effect (same kind, agent and content) is refused instead of being
retried. Reconciling the recovery request resolves the journal record; it never executes or retries anything.

Approved actions are not journaled twice: their ask's execution record covers them. `deploy` always needs
approval. `write_file`, `message_agent` and `notify_owner` stay inside Foundry (its own records, rooms and the
owner's own channel) and are not journaled.

## Owner recovery API

The owner console exposes this flow under Approvals → Execution recovery. It shows interrupted/uncertain
attempts separately from normal approval buttons, requires a verified outcome, evidence and an explicit
verification checkbox, and never offers a retry button. Unsaved evidence is protected from automatic refresh.

`GET /api/executions` lists all unresolved attempts (not just the latest 50 approvals). The normal asks API
includes execution metadata; the owner's notifications flag unresolved attempts. Neither endpoint executes
anything. Both recovery endpoints require the authenticated owner, not an admin or an agent.

After checking the destination, use `POST /api/ask/reconcile`:

```json
{"id":"ASK-001","outcome":"completed","evidence":"Destination receipt confirms the reviewed message was delivered."}
```

Alternatively, use `not_completed` only after verifying the effect did not happen. Evidence is required.
The request is closed as approved/completed or rejected/not-completed, with an audit entry. A live decision
held by another process cannot be reconciled. A later new request still requires a new human review.
Do not paste credentials or private provider diagnostics into the evidence field.

## Limits still requiring work

Approved actions, merges and inbound GitHub proposals are journaled in their ask; rejection-triggered PR
closure and green/yellow outward effects are journaled in `.jm/effects.json` (above). Background coding
results are not covered by an execution record. Scheduled runs have their own receipts (see SCHEDULER.md).
A `succeeded` effect record means the handler returned, not that the destination accepted it: Telegram/Slack
delivery failures are logged by the hub and not raised, and a browser step can still end at a login wall. A
crash after a merge rejection is saved but before the PR close starts leaves the PR open with no record; nothing
was closed, so close it by hand. The duplicate guard matches exact content only: a reworded retry by an agent is
a new effect. A successful approval handler does not prove completion of
any follow-up tasks it spawned. Do not treat their request IDs or runtime state as a transactional ledger.
An unsuccessful coding command now blocks the task for inspection and creates neither a PR nor a merge
approval, even if the command produced partial changes. Its working branch is retained. This prevents daily
task selection from automatically picking that blocked task; it is not yet a durable code-run ledger or an
unbypassable execution hold against a separately issued action. Successful command exit also does not prove
that tests passed: the configured coding command and owner review must verify the actual acceptance criteria.

**Caught interruption recovery:** `ExecutorError`, timeout and cancellation create an uncertain `code_recovery`
request before clearing the in-memory guard. Its task is blocked and the existing execution hold excludes it
from scheduling, dispatch and action execution after restart. The owner inspects the worktree and remote
effects, then records evidence through Execution recovery; this does not retry code. Reconciliation can make
the original task schedulable again, so pause the project if further work must remain stopped.

**Remaining hard-crash gap:** there is still no pre-start/final code-run ledger. Abrupt process termination or
failure to persist the recovery record can leave partial work without a hold. Pause affected automation and
inspect it before continuing. The original approval's `succeeded` receipt confirms startup, not code completion.

New merge requests include a full reviewed commit id in their details and payload. Local merges verify the
branch head and merge that exact commit even if the branch subsequently moves. GitHub merges send the expected
head SHA to the immediate merge API and require a completed-merge receipt. A missing full commit in a legacy
request fails closed: reject it and review a newly generated request. The execution hash detects request-file
changes during preflight, not a stale approval page opened before another edit.

The GitHub path validates the PR repository against the configured repository, and checks its head, base
branch and open/non-draft state. It does not enable auto-merge/queues, bypass checks, delete branches or merge
other PRs in a stack. Repositories requiring those workflows need manual handling. Remote base retargeting
between validation and merge, configuration changes, and concurrent human git commands are not an atomic
transaction with this approval. Local James merge/catch-up operations share a repository lock; other git
clients do not participate. If automatic conflict abort fails, no destructive hard reset is attempted.

There is no automatic retry, external provider reconciliation, outbox delivery, or cross-machine idempotency.
The same operation intentionally created under another approval ID is a separate request, not automatically
deduplicated. A provider receipt must be checked by the owner when an outcome is ambiguous. Files/history
must be backed up; restoring an older copy can lose knowledge of newer effects. Same-user arbitrary code
can still access these files and is outside this trust boundary. A complete credential sandbox is separate.
