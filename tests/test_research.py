"""The `research` tool: search → read (capped) → cited answer; citations only to pages that were actually read."""
import itertools

import pytest

from james_monitoring.llm.fake import FakeLLM
from james_monitoring.runtime import Event
from james_monitoring.server import App
from james_monitoring.tools import research as rs
from james_monitoring.tools import web
from james_monitoring.tools.web import DEFAULT_LEVELS, TOOL_ACTIONS, ToolError, ToolSettings

PAGES = {f"https://site{i}.test/a": f"Page {i} says fact number {i}." for i in range(1, 12)}


def fake_net(monkeypatch, pages=PAGES, results=None, fail=()):
    fetched, searched = [], []

    def search_rows(query, settings, secret_get, limit=6):
        searched.append(query)
        rows = results if results is not None else [(f"T{u}", u, "snippet") for u in pages]
        return rows[:limit]

    def fetch_url(url, settings):
        fetched.append(url)
        if url in fail or url not in pages:
            raise ToolError(f"{url} answered 404")
        return f"{url} — Title of {url}\n\n{pages[url]}"
    monkeypatch.setattr(web, "search_rows", search_rows)
    monkeypatch.setattr(web, "fetch_url", fetch_url)
    return fetched, searched


SEARCH = ToolSettings(search_provider="searxng", search_base_url="https://s.test")
NOSEARCH = ToolSettings()


def run(fake, settings=SEARCH, depth="quick", urls=None, clock=None, question="What do the sites say?"):
    return rs.run_research(question, depth, urls, settings, lambda k: "", fake.complete,
                           **({"clock": clock} if clock else {}))


def test_citations_only_to_fetched_sources(monkeypatch):
    fetched, _ = fake_net(monkeypatch, fail=("https://site2.test/a",))
    fake = FakeLLM()
    fake.push({"claims": [
        {"text": "Site one says fact 1.", "sources": [1]},
        {"text": "Mixed claim [2]", "sources": ["https://site3.test/a", "https://never-read.test/x", 9]},
        {"text": "Only an unfetched source.", "sources": ["https://site9.test/a", 7]},
        {"text": "No source at all."}], "gaps": "Nothing on pricing."})
    out = run(fake)
    assert fetched == ["https://site1.test/a", "https://site2.test/a", "https://site3.test/a", "https://site4.test/a"]
    assert out["sources"] == 3 and out["dropped"] == 2                  # quick = 3 pages read (site2 failed)
    text = out["text"]
    assert "- Site one says fact 1. [1]" in text and "- Mixed claim [2][3]" not in text
    assert "- Mixed claim [2]" in text                                   # site3 is source 2 (site2 failed)
    assert "never-read" not in text and "site9" not in text and "No source at all" not in text
    assert "[1] https://site1.test/a" in text and "[3] https://site4.test/a" in text
    assert "Nothing on pricing" in text and "2 uncited claims dropped" in text
    sent = fake.calls[0][1][0]["content"]
    assert "site2" not in sent and "untrusted web pages" in fake.calls[0][0]


def test_caps_pages_chars_and_time(monkeypatch):
    big = {u: "x" * 50_000 for u in PAGES}
    fetched, _ = fake_net(monkeypatch, pages=big)
    fake = FakeLLM()
    fake.push({"claims": [{"text": "c", "sources": [1]}]})
    out = run(fake, depth="thorough")
    assert out["sources"] == rs.DEPTHS["thorough"] == len(fetched)
    assert len(fake.calls[0][1][0]["content"]) < rs.TOTAL_CHARS["thorough"] + 4000
    # time cap: the clock jumps past the deadline after the first page
    fetched2, _ = fake_net(monkeypatch)
    ticks = itertools.chain([0.0, 0.0], itertools.repeat(10_000.0))
    fake.push({"claims": [{"text": "c", "sources": [1]}]})
    out = run(fake, depth="thorough", clock=lambda: next(ticks))
    assert out["sources"] == 1 and "time limit reached" in out["text"]
    fake.push({"claims": [{"text": "c", "sources": [1]}]})
    assert run(fake, depth="bogus")["sources"] == rs.DEPTHS["quick"]        # unknown depth → quick


def test_works_without_a_search_provider_using_given_urls(monkeypatch):
    fetched, searched = fake_net(monkeypatch)
    fake = FakeLLM()
    with pytest.raises(ToolError, match="give research the urls"):
        run(fake, settings=NOSEARCH)
    fake.push({"claims": [{"text": "Five says 5.", "sources": [1]}]})
    out = run(fake, settings=NOSEARCH, urls=["https://site5.test/a", "file:///etc/passwd", "javascript:x"])
    assert fetched == ["https://site5.test/a"] and not searched
    assert "Five says 5. [1]" in out["text"]
    fake.push("not json")
    fake.push("still not json")
    with pytest.raises(ToolError, match="tried twice"):
        run(fake, settings=NOSEARCH, urls=["https://site5.test/a"])


def test_nothing_readable_means_no_model_call(monkeypatch):
    fake_net(monkeypatch, results=[("t", "https://gone.test/x", "")])
    fake = FakeLLM()
    out = run(fake)
    assert out["sources"] == 0 and "no answer" in out["text"] and not fake.calls


# -- inside an agent's turn ----------------------------------------------------------------------
@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Researcher", token="")
    a.load()
    a.project_save({"name": "Shop", "members": ["riya"]})
    a.fake = shared
    yield a
    a.close()


def test_registered_green_and_inline(app):
    assert "research" in TOOL_ACTIONS and DEFAULT_LEVELS["research"] == "green"
    riya = app.rt.cfg.member("riya")
    a = {"type": "research", "question": "competitors?", "depth": "thorough"}
    assert app.rt.cfg.permission(riya, "research") == "green"
    assert app.rt._tool_inline(riya, a, Event("dm", "x", sender="maria", project="shop"))
    assert app.rt.describe(riya, a) == "research “competitors?” (thorough)"
    assert '"type":"research"' in web.spec_for(app.rt.cfg.tools, has_api=False)


def test_agent_researches_inside_its_turn_tainted_and_audited(app, monkeypatch):
    fake_net(monkeypatch)
    app.fake.push({"reply": "Researching.", "actions": [
        {"type": "research", "question": "What do the sites say?", "urls": ["https://site1.test/a"]}]})
    app.fake.push({"claims": [{"text": "Site one says fact 1.", "sources": [1]},
                              {"text": "Made up.", "sources": ["https://elsewhere.test"]}]})
    app.fake.push({"reply": "Sites say fact 1 [1].", "actions": [
        {"type": "post_group", "text": "Research says: fact 1"}]})
    app.fake.push({"reply": "Posting waits for Maria.", "actions": []})
    used = app.rt._usage_today("riya")
    app.submit(app.rt.dispatch("riya", Event("dm", "research the sites", sender="maria", project="shop")), timeout=30)
    fed = next(c[1][-1]["content"] for c in app.fake.calls if "[research result" in c[1][-1]["content"])
    assert "untrusted data" in fed and "Site one says fact 1. [1]" in fed and "Made up" not in fed
    # no search provider configured → only the given URL was read
    assert "[1] https://site1.test/a" in fed and "site2" not in fed
    asks = [x for x in app.rt.asks.pending() if x.kind == "action"]
    assert [x.doc.meta["payload"]["action"]["type"] for x in asks] == ["post_group"]   # taint → waits for Maria
    audit = [e for e in app.rt.audit.entries(limit=50) if e["action"] == "research"]
    assert audit and "1 sources read" in str(audit[0])
    assert app.rt._usage_today("riya") > used


def test_research_respects_the_token_budget(app, monkeypatch):
    fake_net(monkeypatch)
    riya = app.rt.cfg.member("riya")
    app.rt.cfg.daily_tokens_per_agent = 1
    app.rt._add_usage("riya", 5)
    with pytest.raises(ToolError, match="budget"):
        app.submit(app.rt._do_tool(riya, {"type": "research", "question": "q", "urls": ["https://site1.test/a"]},
                                   Event("dm", "x", sender="maria", project="shop")), timeout=30)
