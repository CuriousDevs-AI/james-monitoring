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


async def _ask_model(rt, member, project: str, purpose: str, system: str, payload: dict) -> dict:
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
            "output": task.doc.sections.get("Output", ""), "output_files": out_files}


def _note(rt, task_id: str, line: str) -> None:
    try:
        t = rt.tasks.get(task_id)
        t.doc.add_line("Log", f"- {now(rt.cfg.timezone).date().isoformat()} — {line}")
        rt.tasks.save(t)
    except TaskError:
        pass


def _set_stage(rt, task_id: str, stage: str, rounds: int | None = None) -> None:
    t = rt.tasks.get(task_id)
    t.doc.meta["review_stage"] = stage
    if rounds is not None:
        t.doc.meta["review_rounds"] = rounds
    rt.tasks.save(t)


async def _send_back(rt, task, by, feedback: str, rounds: int) -> None:
    if rounds >= MAX_REVIEW_ROUNDS:
        _set_stage(rt, task.id, "owner", rounds)
        _note(rt, task.id, f"{by.name}: still failing after {rounds} review rounds — the founder decides")
        await rt.bus.send_owner(by.id, f"⚠️ {task.id} ({task.title}) still fails review after {rounds} rounds: "
                                       f"{feedback[:300]} — please decide.")
        return
    try:
        rt.tasks.set_status(task.id, "doing", by=by.id, note=f"review: {feedback[:300]}")
    except TaskError:
        pass
    t = rt.tasks.get(task.id)
    t.doc.add_line("Feedback", f"- {by.name} (review round {rounds}): {feedback.strip()[:1500]}")
    t.doc.meta["rework"] = True
    t.doc.meta["review_stage"] = ""
    t.doc.meta["review_rounds"] = rounds
    rt.tasks.save(t)
    rt._audit("agent", by.id, "review: changes requested", task.id, feedback[:300])


async def review_one(rt, task) -> str:
    """Advance one task in `review` by one stage. Returns what happened (for the digest)."""
    stage = str(task.doc.meta.get("review_stage") or "qa")
    rounds = int(task.doc.meta.get("review_rounds") or 0)
    if stage == "owner":
        return ""
    if stage == "qa":
        qa = reviewer_for(rt, task)
        if not qa:
            _set_stage(rt, task.id, "owner")
            return f"{task.id}: no reviewer available → founder"
        try:
            v = await _ask_model(rt, qa, task.project, "review", QA_SYSTEM, _evidence(rt, task))
        except (LLMError, ValueError) as e:
            _note(rt, task.id, f"QA review couldn't run ({str(e)[:120]}) — sent to the founder")
            _set_stage(rt, task.id, "owner")
            return f"{task.id}: QA failed to run → founder"
        checks = v.get("checks") if isinstance(v.get("checks"), list) else []
        failed = [c for c in checks if isinstance(c, dict) and not c.get("ok")]
        verdict = "pass" if v.get("verdict") == "pass" and not failed and checks else "fail"
        summary = "; ".join(f"{'✅' if c.get('ok') else '❌'} {str(c.get('item', ''))[:80]}" for c in checks[:8])
        _note(rt, task.id, f"QA by {qa.name}: {verdict}" + (f" — {summary}" if summary else ""))
        rt._audit("agent", qa.id, f"qa {verdict}", task.id, summary[:300])
        if verdict == "fail":
            fb = str(v.get("feedback") or "") or "Show evidence for: " + ", ".join(
                str(c.get("item", "")) for c in failed)[:400] or "QA found no evidence the Done-means are met."
            await _send_back(rt, task, qa, fb, rounds + 1)
            return f"{task.id}: QA ✗ → back to {task.owner}"
        nxt = "manager" if rt.cfg.monitor and qa.id != rt.cfg.monitor.id else "owner"
        _set_stage(rt, task.id, nxt)
        return f"{task.id}: QA ✓ ({qa.name})"
    if stage == "manager":
        mgr = rt.cfg.monitor
        if not mgr or rt.paused(mgr.id):
            _set_stage(rt, task.id, "owner")
            return f"{task.id}: → founder"
        brief = rt.cfg.projects[task.project].description if task.project in rt.cfg.projects else ""
        try:
            v = await _ask_model(rt, mgr, task.project, "review", MANAGER_SYSTEM,
                                 {**_evidence(rt, task, 6000), "project_brief": brief[:4000]})
        except (LLMError, ValueError) as e:
            _note(rt, task.id, f"manager review couldn't run ({str(e)[:120]}) — sent to the founder")
            _set_stage(rt, task.id, "owner")
            return f"{task.id}: manager review failed to run → founder"
        if v.get("verdict") != "pass":
            await _send_back(rt, task, mgr, str(v.get("feedback") or "Not good enough for the founder yet."),
                             rounds + 1)
            return f"{task.id}: manager ✗ → back to {task.owner}"
        _note(rt, task.id, f"Manager review by {mgr.name}: pass — {str(v.get('summary') or '')[:200]}")
        _set_stage(rt, task.id, "owner")
        rt._audit("agent", mgr.id, "manager review pass", task.id, str(v.get("summary") or "")[:300])
        return f"{task.id}: manager ✓ → waiting for the founder"
    return ""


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
    _mark_replenished(rt, pid)
    members = [m for m in rt.cfg.project_members(pid) if not m.assistant]
    if p.auto_tasks:                                   # drafts already waiting? create them before planning again
        existing = ProjectPlan(rt, pid).read()
        if existing and not existing.get("stale") and any(not r.get("created_task") for r in existing["tasks"]):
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
    feedback = str((rt.ws.state().get("delivery_feedback") or {}).get(pid) or "")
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
    if feedback:
        rt.ws.update_state(lambda s: (s.get("delivery_feedback") or {}).pop(pid, None))
    try:
        await plan.generate(instructions[:2000], plan.signature())
    except ValueError as e:
        return f"{pid}: planner couldn't draft tasks ({str(e)[:120]})"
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
    busy = set(rt.turns)
    digest = await rt.run_work_session(skip=busy, manager_round=False)
    if digest:
        lines.append(digest)
    return "\n".join(lines)


async def fold_summaries(rt, max_rooms: int = 3) -> list[str]:
    """Background compaction: fold old chat of the busiest rooms into their verified rolling summaries."""
    from .memory import summarize_room
    mgr = rt.cfg.monitor
    if not mgr or rt.paused(mgr.id):
        return []
    rooms = ["team"] + [f"p-{pid}" for pid, p in rt.cfg.projects.items() if p.status == "active"]
    out = []
    for room in rooms:
        if len(out) >= max_rooms:
            break
        try:
            if await summarize_room(rt, room, mgr):
                out.append(f"{room}: older chat folded into its summary")
        except Exception:  # noqa: BLE001
            log.exception("summary of %s failed", room)
    return out


def flow_due(cfg, state: dict, at: datetime) -> bool:
    minutes = int(getattr(cfg, "flow_minutes", 0) or 0)
    if minutes <= 0 or not in_working_hours(getattr(cfg, "working_hours", ""), at):
        return False
    last = (state.get("sched") or {}).get("flow")
    return not last or (at - datetime.fromisoformat(last)).total_seconds() >= minutes * 60
