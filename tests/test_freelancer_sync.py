"""Freelancer.com conversations and awards via the official API — with a fake opener (no network): bid status sync
(award → "start the project?" approval, lost), message threads (dedupe, cap, auto reply draft), approved replies
posted exactly once, reads never spending a write grant, and scheduled syncs only with the opt-in."""
import json
import time
import urllib.parse

import pytest

from james_monitoring import opportunities as op
from james_monitoring.connectors import freelancer as fl
from tests.test_opportunities import _orig_fetch, app, fake_get  # noqa: F401 — the shared app fixture

ME = 5


class _R:
    def __init__(self, body):
        self.body = body

    def read(self, n=-1):
        return json.dumps(self.body).encode()


class FakeFL:
    """A tiny Freelancer.com: bids, projects, threads and messages per project id; records every request."""

    def __init__(self):
        self.reqs = []
        self.bids: dict[str, dict] = {}
        self.projects: dict[str, dict] = {}
        self.threads: dict[str, str] = {}             # project id → thread id
        self.messages: list[dict] = []
        self.posted: list[tuple[str, str]] = []
        self.fail_post = False
        self.newest_first = True                      # the order messages pages come in

    def __call__(self, req, timeout=30):
        self.reqs.append(req)
        u = urllib.parse.urlparse(req.full_url)
        q = urllib.parse.parse_qs(u.query)
        assert req.get_header("Freelancer-oauth-v1") == "fl_tok"
        if u.path.endswith("/users/0.1/self/"):
            return _R({"result": {"id": ME}})
        if u.path.endswith("/projects/0.1/bids/") and req.get_method() == "GET":
            assert q["bidders[]"] == [str(ME)]
            return _R({"result": {"bids": [dict(b, project_id=int(p), bidder_id=ME)
                                           for p, b in self.bids.items() if p in q["projects[]"]]}})
        if u.path.endswith("/projects/0.1/projects/"):
            return _R({"result": {"projects": [dict(v, id=int(p)) for p, v in self.projects.items()
                                               if p in q["projects[]"]]}})
        if u.path.endswith("/messages/0.1/threads/"):
            assert q["context_type"] == ["project"]
            return _R({"result": {"threads": [{"id": int(t), "context": {"type": "project", "id": int(p)}}
                                              for p, t in self.threads.items() if p in q["contexts[]"]]}})
        if u.path.endswith("/messages/0.1/messages/"):
            ms = sorted((m for m in self.messages if str(m["thread_id"]) in q["threads[]"]),
                        key=lambda m: (m["time_created"], m["id"]), reverse=self.newest_first)
            off, lim = int(q.get("offset", ["0"])[0]), int(q["limit"][0])
            return _R({"result": {"messages": ms[off:off + lim]}})
        if "/messages/0.1/threads/" in u.path and req.get_method() == "POST":
            if self.fail_post:
                raise TimeoutError("read timed out")
            tid = u.path.split("/threads/")[1].split("/")[0]
            text = urllib.parse.parse_qs(req.data.decode())["message"][0]
            self.posted.append((tid, text))
            return _R({"result": {"id": 9000 + len(self.posted), "thread_id": int(tid)}})
        raise AssertionError(req.full_url)

    def say(self, pid: str, mid: int, text: str, me=False):
        self.messages.append({"id": mid, "thread_id": int(self.threads[pid]), "from_user": ME if me else 42,
                              "message": text, "time_created": 1_700_000_000 + mid})


@pytest.fixture
def fake(monkeypatch):
    f = FakeFL()
    monkeypatch.setattr(fl, "urlopen", f)
    return f


def _setup(app, approval="first_use", auto=False, grant=True):
    if "sales" not in app.rt.cfg.projects:
        app.project_save({"name": "Sales"})
    eid = app.vault_post({"platform": "Freelancer.com", "kind": "token", "mode": "act", "approval": approval,
                          "projects": ["sales"], "agents": ["ravi"], "secret": "fl_tok"})["id"]
    app.opportunities_profile({"freelancer_entry": eid, "freelancer_auto": auto, "daily_proposals": 3})
    if grant and approval == "first_use":
        app.rt.vault.grant(eid, "ravi", "sales")
    return eid


def _lead(app, pid="77", status="sent", title="Fix WP"):
    o = app.opportunities_post({"action": "add", "platform": "freelancer", "title": title,
                                "url": f"https://www.freelancer.com/projects/x/{pid}", "qualified": True})
    app._opps().update(o["id"], ext=pid, status=status, proposal="I can fix it.")
    return o["id"]


def _sync(app, **kw):
    return app.opportunities_post({"action": "sync", **kw})


def _age(app, oid_):                                       # pretend the last sync was long ago
    app._opps().update(oid_, fl_synced_at=0)


def test_award_files_an_owner_only_ask_and_approval_starts_the_project_once(app, fake, monkeypatch):
    _setup(app)
    oid_ = _lead(app)
    fake.bids["77"] = {"award_status": "awarded"}
    out = _sync(app)
    assert out["awards"] == 1
    lead = app._opps().get(oid_)
    ask = app.rt.asks.get(lead["award_ask"])
    assert ask.kind == "award" and ask.summary.startswith("You won Fix WP") and ask.status == "pending"
    _age(app, oid_)
    assert _sync(app)["awards"] == 0                                   # never filed twice
    assert len([a for a in app.rt.asks.pending() if a.kind == "award"]) == 1
    with pytest.raises(Exception, match="console"):                    # not from chat channels
        app.submit(app.rt.decide_ask(ask.id, "approved", by="Maria", via="telegram"))
    with pytest.raises(PermissionError):
        app.decide(ask.id, "approved", user={"name": "Ana", "role": "admin"})
    started = []

    def won(store, prof, i, by):
        started.append(i)
        store.update(i, status="won", project="fix-wp")
        return {"project": "fix-wp", "ask": "ASK-999", "opportunity": store.get(i)}
    monkeypatch.setattr(type(app), "_opportunity_won", lambda self, store, prof, i, by: won(store, prof, i, by))
    assert "fix-wp" in app.decide(ask.id, "approved")["result"]
    assert started == [oid_] and app.rt.asks.get(ask.id).status == "approved"
    with pytest.raises(Exception):
        app.decide(ask.id, "approved")                                 # exactly once
    assert started == [oid_]


def test_award_approval_runs_the_real_won_flow(app, fake, monkeypatch):
    import subprocess

    def fake_prepare(base, pid, repo, owner=""):
        d = base / "repos" / pid
        d.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        return str(d)
    monkeypatch.setattr("james_monitoring.project_setup.prepare_repo", fake_prepare)
    _setup(app)
    oid_ = _lead(app, title="Bakery landing page")
    fake.bids["77"] = {"award_status": "awarded"}
    _sync(app)
    ask = app._opps().get(oid_)["award_ask"]
    app.fake.push({"name": "Bakery landing page", "outcome": "A live one-page site", "deliverables": "index.html",
                   "why": "", "scope": "", "deadlines": "", "inputs": "", "access": "", "rules": "",
                   "stakeholders": "", "constraints": ""})
    app.fake.push({"lead": "ravi", "roles": [{"role": "Builder", "why": "builds it", "member": "ravi"}]})
    app.decide(ask, "approved")
    lead = app._opps().get(oid_)
    assert lead["status"] == "won" and app.rt.asks.get(ask).status == "approved"
    starts = [a for a in app.rt.asks.pending() if a.kind == "start_project"]
    assert len(starts) == 1 and (starts[0].doc.meta["payload"] or {}).get("project") == lead["project"]


def test_rejected_bid_and_closed_project_mark_the_lead_lost(app, fake):
    _setup(app)
    a = _lead(app, "77")
    b = _lead(app, "78", title="Other")
    fake.bids["77"] = {"award_status": "rejected"}
    fake.bids["78"] = {"award_status": None}
    fake.projects["78"] = {"status": "closed", "sub_status": "closed_awarded"}
    out = _sync(app)
    assert out["lost"] == 2
    la, lb = app._opps().get(a), app._opps().get(b)
    assert la["status"] == "lost" and "rejected" in la["lost_reason"]
    assert lb["status"] == "lost" and "someone else" in lb["lost_reason"]


def test_messages_are_deduped_capped_and_auto_draft_a_reply(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Hi, can you start today?")
    app.fake.push({"reply": "Yes — I can start in an hour.", "risks": []})
    out = _sync(app)
    assert out["messages"] == 1 and out["drafts"] == 1
    lead = app._opps().get(oid_)
    assert lead["status"] == "conversation" and lead["fl_thread"] == "500"
    assert [m["text"] for m in lead["thread"]] == ["Hi, can you start today?"]   # not duplicated by the draft
    ask = app.rt.asks.get(lead["reply_ask"])
    assert ask.kind == "client_reply" and "start today" in ask.doc.sections["Details"]
    # same messages again → nothing new, no second draft
    _age(app, oid_)
    out = _sync(app)
    assert out["messages"] == 0 and out["drafts"] == 0 and len(app._opps().get(oid_)["thread"]) == 1
    # a newer client message while the draft is pending: stored, but no second draft (the lead lock)
    fake.say("77", 2, "Also, what's your rate?")
    _age(app, oid_)
    out = _sync(app)
    assert out["messages"] == 1 and out["drafts"] == 0
    # the thread never keeps more than 100 messages
    for i in range(3, 140):
        fake.say("77", i, f"msg {i}", me=i % 2 == 0)
    app.rt.asks.decide(lead["reply_ask"], "rejected", by="Maria", note="later")
    _age(app, oid_)
    app.fake.push({"reply": "Noted.", "risks": []})
    _sync(app)
    th = app._opps().get(oid_)["thread"]
    assert len(th) == 100 and th[-1]["text"] == "msg 139" and len({m["id"] for m in th}) == 100


def test_recent_leads_are_skipped_and_requests_are_bounded(app, fake):
    _setup(app)
    ids = [_lead(app, str(100 + i), title=f"Lead {i}") for i in range(25)]
    out = _sync(app)
    assert out["checked"] == fl.SYNC_BATCH and out["requests"] <= fl.SYNC_MAX_REQUESTS
    n = len(fake.reqs)
    out = _sync(app)                                                     # the other 5; the rest is < 15 min old
    assert out["checked"] == 5
    out = _sync(app)
    assert out["checked"] == 0 and out["requests"] == 0 and len(fake.reqs) > n
    assert all(app._opps().get(i).get("fl_synced_at") for i in ids)


def test_approved_reply_is_posted_exactly_once(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Can you start today?")
    app.fake.push({"reply": "Yes — starting within the hour.", "risks": []})
    _sync(app)
    ask = app._opps().get(oid_)["reply_ask"]
    app.opportunities_post({"action": "edit", "id": oid_, "reply_draft": "Yes — starting at 3pm."})
    assert app.rt.asks.get(ask).status == "rejected"                   # the edit re-filed the reply
    ask = app._opps().get(oid_)["reply_ask"]
    assert "Yes — starting at 3pm." in app.rt.asks.get(ask).doc.sections["Details"]
    assert "reply sent on Freelancer.com" in app.decide(ask, "approved")["result"]
    assert fake.posted == [("500", "Yes — starting at 3pm.")]
    a = app.rt.asks.get(ask)
    assert a.status == "approved" and a.execution["status"] == "succeeded"
    with pytest.raises(Exception):
        app.decide(ask, "approved")
    assert len(fake.posted) == 1
    lead = app._opps().get(oid_)
    assert lead["thread"][-1]["from"] == "you" and lead["thread"][-1]["id"] == "9001"
    # our own message coming back from the API isn't added twice
    fake.messages.append({"id": 9001, "thread_id": 500, "from_user": ME, "message": "Yes — starting at 3pm.",
                          "time_created": int(time.time())})
    _age(app, oid_)
    _sync(app)
    assert len(app._opps().get(oid_)["thread"]) == 2


def test_failed_reply_send_is_uncertain_and_never_retried(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Hello?")
    app.fake.push({"reply": "Hi there!", "risks": []})
    _sync(app)
    ask = app._opps().get(oid_)["reply_ask"]
    fake.fail_post = True
    with pytest.raises(Exception, match="uncertain"):
        app.decide(ask, "approved")
    assert app.rt.asks.get(ask).execution["status"] == "uncertain"
    fake.fail_post = False
    with pytest.raises(Exception):
        app.decide(ask, "approved")
    assert fake.posted == []


def test_reply_is_pinned_to_its_text_and_thread(app, fake):
    """3.C2 + 3.L5: a reply goes out only as approved, to the thread it was drafted for, and only to a numeric
    thread id — checked before any execution record."""
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Can you start today?")
    app.fake.push({"reply": "Yes — starting within the hour.", "risks": []})
    _sync(app)
    ask = app._opps().get(oid_)["reply_ask"]
    assert "Exactly what will be sent:\nYes — starting within the hour." in app.rt.asks.get(ask).doc.sections["Details"]
    app._opps().update(oid_, fl_thread="501")                          # moved behind the approval
    out = app.decide(ask, "approved")["result"]
    assert "changed since you approved" in out and fake.posted == [] and not app.rt.asks.get(ask).execution
    new = app._opps().get(oid_)["reply_ask"]
    app._opps().update(oid_, fl_thread="5x")
    out = app.decide(new, "approved")["result"]                        # changed again → re-filed again
    newer = app._opps().get(oid_)["reply_ask"]
    with pytest.raises(Exception, match="thread id isn't a number"):
        app.decide(newer, "approved")
    assert fake.posted == [] and not app.rt.asks.get(newer).execution


def test_other_platforms_keep_copy_and_send(app, fake):
    _setup(app)
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Build an API", "qualified": True})
    app.opportunities_post({"action": "status", "id": o["id"], "status": "sent"})
    app.fake.push({"reply": "Thanks — yes.", "risks": []})
    app.opportunities_post({"action": "reply", "id": o["id"], "message": "Can you start Monday?"})
    assert "copy the text" in app.decide(app._opps().get(o["id"])["reply_ask"], "approved")["result"]
    assert fake.posted == []


def test_sync_reads_never_spend_a_write_grant(app, fake):
    eid = _setup(app, approval="every_use")
    oid_ = _lead(app)
    app.rt.vault.grant(eid, "ravi", "sales", write=True)                # one act use (e.g. for a bid)
    out = _sync(app)
    assert "vault" in out["errors"] and not fake.reqs                    # a read needs its own approval
    assert any(k.endswith(":act") for k in app.rt.vault.get(eid)["once"])
    app.rt.vault.grant(eid, "ravi", "sales", write=False)
    out = _sync(app)
    assert out["checked"] == 1 and not out["errors"]
    assert app.rt.vault.get(eid)["once"] == ["sales:ravi:act"]           # the read spent the read grant only
    assert app._opps().get(oid_)["fl_synced_at"]


def test_scheduled_sync_requires_the_opt_in(app, fake):
    _setup(app)
    _lead(app)
    prof = app.rt.cfg.opportunities
    out = app.submit(fl.sync(app.rt, app._opps(), prof))                # the scheduler's call
    assert "opt-in" in out["skipped"] and not fake.reqs
    assert _sync(app)["checked"] == 1                                     # "Sync now" may
    app.opportunities_profile({"freelancer_auto": True})
    oid_ = app._opps().all()[0]["id"]
    _age(app, oid_)
    out = app.submit(fl.sync(app.rt, app._opps(), app.rt.cfg.opportunities))
    assert out["checked"] == 1


def test_sync_without_a_token_is_refused(app, fake):
    with pytest.raises(ValueError, match="token"):
        _sync(app)
    assert op.freelancer_post_message is fl.freelancer_post_message      # re-exported for compatibility


# -- audit third pass: bounded reads, pagination, locked merges, one sync at a time, settling an uncertain reply ------
def test_messages_page_until_the_last_seen_one_newest_first(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "first")
    app.fake.push({"reply": "ok", "risks": []})
    _sync(app)
    app.rt.asks.decide(app._opps().get(oid_)["reply_ask"], "rejected", by="Maria", note="later")
    for i in range(2, 252):                                              # 250 new messages: 3 pages
        fake.say("77", i, f"msg {i}")
    _age(app, oid_)
    app.fake.push({"reply": "ok", "risks": []})
    out = _sync(app)
    assert out["messages"] == 250 and out["requests"] == 4 + 3
    th = app._opps().get(oid_)["thread"]
    assert len(th) == fl.THREAD_KEEP and th[-1]["text"] == "msg 251"
    app.rt.asks.decide(app._opps().get(oid_)["reply_ask"], "rejected", by="Maria", note="later")
    fake.say("77", 252, "one more")
    _age(app, oid_)
    app.fake.push({"reply": "ok", "risks": []})
    out = _sync(app)
    assert out["messages"] == 1 and out["requests"] == 4 + 1               # stops at the first page (seen ids)


def test_messages_oldest_first_continue_from_the_remembered_offset(app, fake):
    _setup(app)
    fake.newest_first = False
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    for i in range(1, 151):
        fake.say("77", i, f"msg {i}", me=True)
    out = _sync(app)
    assert out["requests"] == 4 + 2 and app._opps().get(oid_)["fl_offsets"] == {"500": 100}
    fake.say("77", 151, "new from the client")
    _age(app, oid_)
    app.fake.push({"reply": "ok", "risks": []})
    out = _sync(app)
    assert out["messages"] == 1 and out["requests"] == 4 + 1
    assert app._opps().get(oid_)["thread"][-1]["text"] == "new from the client"


def test_sync_merges_into_the_current_lead_not_a_stale_snapshot(app, fake, monkeypatch):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Hello?")
    real = fl.freelancer_threads

    def threads_and_a_concurrent_write(*a, **kw):                        # e.g. a reply sent while the sync reads
        app._opps().update_with(oid_, lambda cur: {"thread": list(cur.get("thread") or []) + [
            {"id": "777", "from": "you", "text": "sent meanwhile", "at": 1}], "fl_seen": ["777"]})
        return real(*a, **kw)
    monkeypatch.setattr(fl, "freelancer_threads", threads_and_a_concurrent_write)
    app.fake.push({"reply": "Hi!", "risks": []})
    _sync(app)
    lead = app._opps().get(oid_)
    assert [m["text"] for m in lead["thread"]][:2] == ["sent meanwhile", "Hello?"] and "777" in lead["fl_seen"]


def test_only_one_sync_runs_at_a_time(app, fake):
    _setup(app)
    _lead(app)
    assert fl._SYNC_LOCK.acquire(blocking=False)
    try:
        out = _sync(app)
        assert out["skipped"] == "a sync is already running" and not fake.reqs
    finally:
        fl._SYNC_LOCK.release()
    assert _sync(app)["checked"] == 1


def test_freelancer_reads_are_bounded_in_time_size_and_depth():
    class Slow:
        def read1(self, n):
            time.sleep(0.01)
            return b" "
    with pytest.raises(fl.FreelancerError, match="in time"):
        fl._get("t", "/x/", opener=lambda req, timeout: Slow(), timeout=0.1)

    class Deep:
        def read(self, n=-1):
            return b"[" * 1_000_000 + b"]" * 1_000_000
    with pytest.raises(fl.FreelancerError, match="nested"):
        fl._get("t", "/x/", opener=lambda req, timeout: Deep())

    class Big:
        def read1(self, n):
            return b"x" * n
    with pytest.raises(fl.FreelancerError, match="too large"):
        fl._get("t", "/x/", opener=lambda req, timeout: Big())


def test_uncertain_reply_can_be_settled_and_auto_drafting_resumes(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Hello?")
    app.fake.push({"reply": "Hi there!", "risks": []})
    _sync(app)
    ask = app._opps().get(oid_)["reply_ask"]
    fake.fail_post = True
    with pytest.raises(Exception, match="uncertain"):
        app.decide(ask, "approved")
    shown = next(o for o in app.opportunities_state()["items"] if o["id"] == oid_)
    assert shown["reply_execution"] == "uncertain"
    fake.say("77", 2, "Still there?")                                   # blocked while the reply is uncertain
    _age(app, oid_)
    assert _sync(app)["drafts"] == 0
    with pytest.raises(PermissionError):
        app.opportunities_post({"action": "outcome", "id": oid_, "what": "reply", "sent": True},
                               {"name": "Tom", "role": "admin"})
    app.opportunities_post({"action": "outcome", "id": oid_, "what": "reply", "sent": True})
    a = app.rt.asks.get(ask)
    assert a.status == "approved" and a.execution["status"] == "reconciled" and fake.posted == []
    lead = app._opps().get(oid_)
    assert lead["thread"][-1]["from"] == "you" and lead["thread"][-1]["text"] == "Hi there!"
    assert lead["status"] == "conversation"
    with pytest.raises(ValueError, match="No uncertain reply"):
        app.opportunities_post({"action": "outcome", "id": oid_, "what": "reply", "sent": False})
    # the manually sent reply coming back from the API takes its id instead of being added twice
    fake.messages.append({"id": 8001, "thread_id": 500, "from_user": ME, "message": "Hi there!",
                          "time_created": int(time.time())})
    fake.say("77", 3, "Great, when can you start?")
    _age(app, oid_)
    app.fake.push({"reply": "Tomorrow.", "risks": []})
    out = _sync(app)
    assert out["drafts"] == 1                                            # unblocked
    th = app._opps().get(oid_)["thread"]
    assert [m["text"] for m in th].count("Hi there!") == 1 and any(m.get("id") == "8001" for m in th)


def test_uncertain_reply_settled_as_not_sent(app, fake):
    _setup(app)
    oid_ = _lead(app)
    fake.threads["77"] = "500"
    fake.say("77", 1, "Hello?")
    app.fake.push({"reply": "Hi there!", "risks": []})
    _sync(app)
    ask = app._opps().get(oid_)["reply_ask"]
    fake.fail_post = True
    with pytest.raises(Exception):
        app.decide(ask, "approved")
    app.opportunities_post({"action": "outcome", "id": oid_, "what": "reply", "sent": False})
    assert app.rt.asks.get(ask).status == "rejected"
    assert all(m["from"] == "client" for m in app._opps().get(oid_)["thread"])
    app.fake.push({"reply": "Hello — yes.", "risks": []})                # a manual re-draft is allowed again
    app.opportunities_post({"action": "reply", "id": oid_, "message": "Hello?"})


def test_scheduled_hunt_is_capped_and_never_holds_the_tick(app, monkeypatch):
    import asyncio

    from james_monitoring import scheduler as sch

    async def forever(*a, **kw):
        await asyncio.sleep(30)
    monkeypatch.setattr(op, "hunt", forever)
    monkeypatch.setattr(fl, "sync", forever)
    s = sch.Scheduler(app.rt)
    monkeypatch.setattr(sch, "HUNT_CAP", 0.1)
    t0 = time.monotonic()
    app.submit(s._hunt())
    assert time.monotonic() - t0 < 3                                     # both stopped at the cap
    monkeypatch.setattr(sch, "HUNT_CAP", 60)
    monkeypatch.setattr(sch, "due_jobs", lambda *a, **kw: ["hunt"])
    s._first = False

    async def tick():
        t = time.monotonic()
        done = await s.run_once()
        took = time.monotonic() - t
        for task in list(app.rt._bg):
            task.cancel()
        await asyncio.gather(*list(app.rt._bg), return_exceptions=True)
        return done, took
    done, took = app.submit(tick())
    assert done == ["hunt"] and took < 2
