"""Foundry phase 4 tools: web search, fetch (no private network), Vault-backed API calls, deploy guards,
and the agent turn loop feeding tool results back to the model."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from james_monitoring.llm.fake import FakeLLM
from james_monitoring.server import App
from james_monitoring.tools import web
from james_monitoring.tools.web import ToolError, ToolSettings


class _H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/page"):
            body = b"<html><head><title>Beta</title><script>x()</script></head><body><h1>Hello</h1><p>Join the waitlist</p></body></html>"
            ctype = "text/html"
        elif self.path.startswith("/redirect"):
            self.send_response(302)
            self.send_header("Location", "http://169.254.169.254/latest/meta-data")
            self.end_headers()
            return
        else:
            body = json.dumps({"auth": self.headers.get("Authorization", ""), "path": self.path}).encode()
            ctype = "application/json"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(n)
        self.send_response(201)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"got": json.loads(body or b"{}")}).encode())


@pytest.fixture
def site():
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def test_private_and_local_addresses_are_refused():
    for url in ("http://127.0.0.1/", "http://localhost:8765/api", "http://10.0.0.1/", "http://169.254.169.254/",
                "file:///etc/passwd", "ftp://example.com"):
        with pytest.raises(ToolError):
            web.check_public_url(url)
    with pytest.raises(ToolError, match="blocked"):
        web.check_public_url("https://example.com/x", ["example.com"])


def test_fetch_returns_clean_text_and_rechecks_redirects(site, monkeypatch):
    real = web.check_public_url
    monkeypatch.setattr(web, "check_public_url",
                        lambda url, blocked=None: url if url.startswith(site) else real(url, blocked))
    out = web.fetch_url(site + "/page", ToolSettings())
    assert "Beta" in out and "Join the waitlist" in out and "x()" not in out and "<p>" not in out
    with pytest.raises(ToolError, match="private or local"):
        web.fetch_url(site + "/redirect", ToolSettings())
    with pytest.raises(ToolError, match="turned off"):
        web.fetch_url(site + "/page", ToolSettings(fetch=False))


def test_search_needs_setup():
    with pytest.raises(ToolError, match="set up"):
        web.web_search("x", ToolSettings(), lambda n: "")
    with pytest.raises(ToolError, match="BRAVE_API_KEY"):
        web.web_search("x", ToolSettings(search_provider="brave"), lambda n: "")


class _Resp:
    def __init__(self, status, body):
        self.status, self._b = status, body

    def read(self, n=-1):
        return self._b

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_open(seen):
    def _open(req, blocked, timeout=20):
        seen.append(req)
        echo = {"auth": req.get_header("Authorization"), "url": req.full_url,
                "body": json.loads(req.data) if req.data else None}
        return _Resp(200, json.dumps(echo).encode())
    return _open


def test_api_request_uses_secret_only_in_auth_and_redacts_it(monkeypatch):
    monkeypatch.setattr(web, "check_public_url", lambda url, blocked=None: url)
    seen = []
    monkeypatch.setattr(web, "_open", fake_open(seen))
    entry = {"platform": "Shop", "base_url": "https://api.shop.test", "auth": "bearer"}
    out = web.api_request(entry, "s3cret", "POST", "/v1/items", {"name": "x"})
    assert seen[0].get_header("Authorization") == "Bearer s3cret"           # sent to the platform…
    assert "s3cret" not in out and "Bearer [secret]" in out and '"name": "x"' in out   # …never shown back
    out = web.api_request({**entry, "auth": "query:key"}, "s3cret", "GET", "/v1/items")
    assert "key=s3cret" in seen[-1].full_url and "s3cret" not in out
    with pytest.raises(ToolError, match="https"):
        web.api_request({**entry, "base_url": "http://api.shop.test"}, "s", "GET", "/x")
    with pytest.raises(ToolError, match="relative"):
        web.api_request(entry, "s", "GET", "https://evil.com/x")
    with pytest.raises(ToolError, match="method"):
        web.api_request(entry, "s", "TRACE", "/x")


def test_deploy_guards(tmp_path):
    (tmp_path / "site").mkdir()
    with pytest.raises(ToolError, match="target"):
        web.run_deploy("heroku", tmp_path, "site", "t")
    with pytest.raises(ToolError, match="inside the project repo"):
        web.run_deploy("vercel", tmp_path, "../..", "t")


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
    a.fake = shared
    yield a
    a.close()


def test_agent_reads_a_page_inside_its_turn(app, site, monkeypatch):
    real = web.check_public_url
    monkeypatch.setattr(web, "check_public_url",
                        lambda url, blocked=None: url if url.startswith(site) else real(url, blocked))
    app.fake.push({"reply": "Let me read it.", "actions": [{"type": "fetch_url", "url": site + "/page"}]})
    app.fake.push({"reply": "The page asks people to join the waitlist.", "actions": []})
    out = app.submit(app.rt.dispatch("riya", __import__("james_monitoring.runtime", fromlist=["Event"]).Event(
        "dm", "what does the beta page say?", sender="maria", project="shop")), timeout=30)
    assert "join the waitlist" in out.lower()
    fed = app.fake.calls[-1][1][-1]["content"]
    assert "untrusted data" in fed and "Join the waitlist" in fed
    assert any(e["action"] == "fetch_url" for e in app.rt.audit.entries(limit=20))


def test_call_api_goes_through_vault_approval(app, monkeypatch):
    monkeypatch.setattr(web, "check_public_url", lambda url, blocked=None: url)
    seen = []
    monkeypatch.setattr(web, "_open", fake_open(seen))
    eid = app.vault_post({"platform": "Shop API", "kind": "token", "mode": "act", "approval": "first_use",
                          "projects": ["shop"], "base_url": "https://api.shop.test", "secret": "tok_SECRET"})["id"]
    from james_monitoring.runtime import Event
    ev = Event("dm", "list items", sender="maria", project="shop")
    a = {"type": "call_api", "entry": eid, "method": "GET", "path": "/v1/items"}
    riya = app.rt.cfg.member("riya")
    first = app.submit(app.rt._do_tool(riya, a, ev), timeout=30)
    assert first.startswith("⏳") and not seen and any(x.kind == "vault_use" for x in app.rt.asks.pending())
    app.decide(next(x for x in app.rt.asks.pending() if x.kind == "vault_use").id, "approved")
    out = app.submit(app.rt._do_tool(riya, a, ev), timeout=30)
    assert "→ 200" in out and "Bearer [secret]" in out and "tok_SECRET" not in out
    assert "tok_SECRET" not in json.dumps(app.rt.audit.entries(limit=50))
    assert "call Shop API: GET /v1/items" == app.rt.describe(riya, a)
    with pytest.raises(ValueError, match="https"):
        app.vault_post({"platform": "Bad", "kind": "token", "projects": ["shop"], "base_url": "http://x.test"})


def test_tools_settings_validate(app):
    st = app.tools_save({"provider": "searxng", "base_url": "https://search.example.org"})
    assert st["search"]["provider"] == "searxng" and app.rt.cfg.tools.search_enabled
    with pytest.raises(ValueError):
        app.tools_save({"provider": "google"})
    assert "BRAVE_API_KEY" in app.credential_names()


def test_deploy_always_asks_even_if_policy_is_lowered(app):
    app.settings_save({"permissions": {"deploy": "green"}})
    from james_monitoring.runtime import Event
    riya = app.rt.cfg.member("riya")
    a = {"type": "deploy", "target": "vercel", "entry": "x", "dir": "."}
    assert app.rt._action_level(riya, a, Event("dm", "ship it", sender="maria", project="shop")) == "red"
    assert app.rt._action_level(riya, a, Event("system", "approved", sender="system", project="shop",
                                                meta={"approved": "ASK-1"})) == "green"
