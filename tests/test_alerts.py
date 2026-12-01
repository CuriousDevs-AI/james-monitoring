"""Alerts & health notifications (alerts.py): every rule fires and auto-resolves, dedupe/cooldown, quiet hours,
the daily digest, ack/snooze, the API and its permissions, and the Settings card's validation."""
import json
import os
import threading
import urllib.error
import urllib.request
from datetime import timedelta
from http.server import ThreadingHTTPServer

import pytest

from james_monitoring import alerts as A
from james_monitoring.alerts import AlertSettings, AlertStore, parse_alert_settings, run_alerts, send_digest
from james_monitoring.config import ConfigError, parse_config
from james_monitoring.schedule_history import ScheduleHistory
from james_monitoring.util import now

from .conftest import make_raw


@pytest.fixture(autouse=True)
def plenty_of_disk(monkeypatch):
    monkeypatch.setattr(A, "disk_free", lambda path: 500 * 10**9)
    monkeypatch.setattr(A, "quiet_now", lambda cfg: False)


def T(rt, hours: float = 0):
    return now(rt.cfg.timezone) + timedelta(hours=hours)


def run(rt, at=None):
    import asyncio
    return asyncio.run(run_alerts(rt, at=at or T(rt)))


def opened(rt) -> dict:
    return {a["id"]: a for a in AlertStore(rt.ws.root).all() if A.is_open(a)}


def owner_msgs(rt) -> list[str]:
    return [t for ch, _, t in rt.bus.sent if ch == "owner"]


# -- rules: each fires, then auto-resolves when the condition clears -------------------------------------------
def test_model_failing_fires_at_threshold_and_resolves(rt):
    rt._heartbeat("sofia", error="upstream 500")
    rt._heartbeat("sofia", error="upstream 500")
    run(rt)
    assert "model:sofia" not in opened(rt)                  # 2 < 3 failures
    rt._heartbeat("sofia", error="upstream 500")
    run(rt)
    a = opened(rt)["model:sofia"]
    assert a["severity"] == "critical" and a["link"] == {"view": "models"} and a["first_seen"] and a["last_seen"]
    assert any("Sofia's AI model keeps failing" in m for m in owner_msgs(rt))
    rt._heartbeat("sofia")                                   # a good call
    run(rt)
    assert "model:sofia" not in opened(rt)
    rec = {a["id"]: a for a in AlertStore(rt.ws.root).all()}["model:sofia"]
    assert rec["resolved_at"] and rec["resolved_by"] == "auto"


def test_models_page_probe_is_a_warning(rt):
    rt.ws.update_state(lambda s: s.__setitem__("models_probe", {"at": T(rt).isoformat(), "problems": [
        {"label": "Ollama", "model": "llama3", "detail": "not running", "fix": "Start Ollama", "who": ["Sofia"]}]}))
    run(rt)
    probe = [a for a in opened(rt).values() if a["id"].startswith("probe:")]
    assert len(probe) == 1 and probe[0]["severity"] == "warn" and "Start Ollama" in probe[0]["detail"]
    rt.ws.update_state(lambda s: s.__setitem__("models_probe", {"at": T(rt).isoformat(), "problems": []}))
    run(rt)
    assert not [a for a in opened(rt) if a.startswith("probe:")]


def test_cli_signin_expired_detected_by_error_text(rt):
    rt._heartbeat("marcus", error="Invalid API key · Please run /login")
    run(rt)
    alerts = opened(rt)
    signin = [a for a in alerts.values() if a["rule"] == "signin"]
    assert len(signin) == 1 and signin[0]["severity"] == "critical"
    assert "model:marcus" not in alerts                     # one problem, one alert
    assert A._signin_title("claude-code/sonnet") == ("claude", "Claude CLI sign-in expired")
    assert A._signin_title("codex-cli/gpt-5")[1] == "Codex CLI sign-in expired"
    assert A.signin_problem("Error: not logged in") and not A.signin_problem("rate limited, retry later")
    rt._heartbeat("marcus")
    run(rt)
    assert not [a for a in opened(rt).values() if a["rule"] == "signin"]


def test_over_daily_budget(rt):
    rt._add_usage("sofia", rt.cfg.daily_tokens_per_agent)
    run(rt)
    a = opened(rt)["budget:sofia"]
    assert a["severity"] == "warn" and "over today's token budget" in a["title"]
    run(rt, T(rt, 24 * 2))                                   # a new day: usage resets
    assert "budget:sofia" not in opened(rt)


def test_engine_tick_failure_recorded_alerted_and_cleared(rt, monkeypatch):
    import asyncio

    from james_monitoring import engine
    rt.cfg.flow_minutes = 15

    async def boom(_rt):
        raise RuntimeError("planner exploded")
    monkeypatch.setattr(engine, "run_flow", boom)
    asyncio.run(rt.run_flow())
    assert "planner exploded" in rt.ws.state()["flow_error"]["error"]
    assert opened(rt)["engine:flow"]["severity"] == "critical"
    assert any("engine's last tick failed" in m for m in owner_msgs(rt))

    async def fine(_rt):
        return ""
    monkeypatch.setattr(engine, "run_flow", fine)
    asyncio.run(rt.run_flow())
    assert "flow_error" not in rt.ws.state() and "engine:flow" not in opened(rt)


def test_scheduled_job_failure_awaiting_acknowledgement(rt):
    hist = ScheduleHistory(rt.ws.root)
    hist.directory.mkdir(parents=True, exist_ok=True)
    rec = {"id": "abc123", "job": "report", "slot": "2026-12-01", "scheduled_at": T(rt).isoformat(),
           "status": "failed", "error_type": "OSError", "finished_at": T(rt).isoformat()}
    hist.save(rec)
    run(rt)
    a = opened(rt)["sched:abc123"]
    assert a["severity"] == "critical" and "acknowledgement" in a["title"]
    hist.save({**rec, "acknowledgment": {"by": "Pankaj"}})
    run(rt)
    assert "sched:abc123" not in opened(rt)


def test_approvals_waiting_by_kind(rt):
    bid = rt.asks.create(requester="marcus", summary="Send a proposal", kind="proposal")
    plain = rt.asks.create(requester="marcus", summary="Rename the doc", kind="general")
    run(rt, T(rt, 3))
    alerts = opened(rt)
    assert f"approval:{bid.id}" in alerts and f"approval:{plain.id}" not in alerts   # money/bids sooner (2h vs 8h)
    run(rt, T(rt, 9))
    assert f"approval:{plain.id}" in opened(rt)
    rt.asks.decide(bid.id, "approved", by="Pankaj")
    run(rt, T(rt, 9.5))
    assert f"approval:{bid.id}" not in opened(rt)


def test_tasks_stuck_in_review_or_blocked(rt):
    t = rt.tasks.create(title="Hero copy", owner="sofia", created_by="pankaj", project="site")
    rt.tasks.set_status(t.id, "review", by="sofia")
    run(rt)
    assert not [a for a in opened(rt) if a.startswith("stuck:")]
    run(rt, T(rt, 49))
    a = opened(rt)[f"stuck:{t.id}:review"]
    assert a["link"] == {"task": t.id} and a["severity"] == "warn"
    rt.tasks.set_status(t.id, "doing", by="pankaj")
    run(rt, T(rt, 50))
    assert f"stuck:{t.id}:review" not in opened(rt)


def test_project_with_no_progress_while_engine_on(rt):
    rt.cfg.flow_minutes = 15
    t = rt.tasks.create(title="Build it", owner="sofia", created_by="pankaj", project="site")
    run(rt)                                                  # engine just observed on
    run(rt, T(rt, 6))
    assert "progress:site" not in opened(rt)
    run(rt, T(rt, 13))
    assert opened(rt)["progress:site"]["link"] == {"view": "projects", "tab": "site"}
    stamp = T(rt, 13.5).timestamp()
    os.utime(rt.tasks.get(t.id).path, (stamp, stamp))       # the task moved
    run(rt, T(rt, 14))
    assert "progress:site" not in opened(rt)
    rt.cfg.flow_minutes = 0                                  # engine off: never fires
    run(rt, T(rt, 40))
    assert "progress:site" not in opened(rt)


def test_repo_push_failing(rt):
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt)
    assert opened(rt)["repo:push"]["detail"] == "remote rejected"
    rt.ws.update_state(lambda s: s.pop("push_error"))
    run(rt)
    assert "repo:push" not in opened(rt)


def test_vault_credential_missing_for_configured_connector(rt, monkeypatch):
    from james_monitoring.opportunities import Profile
    rt.cfg.opportunities = Profile(enabled=True, sources=["upwork"], upwork_entry="upwork_mcp")
    run(rt)
    assert "Vault entry missing" in opened(rt)["vault:upwork_mcp"]["title"]
    e = rt.vault.save({"platform": "Upwork", "label": "main", "kind": "token", "projects": ["site"]}, {"site"}, set())
    rt.cfg.opportunities.upwork_entry = e["id"]
    run(rt)
    assert "credential missing" in opened(rt)[f"vault:{e['id']}"]["title"]
    assert "vault:upwork_mcp" not in opened(rt)
    monkeypatch.setenv(rt.vault.secret_name(e["id"]), "tok")
    run(rt)
    assert not [a for a in opened(rt) if a.startswith("vault:")]


def test_disk_space_low(rt, monkeypatch):
    monkeypatch.setattr(A, "disk_free", lambda path: int(1.5e9))
    run(rt)
    assert opened(rt)["disk"]["severity"] == "warn"
    monkeypatch.setattr(A, "disk_free", lambda path: int(0.5e9))
    run(rt)
    assert opened(rt)["disk"]["severity"] == "critical"       # worse: escalates
    assert sum("Disk space is low" in m for m in owner_msgs(rt)) == 2
    monkeypatch.setattr(A, "disk_free", lambda path: 50 * 10**9)
    run(rt)
    assert "disk" not in opened(rt)


def test_rule_turned_off_closes_its_alerts(rt):
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt)
    rt.cfg.alerts = AlertSettings(rules={**AlertSettings().rules, "push": False})
    run(rt)
    rec = {a["id"]: a for a in AlertStore(rt.ws.root).all()}["repo:push"]
    assert rec["resolved_at"] and rec["resolved_by"] == "rule turned off"


# -- dedupe, cooldown, re-notify ---------------------------------------------------------------------------------
def test_same_alert_notifies_once_then_cooldown(rt):
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt)
    run(rt, T(rt, 1))
    run(rt, T(rt, 2))
    assert sum("can't push" in m for m in owner_msgs(rt)) == 1   # deduped while open
    rt.ws.update_state(lambda s: s.pop("push_error"))
    run(rt, T(rt, 2.5))                                          # cleared → resolved
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt, T(rt, 3))                                            # back within the 6h cooldown: no ping
    assert opened(rt)["repo:push"] and sum("can't push" in m for m in owner_msgs(rt)) == 1
    run(rt, T(rt, 7))                                            # cooldown passed, still open: one ping
    run(rt, T(rt, 8))
    assert sum("can't push" in m for m in owner_msgs(rt)) == 2


def test_critical_renotifies_every_n_hours(rt):
    rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))
    for h in (0, 1, 3, 4.5, 6, 9):
        run(rt, T(rt, h))
    # at 0, then every 4h while open: 0 and 4.5 and 9
    assert sum("commits are failing" in m for m in owner_msgs(rt)) == 3


def test_info_alerts_stay_in_the_console(rt, monkeypatch):
    monkeypatch.setitem(A._RULE_FNS, "push", lambda rt, s, at, track: [A._cond("x:info", "push", "info", "FYI thing")])
    run(rt)
    assert "x:info" in opened(rt) and not any("FYI thing" in m for m in owner_msgs(rt))


# -- quiet hours ------------------------------------------------------------------------------------------------
def test_quiet_hours_hold_warnings_but_critical_bypasses(rt, monkeypatch):
    monkeypatch.setattr(A, "quiet_now", lambda cfg: True)
    rt.ws.update_state(lambda s: s.update(push_error="remote rejected", commit_error="disk full"))
    run(rt)
    msgs = owner_msgs(rt)
    assert any("commits are failing" in m for m in msgs)          # critical rings anyway
    assert not any("can't push" in m for m in msgs)               # warning waits for the morning
    assert opened(rt)["repo:push"].get("held_quiet")
    monkeypatch.setattr(A, "quiet_now", lambda cfg: False)
    run(rt, T(rt, 0.5))
    assert sum("can't push" in m for m in owner_msgs(rt)) == 1


def test_critical_bypass_can_be_turned_off(rt, monkeypatch):
    monkeypatch.setattr(A, "quiet_now", lambda cfg: True)
    rt.cfg.alerts = AlertSettings(critical_bypass_quiet=False)
    rt.ws.update_state(lambda s: s.update(commit_error="disk full"))
    run(rt)
    assert not owner_msgs(rt) and opened(rt)["repo:commit"]       # still shown in the console


def test_hub_sends_alerts_only_to_enabled_channels(tmp_path):
    import asyncio

    from james_monitoring.hub import Hub
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.runtime import Runtime
    hub = Hub()
    rt = Runtime(parse_config(make_raw(tmp_path), base_dir=tmp_path), FakeLLM(), bus=hub)
    hub.attach(rt)
    got = []

    class T_:
        def __init__(self, name):
            self.name = name

        async def deliver(self, room, msg, ask=None):
            got.append((self.name, msg["text"]))
    hub.add(T_("telegram"))
    hub.add(T_("slack"))
    rt.cfg.alerts = AlertSettings(slack=False)
    rt.ws.update_state(lambda s: s.update(commit_error="disk full"))
    asyncio.run(run_alerts(rt))
    assert [n for n, _ in got] == ["telegram"]
    assert any("commits are failing" in m["text"] for m in rt.chat.since("james"))   # console always


# -- digest -----------------------------------------------------------------------------------------------------
def test_daily_digest_summarises_open_warn_and_info(rt, monkeypatch):
    import asyncio
    rt.ws.update_state(lambda s: s.update(push_error="remote rejected", commit_error="disk full"))
    rt._add_usage("sofia", rt.cfg.daily_tokens_per_agent)
    run(rt)
    text = asyncio.run(send_digest(rt))
    assert text.startswith("🔔 Daily alert digest — 2 open")
    assert "can't push" in text and "over today's token budget" in text and "commits are failing" not in text
    assert asyncio.run(send_digest(rt)) == ""                     # once a day
    assert sum("Daily alert digest" in m for m in owner_msgs(rt)) == 1
    rt.cfg.alerts = AlertSettings(digest=False)
    assert asyncio.run(send_digest(rt, T(rt, 24))) == ""


def test_daily_report_sends_the_digest(rt):
    import asyncio
    rt.ws.update_state(lambda s: s.update(push_error="remote rejected"))
    run(rt)
    asyncio.run(rt.run_daily_report())
    assert any("Daily alert digest" in m for m in owner_msgs(rt))


# -- ack / snooze / resolve ---------------------------------------------------------------------------------------
def test_ack_stops_renotify_and_is_audited(rt):
    rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))
    run(rt)
    out = A.act(rt, "ack", "repo:commit", "Pankaj")
    assert out["acked"] and out["acked_by"] == "Pankaj"
    run(rt, T(rt, 5))
    assert sum("commits are failing" in m for m in owner_msgs(rt)) == 1
    assert A.listing(rt)["critical"] == 0                          # the banner hides acknowledged alerts
    assert "acknowledge alert" in rt.audit.csv(kind="console")


def test_snooze_then_renotify_after(rt):
    rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))
    run(rt)
    A.act(rt, "snooze", "repo:commit", "Pankaj", hours=8)
    run(rt, T(rt, 5))
    assert sum("commits are failing" in m for m in owner_msgs(rt)) == 1
    run(rt, T(rt, 8.5))
    assert sum("commits are failing" in m for m in owner_msgs(rt)) == 2
    with pytest.raises(ValueError):
        A.act(rt, "snooze", "repo:commit", "Pankaj", hours=0)
    with pytest.raises(ValueError):
        A.act(rt, "explode", "repo:commit", "Pankaj")
    with pytest.raises(ValueError):
        A.act(rt, "ack", "nope", "Pankaj")


def test_manual_resolve_holds_until_the_condition_clears(rt):
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt)
    A.act(rt, "resolve", "repo:push", "Pankaj")
    run(rt, T(rt, 1))
    assert "repo:push" not in opened(rt)                          # still failing, but you closed it
    rt.ws.update_state(lambda s: s.pop("push_error"))
    run(rt, T(rt, 2))
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "again"))
    run(rt, T(rt, 9))
    assert "repo:push" in opened(rt)                              # a new incident


def test_monitor_checks_do_not_double_send_covered_alerts(rt):
    import asyncio
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    asyncio.run(rt.run_checks())
    assert sum("push" in m.lower() for m in owner_msgs(rt)) == 1


# -- settings ---------------------------------------------------------------------------------------------------
def test_settings_validation_and_config():
    s = parse_alert_settings({"rules": {"disk": False}, "stuck_hours": 24, "channels": {"telegram": True, "slack": False},
                              "critical_bypass_quiet": False, "digest": False})
    assert not s.on("disk") and s.on("model") and s.stuck_hours == 24 and not s.slack and not s.digest
    raw = A.settings_raw(s)
    assert parse_alert_settings(raw) == s
    for bad in ({"rules": {"nope": True}}, {"stuck_hours": -1}, {"stuck_hours": "soon"}, {"model_fails": 2.5},
                {"digest": "yes"}, {"channels": ["pigeon"]}, {"surprise": 1},
                {"approval_hours": 1, "approval_urgent_hours": 5}):
        with pytest.raises(ValueError):
            parse_alert_settings(bad)


def test_config_rejects_bad_alerts(tmp_path):
    with pytest.raises(ConfigError):
        parse_config(make_raw(tmp_path, alerts={"stuck_hours": 0}), base_dir=tmp_path)
    cfg = parse_config(make_raw(tmp_path, alerts={"no_progress_hours": 6}), base_dir=tmp_path)
    assert cfg.alerts.no_progress_hours == 6


# -- API + permissions -------------------------------------------------------------------------------------------
KEY = "owner-key-alerts"


@pytest.fixture
def app(tmp_path):
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.server import App
    a = App(tmp_path / "co", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria Lopez", "provider": "fake", "manager_name": "Nova"})
    a.rt.llm = FakeLLM()
    yield a
    a.close()


@pytest.fixture
def http(app):
    from james_monitoring.server import make_handler
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app, KEY))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"

    def call(path, body=None, key=KEY):
        req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(),
                                     headers={"X-JM-Key": key, "Content-Type": "application/json"},
                                     method="GET" if body is None else "POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")
    yield call
    srv.shutdown()


def test_api_list_ack_snooze_and_permissions(app, http):
    import asyncio
    app.rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))
    asyncio.run(run_alerts(app.rt))
    viewer = http("/api/users", {"action": "add", "name": "Vik", "role": "viewer"})[1]["key"]
    admin = http("/api/users", {"action": "add", "name": "Ada Admin", "role": "admin"})[1]["key"]
    st, d = http("/api/alerts", key=viewer)
    assert st == 200 and d["critical"] == 1 and d["open"][0]["id"] == "repo:commit" and "disk" in d["rules"]
    st, _ = http("/api/alerts", {"action": "ack", "id": "repo:commit"}, key=viewer)
    assert st == 403
    st, d = http("/api/alerts", {"action": "snooze", "id": "repo:commit", "hours": 2}, key=admin)
    assert st == 200 and d["alert"]["snoozed"] and d["critical"] == 0
    st, d = http("/api/alerts", {"action": "ack", "id": "repo:commit"}, key=admin)
    assert st == 200 and d["alert"]["acked_by"] == "Ada Admin"
    st, d = http("/api/alerts", {"action": "ack", "id": "missing"}, key=admin)
    assert st == 400
    rows = app.rt.audit.csv(kind="console")
    assert "snooze alert" in rows and "acknowledge alert" in rows


def test_bell_includes_alerts_for_admins(app):
    import asyncio
    app.rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))
    asyncio.run(run_alerts(app.rt))
    n = app.notifications()
    items = [x for x in n["items"] if x["kind"] == "alert"]
    assert len(items) == 1 and items[0]["tone"] == "danger" and items[0]["title"] == "Team repo commits are failing"
    assert not [x for x in n["items"] if x["id"].startswith("sys:commit_error")]     # not twice
    viewer = {"id": "vik", "name": "Vik", "role": "viewer"}
    assert not [x for x in app.notifications(viewer)["items"] if x["kind"] == "alert"]


def test_settings_save_alerts_card(app):
    app.settings_save({"alerts": {"rules": {"disk": False}, "stuck_hours": 12, "channels": {"telegram": False,
                                                                                           "slack": True}}})
    s = app.settings()
    assert s["alerts"]["rules"]["disk"] is False and s["alerts"]["stuck_hours"] == 12
    assert s["alerts"]["channels"] == {"console": True, "telegram": False, "slack": True}
    assert app.rt.cfg.alerts.stuck_hours == 12 and "alert_channels" in s
    with pytest.raises(ValueError):
        app.settings_save({"alerts": {"stuck_hours": "later"}})


# -- audit fixes ----------------------------------------------------------------------------------------------------
def test_members_and_viewers_see_only_what_they_may(app, http):
    import asyncio
    rt = app.rt
    mgr = rt.cfg.monitor.id
    bid = rt.asks.create(requester=mgr, summary="Bid $4,000 to Acme Corp", kind="proposal")
    plain = rt.asks.create(requester=mgr, summary="Rename the doc", kind="general")
    rt.ws.update_state(lambda s: s.update(commit_error="secret-path/disk full"))
    asyncio.run(run_alerts(rt, at=T(rt, 9)))
    member = http("/api/users", {"action": "add", "name": "Mo", "role": "member"})[1]["key"]
    viewer = http("/api/users", {"action": "add", "name": "Vik", "role": "viewer"})[1]["key"]
    admin = http("/api/users", {"action": "add", "name": "Ada Admin", "role": "admin"})[1]["key"]
    for key in (member, viewer):
        st, d = http("/api/alerts", key=key)
        rows = {a["id"]: a for a in d["open"]}
        assert st == 200 and f"approval:{bid.id}" not in rows and f"approval:{plain.id}" in rows
        assert rows["repo:commit"]["detail"] == "" and rows["repo:commit"]["redacted"]
        assert rows["repo:commit"]["title"] == "Team repo commits are failing" and d["critical"] == 1
        assert "Acme" not in json.dumps(d) and "secret-path" not in json.dumps(d)
    for key in (admin, KEY):
        rows = {a["id"]: a for a in http("/api/alerts", key=key)[1]["open"]}
        assert f"approval:{bid.id}" in rows and "secret-path" in rows["repo:commit"]["detail"]


def test_overlapping_runs_push_once_and_failed_push_is_retried(rt):
    import asyncio
    pushes = []
    fail = {"n": 1}

    async def send_alert(from_id, text, urgent=False, channels=()):
        await asyncio.sleep(0.01)
        if fail["n"]:
            fail["n"] -= 1
            raise RuntimeError("telegram down")
        pushes.append(text)
    rt.bus.send_alert = send_alert
    rt.ws.update_state(lambda s: s.__setitem__("commit_error", "disk full"))

    async def both():
        return await asyncio.gather(run_alerts(rt), run_alerts(rt))
    asyncio.run(both())                                     # first push fails → rolled back, second run retries
    assert len(pushes) == 1
    a = opened(rt)["repo:commit"]
    assert a["notified"] and a["notify_count"] == 1
    asyncio.run(both())
    assert len(pushes) == 1                                 # claimed: never twice

    pushes.clear()
    fail["n"] = 1
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "rejected"))
    run(rt)
    assert not pushes and not opened(rt)["repo:push"]["notified"]
    run(rt)
    assert len(pushes) == 1 and opened(rt)["repo:push"]["notified"]


def test_model_failing_on_a_route_model_alerts(tmp_path):
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.runtime import ConsoleBus, Runtime
    raw = make_raw(tmp_path, model_routes={"work": {"provider": "openai", "model": "gpt-x"}})
    rt = Runtime(parse_config(raw, base_dir=tmp_path), FakeLLM(), bus=ConsoleBus(quiet=True))
    for _ in range(3):
        rt._heartbeat("marcus", error="upstream 500", purpose="work")
    assert rt.ws.state()["heartbeat"]["marcus"]["model"] == "openai/gpt-x"
    run(rt)
    assert "model:marcus" in opened(rt)
    rt.ws.update_state(lambda s: s["heartbeat"]["marcus"].update(model="retired/old"))
    run(rt, T(rt, 1))
    assert "model:marcus" not in opened(rt)                 # a model nobody uses any more


def test_manually_resolved_alert_is_not_pruned_while_still_failing(rt):
    rt.ws.update_state(lambda s: s.__setitem__("push_error", "remote rejected"))
    run(rt)
    A.act(rt, "resolve", "repo:push", "Pankaj")
    run(rt, T(rt, 24 * (A.RESOLVED_KEEP_DAYS + 1)))
    stored = {a["id"]: a for a in AlertStore(rt.ws.root).all()}
    assert "repo:push" in stored and not A.is_open(stored["repo:push"])
    assert sum("can't push" in m for m in owner_msgs(rt)) == 1   # never re-fires


def test_digest_waits_for_quiet_hours_and_for_a_successful_push(rt, monkeypatch):
    import asyncio
    rt.ws.update_state(lambda s: s.update(push_error="remote rejected"))
    run(rt)
    monkeypatch.setattr(A, "quiet_now", lambda cfg: True)
    assert asyncio.run(send_digest(rt)) == ""
    data = AlertStore(rt.ws.root).read()
    assert data.get("digest_pending") and not data.get("digest_day")
    assert not any("Daily alert digest" in m for m in owner_msgs(rt))
    monkeypatch.setattr(A, "quiet_now", lambda cfg: False)
    real_push, calls = A.push, {"n": 0}

    async def flaky(rt_, text, urgent, s):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("down")
        await real_push(rt_, text, urgent, s)
    monkeypatch.setattr(A, "push", flaky)
    run(rt, T(rt, 1))                                       # quiet over: tries, fails → still pending
    data = AlertStore(rt.ws.root).read()
    assert data.get("digest_pending") and not data.get("digest_day")
    run(rt, T(rt, 2))
    data = AlertStore(rt.ws.root).read()
    assert data.get("digest_day") and not data.get("digest_pending")
    assert sum("Daily alert digest" in m for m in owner_msgs(rt)) == 1
    run(rt, T(rt, 3))
    assert sum("Daily alert digest" in m for m in owner_msgs(rt)) == 1


def test_hub_warnings_follow_room_routing_critical_rings_everywhere(tmp_path):
    import asyncio

    from james_monitoring.hub import Hub
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.runtime import Runtime
    hub = Hub()
    rt = Runtime(parse_config(make_raw(tmp_path), base_dir=tmp_path), FakeLLM(), bus=hub)
    hub.attach(rt)
    got = []

    class T_:
        def __init__(self, name):
            self.name = name

        async def deliver(self, room, msg, ask=None):
            got.append(self.name)
    hub.add(T_("telegram"))
    hub.add(T_("slack"))
    home = hub.home(rt.cfg.monitor.id)
    assert home in ("telegram", "slack")
    asyncio.run(hub.send_alert(rt.cfg.monitor.id, "warn", urgent=False))
    assert got == [home]
    got.clear()
    asyncio.run(hub.send_alert(rt.cfg.monitor.id, "crit", urgent=True))
    assert sorted(got) == ["slack", "telegram"]


def test_models_health_records_probe_only_for_admins(app):
    app.models_health({"id": "vik", "name": "Vik", "role": "viewer"})
    assert "models_probe" not in app.rt.ws.state()
    app.models_health({"id": "ada", "name": "Ada", "role": "admin"})
    assert "models_probe" in app.rt.ws.state()
