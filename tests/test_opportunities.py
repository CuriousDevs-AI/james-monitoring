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
    o = app.opportunities_post({"action": "add", "platform": "freelancer", "title": "Fix WP", "url": "77",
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
    r = app.opportunities_post({"action": "won", "id": o["id"]})
    assert app.rt.cfg.projects[r["project"]].status == "proposed"
    assert app.rt.asks.get(r["ask"]).kind == "start_project"
    assert app._opps().get(o["id"])["status"] == "won"
