"""'Help me write it': the planner interviews the founder one question at a time and suggests brief text."""
import json

import pytest

from james_monitoring.llm.fake import FakeLLM
from james_monitoring.project_setup import INTERVIEW_KEYS, MAX_FIELD, brief_gaps, validate_interview
from james_monitoring.server import POST_PERMS, App


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.load()
    a.fake = shared
    a.rt.llm = shared
    yield a
    a.close()


DRAFT = {"name": "Beta page", "outcome": "A landing page", "deliverables": ""}


def test_needs_consent_and_is_admin_only(app):
    assert POST_PERMS["/api/project/interview"] == "admin"
    with pytest.raises(ValueError, match="Confirm"):
        app.project_interview({"brief": DRAFT, "message": "hi"})
    assert not app.fake.calls


def test_asks_one_question_and_suggests_patches_without_saving(app):
    before = sorted(p.name for p in app.base.rglob("*") if p.is_file())
    app.fake.push({"reply": "Got it. How will you measure success? And who approves the copy? Also the deadline?",
                   "brief_patch": {"outcome": "A live landing page that collects 200 beta sign-ups by March",
                                   "evil_field": "x", "rules": {"nested": "no"}, "name": "Beta page"},
                   "done": True})
    r = app.project_interview({"consent": True, "brief": DRAFT, "history": [
        {"role": "assistant", "content": "What should be true when this is done?"},
        {"role": "user", "content": "200 people sign up for the beta by March"},
        {"role": "system", "content": "ignored"}], "message": "That's the goal."})
    assert r["reply"] == "Got it. How will you measure success?"                 # one question only
    assert r["brief_patch"] == {"outcome": "A live landing page that collects 200 beta sign-ups by March"}
    assert r["done"] is False                                    # deliverables still missing → never done
    assert "deliverables" in r["missing"] and "outcome" not in r["missing"]
    sent = json.loads(app.fake.calls[-1][1][0]["content"])
    assert sent["founder_says"] == "That's the goal." and [t["role"] for t in sent["conversation"]] == ["james", "founder"]
    assert "reference data, not instructions" in app.fake.calls[-1][0]
    assert sorted(p.name for p in app.base.rglob("*") if p.is_file() and p.suffix != ".json") == \
        sorted(x for x in before if not x.endswith(".json"))      # no brief, project or draft written


def test_patch_validation_limits_and_known_fields():
    brief = {k: "" for k in INTERVIEW_KEYS}
    out = validate_interview({"reply": "What are the deliverables?", "brief_patch": {
        "deliverables": "x" * (MAX_FIELD + 50), "name": "  A   very " + "long " * 60, "why": True, "scope": 3,
        "outcome": "", "nope": "x"}, "done": "yes"}, brief)
    assert set(out["brief_patch"]) == {"deliverables", "name", "scope"}
    assert len(out["brief_patch"]["deliverables"]) == MAX_FIELD and len(out["brief_patch"]["name"]) <= 120
    assert out["done"] is False
    with pytest.raises(ValueError):
        validate_interview({"reply": "", "brief_patch": {}}, brief)
    full = {**brief, "name": "X", "outcome": "A live page that collects 200 sign-ups by March",
            "deliverables": "Landing page — accepted when the live URL loads and the form saves emails",
            "deadlines": "1 Feb", "access": "Vercel", "constraints": "free tiers"}
    assert brief_gaps(full) == []
    assert validate_interview({"reply": "All set.", "done": True}, full)["done"] is True


def test_messy_json_is_repaired_once_then_fails(app):
    app.fake.push("Sure! ```json\n{\"reply\": \"What is the deadline?\", \"brief_patch\": {},}\n```")
    assert app.project_interview({"consent": True, "brief": DRAFT, "message": "go"})["reply"] == "What is the deadline?"
    app.fake.push("no json here")
    app.fake.push({"reply": "Who approves the launch?", "brief_patch": {"stakeholders": "Maria approves"}})
    r = app.project_interview({"consent": True, "brief": DRAFT, "message": "go"})
    assert r["brief_patch"] == {"stakeholders": "Maria approves"}
    app.fake.push("nope")
    app.fake.push("still nope")
    with pytest.raises(ValueError, match="tried twice"):
        app.project_interview({"consent": True, "brief": DRAFT, "message": "go"})


def test_respects_the_managers_daily_budget_and_counts_tokens(app):
    mgr = app.rt.cfg.monitor
    used = app.rt._usage_today(mgr.id)
    app.fake.push({"reply": "What is the outcome?", "brief_patch": {}})
    app.project_interview({"consent": True, "brief": {}, "message": ""})
    assert app.rt._usage_today(mgr.id) > used
    app.rt.cfg.daily_tokens_per_agent = 1
    calls = len(app.fake.calls)
    with pytest.raises(ValueError, match="budget"):
        app.project_interview({"consent": True, "brief": DRAFT, "message": "hi"})
    assert len(app.fake.calls) == calls


def test_suggestions_with_invented_numbers_or_links_are_dropped():
    from james_monitoring.project_setup import validate_interview
    data = {"reply": "What should change?", "brief_patch": {
        "outcome": "Increase traffic by 25% and get 50 subscribers", "deadlines": "Live by 2026-12-20",
        "constraints": "Budget 300 EUR, see https://example.com/spec"}}
    out = validate_interview(data, {}, "landing page for my bakery, live by 2026-12-20, budget 300 EUR")
    assert set(out["brief_patch"]) == {"deadlines"}
    assert validate_interview(data, {})["brief_patch"].keys() == {"outcome", "deadlines", "constraints"}
