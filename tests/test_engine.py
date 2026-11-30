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
