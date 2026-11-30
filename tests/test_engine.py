"""The autonomy engine: QA → manager → owner review pipeline, replenishing an empty board, delivery approval,
working hours, and the scheduler's flow job."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from james_monitoring import engine
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.server import App

TZ = ZoneInfo("Europe/Madrid")


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.scheduler.due_jobs", lambda cfg, state, at: [])   # tests drive ticks
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Frontend engineer", token="")
    a.admin.add(name="Quinn", role="QA engineer", token="")
    a.load()
    a.project_save({"name": "Site", "lead": "riya", "members": ["riya", "quinn"]})
    raw = a.raw()
    raw["projects"]["site"]["auto_tasks"] = True
    raw.setdefault("monitor", {})["flow_minutes"] = 15
    a.save_raw(raw)
    a.load()
    a.fake = shared
    a.rt.llm = shared
    a.rt.ws.write("projects/site/brief.md", "# Site — brief\n\n## Outcome\nA landing page\n\n## Deliverables\nindex.html\n")
    yield a
    a.close()


def task_in_review(app, output="- 2026-12-01 — riya: docs/site/index.html"):
    rt = app.rt
    t = rt.tasks.create(title="Landing page", owner="riya", created_by="maria", project="site",
                        done_means=["index.html has a hero", "signup form posts"])
    rt.tasks.set_status(t.id, "doing", by="riya")
    rt.ws.write("docs/site/index.html", "<h1>Hero</h1><form method=post></form>")
    t = rt.tasks.get(t.id)
    t.doc.sections["Output"] = output
    rt.tasks.save(t)
    rt.tasks.set_status(t.id, "review", by="riya")
    return t.id


def test_working_hours():
    assert engine.in_working_hours("", datetime(2026, 12, 6, 3, 0, tzinfo=TZ))
    spec = "Mon-Fri 09:00-18:00"
    assert engine.in_working_hours(spec, datetime(2026, 12, 1, 10, 0, tzinfo=TZ))       # Tuesday 10:00
    assert not engine.in_working_hours(spec, datetime(2026, 12, 1, 19, 0, tzinfo=TZ))
    assert not engine.in_working_hours(spec, datetime(2026, 12, 6, 10, 0, tzinfo=TZ))   # Sunday
    assert engine.in_working_hours("Sat-Mon 22:00-06:00", datetime(2026, 12, 6, 23, 0, tzinfo=TZ))
    with pytest.raises(ValueError):
        engine.parse_working_hours("weekdays 9-5")


def test_qa_then_manager_then_owner(app):
    tid = task_in_review(app)
    assert app.dashboard()["review"] == []                       # not shown to the founder before the agents pass it
    app.fake.push({"verdict": "pass", "checks": [{"item": "hero", "ok": True, "evidence": "index.html h1"},
                                                  {"item": "form", "ok": True, "evidence": "form post"}]})
    app.fake.push({"verdict": "pass", "summary": "Page matches the brief"})
    assert "QA ✓ (Quinn)" in app.submit(engine.run_reviews(app.rt))[0]
    assert "manager ✓" in app.submit(engine.run_reviews(app.rt))[0]
    t = app.rt.tasks.get(tid)
    assert t.doc.meta["review_stage"] == "owner" and "QA by Quinn: pass" in t.doc.sections["Log"]
    assert [x["id"] for x in app.dashboard()["review"]] == [tid]          # now it's the founder's turn
    assert app.submit(engine.run_reviews(app.rt)) == []                    # nothing more for the agents to do
    qa_prompt = app.fake.calls[-2][1][0]["content"]
    assert "<h1>Hero</h1>" in qa_prompt                                     # QA saw the actual output file


def test_qa_failure_sends_work_back_with_feedback_and_caps_rounds(app):
    tid = task_in_review(app)
    app.fake.push({"verdict": "pass", "checks": [{"item": "hero", "ok": True}, {"item": "form", "ok": False}],
                   "feedback": "The form has no action URL."})               # "pass" with a failed check = fail
    app.submit(engine.run_reviews(app.rt))
    t = app.rt.tasks.get(tid)
    assert t.status == "doing" and t.doc.meta["rework"] and "no action URL" in t.doc.sections["Feedback"]
    assert app.rt.next_work(app.rt.cfg.member("riya"))[0] == "rework"
    for _ in range(2):                                                       # rounds 2 and 3
        app.rt.tasks.set_status(tid, "review", by="riya")
        app.fake.push({"verdict": "fail", "checks": [{"item": "form", "ok": False}], "feedback": "still broken"})
        app.submit(engine.run_reviews(app.rt))
    t = app.rt.tasks.get(tid)
    assert t.doc.meta["review_stage"] == "owner"                            # after 3 rounds the founder decides


def test_qa_with_no_checks_is_not_a_pass(app):
    tid = task_in_review(app)
    app.fake.push({"verdict": "pass", "checks": []})
    app.submit(engine.run_reviews(app.rt))
    assert app.rt.tasks.get(tid).status == "doing"


def test_empty_board_gets_next_tasks_then_delivery_approval(app):
    app.fake.push({"tasks": [{"title": "Build hero", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["hero in index.html"], "estimate_min": 20}]})
    line = app.submit(engine.replenish(app.rt, "site"))
    assert "added 1 task" in line
    assert [t.title for t in app.rt.tasks.all() if t.project == "site"] == ["Build hero"]
    assert app.submit(engine.replenish(app.rt, "site")) == ""               # open work exists → nothing to do

    t = next(t for t in app.rt.tasks.all() if t.project == "site")
    app.rt.tasks.set_status(t.id, "doing", by="riya")
    app.rt.tasks.set_status(t.id, "done", by="maria")
    app.rt.ws.update_state(lambda s: s.setdefault("replenished", {}).__setitem__("site", 0))
    app.fake.push({"done": True, "missing": [], "summary": "index.html shipped"})
    assert "delivery approval" in app.submit(engine.replenish(app.rt, "site"))
    ask = next(a for a in app.rt.asks.pending() if a.kind == "project_delivery")

    out = app.decide(ask.id, "rejected", "add a footer")["result"]
    assert "follow-up" in out and app.rt.cfg.projects["site"].status == "active"
    app.fake.push({"tasks": [{"title": "Add footer", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["footer present"]}]})
    assert "added 1 task" in app.submit(engine.replenish(app.rt, "site"))
    assert "add a footer" in app.fake.calls[-1][1][0]["content"]          # the founder's note reached the planner


def test_delivery_approval_marks_project_done(app):
    app.rt.asks.create(requester="james", level="red", kind="project_delivery", summary="Deliver Site",
                       payload={"project": "site"})
    ask = next(a for a in app.rt.asks.pending() if a.kind == "project_delivery")
    assert "marked delivered" in app.decide(ask.id, "approved")["result"]
    assert app.rt.cfg.projects["site"].status == "done"


def test_flow_job_only_in_working_hours(app):
    cfg = app.rt.cfg
    assert engine.flow_due(cfg, {"sched": {}}, datetime(2026, 12, 1, 10, 0, tzinfo=TZ))
    raw = app.raw()
    raw["monitor"]["working_hours"] = "Mon-Fri 09:00-18:00"
    app.save_raw(raw)
    app.load()
    assert not engine.flow_due(app.rt.cfg, {"sched": {}}, datetime(2026, 12, 6, 10, 0, tzinfo=TZ))
    st = {"sched": {"flow": datetime(2026, 12, 1, 10, 0, tzinfo=TZ).isoformat()}}
    assert not engine.flow_due(app.rt.cfg, st, datetime(2026, 12, 1, 10, 5, tzinfo=TZ))     # within the tick
    assert engine.flow_due(app.rt.cfg, st, datetime(2026, 12, 1, 10, 16, tzinfo=TZ))
    raw["monitor"]["flow_minutes"] = 0
    app.save_raw(raw)
    app.load()
    assert not engine.flow_due(app.rt.cfg, {"sched": {}}, datetime(2026, 12, 1, 10, 0, tzinfo=TZ))   # off


def test_scheduler_runs_flow_when_due(tmp_path):
    from james_monitoring.scheduler import due_jobs

    class C:
        daily_report, work_sessions, check_every_minutes, daily_brief = "23:59", [], 60, "23:59"
        flow_minutes, working_hours, assistants, github = 15, "", [], None
    assert "flow" in due_jobs(C, {"sched": {"checks": "2026-12-01T10:00:00+01:00"}},
                              datetime(2026, 12, 1, 10, 1, tzinfo=TZ))


def test_over_budget_agents_get_no_work_prompts_and_nothing_queued(app):
    from james_monitoring.runtime import Event
    rt = app.rt
    t = rt.tasks.create(title="Hero copy", owner="riya", created_by="maria", project="site", done_means=["copy"])
    rt._add_usage("riya", rt.cfg.daily_tokens_per_agent, "fake")          # Riya spent today's budget
    rt.set_paused("quinn", True)
    calls = len(app.fake.calls)
    digest = app.submit(rt.run_work_session(manager_round=False), timeout=30)
    assert "Riya" not in digest and len(app.fake.calls) == calls
    assert not rt.queued()                                                  # no stale work prompt waits

    ev = Event("system", "Work session. Make progress", sender="system", task=t.id, project="site",
               meta={"work_session": True})
    assert app.submit(rt.dispatch("riya", ev), timeout=30).startswith("⏭")  # dropped, not queued
    app.submit(rt.dispatch("quinn", Event("system", "Work session.", sender="system", project="site",
                                          meta={"work_session": True})), timeout=30)
    assert not rt.queued()
    app.submit(rt.dispatch("riya", Event("dm", "when can you do the copy?", sender="maria")), timeout=30)
    assert len(rt.queued()) == 1                                            # a real message still waits


def test_planner_json_is_parsed_tolerantly_with_one_repair(app):
    from james_monitoring.project_plans import ProjectPlan
    plan = ProjectPlan(app.rt, "site")
    app.fake.push("Sure, here is the plan:")                                # unusable → one repair attempt
    app.fake.push('```json\n{"tasks": [{"title": "Hero", "owner": "riya", "priority": "P1", "description": "",'
                  ' "done_means": ["hero in index.html",], "estimate_min": 20},]}\n```')
    data = app.submit(plan.generate("first milestone", plan.signature()), timeout=30)
    assert data["tasks"][0]["title"] == "Hero"
    assert "not usable" in app.fake.calls[-1][1][-1]["content"]
    assert engine.accept_all(app.rt, "site", by="riya") == 1


# -- second-pass audit (batch E) -------------------------------------------------------------------
def _outbox(app, monkeypatch):
    sent = []

    async def send_owner(from_id, text, ask=None, urgent=False):
        sent.append(text)
    monkeypatch.setattr(app.rt.bus, "send_owner", send_owner)
    return sent


def test_entering_review_clears_stage_and_founder_changes_reset_rounds(app):
    tid = task_in_review(app)
    t = app.rt.tasks.get(tid)
    t.doc.meta.update(review_stage="owner", review_rounds=2)
    app.rt.tasks.save(t)
    app.task_action({"id": tid, "action": "changes", "text": "make the hero bigger"})
    t = app.rt.tasks.get(tid)
    assert t.status == "doing" and t.doc.meta["review_rounds"] == 0 and not t.doc.meta.get("review_stage")
    t.doc.meta["review_stage"] = "owner"                                  # a stale stage left behind somehow
    app.rt.tasks.save(t)
    app.rt.tasks.set_status(tid, "review", by="riya")
    t = app.rt.tasks.get(tid)
    assert not t.doc.meta.get("review_stage") and t.doc.meta.get("review_stage_since")   # starts again at QA


def test_send_back_ignores_worker_limits_and_never_fails_silently(app, monkeypatch):
    from james_monitoring.tasks import MAX_DOING, TaskError
    rt = app.rt
    tid = task_in_review(app)
    others = []
    for i in range(MAX_DOING):                                             # Riya is at her doing limit
        o = rt.tasks.create(title=f"Other {i}", owner="riya", created_by="maria", project="site", done_means=["x"])
        rt.tasks.set_status(o.id, "doing", by="riya")
        others.append(o.id)
    app.fake.push({"verdict": "fail", "checks": [{"item": "form", "ok": False}], "feedback": "fix the form"})
    app.submit(engine.run_reviews(rt))
    t = rt.tasks.get(tid)
    assert t.status == "doing" and t.doc.meta["rework"] and "fix the form" in t.doc.sections["Feedback"]

    for x in [tid, *others]:
        rt.tasks.set_status(x, "cut", by="maria")
    tid2 = task_in_review(app)
    sent = _outbox(app, monkeypatch)
    real = rt.tasks.set_status

    def refuse(task_id, status, **kw):
        if task_id == tid2 and status in ("doing", "todo"):
            raise TaskError("nope")
        return real(task_id, status, **kw)
    monkeypatch.setattr(rt.tasks, "set_status", refuse)
    app.fake.push({"verdict": "fail", "checks": [{"item": "form", "ok": False}], "feedback": "fix it"})
    line = app.submit(engine.run_reviews(rt))[-1]
    t = rt.tasks.get(tid2)
    assert "founder" in line and t.status == "review" and t.doc.meta["review_stage"] == "owner"
    assert "couldn't be moved back" in t.doc.sections["Log"] and any("nope" in s for s in sent)


def test_stale_verdict_after_the_task_moved_is_dropped(app, monkeypatch):
    rt = app.rt
    tid = task_in_review(app)

    async def slow_model(rt_, member, project, purpose, system, payload):
        rt.tasks.set_status(tid, "doing", by="maria", note="founder pulled it back")   # moved while thinking
        return {"verdict": "fail", "checks": [{"item": "form", "ok": False}], "feedback": "STALE"}
    monkeypatch.setattr(engine, "_ask_model", slow_model)
    assert "verdict dropped" in app.submit(engine.review_one(rt, rt.tasks.get(tid)))
    t = rt.tasks.get(tid)
    assert t.status == "doing" and "STALE" not in t.doc.sections.get("Feedback", "")
    assert not t.doc.meta.get("review_rounds")


def test_qa_sees_the_code_diff_and_last_run(app, tmp_path):
    import subprocess
    repo = tmp_path / "repo"
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-C", str(repo)]
    subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
    (repo / "app.py").write_text("print('hi')\n")
    subprocess.run(git + ["add", "-A"], check=True)
    subprocess.run(git + ["commit", "-qm", "init"], check=True)
    tid = task_in_review(app)
    subprocess.run(git + ["checkout", "-qb", f"jm/{tid}"], check=True)
    (repo / "app.py").write_text("print('signup form handler')\n")
    subprocess.run(git + ["commit", "-qam", "form"], check=True)
    raw = app.raw()
    raw["projects"]["site"].update(repo=str(repo), main_branch="main")
    app.save_raw(raw)
    app.load()
    t = app.rt.tasks.get(tid)
    t.doc.meta["last_code_run"] = {"ok": True, "branch": f"jm/{tid}", "diffstat": "app.py | 2 +-"}
    app.rt.tasks.save(t)
    ev = engine._evidence(app.rt, app.rt.tasks.get(tid))
    assert "signup form handler" in ev["code"]["diff"] and "app.py" in ev["code"]["diffstat"]
    assert ev["code"]["last_code_run"]["ok"] == "True"
    assert engine._qa_feedback({}, [{"item": ""}]) == "QA found no evidence the Done-means are met."
    assert engine._qa_feedback({}, [{"item": "hero"}]) == "Show evidence for: hero"


def test_over_budget_reviewer_routes_to_founder_without_a_model_call(app):
    rt = app.rt
    tid = task_in_review(app)
    rt._add_usage("quinn", rt.cfg.daily_tokens_per_agent, "fake")
    calls = len(app.fake.calls)
    assert "founder" in app.submit(engine.run_reviews(rt))[0]
    t = rt.tasks.get(tid)
    assert len(app.fake.calls) == calls and t.doc.meta["review_stage"] == "owner"
    assert "token budget" in t.doc.sections["Log"]


def test_plan_under_review_is_not_redrafted_and_feedback_survives_a_failed_plan(app):
    raw = app.raw()
    raw["projects"]["site"]["auto_tasks"] = False
    app.save_raw(raw)
    app.load()
    rt = app.rt
    app.fake.push({"tasks": [{"title": "Build hero", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["hero"]}]})
    assert "drafted" in app.submit(engine.replenish(rt, "site"))

    def reset():
        rt.ws.update_state(lambda s: s.setdefault("replenished", {}).__setitem__("site", 0))
    reset()
    calls = len(app.fake.calls)
    assert app.submit(engine.replenish(rt, "site")) == "" and len(app.fake.calls) == calls   # no tokens spent

    rt.ws.update_state(lambda s: s.setdefault("delivery_feedback", {}).__setitem__("site", "add a footer"))
    reset()
    app.fake.push("not json")
    app.fake.push("still not json")
    assert "couldn't draft" in app.submit(engine.replenish(rt, "site"))
    assert rt.ws.state()["delivery_feedback"]["site"] == "add a footer"          # kept for the next try
    reset()
    app.fake.push({"tasks": [{"title": "Footer", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["footer"]}]})
    assert "drafted" in app.submit(engine.replenish(rt, "site"))
    assert "site" not in (rt.ws.state().get("delivery_feedback") or {})


def test_delivery_rejection_needs_a_note_and_approval_saves_first(app, monkeypatch):
    rt = app.rt
    rt.asks.create(requester="james", level="red", kind="project_delivery", summary="Deliver Site",
                   payload={"project": "site"})
    ask = next(a for a in rt.asks.pending() if a.kind == "project_delivery")
    with pytest.raises(ValueError, match="what's missing"):
        app.decide(ask.id, "rejected", "  ")
    assert rt.asks.get(ask.id).status == "pending"

    def broken(b):
        raise ValueError("config locked")
    monkeypatch.setattr(app, "project_save", broken)
    with pytest.raises(ValueError, match="config locked"):
        app.decide(ask.id, "approved")
    assert rt.asks.get(ask.id).status == "pending"                          # nothing half-done


def test_flow_ticks_never_overlap(app, monkeypatch):
    import asyncio
    started = []

    async def slow(rt):
        started.append(1)
        await asyncio.sleep(0.3)
        return "tick"
    monkeypatch.setattr(engine, "run_flow", slow)

    async def both():
        return await asyncio.gather(app.rt.run_flow(), app.rt.run_flow())
    assert sorted(app.submit(both(), timeout=10)) == ["", "tick"] and len(started) == 1


def test_stuck_reviews_reach_the_founder(app):
    from datetime import timedelta

    from james_monitoring.util import now
    rt = app.rt
    tid = task_in_review(app)
    t = rt.tasks.get(tid)
    assert not app._owner_review(t)                                         # fresh: QA's turn
    t.doc.meta["review_stage_since"] = (now(rt.cfg.timezone) - timedelta(hours=7)).isoformat(timespec="seconds")
    rt.tasks.save(t)
    assert app._owner_review(rt.tasks.get(tid))                              # waited too long at QA
    t.doc.meta["review_stage_since"] = now(rt.cfg.timezone).isoformat(timespec="seconds")
    rt.tasks.save(t)
    rt.set_paused("all", True)
    assert app._owner_review(rt.tasks.get(tid))                              # the engine can't run
    rt.set_paused("all", False)
    assert not app._owner_review(rt.tasks.get(tid))
    raw = app.raw()
    raw["monitor"]["working_hours"] = "Mon-Mon 09:00-10:00"
    app.save_raw(raw)
    app.load()
    at = datetime(2026, 12, 2, 12, 0, tzinfo=TZ)                            # a Wednesday: outside hours
    assert engine.owner_should_review(app.rt, app.rt.tasks.get(tid), at)


def test_idle_work_turns_back_off_for_two_ticks(app):
    rt = app.rt
    t = rt.tasks.create(title="Stuck thing", owner="riya", created_by="maria", project="site", done_means=["x"])
    rt.set_paused("quinn", True)

    def tick():
        before = len(app.fake.calls)
        app.submit(rt.run_work_session(manager_round=False, backoff=True), timeout=30)
        return len(app.fake.calls) - before
    assert tick() == 1                                                       # a turn that changed nothing …
    assert rt.ws.state()["work_backoff"] == {f"riya:{t.id}": 2}
    assert tick() == 0 and tick() == 0                                       # … skips the next two ticks
    assert tick() == 1
