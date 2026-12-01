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
    from james_monitoring.engine import _replenish_due
    assert not _replenish_due(app.rt, pid)                    # activation's planner run is the first plan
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



def git(repo, *args, check=True):
    import subprocess
    r = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True)
    if check:
        assert r.returncode == 0, r.stderr
    return r.stdout.strip()


def started(app, **repo):
    r = app.project_draft({"brief": BRIEF, "repo": {"mode": "create", **repo},
                           "team": {"members": ["riya"], "lead": "riya"}})
    app.fake.push({"tasks": [{"title": "Hero", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["ok"], "estimate_min": 20}]})
    out = app.decide(r["ask"], "approved")["result"]
    return r["id"], app.rt.cfg.projects[r["id"]].repo, out


def test_repo_state_lives_on_its_own_branch_never_the_working_tree(app):
    from pathlib import Path
    pid, repo, out = started(app)
    assert "committed" in out
    assert "## Outcome" in git(repo, "show", "foundry/state:.foundry/brief.md")
    assert not (Path(repo) / ".foundry").exists()                      # nothing written to the working tree
    # The team's own work on the working branch: foundry syncs never move HEAD, the index or the files.
    (Path(repo) / "app.txt").write_text("v1\n")
    git(repo, "add", "app.txt")
    git(repo, "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qm", "app")
    (Path(repo) / "wip.txt").write_text("uncommitted\n")
    head, branch = git(repo, "rev-parse", "HEAD"), git(repo, "symbolic-ref", "--short", "HEAD")
    status = git(repo, "status", "--porcelain")
    t = app.rt.tasks.create(title="Signup form", owner="riya", created_by="maria", project=pid)
    assert app.rt.sync_project_repo(pid)
    assert git(repo, "rev-parse", "HEAD") == head and git(repo, "symbolic-ref", "--short", "HEAD") == branch
    assert git(repo, "status", "--porcelain") == status and not (Path(repo) / ".foundry").exists()
    assert "Signup form" in git(repo, "show", f"foundry/state:.foundry/tasks/{t.path.name}")
    assert not app.rt.sync_project_repo(pid)                           # nothing changed → no empty commit
    assert git(repo, "rev-list", "--count", "foundry/state") == "2"
    assert "Foundry" not in git(repo, "log", "--format=%s", branch)    # no noise on the working branch
    assert git(repo, "merge-base", "--is-ancestor", "foundry/state~1", "foundry/state") == ""      # one line of history
    app.rt._repo_sync.take_pending()


def test_mirror_is_redacted(app):
    from james_monitoring.config import Member
    pid, repo, _ = started(app)
    app.rt.cfg.team.append(Member(id="ada", name="Ada", role="Assistant", assistant=True))
    t = app.rt.tasks.create(title="Pricing", owner="riya", created_by="maria", project=pid, estimate_min=15,
                            done_means=["3 tiers"], description="Show the plans")
    app.rt.tasks.add_feedback(t.id, "maria", "client is difficult, keep this internal")
    app.rt.tasks.add_log(t.id, "riya", "private working note")
    app.rt.tasks.add_spent(t.id, 120)
    secret = app.rt.tasks.create(title="Book my dentist", owner="ada", created_by="maria", project=pid)
    app.rt.sync_project_repo(pid)
    view = git(repo, "show", f"foundry/state:.foundry/tasks/{t.path.name}")
    assert "Pricing" in view and "3 tiers" in view and "Show the plans" in view and "estimate_min: 15" in view
    for hidden in ("difficult", "private working note", "## Feedback", "## Log", "spent_sec", "updated:",
                   "created_by"):
        assert hidden not in view
    names = git(repo, "ls-tree", "-r", "--name-only", "foundry/state")
    assert secret.path.name not in names and "dentist" not in names
    app.rt._repo_sync.take_pending()


def test_sync_is_throttled_to_meaningful_changes(app):
    pid, repo, _ = started(app)
    rt = app.rt
    calls = []
    real = rt.schedule_repo_sync
    rt.schedule_repo_sync = lambda p, urgent=False: calls.append((p, urgent)) or real(p, urgent)
    t = rt.tasks.create(title="Footer", owner="riya", created_by="maria", project=pid)
    assert calls == [(pid, False)]                                     # task creation counts
    rt.tasks.add_spent(t.id, 30)                                       # measured time only → no sync
    rt.tasks.add_log(t.id, "riya", "started")                          # log lines aren't mirrored → no sync
    rt.tasks.save(rt.tasks.get(t.id))                                  # only `updated` changes → no sync
    assert calls == [(pid, False)]
    rt.tasks.update_fields(t.id, "maria", title="Footer links")
    assert calls[-1] == (pid, False)
    rt.tasks.add_feedback(t.id, "maria", "add the imprint")             # feedback counts (but isn't mirrored)
    assert len(calls) == 3
    x = rt.tasks.get(t.id)
    x.doc.meta["status"] = "review"
    rt.tasks.save(x)
    assert calls[-1] == (pid, True)                                    # reached review → urgent
    rt._repo_sync.take_pending()

    # Delays: ≥60s debounce; after a commit, ≤1 commit per 10 min unless urgent (then within the debounce).
    rt._repo_sync.last_commit.pop(pid, None)
    assert real(pid) == rt.REPO_SYNC_DEBOUNCE == 60
    assert real(pid) <= 60                                             # a second change rides along
    rt._repo_sync.take_pending()
    rt.tasks.update_fields(t.id, "maria", title="Footer + imprint")
    rt._repo_sync.take_pending()
    assert rt.sync_project_repo(pid)
    assert 590 < real(pid) <= 600                                      # just committed → wait out the interval
    assert real(pid, urgent=True) == 60                                # urgent pulls the pending sync earlier
    assert list(rt._repo_sync.timers) == [pid]                         # still one timer per project
    rt._repo_sync.take_pending()


def test_timers_and_locks_survive_a_reload(app):
    pid, repo, _ = started(app)
    state = app.rt._repo_sync
    app.rt.schedule_repo_sync(pid)
    app.load()                                                         # e.g. saving Settings
    assert app.rt._repo_sync is state and state.rt is app.rt           # timers sync through the new runtime
    assert list(state.timers) == [pid]
    app.rt.schedule_repo_sync(pid)
    assert len(state.timers) == 1 and state.timers[pid].is_alive()
    assert state.take_pending() == [pid] and not state.timers
    t = app.rt.tasks.create(title="After reload", owner="riya", created_by="maria", project=pid)
    state.take_pending()
    state.fire(pid)                                                    # what the timer runs: the current runtime
    assert "After reload" in git(repo, "show", f"foundry/state:.foundry/tasks/{t.path.name}")
    assert state.project_lock(pid) is app.rt._repo_sync.project_lock(pid)


def test_sync_waits_for_the_executor_git_lock(app):
    import threading
    from pathlib import Path
    from james_monitoring.fileio import path_lock
    pid, repo, _ = started(app)
    app.rt.tasks.create(title="Locked", owner="riya", created_by="maria", project=pid)
    app.rt._repo_sync.take_pending()
    result = []
    with path_lock(Path(repo).resolve() / ".jm" / "git"):             # a merge is running
        th = threading.Thread(target=lambda: result.append(app.rt.sync_project_repo(pid)))
        th.start()
        th.join(0.5)
        assert th.is_alive() and not result                           # the sync waits for it
    th.join(10)
    assert result == [True]


def test_push_publishes_the_state_branch_only_when_enabled(app, tmp_path):
    pid, repo, _ = started(app)
    origin = tmp_path / "origin.git"
    git(tmp_path, "init", "-q", "--bare", str(origin))
    git(repo, "remote", "add", "origin", str(origin))
    app.rt.tasks.create(title="One", owner="riya", created_by="maria", project=pid)
    assert app.rt.sync_project_repo(pid)
    assert git(origin, "rev-parse", "--verify", "-q", "foundry/state", check=False) == ""   # local only
    app.rt.cfg.projects[pid].push = True
    app.rt.tasks.create(title="Two", owner="riya", created_by="maria", project=pid)
    assert app.rt.sync_project_repo(pid)
    assert git(origin, "rev-parse", "foundry/state") == git(repo, "rev-parse", "foundry/state")
    assert git(origin, "for-each-ref", "--format=%(refname)") == "refs/heads/foundry/state"   # nothing else pushed
    app.rt._repo_sync.take_pending()


def test_existing_repo_default_branch_becomes_main_branch(app, tmp_path, monkeypatch):
    import subprocess
    from james_monitoring.project_setup import default_branch
    src = tmp_path / "src"
    git(tmp_path, "init", "-q", "-b", "develop", str(src))
    (src / "a.txt").write_text("a\n")
    git(src, "add", "a.txt")
    git(src, "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-qm", "init")

    def clone_prepare(base, pid, repo, owner=""):
        d = base / "repos" / pid
        d.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "clone", "-q", str(src), str(d)], check=True)
        return str(d)
    monkeypatch.setattr("james_monitoring.project_setup.prepare_repo", clone_prepare)
    pid, repo, out = started(app)
    assert app.rt.cfg.projects[pid].main_branch == "develop" and "`develop`" in out
    assert default_branch(repo) == "develop"
    empty = tmp_path / "empty"
    git(tmp_path, "init", "-q", "-b", "trunk", str(empty))
    assert default_branch(empty) == "trunk"                           # a new, empty repo: its HEAD branch
    with pytest.raises(ValueError, match="branch"):
        app.project_save({"id": pid, "main_branch": "bad branch; rm"})
    app.rt._repo_sync.take_pending()


def test_proposal_survives_messy_json_and_retries_once(app):
    from james_monitoring.project_setup import _json_object
    assert _json_object('Sure! ```json\n{"a": "x}y", "b": [1,2,],}\n``` hope it helps')["a"] == "x}y"
    app.fake.push("I think you need a designer.")                     # unusable → one repair attempt
    app.fake.push('Here: {"roles": [{"role": "Frontend", "why": "page", "member": "riya"}]}')
    p = app.project_propose_team({"consent": True, "brief": BRIEF, "instructions": "keep it small"})
    assert p["roles"][0]["member"] == "riya"
    assert "keep it small" in app.fake.calls[-2][1][0]["content"]


REPO = {"mode": "create", "name": "landing"}


def test_draft_puts_nobody_on_the_project_and_only_approval_starts_it(app):
    r = app.project_draft({"brief": BRIEF, "repo": REPO, "team": {"members": ["riya"], "lead": "riya"}})
    pid = r["id"]
    cfg = app.rt.cfg
    assert not cfg.project_members(pid) and pid not in cfg.member("riya").projects    # nobody joined yet
    assert cfg.projects[pid].lead == "" and cfg.projects[pid].draft_members == ["riya"]
    j = app.project_detail(pid)
    assert j["members"] == ["riya"] and j["lead"] == "riya" and j["draft"]             # the wizard still sees it
    for bypass in (lambda: app.project_save({"id": pid, "status": "active"}),
                   lambda: app.project_save({"id": pid, "status": "paused"}),
                   lambda: app.project_save({"id": pid, "members": ["riya", "maria"]}),
                   lambda: app.project_save({"id": pid, "lead": "someone"}),
                   lambda: app.project_pause(pid, False),
                   lambda: app.project_pause(pid, True),
                   lambda: app.project_members(pid, ["riya"])):
        with pytest.raises(ValueError, match="hasn't started"):
            bypass()
    assert app.rt.cfg.projects[pid].status == "proposed"
    app.project_save({"id": pid, "description": "still a draft", "lead": "riya", "status": "proposed"})   # settings form

    app.decide(r["ask"], "rejected", "not yet")                                       # reject: nothing leaks
    assert not app.rt.cfg.project_members(pid)
    r2 = app.project_draft({"id": pid, "brief": BRIEF, "repo": REPO, "team": {"members": ["riya"]}})
    assert not app.rt.cfg.project_members(pid) and app.rt.cfg.projects[pid].draft_lead == ""
    app.fake.push({"tasks": [{"title": "Hero", "owner": "riya", "priority": "P1", "description": "",
                              "done_means": ["ok"]}]})
    app.decide(r2["ask"], "approved")
    p = app.rt.cfg.projects[pid]
    assert p.status == "active" and [m.id for m in app.rt.cfg.project_members(pid)] == ["riya"]
    assert not p.draft_members and "draft_members" not in app.raw()["projects"][pid]


def test_draft_resubmit_never_races_a_decision(app):
    r = app.project_draft({"brief": BRIEF, "repo": REPO, "team": {"members": ["riya"]}})
    with app.rt.asks.decision_guard(r["ask"]):                                        # being decided right now
        with pytest.raises(AskError, match="being decided"):
            app.project_draft({"id": r["id"], "brief": BRIEF, "repo": REPO, "team": {"members": ["riya"]}})
    assert app.rt.asks.get(r["ask"]).status == "pending"
    r2 = app.project_draft({"id": r["id"], "brief": BRIEF, "repo": REPO, "team": {"members": ["riya"]}})
    assert app.rt.asks.get(r["ask"]).status == "rejected" and r2["ask"] != r["ask"]


def test_activation_resumes_after_uncertain_outcome_without_rehiring(app, monkeypatch):
    team = {"members": ["riya"], "lead": "h1", "hires": [{"key": "h1", "name": "Lena", "role": "Copywriter"}]}
    r = app.project_draft({"brief": BRIEF, "repo": REPO, "team": team})
    pid = r["id"]
    real = App._set_members

    def boom(raw, p, members):
        raise RuntimeError("disk full")
    monkeypatch.setattr(App, "_set_members", staticmethod(boom))
    with pytest.raises(AskError, match="part-way"):
        app.decide(r["ask"], "approved")
    assert app.rt.asks.get(r["ask"]).execution["status"] == "uncertain"
    assert [m["id"] for m in app.raw()["team"] if m["name"] == "Lena"] == ["lena"]   # hired before it stopped
    assert app.raw()["projects"][pid]["status"] == "proposed"
    with pytest.raises(ValueError, match="record what happened"):                    # reconcile first
        app.project_draft({"id": pid, "brief": BRIEF, "repo": REPO, "team": team})
    app.reconcile_ask({"id": r["ask"], "outcome": "not_completed", "evidence": "project still a draft"},
                      app.owner_user())

    monkeypatch.setattr(App, "_set_members", staticmethod(real))
    r2 = app.project_draft({"id": pid, "brief": BRIEF, "repo": REPO, "team": team})
    loads = []
    orig_load = app.load
    monkeypatch.setattr(app, "load", lambda: (loads.append(1), orig_load())[1])
    app.fake.push({"tasks": [{"title": "Hero copy", "owner": "lena", "priority": "P1", "description": "",
                              "done_means": ["ok"]}]})
    out = app.decide(r2["ask"], "approved")["result"]
    assert "approved" in out and len(loads) == 1                                     # one reload, not one per step
    cfg = app.rt.cfg
    assert [m.id for m in cfg.team if m.name == "Lena"] == ["lena"]                  # never hired twice
    assert cfg.projects[pid].status == "active" and cfg.projects[pid].lead == "lena"
    assert {m.id for m in cfg.project_members(pid)} == {"riya", "lena"}
    assert pid not in (app.rt.ws.state().get("activation") or {})


def test_asks_list_keeps_every_pending_request_and_filters(app):
    rt = app.rt
    for i in range(55):
        a = rt.asks.create(requester="riya", summary=f"old {i}", level="yellow")
        rt.asks.decide(a.id, "rejected", by="Maria")
    pend = [rt.asks.create(requester="riya", summary=f"p{i}", level="red").id for i in range(3)]
    rt.asks.decide(rt.asks.create(requester="riya", summary="newest decided", level="yellow").id, "approved", by="Maria")
    owner = app.owner_user()
    rows = app.asks_list(owner)
    assert {r["id"] for r in rows if r["status"] == "pending"} == set(pend)
    assert sum(1 for r in rows if r["status"] != "pending") == 50
    nums = [int(r["id"].split("-")[1]) for r in rows]
    assert nums == sorted(nums, reverse=True) and rows[0]["summary"] == "newest decided"
    assert [r["id"] for r in app.asks_list(owner, "pending")] == sorted(pend, reverse=True)


def test_live_tab_hides_agent_logs_from_viewers(app):
    app.project_save({"name": "Site", "lead": "riya", "members": ["riya"]})
    app.rt.ws.log("riya", "private DM with the founder")
    viewer = {"id": "v", "name": "Vic", "role": "viewer"}
    assert app.project_live("site", viewer)["agents"][0]["log"] == []
    assert any("private DM" in x for x in app.project_live("site", app.owner_user())["agents"][0]["log"])


def test_failed_push_is_retried_on_the_next_sync_even_without_changes(app, tmp_path):
    pid, repo, _ = started(app)
    origin = tmp_path / "later.git"                                   # the remote isn't there yet: push fails
    git(repo, "remote", "add", "origin", str(origin))
    app.rt.cfg.projects[pid].push = True
    app.rt.tasks.create(title="One", owner="riya", created_by="maria", project=pid)
    assert app.rt.sync_project_repo(pid)
    assert (app.rt.ws.state().get("unpushed") or {}).get(pid)
    git(tmp_path, "init", "-q", "--bare", str(origin))
    assert not app.rt.sync_project_repo(pid)                          # nothing new to commit…
    assert git(origin, "rev-parse", "foundry/state") == git(repo, "rev-parse", "foundry/state")   # …pushed anyway
    assert not (app.rt.ws.state().get("unpushed") or {}).get(pid)
    app.rt._repo_sync.take_pending()


def test_half_done_hire_is_finished_on_retry_not_repeated(app, monkeypatch):
    """A crash after the teammate was added but before it was recorded: the retry adopts that hire."""
    team = {"members": ["riya"], "lead": "h1", "hires": [{"key": "h1", "name": "Lena", "role": "Copywriter"}]}
    r = app.project_draft({"brief": BRIEF, "repo": REPO, "team": team})
    pid = r["id"]
    real = App._note_activation
    calls = []

    def flaky(self, p, **changes):
        if "hired" in changes and not calls:
            calls.append(1)
            raise RuntimeError("power cut")
        return real(self, p, **changes)
    monkeypatch.setattr(App, "_note_activation", flaky)
    with pytest.raises(AskError, match="part-way"):
        app.decide(r["ask"], "approved")
    assert [m["id"] for m in app.raw()["team"] if m["name"] == "Lena"] == ["lena"]
    assert (app._activation(pid).get("planned") or {}).get("h1") == "Lena"
    assert not (app._activation(pid).get("hired") or {})
    app.reconcile_ask({"id": r["ask"], "outcome": "not_completed", "evidence": "still a draft"}, app.owner_user())
    r2 = app.project_draft({"id": pid, "brief": BRIEF, "repo": REPO, "team": team})
    app.fake.push({"tasks": []})
    assert "approved" in app.decide(r2["ask"], "approved")["result"]
    cfg = app.rt.cfg
    assert [m.id for m in cfg.team if m.name == "Lena"] == ["lena"] and cfg.projects[pid].lead == "lena"
    assert (app.rt.ws.root / "team" / "lena" / "persona.md").exists()


def test_started_project_cannot_go_back_to_proposed(app):
    pid, _, _ = started(app)
    with pytest.raises(ValueError, match="proposed"):
        app.project_save({"id": pid, "status": "proposed"})
    assert app.rt.cfg.projects[pid].status == "active"
    app.project_save({"name": "Other", "members": ["riya"]})
    with pytest.raises(ValueError, match="proposed"):
        app.project_save({"id": "other", "status": "proposed"})
