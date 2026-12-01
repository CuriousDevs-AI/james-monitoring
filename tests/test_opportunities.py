"""Opportunities: legal feeds, Freelancer.com API (approved bids only), scoring, proposals/replies as Inbox
approvals, daily cap, tracker-only platforms, and won → project start request."""
import json

import pytest

from james_monitoring import opportunities as op
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.server import App


def fake_get(url, timeout=20):
    if "remoteok" in url:
        return [{"legal": "x"}, {"id": 1, "position": "Python dev for Django API", "company": "Acme",
                                 "tags": ["python"], "description": "<p>Build an <b>API</b></p>", "url": "https://remoteok.com/1"},
                {"id": 2, "position": "Sales rep", "company": "B", "tags": [], "description": "cold calls", "url": "u"}]
    if "remotive" in url:
        return {"jobs": [{"id": 9, "title": "React developer", "company_name": "C", "url": "https://remotive.com/9",
                          "description": "SPA", "tags": ["react"], "salary": "$80k"}]}
    if "himalayas" in url:
        return {"jobs": [{"guid": "g1", "title": "Python engineer", "companyName": "D", "applicationLink": "https://h/1",
                          "excerpt": "python backend", "categories": ["Engineering"]}]}
    if "search_by_date" in url:
        return {"hits": [{"objectID": "100", "title": "Ask HN: Who is hiring? (December 2026)"}]}
    if "story_100" in url:
        return {"hits": [{"objectID": "200", "comment_text": "Globex | Python | Remote | building APIs"}]}
    raise AssertionError(url)


def test_feeds_normalise_and_filter():
    rows = op.fetch_feed("remoteok", ["python"], get=fake_get)
    assert [r["title"] for r in rows] == ["Python dev for Django API"]
    assert rows[0]["description"] == "Build an API" and rows[0]["id"].startswith("O-")
    assert op.fetch_feed("remotive", ["react"], get=fake_get)[0]["client"] == "C"
    assert op.fetch_feed("himalayas", ["python"], get=fake_get)[0]["url"] == "https://h/1"
    hn = op.fetch_feed("hn", ["python"], get=fake_get)
    assert hn[0]["url"].endswith("item?id=200") and hn[0]["client"] == "Globex"
    with pytest.raises(op.OppError):
        op.fetch_feed("upwork", [], get=fake_get)                 # no scraping marketplaces


class _R:
    def __init__(self, body):
        self.body = body

    def read(self, n=-1):
        return json.dumps(self.body).encode()


def test_freelancer_api_shapes():
    seen = []

    def opener(req, timeout=30):
        seen.append(req)
        if "/projects/active" in req.full_url:
            return _R({"result": {"projects": [{"id": 77, "title": "Fix my WordPress site", "seo_url": "x/fix",
                                                "description": "plugin broken", "budget": {"minimum": 30, "maximum": 250},
                                                "currency": {"code": "USD"}, "jobs": [{"name": "WordPress"}]}]}})
        if "/users/0.1/self" in req.full_url:
            return _R({"result": {"id": 5}})
        return _R({"result": {"id": 999}})
    rows = op.freelancer_search("tok", ["wordpress"], opener=opener)
    assert rows[0]["budget"] == "30–250 USD" and rows[0]["ext"] == "77"
    assert seen[0].get_header("Freelancer-oauth-v1") == "tok"
    op.freelancer_bid("tok", "77", op.freelancer_self_id("tok", opener=opener), 200, 5, "Hi", opener=opener)
    body = json.loads(seen[-1].data)
    assert body == {"project_id": 77, "bidder_id": 5, "amount": 200.0, "period": 5, "milestone_percentage": 100,
                    "description": "Hi"}


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.scheduler.due_jobs", lambda cfg, state, at: [])
    monkeypatch.setattr(op, "fetch_feed", lambda src, kw, limit=40, get=None: _orig_fetch(src, kw, limit, fake_get))
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Ravi", role="Business developer", token="")
    a.load()
    a.fake = shared
    a.rt.llm = shared
    a.opportunities_profile({"enabled": True, "headline": "Python/Django APIs", "skills": ["python", "django"],
                             "keywords": ["python"], "exclude": ["unpaid"], "rate": "$60/h",
                             "sources": ["remoteok", "hn"], "hunter": "ravi", "daily_proposals": 1,
                             "portfolio": "Built a billing API for a 20-person SaaS"})
    yield a
    a.close()


_orig_fetch = op.fetch_feed


def test_hunt_scores_and_qualifies(app):
    app.fake.push({"scores": [{"id": op.oid("remoteok", "1"), "score": 82, "why": "Django API, clear scope"},
                              {"id": op.oid("hn", "200"), "score": 70, "why": "Python", "red_flags": ["vague"]}]})
    out = app.opportunities_post({"action": "hunt"})
    assert out["new"] == 2 and out["scored"] == 2
    items = {o["id"]: o for o in app.opportunities_state()["items"]}
    assert items[op.oid("remoteok", "1")]["status"] == "qualified"
    assert items[op.oid("hn", "200")]["status"] == "skipped"            # red flag → not qualified
    assert app.opportunities_post({"action": "hunt"})["new"] == 0        # dedup


def test_proposal_needs_approval_cap_and_copy_send(app):
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Build a Django API",
                                "url": "https://www.upwork.com/jobs/~1", "description": "REST API", "qualified": True})
    app.fake.push({"proposal": "You need a clean REST API. Plan: 1) models 2) endpoints 3) tests. " * 2,
                   "price": "$900 fixed", "amount": 900, "days": 6, "questions": ["Auth?"], "risks": []})
    d = app.opportunities_post({"action": "draft", "id": o["id"]})
    assert d["status"] == "proposal_pending" and d["amount"] == 900
    ask = next(a for a in app.rt.asks.pending() if a.kind == "proposal")
    with pytest.raises(Exception, match="console"):                       # never decided from chat channels
        app.submit(app.rt.decide_ask(ask.id, "approved", by="Maria", via="telegram"))
    o2 = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Another", "qualified": True})
    with pytest.raises(ValueError, match="limit"):
        app.opportunities_post({"action": "draft", "id": o2["id"]})       # daily cap = 1
    assert "copy the text" in app.decide(ask.id, "approved")["result"]   # Upwork: assisted, founder sends
    assert app._opps().get(o["id"])["status"] == "approved"
    app.opportunities_post({"action": "status", "id": o["id"], "status": "sent"})
    assert app._opps().get(o["id"])["status"] == "sent"


def test_tracker_platforms_never_get_ai_content(app):
    o = app.opportunities_post({"action": "add", "platform": "handshake_ai", "title": "Eval task batch"})
    with pytest.raises(ValueError, match="forbids outside AI"):
        app.opportunities_post({"action": "draft", "id": o["id"]})


def test_freelancer_bid_goes_through_api_once(app, monkeypatch):
    app.project_save({"name": "Sales"})
    eid = app.vault_post({"platform": "Freelancer.com", "kind": "token", "mode": "act", "approval": "first_use",
                          "projects": ["sales"], "agents": ["ravi"], "secret": "fl_tok"})["id"]
    app.opportunities_profile({"freelancer_entry": eid})
    o = app.opportunities_post({"action": "add", "platform": "freelancer", "title": "Fix WP", "url": "https://www.freelancer.com/projects/x/77",
                                "qualified": True})
    app._opps().update(o["id"], ext="77")
    app.fake.push({"proposal": "I can fix the broken plugin today: diagnose, patch, test on staging. " * 2,
                   "price": "$150", "amount": 150, "days": 2})
    app.opportunities_post({"action": "draft", "id": o["id"]})
    ask = next(a for a in app.rt.asks.pending() if a.kind == "proposal")
    app.rt.vault.grant(eid, "ravi", "sales")                               # credential use approved earlier
    calls = []
    monkeypatch.setattr(op, "freelancer_self_id", lambda tok, opener=None: 5)
    monkeypatch.setattr(op, "freelancer_bid", lambda *a, **k: calls.append(a) or {"result": {"id": 1}})
    assert "bid sent" in app.decide(ask.id, "approved")["result"]
    assert calls[0][0] == "fl_tok" and calls[0][1] == "77" and app._opps().get(o["id"])["status"] == "sent"
    with pytest.raises(Exception):
        app.decide(ask.id, "approved")                                     # never twice


def test_won_lead_becomes_a_project_start_request(app, monkeypatch):
    import subprocess

    def fake_prepare(base, pid, repo, owner=""):
        d = base / "repos" / pid
        d.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "-q", str(d)], check=True)
        return str(d)
    monkeypatch.setattr("james_monitoring.project_setup.prepare_repo", fake_prepare)
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Landing page for a bakery",
                                "description": "One page, menu and contact form", "qualified": True})
    app.fake.push({"name": "Bakery landing page", "outcome": "A live one-page site", "deliverables": "index.html",
                   "why": "", "scope": "", "deadlines": "", "inputs": "", "access": "", "rules": "",
                   "stakeholders": "", "constraints": ""})
    app.fake.push({"lead": "ravi", "roles": [{"role": "Builder", "why": "builds it", "member": "ravi"}]})
    app.opportunities_post({"action": "status", "id": o["id"], "status": "sent"})
    r = app.opportunities_post({"action": "won", "id": o["id"]})
    assert app.rt.cfg.projects[r["project"]].status == "proposed"
    assert app.rt.asks.get(r["ask"]).kind == "start_project"
    assert app._opps().get(o["id"])["status"] == "won"


# -- audit second pass (batch O) -------------------------------------------------------------------------------
PROPOSAL = "I can fix the broken plugin today: diagnose, patch, test on staging. " * 2


def _freelancer_lead(app, approval="first_use", days=2):
    if "sales" not in app.rt.cfg.projects:
        app.project_save({"name": "Sales"})
    eid = app.vault_post({"platform": "Freelancer.com", "kind": "token", "mode": "act", "approval": approval,
                          "projects": ["sales"], "agents": ["ravi"], "secret": "fl_tok"})["id"]
    app.opportunities_profile({"freelancer_entry": eid, "sources": ["remoteok", "freelancer"]})
    o = app.opportunities_post({"action": "add", "platform": "freelancer", "title": "Fix WP",
                                "url": "https://www.freelancer.com/projects/x/77", "qualified": True})
    app._opps().update(o["id"], ext="77")
    app.fake.push({"proposal": PROPOSAL, "price": "$150", "amount": 150, "days": days})
    app.opportunities_post({"action": "draft", "id": o["id"]})
    ask = next(a for a in app.rt.asks.pending() if a.kind == "proposal")
    return eid, o["id"], ask


def _bid_spy(monkeypatch, fail=False):
    calls = []

    def bid(*a, **k):
        calls.append(a)
        if fail:
            raise TimeoutError("read timed out")
        return {"result": {"id": 1}}
    monkeypatch.setattr(op, "freelancer_self_id", lambda tok, opener=None: 5)
    monkeypatch.setattr(op, "freelancer_bid", bid)
    return calls


def _draft(app, title="Build an API"):
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": title, "qualified": True})
    app.fake.push({"proposal": PROPOSAL, "amount": 900, "days": 6})
    app.opportunities_post({"action": "draft", "id": o["id"]})
    return o["id"], app._opps().get(o["id"])["ask"]


def test_bid_under_every_use_waits_on_the_vault_and_reads_never_spend_the_grant(app, monkeypatch):
    """2.1: no execution/uncertainty while the Vault waits; a hunt's read can't spend the bid's grant."""
    eid, oid_, ask = _freelancer_lead(app, approval="every_use")
    calls = _bid_spy(monkeypatch)
    out = app.decide(ask.id, "approved")["result"]
    assert "waiting on the vault request" in out and not calls
    a = app.rt.asks.get(ask.id)
    assert a.status == "pending" and not a.execution and not app.rt.asks.unresolved_executions()
    vask = next(x for x in app.rt.asks.pending() if x.kind == "vault_use")
    assert vask.id in out and (vask.doc.meta.get("payload") or {}).get("write") is True
    app.decide(vask.id, "approved")                                         # one act use granted
    searched = []
    monkeypatch.setattr(op, "freelancer_search", lambda tok, kw, limit=30, opener=None: searched.append(tok) or [])
    res = app.opportunities_post({"action": "hunt"})                       # manual hunt reads Freelancer.com…
    assert not searched and "freelancer" in res["errors"]                  # …needs its own read approval
    assert any(k.endswith(":act") for k in app.rt.vault.get(eid)["once"])   # the bid's grant is untouched
    assert "bid sent" in app.decide(ask.id, "approved")["result"] and len(calls) == 1
    assert app.rt.vault.get(eid)["once"] == []


def test_failed_bid_is_uncertain_and_the_lead_has_a_way_out(app, monkeypatch):
    """2.1 + 2.23: only a started bid is uncertain; the founder settles it from the lead."""
    _, oid_, ask = _freelancer_lead(app)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    _bid_spy(monkeypatch, fail=True)
    with pytest.raises(Exception, match="uncertain"):
        app.decide(ask.id, "approved")
    assert app.rt.asks.get(ask.id).execution["status"] == "uncertain"
    lead = next(o for o in app.opportunities_state()["items"] if o["id"] == oid_)
    assert lead["ask_execution"] == "uncertain"
    with pytest.raises(ValueError, match="uncertain"):
        app.opportunities_post({"action": "withdraw", "id": oid_})          # can't hide an uncertain send
    with pytest.raises(PermissionError):
        app.opportunities_post({"action": "outcome", "id": oid_, "sent": False}, {"name": "Tom", "role": "admin"})
    app.opportunities_post({"action": "outcome", "id": oid_, "sent": False})
    assert app._opps().get(oid_)["status"] == "qualified"
    a = app.rt.asks.get(ask.id)
    assert a.execution["status"] == "reconciled" and a.status == "rejected"


def test_uncertain_bid_sent_manually_moves_the_lead_to_sent(app, monkeypatch):
    _, oid_, ask = _freelancer_lead(app)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    _bid_spy(monkeypatch, fail=True)
    with pytest.raises(Exception, match="uncertain"):
        app.decide(ask.id, "approved")
    app.opportunities_post({"action": "outcome", "id": oid_, "sent": True})
    assert app._opps().get(oid_)["status"] == "sent" and app.rt.asks.get(ask.id).status == "approved"


def test_withdraw_rejects_the_pending_proposal(app):
    oid_, ask = _draft(app)
    assert app.opportunities_post({"action": "withdraw", "id": oid_})["status"] == "qualified"
    assert app.rt.asks.get(ask).status == "rejected"


def test_bid_terms_are_validated_and_days_editable(app, monkeypatch):
    """2.18"""
    _, oid_, ask = _freelancer_lead(app, days=0)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    calls = _bid_spy(monkeypatch)
    with pytest.raises(Exception, match="1–365 days"):
        app.decide(ask.id, "approved")
    assert not calls and not app.rt.asks.get(ask.id).execution
    with pytest.raises(ValueError, match="365"):
        app.opportunities_post({"action": "edit", "id": oid_, "days": 400})
    app.opportunities_post({"action": "edit", "id": oid_, "days": 4, "amount": 120})
    assert app.rt.asks.get(ask.id).status == "rejected"                     # the edit re-filed the request
    new = app._opps().get(oid_)["ask"]
    assert new != ask.id and "Timeline: 4 days" in app.rt.asks.get(new).doc.sections["Details"]
    assert "bid sent" in app.decide(new, "approved")["result"]
    assert calls[0][3:5] == (120.0, 4)


def test_proposal_approval_is_tied_to_the_lead(app):
    """2.5: a stale ask can't be approved; no second draft; scoring never overwrites a proposal."""
    oid_, ask = _draft(app)
    with pytest.raises(ValueError, match="in progress or done"):           # no second draft over it
        app.opportunities_post({"action": "draft", "id": oid_})
    app.fake.push({"scores": [{"id": oid_, "score": 10, "why": "meh"}]})
    assert app.submit(op.score(app.rt, app._opps(), app.rt.cfg.opportunities, [oid_]))[0] == 0
    assert app._opps().get(oid_)["status"] == "proposal_pending"
    app._opps().update(oid_, ask="ASK-999")                                # a newer draft owns the lead
    out = app.decide(ask, "approved")["result"]
    assert "stale" in out and app.rt.asks.get(ask).status == "rejected"
    assert app._opps().get(oid_)["status"] == "proposal_pending"           # untouched


def test_status_change_rejects_the_pending_ask(app):
    oid_, ask = _draft(app)
    app.opportunities_post({"action": "status", "id": oid_, "status": "lost", "note": "client hired someone"})
    assert app.rt.asks.get(ask).status == "rejected"
    with pytest.raises(Exception, match="already rejected"):
        app.decide(ask, "approved")


def test_failed_draft_restores_the_lead(app):
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Build an API", "qualified": True})
    app.fake.push({"proposal": "too short"})
    with pytest.raises(ValueError, match="empty"):
        app.opportunities_post({"action": "draft", "id": o["id"]})
    assert app._opps().get(o["id"])["status"] == "qualified"


def test_reply_ask_is_tied_to_the_lead(app):
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Build an API", "qualified": True})
    app.opportunities_post({"action": "status", "id": o["id"], "status": "sent"})
    app.fake.push({"reply": "Thanks — yes, I can start Monday.", "risks": []})
    app.opportunities_post({"action": "reply", "id": o["id"], "message": "Can you start Monday?"})
    ask = app._opps().get(o["id"])["reply_ask"]
    with pytest.raises(ValueError, match="pending reply"):
        app.opportunities_post({"action": "reply", "id": o["id"], "message": "Hello?"})
    app.opportunities_post({"action": "status", "id": o["id"], "status": "lost", "note": "gone quiet"})
    assert app.rt.asks.get(ask).status == "rejected"


def test_rejecting_works_when_the_lead_is_gone(app):
    """2.17"""
    oid_, ask = _draft(app)
    store = app._opps()
    d = store._read()
    d["items"].pop(oid_)
    store._write(d)
    assert "rejected" in app.decide(ask, "rejected", "not needed")["result"]
    assert app.rt.asks.get(ask).status == "rejected"


def test_freelancer_entry_is_system_only(app):
    """2.20: agents can't reach the bid token through call_api."""
    from james_monitoring.vault import VaultError
    eid, _, _ = _freelancer_lead(app)
    app.rt.vault.grant(eid, "ravi", "sales")
    assert app.rt.vault.get(eid)["system"] == "opportunities"
    assert not app.rt.vault.for_member("ravi", "sales")
    with pytest.raises(VaultError, match="reserved"):
        app.rt.vault_use("ravi", "sales", eid, "POST /bids", write=True)
    assert app.rt.vault_use("ravi", "sales", eid, "bid", write=True, system=True) == "fl_tok"
    app.opportunities_profile({"freelancer_entry": ""})
    assert "system" not in app.rt.vault.get(eid)


def test_scheduled_hunts_skip_the_freelancer_api_unless_opted_in(app, monkeypatch):
    """2.22"""
    eid, _, _ = _freelancer_lead(app)
    app.rt.vault.grant(eid, "ravi", "sales")
    searched = []
    monkeypatch.setattr(op, "freelancer_search", lambda tok, kw, limit=30, opener=None: searched.append(tok) or [])
    prof = app.rt.cfg.opportunities
    assert prof.freelancer_auto is False
    app.submit(op.hunt(app.rt, app._opps(), prof))                       # the scheduler's call
    assert not searched
    app.opportunities_post({"action": "hunt"})                            # "Hunt now"
    assert searched == ["fl_tok"]
    app.opportunities_profile({"freelancer_auto": True, "every_hours": 1})
    prof = app.rt.cfg.opportunities
    assert prof.freelancer_auto is True and prof.every_hours == 6        # feeds: never more often than 6h
    app.submit(op.hunt(app.rt, app._opps(), prof))
    assert len(searched) == 2


def test_won_runs_once(app):
    """2.25"""
    import time
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Bakery site", "qualified": True})
    app.opportunities_post({"action": "status", "id": o["id"], "status": "sent"})
    app.fake.push("not json at all")                                      # the brief call fails
    with pytest.raises(Exception):
        app.opportunities_post({"action": "won", "id": o["id"]})
    assert not app._opps().get(o["id"]).get("starting")                   # marker cleared on failure
    app._opps().update(o["id"], starting=int(time.time()))
    with pytest.raises(ValueError, match="already being started"):
        app.opportunities_post({"action": "won", "id": o["id"]})
    app._opps().update(o["id"], starting=0, status="won", project="bakery")
    with pytest.raises(ValueError, match="already won"):
        app.opportunities_post({"action": "won", "id": o["id"]})


def test_ingest_drops_non_http_links_and_hunt_without_hunter(app, monkeypatch):
    def get(url, timeout=20):
        return [{}, {"id": 3, "position": "Python API", "company": "Evil", "tags": [], "description": "python",
                     "url": "javascript:alert(1)"}]
    assert _orig_fetch("remoteok", ["python"], get=get)[0]["url"] == ""
    with pytest.raises(ValueError, match="http"):
        app.opportunities_post({"action": "add", "title": "x", "url": "javascript:alert(1)"})
    monkeypatch.setattr(op, "hunter_of", lambda rt, p: None)
    res = app.submit(op.hunt(app.rt, app._opps(), app.rt.cfg.opportunities))
    assert res["new"] == 0 and "hunter" in res["errors"]


# -- audit third pass (batch X1) -------------------------------------------------------------------------------
ADMIN = {"name": "Tom", "role": "admin"}


def test_client_asks_are_owner_and_admin_only(app):
    """3.M2: proposals (client text, prices) aren't shown to members/viewers."""
    oid_, ask = _draft(app)
    a = app.rt.asks.get(ask)
    assert app.can_see_ask({"role": "owner"}, a) and app.can_see_ask(ADMIN, a)
    for role in ("member", "viewer"):
        user = {"name": "Kim", "role": role}
        assert not app.can_see_ask(user, a)
        assert ask not in [x["id"] for x in app.asks_list(user)]
        j = app._ask_json(a, user)
        assert j["details"] == "" and "payload" not in j and PROPOSAL[:20] not in json.dumps(j)
    assert PROPOSAL[:20] in app._ask_json(a, ADMIN)["details"]


def test_won_is_owner_only_and_only_after_the_proposal_went_out(app):
    """3.M3"""
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Bakery site", "qualified": True})
    with pytest.raises(PermissionError):
        app.opportunities_post({"action": "won", "id": o["id"]}, ADMIN)
    with pytest.raises(ValueError, match="only after your proposal went out"):
        app.opportunities_post({"action": "won", "id": o["id"]})
    assert app._opps().get(o["id"])["status"] == "qualified" and not app._opps().get(o["id"]).get("starting")


def test_outcome_only_settles_an_uncertain_send(app, monkeypatch):
    """3.M3: `outcome` needs a proposal_pending/approved lead with an uncertain execution."""
    oid_, ask = _draft(app)
    with pytest.raises(ValueError, match="Nothing uncertain"):
        app.opportunities_post({"action": "outcome", "id": oid_, "sent": True})
    app.opportunities_post({"action": "withdraw", "id": oid_})
    app.opportunities_profile({"daily_proposals": 5})
    _, fl_oid, fl_ask = _freelancer_lead(app)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    _bid_spy(monkeypatch, fail=True)
    with pytest.raises(Exception, match="uncertain"):
        app.decide(fl_ask.id, "approved")
    app._opps().update(fl_oid, status="conversation")
    with pytest.raises(ValueError, match="Nothing uncertain"):
        app.opportunities_post({"action": "outcome", "id": fl_oid, "sent": True})
    app._opps().update(fl_oid, status="proposal_pending")
    app.opportunities_post({"action": "outcome", "id": fl_oid, "sent": True})
    assert app._opps().get(fl_oid)["status"] == "sent"


def test_freelancer_leads_need_a_numeric_project_id(app, monkeypatch):
    """3.L5"""
    with pytest.raises(ValueError, match="project id"):
        app.opportunities_post({"action": "add", "platform": "freelancer", "title": "WP"}, ADMIN)
    with pytest.raises(ValueError, match="is a number"):
        app.opportunities_post({"action": "add", "platform": "freelancer", "title": "WP", "project_id": "x1"},
                               ADMIN)
    o = app.opportunities_post({"action": "add", "platform": "freelancer", "title": "WP",
                                "url": "https://www.freelancer.com/projects/php/fix-it/4242"}, ADMIN)
    assert o["ext"] == "4242" and o["id"] == op.oid("freelancer", "4242")
    _, oid_, ask = _freelancer_lead(app)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    calls = _bid_spy(monkeypatch)
    app._opps().update(oid_, ext="77; DROP")
    with pytest.raises(Exception, match="numeric Freelancer.com project id"):
        app.decide(ask.id, "approved")
    assert not calls and not app.rt.asks.get(ask.id).execution


def test_bid_is_refused_when_the_lead_changed_after_the_request(app, monkeypatch):
    """3.C2: the bid sends only the amount/days/text the approval showed."""
    _, oid_, ask = _freelancer_lead(app)
    app.rt.vault.grant(app.rt.cfg.opportunities.freelancer_entry, "ravi", "sales")
    calls = _bid_spy(monkeypatch)
    app._opps().update(oid_, amount=5000)
    out = app.decide(ask.id, "approved")["result"]
    assert "changed since you approved" in out and not calls and not app.rt.asks.get(ask.id).execution
    new = app._opps().get(oid_)["ask"]
    assert "Amount: 5000" in app.rt.asks.get(new).doc.sections["Details"]
    assert "bid sent" in app.decide(new, "approved")["result"] and calls[0][3] == 5000.0


def test_freelancer_calls_use_the_pinned_opener_without_redirects(monkeypatch):
    """3.H3: no environment proxies, redirects never followed (the OAuth header never leaves freelancer.com)."""
    from james_monitoring.connectors import freelancer as fl
    from james_monitoring.tools import web
    seen = []

    def fake_open(req, blocked, timeout=20, follow_redirects=True):
        seen.append((req.full_url, follow_redirects))
        return _R({"result": {"id": 5}})
    monkeypatch.setattr(web, "_open", fake_open)
    assert fl.urlopen is fl._pinned_open
    assert fl.freelancer_self_id("tok") == 5
    fl.freelancer_bid("tok", "77", 5, 100, 3, "Hi")
    assert seen and all(f is False for _, f in seen) and seen[0][0].startswith(fl.FL_API)
