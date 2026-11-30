"""Foundry phase 1: live agent state from recorded facts, and the review/research model roles."""
import pytest

from james_monitoring.server import App


@pytest.fixture
def app(tmp_path):
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Backend lead", token="")
    a.load()
    yield a
    a.close()


def state_of(app, mid):
    return next(x["live"] for x in app.live()["members"] if x["id"] == mid)


def test_live_state_follows_recorded_facts(app):
    rt = app.rt
    assert state_of(app, "riya") == {"state": "idle", "task": "", "detail": "no open tasks"}

    t = rt.tasks.create(title="Rate limiting", owner="riya", created_by="maria")
    assert state_of(app, "riya")["detail"] == f"next: {t.id}"

    rt.tasks.set_status(t.id, "blocked", by="riya", blocked_on="maria: API key")
    s = state_of(app, "riya")
    assert s["state"] == "blocked" and s["task"] == t.id and "API key" in s["detail"]

    rt.turns["riya"] = {"room": "riya", "since": 1.0, "source": "console"}       # a model turn in progress
    assert state_of(app, "riya")["state"] == "working"
    rt.turns.pop("riya")

    rt.set_paused("riya", True)
    assert state_of(app, "riya")["state"] == "paused"
    rt.set_paused("riya", False)

    rt._heartbeat("riya", error="model down")
    assert state_of(app, "riya")["state"] == "error"
    rt._heartbeat("riya")

    live = app.live()
    assert live["counts"].get("blocked") == 1
    assert app.team_state()["members"][1]["live"]["state"] == "blocked"
    assert app.member_detail("riya")["live"]["state"] == "blocked"
    assert any(p["live"]["state"] == "blocked" for p in app.dashboard()["people"])


def test_review_and_research_model_roles(app):
    for role in ("review", "research"):
        app.models_assign({"who": role, "provider": "ollama", "model": "qwen2.5:7b"})
    routes = app.models_routes()
    assert routes["review"]["provider"] == "ollama" and routes["research"]["model"] == "qwen2.5:7b"
    m = app.rt.cfg.member("riya")
    assert app.rt.cfg.llm_for(m, "", "review").provider == "ollama"
    app.models_assign({"who": "review", "reset": True})
    assert "review" not in app.models_routes()


def test_project_live_view(app):
    app.project_save({"name": "Site", "lead": "riya", "members": ["riya"]})
    rt = app.rt
    t = rt.tasks.create(title="Hero", owner="riya", created_by="maria", project="site", estimate_min=30,
                        done_means=["hero copy in docs/", "reviewed"])
    rt.tasks.set_status(t.id, "doing", by="riya")
    rt.ws.log("riya", f"started {t.id}")
    rt.turns["riya"] = {"room": "p-site", "since": 1.0, "source": "work", "task": t.id}
    live = app.project_live("site")
    rt.turns.pop("riya")
    a = live["agents"][0]
    assert a["id"] == "riya" and a["lead"] and a["live"]["state"] == "working" and a["live"]["task"] == t.id
    assert a["tasks"][0]["id"] == t.id and any(t.id in line for line in a["log"])
    assert live["agent_time"]["minutes_left"] == 30 and live["doing"][0]["id"] == t.id
    assert live["counts"] == {"working": 1} and live["commits"] == []
    with pytest.raises(ValueError):
        app.project_live("nope")
