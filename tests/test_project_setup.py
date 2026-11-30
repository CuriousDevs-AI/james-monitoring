"""Foundry new-project flow: brief → AI team proposal → owner review → start approval → activation (once)."""
import time

import pytest

from james_monitoring.asks import AskError
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.server import App

BRIEF = {"name": "Landing page", "outcome": "A live landing page for the beta",
         "deliverables": "index.html with hero, pricing and signup form", "rules": "No external trackers."}


def wait_for(fn, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.05)
    raise AssertionError("timed out")


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()            # hiring reloads the runtime; every model the company makes is this fake
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Frontend engineer", token="")
    a.load()
    a.fake = shared
    a.rt.llm = shared
    import subprocess

    def fake_prepare(base, pid, repo, owner=""):        # a local repo instead of GitHub
        d = base / "repos" / pid
        d.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        return str(d)
    monkeypatch.setattr("james_monitoring.project_setup.prepare_repo", fake_prepare)
    yield a
    a.close()


def test_brief_requires_intake_fields(app):
    with pytest.raises(ValueError, match="Deliverables"):
        app.project_propose_team({"consent": True, "brief": {"name": "X", "outcome": "y"}})
    with pytest.raises(ValueError, match="Confirm"):
        app.project_propose_team({"brief": BRIEF})


def test_propose_team_keeps_only_valid_roles(app):
    app.fake.push({"lead": "riya", "roles": [
        {"role": "Frontend", "why": "builds the page", "member": "riya"},
        {"role": "Copywriter", "why": "writes the copy", "member": "",
         "hire": {"key": "h1", "name": "Lena", "role": "Copywriter", "mission": "Clear copy",
                  "responsibilities": ["Hero copy"], "skills": ["writing"]}},
        {"role": "Ghost", "why": "not on the team", "member": "nobody"},
    ], "questions": ["Which signup provider?"]})
    p = app.project_propose_team({"consent": True, "brief": BRIEF})
    assert [r["role"] for r in p["roles"]] == ["Frontend", "Copywriter"]
    assert p["lead"] == "riya" and p["questions"] == ["Which signup provider?"]
    assert "Landing page" in app.fake.calls[-1][1][0]["content"]          # the brief reached the planner

    app.fake.push("not json")
    with pytest.raises(ValueError, match="tried twice"):
        app.project_propose_team({"consent": True, "brief": BRIEF})


def test_draft_then_approve_starts_project_exactly_once(app):
    r = app.project_draft({"brief": BRIEF, "repo": {"mode": "create", "name": "landing"},
                           "team": {"members": ["riya"], "lead": "h1", "hires": [
                               {"key": "h1", "name": "Lena", "role": "Copywriter", "skills": ["writing", "bogus"]}]}})
    pid, ask_id = r["id"], r["ask"]
    proj = app.rt.cfg.projects[pid]
    assert proj.status == "proposed" and proj.instructions == "No external trackers."
    assert "## Deliverables" in app.rt.ws.read(f"projects/{pid}/brief.md")
    assert not app.rt.project_schedulable(pid)                           # nobody works on it before approval
    assert app.rt.asks.get(ask_id).kind == "start_project"
    assert not app.rt.cfg.member("lena")                                  # nobody hired yet

    with pytest.raises(AskError, match="console"):                       # never decided from chat channels
        app.submit(app.rt.decide_ask(ask_id, "approved", by="Maria", via="telegram"))

    app.fake.push({"tasks": [{"title": "Write hero copy", "owner": "lena", "priority": "P1",
                              "description": "Hero", "done_means": ["copy in docs/"], "due": "", "depends_on": []}]})
    out = app.decide(ask_id, "approved")["result"]
    assert "approved" in out and "hired Lena" in out
    cfg = app.rt.cfg
    assert cfg.projects[pid].status == "active" and cfg.projects[pid].lead == "lena"
    assert {m.id for m in cfg.project_members(pid)} >= {"riya", "lena"}
    assert app.rt.asks.get(ask_id).execution["status"] == "succeeded"
    assert any(e["action"] == "hire" and e["target"] == "lena" for e in app.rt.audit.entries(limit=50))
    from james_monitoring.project_plans import ProjectPlan
    plan = wait_for(lambda: ProjectPlan(app.rt, pid).read())             # planner kicked in the background
    assert plan["tasks"][0]["title"] == "Write hero copy"

    with pytest.raises(AskError):                                         # a second approval never re-runs it
        app.decide(ask_id, "approved")


def test_rejected_start_keeps_draft_and_edit_replaces_request(app):
    REPO = {"mode": "existing", "url": "https://github.com/acme/site.git"}
    with pytest.raises(ValueError, match="git repository"):
        app.project_draft({"brief": BRIEF, "team": {"members": ["riya"]}})
    r = app.project_draft({"brief": BRIEF, "repo": REPO, "team": {"members": ["riya"]}})
    assert "stays a draft" in app.decide(r["ask"], "rejected", "add a designer")["result"]
    assert app.rt.cfg.projects[r["id"]].status == "proposed"
    r2 = app.project_draft({"id": r["id"], "brief": {**BRIEF, "outcome": "Live page + waitlist"},
                            "repo": REPO, "team": {"members": ["riya"]}})
    assert r2["id"] == r["id"] and r2["ask"] != r["ask"]
    with pytest.raises(ValueError, match="URL"):
        app.project_draft({"brief": BRIEF, "repo": {"mode": "existing"}, "team": {"members": ["riya"]}})


def test_agent_time_estimates_and_measured_runtime(app):
    t = app.rt.tasks.create(title="Hero copy", owner="riya", created_by="maria", estimate_min=30)
    app.rt.tasks.add_spent(t.id, 600)                       # 10 minutes of real agent run time
    app.rt.tasks.add_spent(t.id, -5)                        # ignored
    j = app._task_json(app.rt.tasks.get(t.id))
    assert j["estimate_min"] == 30 and j["spent_sec"] == 600
    assert app._agent_time([app.rt.tasks.get(t.id)]) == {"minutes_left": 20, "unestimated": 0, "spent_min": 10}

    from james_monitoring.project_plans import ProjectPlan
    app.project_save({"name": "Site", "lead": "riya"})
    row = ProjectPlan(app.rt, "site").validate(
        {"title": "x", "owner": "riya", "priority": "P1", "description": "", "done_means": ["ok"],
         "estimate_min": "45"}, 0, set())
    assert row["estimate_min"] == 45


def test_placeholder_hire_names_get_real_names(app):
    from james_monitoring.project_setup import validate_proposal
    p = validate_proposal(app.rt, {"roles": [
        {"role": "Dev", "member": "", "hire": {"key": "h1", "name": "H1", "role": "Engineer"}},
        {"role": "QA", "member": "", "hire": {"key": "h2", "name": "Riya", "role": "QA"}},   # name already taken
        {"role": "PM", "member": "", "hire": {"key": "h3", "name": "", "role": "PM"}}]})
    names = [r["hire"]["name"] for r in p["roles"]]
    assert "H1" not in names and "Riya" not in names and len(set(names)) == 3 and all(names)



def test_repo_holds_brief_plan_and_tasks(app):
    import subprocess
    r = app.project_draft({"brief": BRIEF, "repo": {"mode": "create"}, "team": {"members": ["riya"], "lead": "riya"}})
    app.fake.push({"tasks": [{"title": "Hero", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["ok"], "estimate_min": 20}]})
    assert "committed" in app.decide(r["ask"], "approved")["result"]
    repo = app.rt.cfg.projects[r["id"]].repo
    from pathlib import Path
    assert "## Outcome" in (Path(repo) / ".foundry" / "brief.md").read_text()
    t = app.rt.tasks.create(title="Signup form", owner="riya", created_by="maria", project=r["id"])
    assert app.rt.sync_project_repo(r["id"])
    assert (Path(repo) / ".foundry" / "tasks" / t.path.name).exists()
    assert not app.rt.sync_project_repo(r["id"])                       # nothing changed → no empty commit
    log = subprocess.run(["git", "log", "--oneline"], cwd=repo, capture_output=True, text=True).stdout
    assert log.count("Foundry: update project") == 2


def test_proposal_survives_messy_json_and_retries_once(app):
    from james_monitoring.project_setup import _json_object
    assert _json_object('Sure! ```json\n{"a": "x}y", "b": [1,2,],}\n``` hope it helps')["a"] == "x}y"
    app.fake.push("I think you need a designer.")                     # unusable → one repair attempt
    app.fake.push('Here: {"roles": [{"role": "Frontend", "why": "page", "member": "riya"}]}')
    p = app.project_propose_team({"consent": True, "brief": BRIEF, "instructions": "keep it small"})
    assert p["roles"][0]["member"] == "riya"
    assert "keep it small" in app.fake.calls[-2][1][0]["content"]
