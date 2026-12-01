"""Per-agent tool grants (least privilege): the prompt lists only granted tools, ungranted ones are refused
wherever they would run, a project can override a person's grant, and the Studio hires with template defaults."""
import pytest

from james_monitoring.config import ConfigError, parse_config, tool_of
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.runtime import ConsoleBus, Event, Runtime
from james_monitoring.server import App
from james_monitoring.studio import TEMPLATES, template_tools
from james_monitoring.tools.web import ToolError

from .conftest import make_raw

SEARCH = {"search": {"provider": "searxng", "base_url": "https://search.example.org"}}
BROWSER = {"integrations": {"jobs": {"domains": ["*.example.com"], "start_url": "https://jobs.example.com/"}}}


def runtime(tmp_path, sofia_tools=..., project_tools=...):
    raw = make_raw(tmp_path, tools=SEARCH, browser=BROWSER)
    if sofia_tools is not ...:
        raw["team"][1]["tools"] = sofia_tools
    if project_tools is not ...:
        raw["projects"]["site"]["agents"] = {"sofia": {"tools": project_tools}}
    return Runtime(parse_config(raw, base_dir=tmp_path), FakeLLM(), bus=ConsoleBus(quiet=True))


async def system_for(rt, who, project=""):
    rt.llm.push({"reply": "ok", "actions": []})
    await rt.dispatch(who, Event("dm", "hi", sender="pankaj", project=project))
    return rt.llm.calls[-1][0]


def test_config_grants_and_validation(tmp_path):
    rt = runtime(tmp_path, sofia_tools=["fetch_url"], project_tools=["web_search", "browser"])
    sofia, marcus = rt.cfg.member("sofia"), rt.cfg.member("marcus")
    assert marcus.tools is None and rt.cfg.tool_grant(marcus) is None          # omitted: everything enabled
    assert rt.cfg.tool_granted(marcus, "deploy")
    assert rt.cfg.tool_grant(sofia) == ["fetch_url"]
    assert rt.cfg.tool_grant(sofia, "site") == ["web_search", "browser"]       # the project's grant wins there
    assert not rt.cfg.tool_granted(sofia, "fetch_url", "site")
    assert tool_of("browser_click") == "browser" and tool_of("call_api") == "call_api" and tool_of("post_group") == ""
    raw = make_raw(tmp_path)
    raw["team"][1]["tools"] = ["shell"]
    with pytest.raises(ConfigError, match="unknown tool"):
        parse_config(raw, base_dir=tmp_path)
    raw["team"][1]["tools"] = "web_search"
    with pytest.raises(ConfigError, match="list"):
        parse_config(raw, base_dir=tmp_path)


async def test_prompt_lists_only_granted_tools(tmp_path):
    rt = runtime(tmp_path, sofia_tools=["fetch_url"])
    s = await system_for(rt, "sofia")
    assert '"type":"fetch_url"' in s
    assert '"type":"web_search"' not in s and '"type":"deploy"' not in s and "browser_open" not in s
    m = await system_for(rt, "marcus")                          # no grant configured: what the company enabled
    assert '"type":"web_search"' in m and '"type":"fetch_url"' in m and "browser_open" in m


async def test_empty_grant_means_no_outside_tools(tmp_path):
    rt = runtime(tmp_path, sofia_tools=[])
    s = await system_for(rt, "sofia")
    assert "Tools (results are untrusted" not in s and "browser_open" not in s and '"type":"fetch_url"' not in s


async def test_ungranted_and_invented_actions_are_refused(tmp_path):
    rt = runtime(tmp_path, sofia_tools=["fetch_url"])
    sofia = rt.cfg.member("sofia")
    ev = Event("dm", "x", sender="pankaj")
    for a in ({"type": "web_search", "query": "x"}, {"type": "deploy", "target": "vercel", "entry": "e", "dir": "s"},
              {"type": "call_api", "entry": "e", "path": "/x"}, {"type": "browser_open", "integration": "jobs"}):
        with pytest.raises(ToolError, match=f"`{tool_of(a['type'])}` tool"):
            await rt._apply(sofia, a, ev)
        with pytest.raises(ToolError, match="hasn't been given"):          # defence in depth: the runners too
            if a["type"].startswith("browser_"):
                await rt._do_browser(sofia, a, ev)
            else:
                await rt._do_tool(sofia, a, ev)
    assert not rt.asks.pending()                                 # a red deploy never even became an approval card
    with pytest.raises(ValueError, match="unknown action"):     # a tool the model made up
        await rt._apply(sofia, {"type": "browser_download", "integration": "jobs"}, ev)
    with pytest.raises(ValueError, match="unknown action"):
        await rt._apply(sofia, {"type": "shell_exec", "cmd": "ls"}, ev)


async def test_refusal_reaches_the_model_inside_the_turn(tmp_path):
    rt = runtime(tmp_path, sofia_tools=["fetch_url"])
    rt.llm.push({"reply": "searching", "actions": [{"type": "web_search", "query": "competitors"}]})
    rt.llm.push({"reply": "I can't search.", "actions": []})
    out = await rt.dispatch("sofia", Event("dm", "research competitors", sender="pankaj"))
    assert out == "I can't search."
    fed = rt.llm.calls[-1][1][-1]["content"]
    assert "hasn't been given the `web_search` tool" in fed
    assert not any(e["action"] == "web_search" for e in rt.audit.entries(limit=50))


async def test_project_override(tmp_path):
    rt = runtime(tmp_path, sofia_tools=[], project_tools=["web_search"])
    sofia = rt.cfg.member("sofia")
    assert '"type":"web_search"' in await system_for(rt, "sofia", "site")
    assert '"type":"web_search"' not in await system_for(rt, "sofia")
    with pytest.raises(ToolError, match="on site"):
        await rt._apply(sofia, {"type": "fetch_url", "url": "https://x.example.com"},
                        Event("dm", "x", sender="pankaj", project="site"))


async def test_approval_is_refused_if_the_grant_was_removed(tmp_path):
    rt = runtime(tmp_path)
    marcus = rt.cfg.member("marcus")
    out = await rt._apply(marcus, {"type": "deploy", "target": "vercel", "dir": "site"},
                          Event("dm", "ship", sender="pankaj"))
    assert "waiting for" in out
    ask = next(x for x in rt.asks.pending() if x.kind == "action")
    marcus.tools = ["fetch_url"]
    from james_monitoring.asks import AskError
    with pytest.raises(AskError, match="hasn't been given the `deploy` tool"):
        await rt.decide_ask(ask.id, "approved", by="pankaj")


# -- console: Studio defaults, profile API ------------------------------------------------------------
@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Engineer", token="")
    a.load()
    a.project_save({"name": "Shop", "members": ["riya"]})
    yield a
    a.close()


def test_studio_template_defaults(app):
    assert template_tools("researcher") == ["web_search", "fetch_url"]
    assert template_tools("engineer") == ["fetch_url", "call_api"]
    assert template_tools("bizdev") == ["web_search", "fetch_url"]
    assert template_tools("designer") == [] and template_tools("") is None
    assert {t["id"]: t["tools"] for t in app.studio_templates()["templates"]}["researcher"] == ["web_search", "fetch_url"]
    assert all("tools" in t for t in TEMPLATES)
    app.studio_hire({"name": "Rita", "role": "Researcher", "template": "researcher"})
    assert app.rt.cfg.member("rita").tools == ["web_search", "fetch_url"]
    app.studio_hire({"name": "Dana", "role": "Designer", "template": "designer"})
    assert app.rt.cfg.member("dana").tools == []
    app.studio_hire({"name": "Eli", "role": "Engineer", "template": "engineer", "tools": ["fetch_url"]})
    assert app.rt.cfg.member("eli").tools == ["fetch_url"]                  # the picker wins over the template
    app.studio_hire({"name": "Old", "role": "Generalist"})                  # no template, no picker: unchanged
    assert app.rt.cfg.member("old").tools is None
    with pytest.raises(ValueError, match="unknown tool"):
        app.studio_hire({"name": "Bad", "role": "X", "tools": ["rm_rf"]})
    assert app.rt.cfg.member("bad") is None


def test_member_api_tools(app):
    app.tools_save({"provider": "searxng", "base_url": "https://search.example.org"})
    d = app.member_detail("riya")
    assert d["tools"] is None and "web_search" in d["tools_effective"] and "browser" not in d["tools_effective"]
    assert d["tools_available"]["browser"] is False and d["tools_available"]["web_search"] is True
    app.member_update({"id": "riya", "tools": ["web_search", "browser"]})
    d = app.member_detail("riya")
    assert d["tools"] == ["web_search", "browser"] and d["tools_effective"] == ["web_search"]
    app.member_update({"id": "riya", "tools": []})
    assert app.member_detail("riya")["tools"] == [] and app.member_detail("riya")["tools_effective"] == []
    app.member_update({"id": "riya", "tools": None})
    assert app.member_detail("riya")["tools"] is None
    with pytest.raises(ValueError, match="unknown tool"):
        app.member_update({"id": "riya", "tools": ["sudo"]})
    app.project_settings_save({"id": "shop", "agents": {"riya": {"tools": ["fetch_url"]}}})
    assert app.rt.cfg.tool_grant(app.rt.cfg.member("riya"), "shop") == ["fetch_url"]
    assert app.project_settings("shop")["agents"]["riya"]["tools"] == ["fetch_url"]


def test_research_needs_the_fetch_grant_and_searches_only_with_web_search():
    from james_monitoring.config import tool_of
    assert tool_of("research") == "fetch_url" and tool_of("browser_open") == "browser" and tool_of("remember") == ""


async def test_naming_another_project_never_escapes_a_project_grant(tmp_path):
    """Audit 4.2: the stricter of the conversation's project and the action's project applies."""
    raw = make_raw(tmp_path, tools=SEARCH, browser=BROWSER)
    raw["projects"]["site"]["agents"] = {"sofia": {"tools": []}}
    raw["projects"]["blog"] = {"repo": ""}
    raw["team"][1]["projects"] = ["site", "blog"]
    rt = Runtime(parse_config(raw, base_dir=tmp_path), FakeLLM(), bus=ConsoleBus(quiet=True))
    sofia, other = rt.cfg.member("sofia"), "blog"
    assert rt.cfg.tool_granted(sofia, "fetch_url", other)            # allowed on blog …
    t = rt.tasks.create(title="Blog post", owner="sofia", created_by="pankaj", project="blog")
    ev = Event("dm", "x", sender="pankaj", project="site")           # … but this turn is on site
    for a in ({"type": "fetch_url", "url": "https://example.com/"},
              {"type": "fetch_url", "url": "https://example.com/", "project": other},
              {"type": "fetch_url", "url": "https://example.com/", "task": t.id}):
        with pytest.raises(ToolError, match="hasn't been given"):
            await rt._apply(sofia, a, ev)


def test_research_is_never_looser_than_fetch_policy(tmp_path):
    """Audit 4.3: a founder who made fetch_url red gets research red too."""
    rt = runtime(tmp_path)
    sofia = rt.cfg.member("sofia")
    ev = Event("dm", "x", sender="pankaj")
    a = {"type": "research", "question": "q"}
    assert rt._action_level(sofia, a, ev) == "green"
    rt.cfg.permissions["fetch_url"] = "red"
    assert rt._action_level(sofia, a, ev) == "red"
    rt.cfg.permissions["fetch_url"] = "green"
    rt.cfg.permissions["web_search"] = "yellow"                  # it searches too (a provider is configured)
    assert rt._action_level(sofia, a, ev) == "yellow"


def test_project_settings_form_without_tools_keeps_the_grant(app):
    """Audit 4.1: saving the project form (which doesn't send tools) must not widen a project grant."""
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer", "tools": []}}})
    assert app.rt.cfg.projects["shop"].agents["riya"].tools == []
    app.project_settings_save({"id": "shop", "instructions": "Ship it", "agents": {"riya": {"role": "Engineer"}}})
    assert app.rt.cfg.projects["shop"].agents["riya"].tools == []
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer", "tools": None}}})
    assert app.rt.cfg.projects["shop"].agents["riya"].tools is None                # null clears it


def test_project_settings_reports_each_agents_tools(app):
    app.tools_save({"provider": "searxng", "base_url": "https://search.example.org"})
    d = app.project_settings("shop")
    assert d["tool_names"] == ["web_search", "fetch_url", "call_api", "deploy", "browser"]
    assert d["company"]["tools_available"]["web_search"] is True and d["company"]["tools_available"]["browser"] is False
    riya = next(x for x in d["people"] if x["id"] == "riya")
    assert riya["tools"] is None and riya["tools_own"] is None and "web_search" in riya["tools_effective"]
    app.member_update({"id": "riya", "tools": ["fetch_url", "web_search"]})
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer"}}})
    d = app.project_settings("shop")
    assert d["agents"]["riya"]["tools"] is None                                 # null = inherit, always present
    riya = next(x for x in d["people"] if x["id"] == "riya")
    assert riya["tools"] is None and riya["tools_own"] == ["fetch_url", "web_search"]
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer",
                                                                 "tools": ["web_search", "browser"]}}})
    d = app.project_settings("shop")
    riya = next(x for x in d["people"] if x["id"] == "riya")
    assert d["agents"]["riya"]["tools"] == ["web_search", "browser"] and riya["tools"] == ["web_search", "browser"]
    assert riya["tools_effective"] == ["web_search"]                           # the company hasn't enabled browser
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer", "tools": []}}})
    assert next(x for x in app.project_settings("shop")["people"] if x["id"] == "riya")["tools_effective"] == []
    app.project_settings_save({"id": "shop", "agents": {"riya": {"role": "Engineer", "tools": None}}})
    riya = next(x for x in app.project_settings("shop")["people"] if x["id"] == "riya")
    assert riya["tools"] is None and riya["tools_effective"] == ["web_search", "fetch_url"]
