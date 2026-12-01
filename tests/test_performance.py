"""Batch P: parse caches, one board read per request, lost-update locking, per-area pulse versions, bounded and
non-overlapping work sessions."""
import asyncio
import re
import threading
import time
from collections import Counter
from datetime import timedelta

import pytest

from james_monitoring.asks import AskStore
from james_monitoring.fileio import atomic_write
from james_monitoring.mdoc import MDoc
from james_monitoring.server import App
from james_monitoring.tasks import TaskStore
from james_monitoring.util import now


def count_parses(monkeypatch) -> Counter:
    """Counts MDoc.parse calls per document id (T-… / ASK-…)."""
    seen: Counter = Counter()
    real = MDoc.parse.__func__

    def parse(cls, text):
        m = re.search(r"(?m)^id: '?((?:T|ASK)-\d+)", text)
        seen[m.group(1) if m else "?"] += 1
        return real(cls, text)
    monkeypatch.setattr(MDoc, "parse", classmethod(parse))
    return seen


# -- AskStore cache + archive -----------------------------------------------------------------------
def test_ask_store_parses_unchanged_files_once(tmp_path, monkeypatch):
    store = AskStore(tmp_path, "UTC")
    for i in range(5):
        store.create(requester="sofia", summary=f"ask {i}")
    seen = count_parses(monkeypatch)
    store.pending()
    store.pending()
    store.execution_tasks()
    assert set(seen.values()) == {1} and len(seen) == 5
    a = store.get("ASK-002")
    store.decide(a.id, "approved", by="owner")
    seen.clear()
    assert [x.id for x in store.pending()] == ["ASK-001", "ASK-003", "ASK-004", "ASK-005"]
    assert dict(seen) == {"ASK-002": 1}                   # only the changed file is read again


def test_decided_asks_archive_after_30_days_and_stay_reachable(tmp_path):
    store = AskStore(tmp_path, "UTC")
    old = store.create(requester="sofia", summary="old one")
    store.create(requester="sofia", summary="still pending")
    recent = store.create(requester="sofia", summary="decided yesterday")
    store.decide(old.id, "approved", by="owner")
    store.decide(recent.id, "rejected", by="owner")
    a = store.get(old.id)
    when = now("UTC") - timedelta(days=40)
    a.doc.meta["decided_at"] = when.isoformat(timespec="minutes")
    atomic_write(a.path, a.doc.render())

    assert store.archive_decided(30) == [old.id]
    dest = tmp_path / "asks" / "archive" / when.strftime("%Y-%m") / f"{old.id}.md"
    assert dest.exists() and not (tmp_path / "asks" / f"{old.id}.md").exists()
    assert store.get(old.id).status == "approved"         # still found by id
    assert old.id not in [x.id for x in store.all()]
    assert [x.id for x in store.pending()] == ["ASK-002"]
    assert store.create(requester="sofia", summary="new").id == "ASK-004"   # archived ids are never reused
    assert store.archive_decided(30) == []


def test_housekeeping_runs_once_a_day(rt):
    a = rt.asks.create(requester="sofia", summary="x")
    rt.asks.decide(a.id, "approved", by="owner")
    a = rt.asks.get(a.id)
    a.doc.meta["decided_at"] = (now(rt.cfg.timezone) - timedelta(days=31)).isoformat(timespec="minutes")
    atomic_write(a.path, a.doc.render())
    assert rt.housekeeping() == [a.id]
    assert rt.housekeeping() == []                        # stamped for today
    asyncio.run(rt.run_checks())                          # the hourly checks call it safely
    assert rt.asks.get(a.id).status == "approved"


# -- TaskStore: index, dependency map, lost updates ---------------------------------------------------
def test_get_uses_the_index_not_a_scan(tmp_path, monkeypatch):
    store = TaskStore(tmp_path)
    ids = [store.create(title=f"t{i}", owner="sofia", created_by="owner").id for i in range(20)]
    store.all()
    monkeypatch.setattr(TaskStore, "all", lambda self: pytest.fail("get() scanned the board"))
    assert store.get(ids[7]).title == "t7"
    assert store.get(ids[-1].lower()).id == ids[-1]


def test_next_work_reads_the_board_once(rt, monkeypatch):
    first = rt.tasks.create(title="first", owner="sofia", created_by="owner")
    for i in range(10):
        rt.tasks.create(title=f"w{i}", owner="sofia", created_by="owner", depends_on=[first.id])
    calls = {"n": 0}
    real = TaskStore.all

    def counted(self):
        calls["n"] += 1
        return real(self)
    monkeypatch.setattr(TaskStore, "all", counted)
    assert rt.next_work(rt.cfg.member("sofia"))[1].id == first.id
    assert calls["n"] == 1


def test_spent_time_and_status_change_do_not_undo_each_other(tmp_path, monkeypatch):
    store = TaskStore(tmp_path)
    t = store.create(title="race", owner="sofia", created_by="owner")
    other: list[threading.Thread] = []
    real = TaskStore.require_dependencies

    def racing(self, task, known=None):
        th = threading.Thread(target=store.add_spent, args=(t.id, 120))
        th.start()                                       # a coding run reports its time mid status change
        other.append(th)
        time.sleep(0.2)
        return real(self, task, known)
    monkeypatch.setattr(TaskStore, "require_dependencies", racing)
    store.set_status(t.id, "review", by="owner")
    other[0].join(5)
    fresh = store.get(t.id)
    assert fresh.status == "review"
    assert fresh.doc.meta["spent_sec"] == 120


def test_concurrent_task_writers_all_land(tmp_path):
    store = TaskStore(tmp_path)
    t = store.create(title="busy", owner="sofia", created_by="owner")
    jobs = [threading.Thread(target=store.add_spent, args=(t.id, 1)) for _ in range(15)]
    jobs += [threading.Thread(target=store.add_log, args=(t.id, "sofia", f"note {i}")) for i in range(15)]
    for j in jobs:
        j.start()
    for j in jobs:
        j.join(10)
    fresh = store.get(t.id)
    assert fresh.doc.meta["spent_sec"] == 15
    assert all(f"note {i}" in fresh.doc.sections["Log"] for i in range(15))


# -- work sessions ------------------------------------------------------------------------------------
def test_work_sessions_are_bounded_and_never_overlap(rt):
    rt.cfg.max_parallel = 1
    for who in ("sofia", "marcus"):
        rt.tasks.create(title=f"{who} work", owner=who, created_by="owner")
    live = {"now": 0, "max": 0, "calls": 0}

    async def dispatch(mid, ev):
        live["now"] += 1
        live["calls"] += 1
        live["max"] = max(live["max"], live["now"])
        await asyncio.sleep(0.05)
        live["now"] -= 1
        return "did it"
    rt.dispatch = dispatch

    async def go():
        return await asyncio.gather(rt.run_work_session(manager_round=False),
                                    rt.run_work_session(manager_round=False))
    first, second = asyncio.run(go())
    assert live["max"] == 1                               # monitor.max_parallel
    assert live["calls"] == 2                             # the overlapping session did nothing
    assert first.count("•") == 2 and second == ""


# -- server: one snapshot per request, per-area pulse versions ----------------------------------------
@pytest.fixture
def app(tmp_path):
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    raw = a.raw()
    raw["team"] += [{"id": f"p{i}", "name": f"Person{i}", "role": "Engineer"} for i in range(9)]
    a.save_raw(raw)
    a.load()
    yield a
    a.close()


def _seed(app, n_tasks=500, n_asks=300):
    ws = app.rt.ws.root
    members = [m.id for m in app.rt.cfg.team]
    statuses = ["todo", "doing", "review", "blocked", "done"]
    for i in range(1, n_tasks + 1):
        doc = MDoc(meta={"id": f"T-{i:03d}", "title": f"task {i}", "owner": members[i % len(members)],
                         "project": "", "priority": "P1", "status": statuses[i % 5], "depends_on": [],
                         "blocked_on": "maria: a decision" if i % 5 == 3 else "", "due": "",
                         "reviewer": "owner", "updated": "2026-12-01"},
                   sections={"Goal": f"goal {i}", "Done means": "- [ ] x", "Log": "", "Feedback": "", "Output": ""})
        (ws / "tasks" / f"T-{i:03d}-task.md").write_text(doc.render())
    for i in range(1, n_asks + 1):
        doc = MDoc(meta={"id": f"ASK-{i:03d}", "from": members[i % len(members)], "summary": f"ask {i}",
                         "level": "yellow", "kind": "general", "status": "pending" if i % 3 else "approved",
                         "task": "", "default": "wait", "created": "2026-12-01T10:00",
                         "deadline": "2026-12-09T10:00", "payload": {}},
                   sections={"Details": "", "Outcome": ""})
        (ws / "asks" / f"ASK-{i:03d}.md").write_text(doc.render())


def test_live_and_dashboard_parse_each_file_at_most_once(app, monkeypatch):
    assert len(app.rt.cfg.team) == 10
    _seed(app)
    seen = count_parses(monkeypatch)
    live = app.live()
    assert len(live["members"]) == 10
    assert sum(1 for k in seen if k.startswith("T-")) == 500
    assert sum(1 for k in seen if k.startswith("ASK-")) == 300
    assert max(seen[k] for k in seen if k != "?") == 1
    seen.clear()
    dash = app.dashboard()
    assert dash["tasks"]["open"] == 400 and len(dash["asks"]) == 200
    assert not [k for k in seen if k != "?"]              # warm: nothing re-parsed
    seen.clear()
    app.team_state()
    app.pulse()
    assert not [k for k in seen if k != "?"]


def test_pulse_versions_ignore_bookkeeping_writes(app):
    rt = app.rt
    t = rt.tasks.create(title="x", owner=rt.cfg.team[1].id, created_by=rt.owner_id)
    v0 = app.pulse()
    assert set(v0["versions"]) >= {"tasks", "asks", "chat", "config"} and v0["version"]

    time.sleep(0.01)
    rt.tasks.add_spent(t.id, 30)                          # spent time: nobody re-renders for it
    rt._heartbeat(rt.cfg.team[1].id)
    rt._add_usage(rt.cfg.team[1].id, 500)
    v1 = app.pulse()
    assert v1["versions"] == v0["versions"] and v1["version"] == v0["version"]

    rt.tasks.add_log(t.id, "owner", "real change")
    v2 = app.pulse()
    assert v2["versions"]["tasks"] != v1["versions"]["tasks"]
    assert {k: v for k, v in v2["versions"].items() if k != "tasks"} == \
        {k: v for k, v in v1["versions"].items() if k != "tasks"}

    rt.asks.create(requester=rt.cfg.team[1].id, summary="please")
    v3 = app.pulse()
    assert v3["versions"]["asks"] != v2["versions"]["asks"] and v3["versions"]["tasks"] == v2["versions"]["tasks"]

    rt.set_paused(rt.cfg.team[1].id, True)
    v4 = app.pulse()
    assert v4["versions"]["config"] != v3["versions"]["config"]


def test_member_state_with_and_without_snapshot_agree(app):
    _seed(app, 50, 30)
    snap = app.rt.snapshot()
    for m in app.rt.cfg.team:
        assert app.rt.member_state(m) == app.rt.member_state(m, snap)
