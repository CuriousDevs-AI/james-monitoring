# Workforce operating-system delivery checklist

James is a general-purpose, self-hosted workforce tool. CuriousDevs marketing and lead-generation teams are
example deployments, not hard-coded product behaviour. A passing fake integration test is not proof that a
live account, a free provider, or a production deployment works.

## Release acceptance

- [x] Configurable company, projects, personas/skills and per-person/project model assignment.
- [x] Versioned project resources and bounded assigned-agent text context; manual tasks and reviewed AI drafts.
      Cloud URLs are references only; binary attachments need notes/text exports. See [PROJECT-RESOURCES.md](PROJECT-RESOURCES.md).
- [x] Console, Telegram/Slack transports, human approval and GitHub task-board integration exist.
- [x] Private-assistant task/file boundaries and inbound GitHub proposal review have regression tests.
- [x] Dependencies block work until accepted completion; one-off requests can remain separate from daily work.
- [x] Opt-in native credential storage, owner-only metadata/save API and unavailable-store handling.
- [x] Owner-facing Secrets Settings screen; no reveal, explicit status checks, restart guidance.
- [ ] Full execution coverage. Action, merge and GitHub-proposal approval attempts now have owner reconciliation
      with no blind replay; rejection-triggered PR closure and ungated outward effects (non-GET API calls,
      browser click/type/submit, externally delivered posts) are journaled in `.jm/effects.json` with the same
      reconciliation; final background-code results still need receipts. New merge approvals bind an immutable reviewed head and require a
      completed GitHub merge receipt; older unbound requests fail closed.
      Caught executor exceptions/timeouts and cancellations now create durable recovery holds; hard-crash
      coverage still needs a pre-start ledger and final code-run outcomes before unattended operation.
      See [EXECUTION.md](EXECUTION.md) for the exact boundary.
- [ ] Recovery drill from another directory/machine with configuration, tasks, private runtime state and
      separately re-provisioned credentials. GitHub Projects alone is not a full backup. Private atomic
      runtime snapshots and validated offline extraction now exist; see [RECOVERY.md](RECOVERY.md).
- [x] Scheduler-owned run receipts distinguish scheduled, running, completed, interrupted, failed and
      skipped work; interrupted/failed families require owner acknowledgment. See [SCHEDULER.md](SCHEDULER.md)
      for local-filesystem and handler-return limits. Owner recovery UI exists; provider delivery receipts
      remain separate.
- [x] Explicit opt-in inference fallback (two backups max), purpose routes, and OpenRouter free-only guard.
      Authentication/policy failures stop; configured destinations are shown before planning consent.
      Live credential/quota tests and currency billing reconciliation remain required; free capacity is not guaranteed.
- [ ] Per-agent/project connector grants enforced by the executor, not merely by a persona prompt.
- [ ] Data-source and outbound-connector contracts: collect -> validate -> draft -> approve exact content and
      recipient -> send -> record result. Provider/account access and business scope must be supplied.
- [ ] Safe self-improvement loop: proposed change, isolated tests, reviewable PR; no autonomous policy edits,
      credential expansion, self-approval or production deployment.
- [ ] Live acceptance with the owner's test accounts and explicit approved destinations.

## Evidence required for the example workflow

Create a generic project with two workers. The researcher produces sourced candidate records; the validator
checks scope and duplication, writes a draft, and requests human approval. A rejected draft is never sent.
An approved send refers to immutable reviewed content and destination. A timeout after sending is marked
uncertain and reconciled against the provider, not retried blindly. Restarting never loses the outcome.
An independent DM asking for two candidates does not change the recurring job. Both workers' reports are
visible in the chosen project room while private assistant data remains excluded.

Use synthetic sources and outbound sinks in automated tests. Do not enable real scraping, email or LinkedIn
sending merely because a connector is installed. Respect source terms, account permissions, recipient scope
and applicable outreach rules. Credentials are provisioned locally, never committed in examples or PRs.

## Review and delivery rules

- Small, tested PRs; existing changes are not overwritten. Source commits use the configured human identity.
- No automatic merging, production deployments, purchases, credential migration or live outreach as part
  of a code-review checkpoint.
- Record known limits in the relevant feature document. Do not tick an item until its acceptance behaviour
  actually exists and has been exercised.
- Integration credentials, deployment platform, outreach scope and approved test destinations are external
  prerequisites. Missing access does not prevent local implementation, but it does prevent live sign-off.

## Next implementation decisions

The following are not assumed or enabled by this implementation:

1. **Deployment / isolation:** local macOS for one founder, or a Linux multi-user service. This determines
   native credential storage versus a server-side broker and the OS/container boundary for untrusted workers.
2. **Fallback policy:** approved model destinations, permitted data classes (including private-assistant
   context), and per-provider spending limits. A provider advertising a free tier is not permission to send
   company data there. Basic opt-in routing exists; fine-grained data-class grants and broker enforcement remain work.
3. **Pilot connectors:** choose an allowed source and a controlled delivery destination. Start with synthetic
   or owner-provided records and draft-only output unless real source access and outbound testing are approved.

Outstanding engineering also includes final background-code receipts, ungated-effect/outbound reconciliation,
and an isolated self-improvement pipeline with required tests and human review. Passing automated tests
does not close those items. Browser verification is documented in CONSOLE-QA.md.
