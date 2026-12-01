"""The autonomy engine: keeps projects moving between the owner's check-ins.

One "flow" tick (every `monitor.flow_minutes`, inside working hours):
  1. Review pipeline — tasks waiting in `review` go QA agent → manager → owner. A failed check sends the task back
     to its owner with concrete feedback (max 3 rounds, then the owner decides).
  2. Replenish — an active project with no open work asks its planner for the next tasks (created automatically when
     the project allows it). When the planner says every deliverable is done, the owner gets one delivery approval.
  3. Work — idle teammates move their top task (the same prompt as a work session).

Everything is decided from recorded state; model verdicts are checked against the task's Done-means and recorded in
the task log, never trusted blindly. Reviews use the `review` model route (ideally a different model than the worker).
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import time
from datetime import datetime

from .llm import LLMError
from .tasks import TaskError
from .util import now, parse_hhmm

log = logging.getLogger("jm.engine")

MAX_REVIEW_ROUNDS = 3
REPLENISH_COOLDOWN = 15 * 60          # seconds between planner calls for one project
QA_ROLE = re.compile(r"\b(qa|quality|review|reviewer|test|tester|validator|verifier)\b", re.I)
DAYS = {"mon": 1, "tue": 2, "wed": 3, "thu": 4, "fri": 5, "sat": 6, "sun": 7}


# -- working hours -------------------------------------------------------------------------
def parse_working_hours(spec: str) -> tuple[set[int], tuple | None] | None:
    """"" or "24x7" → always. "Mon-Sat 09:00-21:00" → ({1..6}, (09:00, 21:00)). Raises ValueError if malformed."""
    spec = " ".join(str(spec or "").split())
    if not spec or spec.lower() in ("24x7", "24/7", "always"):
        return None
    m = re.fullmatch(r"(?i)([a-z]{3})(?:-([a-z]{3}))?\s+(\d{1,2}:\d{2})-(\d{1,2}:\d{2})", spec)
    if not m or m.group(1).lower() not in DAYS or (m.group(2) and m.group(2).lower() not in DAYS):
        raise ValueError('working hours look like "Mon-Sat 09:00-21:00" or "24x7"')
    a = DAYS[m.group(1).lower()]
    b = DAYS[(m.group(2) or m.group(1)).lower()]
    days = set(range(a, b + 1)) if a <= b else set(range(a, 8)) | set(range(1, b + 1))
    return days, (parse_hhmm(m.group(3)), parse_hhmm(m.group(4)))


def in_working_hours(spec: str, at: datetime) -> bool:
    parsed = parse_working_hours(spec)
    if parsed is None:
        return True
    days, (start, end) = parsed
    t = at.time()
    inside = start <= t < end if start <= end else (t >= start or t < end)
    return at.isoweekday() in days and inside


# -- JSON from models ------------------------------------------------------------------------
def _json(text: str) -> dict:
    from .project_setup import _json_object
    return _json_object(text)


class OverBudget(ValueError):
    """The member already spent today's token budget: no model call is made."""


def over_budget(rt, member) -> bool:
    cap = int(getattr(rt.cfg, "daily_tokens_per_agent", 0) or 0)
    return bool(cap and rt._usage_today(member.id) >= cap)


async def _ask_model(rt, member, project: str, purpose: str, system: str, payload: dict) -> dict:
    if over_budget(rt, member):
        raise OverBudget(f"{member.name} is over today's token budget")
    llm = rt.llm_for(member, project, purpose)
    msgs = [{"role": "user", "content": json.dumps(payload, ensure_ascii=False)}]
    for attempt in range(2):
        res = await asyncio.to_thread(llm.complete, system, msgs)
        rt._add_usage(member.id, res.billable_tokens, res.model or rt.model_name(member, project, purpose))
        try:
            return _json(res.text)
        except (ValueError, TypeError, json.JSONDecodeError):
            msgs = msgs + [{"role": "assistant", "content": res.text[:3000]},
                           {"role": "user", "content": "Reply again with ONLY the JSON object asked for."}]
    raise ValueError("the model did not return usable JSON")


# -- 1. review pipeline -------------------------------------------------------------------------
QA_SYSTEM = (
    "You are the QA reviewer. Check the work against EVERY 'Done means' item using only the evidence given "
    "(the task log, its output section and the output files' content). If evidence for an item is missing, that "
    "item FAILS — never assume. An item that needs the founder's or client's approval/verification is NOT yours "
    "to check: mark it ok with evidence 'founder review step' (that review always follows). Be specific and short. "
    "Return ONLY JSON: "
    '{"verdict":"pass"|"fail","checks":[{"item":"...","ok":true,"evidence":"where you saw it"}],'
    '"feedback":"what exactly to fix (empty if pass)"}'
)
MANAGER_SYSTEM = (
    "You are the project manager doing the final review before the founder sees this. QA already checked the "
    "Done-means. Check it serves the project brief and nothing obvious is missing or wrong. Return ONLY JSON: "
    '{"verdict":"pass"|"fail","feedback":"what to fix (empty if pass)","summary":"one line for the founder"}'
)


def reviewer_for(rt, task) -> object | None:
    """A QA reviewer on the task's project (role says QA/review/test, not the task owner), else the manager."""
    pid = task.project
    members = rt.cfg.project_members(pid) if pid else rt.cfg.workers
    p = rt.cfg.projects.get(pid)
    for m in members:
        role = (p.agents[m.id].role if p and m.id in p.agents and p.agents[m.id].role else m.role) or ""
        if m.id != task.owner and not m.assistant and QA_ROLE.search(role) and not rt.paused(m.id):
            return m
    mgr = rt.cfg.monitor
    return mgr if mgr and mgr.id != task.owner else None


def _code_evidence(rt, task, limit: int = 8000) -> dict:
    """The task's code change: diffstat + a bounded diff of its working branch vs the main branch, and the latest
    recorded coding run. Empty when the project has no repo or the task has no branch."""
    from pathlib import Path

    from .executor import ExecutorError, _git
    out: dict = {}
    run = task.doc.meta.get("last_code_run")
    if isinstance(run, dict) and run:
        out["last_code_run"] = {k: str(v)[:1500] for k, v in run.items()}
    p = rt.cfg.projects.get(task.project)
    if not p or not p.repo or not (Path(p.repo) / ".git").exists():
        return out
    repo = Path(p.repo)
    branch = rt.executor.branch_for(task.id)
    try:
        if not _git(repo, "branch", "--list", branch, timeout=30):
            return out
        rng = f"{p.main_branch}...{branch}"
        out["branch"] = branch
        out["diffstat"] = _git(repo, "diff", "--stat", rng, timeout=30)[:4000] or "(no changes)"
        diff = _git(repo, "diff", rng, timeout=60)
        out["diff"] = diff[:limit] + (f"\n…(diff truncated, {len(diff) - limit} more chars)" if len(diff) > limit else "")
    except ExecutorError as e:
        out["git_error"] = str(e)[:300]
    return out


def _evidence(rt, task, limit: int = 12_000) -> dict:
    out_files, used = {}, 0
    for path in re.findall(r"((?:docs|tasks|reports)/[\w./-]+\.\w+)", task.doc.sections.get("Output", "")):
        if used >= limit:
            break
        try:
            text = rt.ws.read(path)
        except Exception:  # noqa: BLE001
            continue
        out_files[path] = text[: limit - used]
        used += len(out_files[path])
    return {"task": task.id, "title": task.title, "goal": task.doc.sections.get("Goal", ""),
            "done_means": task.doc.sections.get("Done means", ""),
            "log": "\n".join(task.doc.sections.get("Log", "").splitlines()[:30]),
            "output": task.doc.sections.get("Output", ""), "output_files": out_files,
            "code": _code_evidence(rt, task, max(2000, limit * 2 // 3))}


class Stale(Exception):
    """The task moved (status or review stage changed) while a model was thinking: drop the result."""


@contextlib.contextmanager
def _fresh(rt, task_id: str, stage: str | None = None):
    """Re-read the task under the task write lock (after a model await) and yield it only if it is still in
    review at `stage` (any stage when None). Raises Stale otherwise."""
    with rt.tasks._editing(task_id) as t:
        if t.status != "review" or (stage is not None and str(t.doc.meta.get("review_stage") or "qa") != stage):
            raise Stale(task_id)
        yield t


def _stamp(rt) -> str:
    return now(rt.cfg.timezone).isoformat(timespec="seconds")


def _note(rt, task_id: str, line: str, stage: str | None = None) -> None:
    try:
        with _fresh(rt, task_id, stage) as t:
            t.doc.add_line("Log", f"- {now(rt.cfg.timezone).date().isoformat()} — {line}")
            rt.tasks.save(t)
    except (TaskError, Stale):
        pass


def _set_stage(rt, task_id: str, stage: str, rounds: int | None = None, expect: str | None = None,
               note: str = "") -> None:
    """Move the review to `stage` — only if the task is still in review at `expect` (raises Stale otherwise)."""
    with _fresh(rt, task_id, expect) as t:
        if note:
            t.doc.add_line("Log", f"- {now(rt.cfg.timezone).date().isoformat()} — {note}")
        t.doc.meta["review_stage"] = stage
        t.doc.meta["review_stage_since"] = _stamp(rt)
        if rounds is not None:
            t.doc.meta["review_rounds"] = rounds
        rt.tasks.save(t)


async def _send_back(rt, task, by, feedback: str, rounds: int, stage: str) -> str:
    """Return the task to its owner with the reviewer's feedback. The move uses the founder's authority (a review
    send-back isn't subject to the worker's MAX_DOING / Done-means checks); if even that fails, the founder decides —
    never a silent no-op that loops. Returns the new status, or "owner" when the founder must decide."""
    if rounds >= MAX_REVIEW_ROUNDS:
        _set_stage(rt, task.id, "owner", rounds, expect=stage,
                   note=f"{by.name}: still failing after {rounds} review rounds — the founder decides")
        await rt.bus.send_owner(by.id, f"⚠️ {task.id} ({task.title}) still fails review after {rounds} rounds: "
                                       f"{feedback[:300]} — please decide.")
        return "owner"
    error, target = "", ""
    with _fresh(rt, task.id, stage):
        for cand in ("doing", "todo"):
            try:
                rt.tasks.set_status(task.id, cand, by=rt.owner_id, note=f"review by {by.name}: {feedback[:300]}")
                target = cand
                break
            except TaskError as e:
                error = str(e)
        if target:
            t = rt.tasks.get(task.id)
            t.doc.add_line("Feedback", f"- {by.name} (review round {rounds}): {feedback.strip()[:1500]}")
            t.doc.meta["rework"] = True
            t.doc.meta["review_stage"] = ""
            t.doc.meta.pop("review_stage_since", None)
            t.doc.meta["review_rounds"] = rounds
            rt.tasks.save(t)
    if not target:
        log.error("review send-back of %s failed: %s", task.id, error)
        _set_stage(rt, task.id, "owner", rounds, expect=stage,
                   note=f"{by.name} asked for changes but the task couldn't be moved back ({error[:160]}) — "
                        "the founder decides")
        await rt.bus.send_owner(by.id, f"⚠️ {task.id} ({task.title}) failed review but couldn't be sent back to "
                                       f"{task.owner} ({error[:200]}). Feedback: {feedback[:300]} — please decide.")
        return "owner"
    rt._audit("agent", by.id, "review: changes requested", task.id, feedback[:300])
    return target


def _qa_feedback(v: dict, failed: list) -> str:
    fb = str(v.get("feedback") or "").strip()
    if fb:
        return fb
    items = ", ".join(str(c.get("item", "")).strip() for c in failed if str(c.get("item", "")).strip())[:400]
    return f"Show evidence for: {items}" if items else "QA found no evidence the Done-means are met."


async def review_one(rt, task) -> str:
    """Advance one task in `review` by one stage. Returns what happened (for the digest). A task that moved while
    the reviewer was thinking is left alone (the stale verdict is dropped)."""
    try:
        return await _review_one(rt, task)
    except Stale:
        return f"{task.id}: changed during review — verdict dropped"


async def _review_one(rt, task) -> str:
    stage = str(task.doc.meta.get("review_stage") or "qa")
    rounds = int(task.doc.meta.get("review_rounds") or 0)
    if stage == "owner":
        return ""
    if stage == "qa":
        qa = reviewer_for(rt, task)
        if not qa:
            _set_stage(rt, task.id, "owner", expect="qa")
            return f"{task.id}: no reviewer available → founder"
        try:
            evidence = await asyncio.to_thread(_evidence, rt, task)
            v = await _ask_model(rt, qa, task.project, "review", QA_SYSTEM, evidence)
        except (LLMError, ValueError) as e:
            _set_stage(rt, task.id, "owner", expect="qa",
                       note=f"QA review couldn't run ({str(e)[:120]}) — sent to the founder")
            return f"{task.id}: QA failed to run → founder"
        checks = v.get("checks") if isinstance(v.get("checks"), list) else []
        failed = [c for c in checks if isinstance(c, dict) and not c.get("ok")]
        verdict = "pass" if v.get("verdict") == "pass" and not failed and checks else "fail"
        summary = "; ".join(f"{'✅' if c.get('ok') else '❌'} {str(c.get('item', ''))[:80]}"
                            for c in checks[:8] if isinstance(c, dict))
        _set_stage(rt, task.id, "qa", expect="qa",
                   note=f"QA by {qa.name}: {verdict}" + (f" — {summary}" if summary else ""))
        rt._audit("agent", qa.id, f"qa {verdict}", task.id, summary[:300])
        if verdict == "fail":
            where = await _send_back(rt, task, qa, _qa_feedback(v, failed), rounds + 1, "qa")
            return f"{task.id}: QA ✗ → " + ("founder" if where == "owner" else f"back to {task.owner}")
        nxt = "manager" if rt.cfg.monitor and qa.id != rt.cfg.monitor.id else "owner"
        _set_stage(rt, task.id, nxt, expect="qa")
        return f"{task.id}: QA ✓ ({qa.name})"
    if stage == "manager":
        mgr = rt.cfg.monitor
        if not mgr or rt.paused(mgr.id):
            _set_stage(rt, task.id, "owner", expect="manager")
            return f"{task.id}: → founder"
        brief = rt.cfg.projects[task.project].description if task.project in rt.cfg.projects else ""
        try:
            evidence = await asyncio.to_thread(_evidence, rt, task, 6000)
            v = await _ask_model(rt, mgr, task.project, "review", MANAGER_SYSTEM,
                                 {**evidence, "project_brief": brief[:4000]})
        except (LLMError, ValueError) as e:
            _set_stage(rt, task.id, "owner", expect="manager",
                       note=f"manager review couldn't run ({str(e)[:120]}) — sent to the founder")
            return f"{task.id}: manager review failed to run → founder"
        if v.get("verdict") != "pass":
            where = await _send_back(rt, task, mgr, str(v.get("feedback") or "Not good enough for the founder yet."),
                                     rounds + 1, "manager")
            return f"{task.id}: manager ✗ → " + ("founder" if where == "owner" else f"back to {task.owner}")
        _set_stage(rt, task.id, "owner", expect="manager",
                   note=f"Manager review by {mgr.name}: pass — {str(v.get('summary') or '')[:200]}")
        rt._audit("agent", mgr.id, "manager review pass", task.id, str(v.get("summary") or "")[:300])
        return f"{task.id}: manager ✓ → waiting for the founder"
    return ""


OWNER_REVIEW_AFTER = 6 * 3600     # seconds a review may wait at QA/manager before the founder sees it anyway


def engine_can_run(rt, at: datetime | None = None) -> bool:
    cfg = rt.cfg
    at = at or now(cfg.timezone)
    return bool(getattr(cfg, "flow_minutes", 0)) and not rt.paused("all") and \
        in_working_hours(getattr(cfg, "working_hours", ""), at)


def owner_should_review(rt, task, at: datetime | None = None) -> bool:
    """A task in review is the founder's when the agents passed it, when the engine can't run (off, paused,
    outside working hours), or when it has waited at QA/manager for more than OWNER_REVIEW_AFTER."""
    if str(task.doc.meta.get("review_stage") or "") == "owner":
        return True
    at = at or now(rt.cfg.timezone)
    if not engine_can_run(rt, at):
        return True
    since = str(task.doc.meta.get("review_stage_since") or task.doc.meta.get("status_since") or "")
    try:
        t0 = datetime.fromisoformat(since)
    except ValueError:
        return False
    if t0.tzinfo is None:
        t0 = t0.replace(tzinfo=at.tzinfo)
    return (at - t0).total_seconds() > OWNER_REVIEW_AFTER


async def run_reviews(rt) -> list[str]:
    out = []
    for t in rt.tasks.all():
        if t.status == "review" and rt.project_schedulable(t.project) and rt.cfg.agent_can_access(t.owner) \
                and str(t.doc.meta.get("review_stage") or "qa") != "owner":
            try:
                line = await review_one(rt, t)
            except Exception as e:  # noqa: BLE001 — one bad task never stops the others
                log.exception("review of %s failed", t.id)
                line = f"{t.id}: review error {type(e).__name__}"
            if line:
                out.append(line)
    return out


# -- 2. replenish + delivery ------------------------------------------------------------------------
DONE_SYSTEM = (
    "You decide whether a project is finished. Compare the brief's deliverables with the tasks marked done "
    "(and their outputs). Return ONLY JSON: "
    '{"done": true|false, "missing": ["deliverable still missing", ...], "summary": "one line"}'
)


def _replenish_due(rt, pid: str) -> bool:
    last = float((rt.ws.state().get("replenished") or {}).get(pid) or 0)
    return time.time() - last >= REPLENISH_COOLDOWN


def _mark_replenished(rt, pid: str) -> None:
    def fn(s):
        s.setdefault("replenished", {})[pid] = time.time()
    rt.ws.update_state(fn)


async def replenish(rt, pid: str) -> str:
    """No open work on an active project → ask whether it's done; if not, draft (and maybe create) the next tasks."""
    from .project_plans import ProjectPlan
    p = rt.cfg.projects.get(pid)
    if not p or p.status != "active" or not _replenish_due(rt, pid):
        return ""
    tasks = [t for t in rt.tasks.all() if t.project == pid]
    if any(t.is_open for t in tasks):
        return ""
    if any(a.kind == "project_delivery" and (a.doc.meta.get("payload") or {}).get("project") == pid
           for a in rt.asks.pending()):
        return ""
    feedback = str((rt.ws.state().get("delivery_feedback") or {}).get(pid) or "")
    members = [m for m in rt.cfg.project_members(pid) if not m.assistant]
    existing = ProjectPlan(rt, pid).read()
    waiting = bool(existing and not existing.get("stale")
                   and any(not r.get("created_task") for r in existing["tasks"]))
    if waiting and not p.auto_tasks and not feedback:
        return ""                                      # drafts wait for the founder's review: don't redraft them
    _mark_replenished(rt, pid)
    if waiting and p.auto_tasks:                       # drafts already waiting? create them before planning again
        lead = next((m for m in members if m.id == p.lead), rt.cfg.monitor or (members[0] if members else None))
        n = accept_all(rt, pid, by=lead.id if lead else rt.owner_id)
        if n:
            return f"{pid}: created {n} waiting planner task(s)"
    if not members:
        return f"{pid}: nobody on the project"
    planner = next((m for m in members if m.id == p.lead), rt.cfg.monitor or members[0])
    brief = ""
    try:
        brief = rt.ws.read(f"projects/{pid}/brief.md")
    except Exception:  # noqa: BLE001
        brief = p.description
    done = [{"id": t.id, "title": t.title, "output": t.doc.sections.get("Output", "")[:400]}
            for t in tasks if t.status == "done"]
    if over_budget(rt, planner):
        return f"{pid}: planning skipped — {planner.name} is over today's token budget"
    if done and not feedback:
        try:
            v = await _ask_model(rt, planner, pid, "planning", DONE_SYSTEM,
                                 {"brief": brief[:8000], "done_tasks": done[-40:]})
        except (LLMError, ValueError):
            v = {"done": False, "missing": []}
        if v.get("done") is True:
            mgr = rt.cfg.monitor
            rt.asks.create(requester=(mgr or planner).id, level="red", kind="project_delivery", default="wait",
                           summary=f"Deliver project {p.name or pid}: all deliverables look done",
                           details=f"{v.get('summary', '')}\n\nDone tasks:\n" +
                                   "\n".join(f"- {d['id']} {d['title']}" for d in done[-40:]) +
                                   "\n\nApprove to mark the project delivered (done). Reject with a note to send "
                                   "it back for more work.",
                           payload={"project": pid})
            return f"{pid}: looks complete → delivery approval in your Inbox"
    plan = ProjectPlan(rt, pid)
    missing = ""
    instructions = "Draft the next milestone of tasks toward the brief's deliverables." + (
        f" Already done: {', '.join(d['title'] for d in done[-20:])}." if done else "") + (
        f" The founder sent the delivery back: {feedback[:600]}" if feedback else "")
    try:
        await plan.generate(instructions[:2000], plan.signature())
    except ValueError as e:
        return f"{pid}: planner couldn't draft tasks ({str(e)[:120]})"
    if feedback:                                       # only now: a failed plan keeps the founder's note for next time
        def pop(s):
            fb = s.get("delivery_feedback") or {}
            if fb.get(pid) == feedback:
                fb.pop(pid, None)
        rt.ws.update_state(pop)
    if not p.auto_tasks:
        return f"{pid}: next tasks drafted — review them on the Plan tab"
    created = accept_all(rt, pid, by=planner.id)
    return f"{pid}: planner added {created} task(s){missing}"


def accept_all(rt, pid: str, by: str) -> int:
    """Create every draft of the current plan in dependency order (projects whose start the owner approved)."""
    from .project_plans import ProjectPlan
    plan = ProjectPlan(rt, pid)
    data = plan.read()
    if not data:
        return 0
    n = 0
    for row in data["tasks"]:
        if row.get("created_task"):
            continue
        try:
            plan.accept({"plan_id": data["id"], "draft_id": row["draft_id"], "reviewed": True}, by)
            n += 1
        except ValueError as e:
            log.info("auto-accept %s/%s skipped: %s", pid, row["draft_id"], e)
            break
        data = plan.read() or data
    return n


# -- 3. the tick ---------------------------------------------------------------------------------------
async def run_flow(rt) -> str:
    if rt.paused("all"):
        return ""
    lines = []
    lines += await run_reviews(rt)
    for pid, p in rt.cfg.projects.items():
        if p.status == "active" and rt.project_schedulable(pid):
            try:
                line = await replenish(rt, pid)
            except Exception as e:  # noqa: BLE001
                log.exception("replenish %s failed", pid)
                line = f"{pid}: replenish error {type(e).__name__}"
            if line:
                lines.append(line)
    lines += await fold_summaries(rt)
    try:
        from .memory import consolidate_memories
        lines += await consolidate_memories(rt)                # weekly per memory file; budget-capped
    except Exception:  # noqa: BLE001
        log.exception("memory consolidation failed")
    busy = set(rt.turns)
    digest = await rt.run_work_session(skip=busy, manager_round=False, backoff=True)
    if digest:
        lines.append(digest)
    return "\n".join(lines)


async def fold_summaries(rt, max_rooms: int = 3) -> list[str]:
    """Background compaction: fold old chat of the busiest rooms into their verified rolling summaries. At most
    `max_rooms` model calls per tick (failed attempts count too)."""
    from .memory import summarize_room
    mgr = rt.cfg.monitor
    if not mgr or rt.paused(mgr.id):
        return []
    if over_budget(rt, mgr):
        return [f"summaries skipped — {mgr.name} is over today's token budget"]
    rooms = ["team"] + [f"p-{pid}" for pid, p in rt.cfg.projects.items() if p.status == "active"]
    out, attempts = [], 0
    for room in rooms:
        if attempts >= max_rooms:
            break
        try:
            r = await summarize_room(rt, room, mgr)
        except Exception:  # noqa: BLE001
            log.exception("summary of %s failed", room)
            r = False
        if r is None:
            continue
        attempts += 1
        if r:
            out.append(f"{room}: older chat folded into its summary")
    return out


def flow_due(cfg, state: dict, at: datetime) -> bool:
    minutes = int(getattr(cfg, "flow_minutes", 0) or 0)
    if minutes <= 0 or not in_working_hours(getattr(cfg, "working_hours", ""), at):
        return False
    last = (state.get("sched") or {}).get("flow")
    return not last or (at - datetime.fromisoformat(last)).total_seconds() >= minutes * 60
