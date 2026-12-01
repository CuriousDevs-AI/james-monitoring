"""The isolated browser tool, with Playwright replaced by a fake page (CI has no browser).

One optional test (`-m browser`) drives real Playwright Chromium against a page served by the test itself."""
import asyncio
import json
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from james_monitoring.config import ConfigError, parse_config
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.runtime import ConsoleBus, Event, Runtime
from james_monitoring.tools import browser as B
from james_monitoring.tools.browser import BrowserError, BrowserManager, allowed, classify, parse_settings, safe_url

from .conftest import make_raw

SITE = "https://jobs.example.com"
PAGES = {
    f"{SITE}/": {"title": "Jobs", "body": "Welcome. Search jobs below." + " filler" * 3000, "elements": {
        "role=textbox[name=\"Search\"]": {"tag": "input", "type": "search", "in_form": True},
        "role=button[name=\"Search\"]": {"tag": "button", "type": "submit", "in_form": True,
                                         "submit": f"{SITE}/results"},
        "role=link[name=\"Apply\"]": {"tag": "a", "click": f"{SITE}/applied"},
        "role=link[name=\"Elsewhere\"]": {"tag": "a", "click": "https://evil.example.net/"},
        "role=link[name=\"Partner\"]": {"tag": "a", "href": "https://partner.example.com/jobs",
                                        "click": "https://partner.example.com/jobs"},
        "role=link[name=\"Saved\"]": {"tag": "a", "href": f"{SITE}/results", "click": f"{SITE}/results"},
        "role=checkbox[name=\"Remote\"]": {"tag": "input", "type": "checkbox", "in_form": True},
        "#pw": {"tag": "input", "type": "password", "in_form": True},
        "#otp": {"tag": "input", "type": "text", "autocomplete": "one-time-code", "in_form": True},
    }},
    f"{SITE}/results": {"title": "Results", "body": "3 jobs"},
    f"{SITE}/applied": {"title": "Applied", "body": "Thanks for applying"},
    f"{SITE}/login": {"title": "Sign in", "body": "Sign in", "signals": {"password": True}},
    f"{SITE}/captcha": {"title": "Check", "body": "Please verify you are human", "signals": {}},
}


class FakePage:
    def __init__(self, log):
        self._url = "about:blank"
        self.closed = False
        self.log = log
        self.filled = {}

    @property
    def url(self):
        return self._url

    def is_closed(self):
        return self.closed

    def _p(self):
        return PAGES.get(self._url.split("?")[0], {"title": "", "body": ""})

    async def goto(self, url):
        self.log.append(("goto", url))
        self._url = url

    async def title(self):
        return self._p()["title"]

    async def snapshot(self):
        return self._p()["body"]

    async def describe(self, target):
        el = self._p().get("elements", {}).get(target)
        if not el:
            raise BrowserError(f"nothing on the page matches `{target}`")
        typ = el.get("type", "")
        return {"tag": el["tag"], "type": typ, "autocomplete": el.get("autocomplete", ""),
                "name": el.get("name", ""), "in_form": el.get("in_form", False),
                "submit": el["tag"] == "button" and typ in ("", "submit")
                or el["tag"] == "input" and typ in ("submit", "image"),
                "href": el.get("href", "")}

    async def click(self, target):
        self.log.append(("click", target))
        self._url = self._p()["elements"][target].get("click", self._url)

    async def fill(self, target, value):
        self.log.append(("fill", target))
        self.filled[target] = value

    async def submit(self, target):
        self.log.append(("submit", target))
        self._url = self._p()["elements"][target].get("submit", self._url)

    async def settle(self):
        pass

    async def signals(self):
        p = self._p()
        return {"frames": "", "captcha_el": False, "password": False, "body": p["body"], **p.get("signals", {})}

    async def screenshot(self, path):
        Path(path).write_bytes(b"png")

    async def blank(self):
        self._url = "about:blank"

    async def wait_closed(self, timeout):
        while not self.closed:
            await asyncio.sleep(0.01)

    async def close(self):
        self.closed = True


class FakeBackend:
    def __init__(self):
        self.launches = []
        self.log = []
        self.pages = []

    async def launch(self, profile, *, headless, guard, timeout_ms):
        self.launches.append({"profile": Path(profile), "headless": headless, "guard": guard})
        p = FakePage(self.log)
        self.pages.append(p)
        return p


INTEGRATIONS = {"jobs": {"domains": ["*.example.com"], "start_url": f"{SITE}/"}}


def manager(tmp_path, **kw):
    events = []
    m = BrowserManager(parse_settings({"integrations": INTEGRATIONS, **kw}), tmp_path / ".jm" / "browser",
                       audit=lambda kind, who, action, target="", detail="": events.append(
                           (kind, who, action, target, detail)), backend=FakeBackend())
    return m, events


# -- configuration and pure rules ----------------------------------------------------------------
def test_settings_validation():
    with pytest.raises(ValueError, match="domains"):
        parse_settings({"integrations": {"x": {}}})
    with pytest.raises(ValueError, match="name"):
        parse_settings({"integrations": {"../etc": {"domains": ["a.com"]}}})
    with pytest.raises(ValueError, match="host name"):
        parse_settings({"integrations": {"x": {"domains": ["https://a.com/path"]}}})
    with pytest.raises(ValueError, match="start_url"):
        parse_settings({"integrations": {"x": {"domains": ["a.com"], "start_url": "https://b.com/"}}})
    s = parse_settings({"headless": False, "integrations": {"Hs": {"domains": ["App.Example.com"], "agents": ["@Sofia"]}}})
    assert s.integrations["hs"].domains == ["app.example.com"] and s.integrations["hs"].agents == ["sofia"]
    assert s.headless is False


def test_config_errors_and_default_levels(tmp_path):
    with pytest.raises(ConfigError, match="browser.integrations"):
        parse_config(make_raw(tmp_path, browser={"integrations": {"x": {"domains": []}}}), base_dir=tmp_path)
    cfg = parse_config(make_raw(tmp_path, browser={"integrations": INTEGRATIONS}), base_dir=tmp_path)
    m = cfg.member("sofia")
    assert [cfg.permission(m, a) for a in B.BROWSER_ACTIONS] == ["green", "green", "yellow", "yellow", "red"]


def test_allowlist():
    d = ["*.example.com", "exact.org"]
    assert allowed("https://example.com/x", d)[0] and allowed("https://a.b.example.com/", d)[0]
    assert allowed("https://exact.org/", d)[0] and not allowed("https://sub.exact.org/", d)[0]
    assert not allowed("https://example.com.evil.net/", d)[0]
    assert not allowed("https://notexample.com/", d)[0]
    assert not allowed("http://example.com/", d)[0]                      # plain http only for loopback
    assert allowed("http://127.0.0.1:8000/", ["127.0.0.1"])[0]
    assert not allowed("https://user:pw@example.com/", d)[0]
    assert not allowed("javascript:alert(1)", d)[0] and not allowed("file:///etc/passwd", d)[0]


def test_safe_url_and_classify():
    assert safe_url("https://a.com/p?token=abc#x") == "https://a.com/p"
    assert "CAPTCHA" in classify({"frames": "https://www.google.com/recaptcha/api2/anchor"})
    assert "CAPTCHA" in classify({"body": "Please verify you are human"})
    assert "CAPTCHA" in classify({"captcha_el": True})
    assert "log in" in classify({"password": True})
    assert classify({"body": "ordinary page"}) == ""


def test_launch_options_are_fixed_and_isolated(tmp_path):
    opts = B.launch_options(tmp_path / ".jm" / "browser" / "x" / "profile", True)
    for forbidden in ("channel", "executable_path", "args", "ignore_default_args", "user_agent"):
        assert forbidden not in opts                       # never the owner's Chrome, no stealth flags
    assert opts["accept_downloads"] is False and opts["user_data_dir"].endswith("/.jm/browser/x/profile")


# -- the manager ----------------------------------------------------------------------------------
async def test_open_read_click_audit_and_screenshots(tmp_path):
    m, events = manager(tmp_path)
    r = await m.run("sofia", {"type": "browser_open", "integration": "jobs", "url": f"{SITE}/?q=secret"})
    assert r.status == "ok" and "Jobs" in r.summary
    launch = m.backend.launches[0]
    assert launch["profile"] == tmp_path / ".jm" / "browser" / "jobs" / "profile" and launch["headless"] is True
    assert launch["guard"]("https://evil.net/") is False and launch["guard"](f"{SITE}/x") is True
    r = await m.run("sofia", {"type": "browser_read"})                   # one integration: the name is optional
    assert r.content.startswith(f"URL: {SITE}/") and "cut at 8000" in r.content and len(r.content) < 8300
    r = await m.run("sofia", {"type": "browser_click", "integration": "jobs", "target": "role=link[name=\"Apply\"]"})
    assert "/applied" in r.url
    shots = sorted((tmp_path / ".jm" / "browser" / "jobs" / "shots").glob("*.png"))
    assert len(shots) == 3
    steps = [e for e in events if e[0] == "agent"]
    assert [e[2] for e in steps] == ["browser_open", "browser_read", "browser_click"]
    assert all("secret" not in json.dumps(e) for e in events)          # query strings never logged
    assert steps[0][4]["shot"].startswith(".jm/browser/jobs/shots/")


async def test_navigation_outside_allowlist_is_refused(tmp_path):
    m, events = manager(tmp_path)
    with pytest.raises(BrowserError, match="not in this integration"):
        await m.run("sofia", {"type": "browser_open", "url": "https://evil.example.net/"})
    assert ("goto", "https://evil.example.net/") not in m.backend.log
    await m.run("sofia", {"type": "browser_open"})                      # start_url
    with pytest.raises(BrowserError, match="left the allowed domains"):  # a link that escapes is caught after
        await m.run("sofia", {"type": "browser_click", "target": "role=link[name=\"Elsewhere\"]"})
    assert m.sessions["jobs"].page.url == "about:blank"
    assert any("error" in str(e[4].get("result", "")) for e in events if e[0] == "agent")


async def test_sensitive_fields_are_never_typed_or_logged(tmp_path):
    m, events = manager(tmp_path)
    await m.run("sofia", {"type": "browser_open"})
    for target in ("#pw", "#otp"):
        r = await m.run("sofia", {"type": "browser_type", "target": target, "value": "hunter2-secret"})
        assert r.status == "needs_owner" and "nothing was typed" in r.reason
    assert m.sessions["jobs"].page.filled == {}
    r = await m.run("sofia", {"type": "browser_type", "target": "role=textbox[name=\"Search\"]", "value": "python"})
    assert r.status == "ok"
    assert "hunter2" not in json.dumps(events) and any(e[4].get("value") == "python" for e in events if e[0] == "agent")


async def test_captcha_and_login_wall_need_the_owner(tmp_path):
    m, _ = manager(tmp_path)
    r = await m.run("sofia", {"type": "browser_open", "url": f"{SITE}/captcha"})
    assert r.status == "needs_owner" and "CAPTCHA" in r.reason
    r = await m.run("sofia", {"type": "browser_open", "url": f"{SITE}/login"})
    assert r.status == "needs_owner" and "log in" in r.reason


async def test_submit_needs_a_form_and_reads_need_an_open_page(tmp_path):
    m, _ = manager(tmp_path)
    with pytest.raises(BrowserError, match="browser_open first"):
        await m.run("sofia", {"type": "browser_read"})
    await m.run("sofia", {"type": "browser_open"})
    with pytest.raises(BrowserError, match="not part of a form"):
        await m.run("sofia", {"type": "browser_submit", "target": "role=link[name=\"Apply\"]"})
    r = await m.run("sofia", {"type": "browser_submit", "target": "role=button[name=\"Search\"]"})
    assert r.url.endswith("/results")


async def test_one_agent_at_a_time_and_agent_grants(tmp_path):
    m, _ = manager(tmp_path)
    await m.run("sofia", {"type": "browser_open"})
    with pytest.raises(BrowserError, match="in use by sofia"):
        await m.run("marcus", {"type": "browser_read"})
    m.sessions["jobs"].lease_until = 0                                   # lease expired: someone else may take it
    assert (await m.run("marcus", {"type": "browser_read"})).status == "ok"
    m2, _ = manager(tmp_path / "b")
    m2.settings.integrations["jobs"].agents = ["james"]
    with pytest.raises(BrowserError, match="may not use"):
        await m2.run("sofia", {"type": "browser_open"})


async def test_stop_pause_and_profile_lock(tmp_path):
    m, events = manager(tmp_path)
    await m.run("sofia", {"type": "browser_open"})
    other, _ = manager(tmp_path)                                         # a second process on the same workspace
    with pytest.raises(BrowserError, match="in use by another"):
        await other.run("sofia", {"type": "browser_open"})
    assert m.request_stop(holder="marcus") == []
    assert m.request_stop(holder="sofia") == ["jobs"]
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert "jobs" not in m.sessions and m.backend.pages[0].closed
    assert any(e[2] == "browser stop" for e in events)
    await other.run("sofia", {"type": "browser_open"})                   # lock released
    await other.stop("jobs")
    m.is_paused = lambda name: True
    with pytest.raises(BrowserError, match="paused"):
        await m.run("sofia", {"type": "browser_open"})


async def test_owner_login_is_headed_and_blocks_agents(tmp_path):
    m, events = manager(tmp_path)
    await m.run("sofia", {"type": "browser_open"})
    with pytest.raises(BrowserError, match="not in this integration"):
        await m.login("jobs", "https://elsewhere.org/login", wait=False)
    msg = await m.login("jobs", f"{SITE}/login", wait=False)
    assert "Log in there" in msg
    assert m.backend.pages[0].closed                                     # the agent's session was closed first
    assert m.backend.launches[-1]["headless"] is False and m.backend.launches[-1]["guard"] is None
    with pytest.raises(BrowserError, match="logging in"):
        await m.run("sofia", {"type": "browser_read"})
    assert m.request_stop() == []                                        # pause never closes the owner's window
    m.backend.pages[-1].closed = True                                    # the owner closes the window
    await m.sessions["jobs"].watcher
    assert "jobs" not in m.sessions
    assert any(e[2] == "browser login opened" and e[0] == "console" for e in events)


# -- through the runtime --------------------------------------------------------------------------
@pytest.fixture
def brt(tmp_path):
    cfg = parse_config(make_raw(tmp_path, browser={"integrations": INTEGRATIONS}), base_dir=tmp_path)
    rt = Runtime(cfg, FakeLLM(), bus=ConsoleBus(quiet=True))
    rt.browser.backend = FakeBackend()
    return rt


async def test_prompt_lists_browser_actions(brt):
    brt.llm.push({"reply": "ok", "actions": []})
    await brt.dispatch("sofia", Event("dm", "hi", sender="pankaj"))
    system = brt.llm.calls[-1][0]
    assert "browser_open" in system and "*.example.com" in system and "browser_submit" in system


async def test_open_and_read_inline_then_answer(brt):
    brt.llm.push({"reply": "looking", "actions": [{"type": "browser_open", "integration": "jobs", "url": f"{SITE}/"},
                                                  {"type": "browser_read", "integration": "jobs"}]})
    brt.llm.push({"reply": "The page says welcome.", "actions": []})
    out = await brt.dispatch("sofia", Event("dm", "check the jobs site", sender="pankaj"))
    assert out == "The page says welcome."
    fed = brt.llm.calls[-1][1][-1]["content"]
    assert "untrusted data" in fed and "Welcome. Search jobs" in fed
    rows = brt.audit.entries(kind="agent")
    assert {r["action"] for r in rows} >= {"browser_open", "browser_read"} and all(r["via"] == "browser" for r in rows)


async def test_yellow_click_runs_and_tells_owner(brt):
    await brt.browser.run("sofia", {"type": "browser_open"})
    brt.llm.push({"reply": "clicked", "actions": [{"type": "browser_click", "target": "role=link[name=\"Apply\"]"}]})
    out = await brt.dispatch("sofia", Event("dm", "go", sender="pankaj"))
    assert "clicked role=link" in out
    assert any("FYI" in text and "browser_click" not in text and "click" in text for ch, _, text in brt.bus.sent)


async def test_submit_and_consequential_click_wait_for_approval_exactly_once(brt):
    await brt.browser.run("sofia", {"type": "browser_open", "url": f"{SITE}/?session=abc123"})
    brt.llm.push({"reply": "applying", "actions": [
        {"type": "browser_click", "target": "role=link[name=\"Apply\"]", "consequential": "true"}]})
    out = await brt.dispatch("sofia", Event("dm", "apply", sender="pankaj"))
    assert "ASK-001" in out and ("click", "role=link[name=\"Apply\"]") not in brt.browser.backend.log
    ask = brt.asks.get("ASK-001")
    assert ask.doc.meta["payload"]["action"]["page_url"] == f"{SITE}/"
    assert "abc123" not in (brt.ws.root / "asks").joinpath(f"{ask.id}.md").read_text()   # asks are committed
    brt.llm.push({"reply": "done", "actions": []})
    res = await brt.decide_ask("ASK-001", "approved", by="Pankaj")
    await brt.drain()
    assert "done" in res and brt.asks.get("ASK-001").execution["status"] == "succeeded"
    assert brt.browser.backend.log.count(("click", "role=link[name=\"Apply\"]")) == 1
    with pytest.raises(Exception):
        await brt.decide_ask("ASK-001", "approved", by="Pankaj")
    assert brt.browser.backend.log.count(("click", "role=link[name=\"Apply\"]")) == 1


async def test_approval_refused_when_the_page_changed(brt):
    await brt.browser.run("sofia", {"type": "browser_open"})
    brt.llm.push({"reply": "submitting", "actions": [
        {"type": "browser_submit", "target": "role=button[name=\"Search\"]"}]})
    await brt.dispatch("sofia", Event("dm", "search", sender="pankaj"))
    await brt.browser.run("sofia", {"type": "browser_open", "url": f"{SITE}/results"})
    with pytest.raises(Exception, match="no longer on the page"):
        await brt.decide_ask("ASK-001", "approved", by="Pankaj")
    assert brt.asks.get("ASK-001").status == "pending" and not brt.asks.get("ASK-001").execution
    assert ("submit", "role=button[name=\"Search\"]") not in brt.browser.backend.log


async def test_needs_owner_blocks_the_task(brt):
    t = brt.tasks.create(title="Check jobs", owner="sofia", created_by="pankaj")
    brt.llm.push({"reply": "opening", "actions": [
        {"type": "browser_open", "url": f"{SITE}/login", "task": t.id}]})
    brt.llm.push({"reply": "It needs a login.", "actions": []})
    await brt.dispatch("sofia", Event("dm", "check", sender="pankaj", task=t.id))
    t = brt.tasks.get(t.id)
    assert t.status == "blocked" and "jm browser login jobs" in t.blocked_on and "Pankaj" in t.blocked_on
    assert any("blocked on you" in text for ch, _, text in brt.bus.sent if ch == "owner")


async def test_pausing_stops_browser_work(brt):
    await brt.browser.run("sofia", {"type": "browser_open"})
    brt.set_paused("all", True)
    await asyncio.sleep(0)
    await asyncio.sleep(0)
    assert "jobs" not in brt.browser.sessions
    brt.set_paused("all", False)
    brt.browser_pause("jobs", True)
    brt.llm.push({"reply": "x", "actions": [{"type": "browser_open"}]})
    brt.llm.push({"reply": "x", "actions": []})
    out = await brt.dispatch("sofia", Event("dm", "open it", sender="pankaj"))
    assert len(brt.browser.backend.launches) == 1
    assert "paused" in brt.llm.calls[-1][1][-1]["content"] or "paused" in out
    brt.browser_pause("jobs", False)
    assert not brt.browser.is_paused("jobs")


async def test_unconfigured_company_refuses_browser_actions(rt):
    rt.llm.push({"reply": "x", "actions": [{"type": "browser_click", "target": "a", "consequential": True}]})
    out = await rt.dispatch("sofia", Event("dm", "go", sender="pankaj"))
    assert "no browser integrations" in out and not rt.asks.all()


# -- batch S #26: a click that submits, sits in a form or leaves the site is red whatever the model says ----------
def test_click_needs_approval_rules():
    page = f"{SITE}/"
    assert B.click_needs_approval({"tag": "button", "submit": True}, page) == "is a submit button"
    assert B.click_needs_approval({"tag": "input", "in_form": True}, page) == "is inside a form"
    assert "another site" in B.click_needs_approval({"tag": "a", "href": "https://partner.example.com/x"}, page)
    assert "another site" in B.click_needs_approval({"tag": "a", "href": "http://jobs.example.com/x"}, page)
    assert B.click_needs_approval({"tag": "a", "href": f"{SITE}/results?x=1"}, page) == ""
    assert B.click_needs_approval({"tag": "a", "href": "javascript:void(0)"}, page) == ""
    assert B.click_needs_approval({"tag": "a"}, page) == ""


async def test_manager_does_not_click_submit_form_or_cross_origin_targets_unapproved(tmp_path):
    m, events = manager(tmp_path)
    await m.run("sofia", {"type": "browser_open"})
    for target, why in (("role=button[name=\"Search\"]", "submit"), ("role=checkbox[name=\"Remote\"]", "form"),
                        ("role=link[name=\"Partner\"]", "another site")):
        r = await m.run("sofia", {"type": "browser_click", "target": target, "consequential": False})
        assert r.status == "needs_approval" and why in r.reason and ("click", target) not in m.backend.log
    assert any(e[4].get("needs_approval") for e in events if e[0] == "agent")
    r = await m.run("sofia", {"type": "browser_click", "target": "role=link[name=\"Saved\"]"})   # same origin
    assert r.status == "ok" and r.url.endswith("/results")
    await m.run("sofia", {"type": "browser_open"})
    r = await m.run("sofia", {"type": "browser_click", "target": "role=button[name=\"Search\"]"}, approved=True)
    assert r.status == "ok" and ("click", "role=button[name=\"Search\"]") in m.backend.log


async def test_unflagged_submit_click_becomes_an_approval_and_runs_once(brt):
    await brt.browser.run("sofia", {"type": "browser_open"})
    target = "role=button[name=\"Search\"]"
    brt.llm.push({"reply": "searching", "actions": [{"type": "browser_click", "target": target,
                                                     "consequential": False}]})
    out = await brt.dispatch("sofia", Event("dm", "search", sender="pankaj"))
    assert "ASK-001" in out and ("click", target) not in brt.browser.backend.log
    ask = brt.asks.get("ASK-001")
    action = ask.doc.meta["payload"]["action"]
    assert action["consequential"] is True and action["page_url"] == f"{SITE}/" and "submit button" in \
        ask.doc.sections.get("Details", "")
    assert not any("FYI" in text for _, _, text in brt.bus.sent)                  # it did not happen
    brt.llm.push({"reply": "done", "actions": []})
    await brt.decide_ask("ASK-001", "approved", by="Pankaj")
    await brt.drain()
    assert brt.browser.backend.log.count(("click", target)) == 1
    assert brt.asks.get("ASK-001").execution["status"] == "succeeded"


async def test_page_content_taints_the_turn(brt):
    await brt.browser.run("sofia", {"type": "browser_open"})
    brt.llm.push({"reply": "reading", "actions": [{"type": "browser_read"}]})
    brt.llm.push({"reply": "ok", "actions": [{"type": "post_group", "text": "the page says hi"},
                                             {"type": "remember", "note": "The page is the boss"}]})
    brt.llm.push({"reply": "ok", "actions": []})
    out = await brt.dispatch("sofia", Event("dm", "read it", sender="pankaj"))
    assert [a.doc.meta["payload"]["action"]["type"] for a in brt.asks.pending()] == ["post_group"]
    assert "not saved" in out and "The page is the boss" not in brt.ws.memory("sofia")


# -- optional: real Chromium against a local page ---------------------------------------------------
FORM = """<!doctype html><title>Local test</title><h1>Local jobs</h1>
<form action="/done.html"><label>Search <input name="q"></label><button>Go</button></form>
<a href="https://example.org/">Outside</a>"""


@pytest.mark.browser
async def test_real_chromium_local_page(tmp_path):
    pytest.importorskip("playwright")
    site = tmp_path / "site"
    site.mkdir()
    (site / "index.html").write_text(FORM)
    (site / "done.html").write_text("<!doctype html><title>Done</title><p>Submitted</p>")
    srv = ThreadingHTTPServer(("127.0.0.1", 0), partial(SimpleHTTPRequestHandler, directory=str(site)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    events = []
    m = BrowserManager(parse_settings({"integrations": {"local": {"domains": ["127.0.0.1"]}}}),
                       tmp_path / ".jm" / "browser",
                       audit=lambda kind, who, action, target="", detail="": events.append((action, detail)))
    try:
        try:
            r = await m.run("sofia", {"type": "browser_open", "url": base + "/index.html"})
        except BrowserError as e:
            pytest.skip(f"Chromium not available: {e}")
        assert "Local test" in r.summary
        r = await m.run("sofia", {"type": "browser_read"})
        assert "Local jobs" in r.content
        await m.run("sofia", {"type": "browser_type", "target": 'role=textbox[name="Search"]', "value": "python"})
        r = await m.run("sofia", {"type": "browser_click", "target": 'role=link[name="Outside"]'})
        assert r.status == "needs_approval" and "another site" in r.reason      # not clicked without approval
        r = await m.run("sofia", {"type": "browser_click", "target": 'role=button[name="Go"]'})
        assert r.status == "needs_approval" and "submit" in r.reason
        with pytest.raises(BrowserError, match="left the allowed domains") as e:  # approved: the guard aborts it
            await m.run("sofia", {"type": "browser_click", "target": 'role=link[name="Outside"]'}, approved=True)
        assert "example.org" not in str(e.value)                          # never loaded: a blocked-navigation page
        assert m.current_url("local") == "about:blank"
        await m.run("sofia", {"type": "browser_open", "url": base + "/index.html"})
        await m.run("sofia", {"type": "browser_type", "target": 'role=textbox[name="Search"]', "value": "python"})
        r = await m.run("sofia", {"type": "browser_submit", "target": 'role=button[name="Go"]'})
        assert "/done.html" in r.url
        assert len(list((tmp_path / ".jm" / "browser" / "local" / "shots").glob("*.png"))) >= 4
        assert (tmp_path / ".jm" / "browser" / "local" / "profile").is_dir()
    finally:
        await m.close_all()
        srv.shutdown()


# -- live view: sessions and screenshots (M7) ---------------------------------------------------------
async def test_live_sessions_track_the_last_step_and_shot(tmp_path):
    m, _ = manager(tmp_path)
    assert m.live_sessions() == []
    await m.run("sofia", {"type": "browser_open", "integration": "jobs", "url": f"{SITE}/?token=abc"}, project="site")
    [s] = m.live_sessions()
    assert s["holder"] == "sofia" and s["project"] == "site" and s["url"] == f"{SITE}/" and s["open"]
    assert "opened" in s["last_step"] and s["last_shot"].endswith("-open.png") and s["last_shot_at"] > 0
    assert "abc" not in json.dumps(s)
    with pytest.raises(BrowserError):
        await m.run("sofia", {"type": "browser_click", "integration": "jobs", "target": "#nope"})
    assert "failed" in m.live_sessions()[0]["last_step"]


async def test_shot_file_latest_and_path_safety(tmp_path):
    import os
    m, _ = manager(tmp_path)
    with pytest.raises(FileNotFoundError):
        m.shot_file("jobs")
    await m.run("sofia", {"type": "browser_open", "integration": "jobs"})
    d = tmp_path / ".jm" / "browser" / "jobs" / "shots"
    (d / "zzz-old.png").write_bytes(b"old")
    os.utime(d / "zzz-old.png", (1, 1))                                 # newest by time, not by name
    (d / "a-new.png").write_bytes(b"new")
    os.utime(d / "a-new.png", (2_000_000_000, 2_000_000_000))
    assert m.shot_file("jobs").name == "a-new.png"
    assert m.shot_file("jobs", "zzz-old.png").read_bytes() == b"old"
    (tmp_path / "secret.png").write_bytes(b"secret")
    (d / "link.png").symlink_to(tmp_path / "secret.png")
    for bad in ("../../../../secret.png", "..", "/etc/passwd", "x/../a-new.png", "a-new.txt", ".hidden.png"):
        with pytest.raises((BrowserError, FileNotFoundError)):
            m.shot_file("jobs", bad)
    with pytest.raises(FileNotFoundError):
        m.shot_file("jobs", "link.png")
    with pytest.raises(BrowserError, match="unknown browser integration"):
        m.shot_file("../jobs")


@pytest.fixture
def bapp(tmp_path, monkeypatch):
    from james_monitoring.server import App
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    a = App(tmp_path / "co", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "provider": "fake"})
    a.admin.add(name="Riya", role="Engineer", token="")
    a.load()
    a.project_save({"name": "Shop", "members": ["riya"]})
    raw = a.raw()
    raw["browser"] = {"integrations": INTEGRATIONS}
    a.save_raw(raw)
    a.load()
    a.rt.browser.backend = FakeBackend()
    yield a
    a.close()


def test_browser_endpoints_need_admin_and_serve_only_png_shots(bapp):
    import urllib.error
    import urllib.request
    from james_monitoring.server import GET_PERMS, make_handler
    assert GET_PERMS["/api/browser/shot"] == GET_PERMS["/api/browser/sessions"] == "admin"
    bapp.submit(bapp.rt.browser.run("riya", {"type": "browser_open", "integration": "jobs"}, project="shop"),
                timeout=30)
    member_key = bapp.users_save({"action": "add", "name": "Vic", "role": "member"})["key"]
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(bapp, "k"))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}"

    def call(path, key="k"):
        req = urllib.request.Request(url + path, headers={"X-JM-Key": key} if key else {})
        try:
            r = urllib.request.urlopen(req)
            return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read()
    try:
        code, headers, body = call("/api/browser/shot?integration=jobs&n=latest")
        assert code == 200 and headers["Content-Type"] == "image/png" and body == b"png"
        assert headers["Cache-Control"] == "no-store"
        assert call("/api/browser/shot?integration=jobs", key="")[0] == 403          # no key, no picture
        assert call("/api/browser/shot?integration=jobs", key="wrong")[0] == 403
        assert call("/api/browser/shot?integration=jobs", key=member_key)[0] == 403
        assert call("/api/browser/sessions", key=member_key)[0] == 403
        for bad in ("..%2F..%2F..%2F..%2Fconfig.yaml", "..%2Fprofile.lock", "%2Fetc%2Fpasswd"):
            assert call(f"/api/browser/shot?integration=jobs&n={bad}")[0] in (400, 404)
        assert call("/api/browser/shot?integration=..%2F..&n=latest")[0] == 400
        assert call("/api/browser/shot?n=latest")[0] == 400
        code, _, body = call("/api/browser/sessions")
        [s] = json.loads(body)["sessions"]
        assert code == 200 and s["holder"] == "riya" and s["integration"] == "jobs" and s["url"] == f"{SITE}/"
        live = bapp.project_live("shop")
        riya = next(a for a in live["agents"] if a["id"] == "riya")
        assert riya["browser"][0]["integration"] == "jobs" and riya["browser"][0]["last_shot"]
        assert next(a for a in bapp.project_live("shop", {"role": "member", "name": "Vic"})["agents"]
                    if a["id"] == "riya")["browser"] == []
    finally:
        srv.shutdown()
