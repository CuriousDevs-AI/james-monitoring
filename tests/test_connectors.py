"""Official MCP connectors (Upwork, Contra): the Streamable HTTP client against a local fake server (JSON and SSE
answers, session id), runtime tool discovery with aliases, a clear mismatch message, job normalisation, and a
proposal sent as draft + confirm exactly once on the founder's approval — with the token never in results/audit."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from james_monitoring import opportunities as op
from james_monitoring.connectors import base as cbase, mcp, upwork
from james_monitoring.connectors.mcp import MCPClient, MCPError
from james_monitoring.tools import web
from tests.test_opportunities import app, PROPOSAL  # noqa: F401 — the shared Opportunities app fixture

TOKEN = "upw_secret_tok_123"
UPWORK_TOOLS = [
    {"name": "find_jobs", "inputSchema": {"type": "object", "properties": {"query": {"type": "string"},
                                                                           "limit": {"type": "integer"}}}},
    {"name": "get_job_posting", "inputSchema": {"type": "object", "properties": {"job_id": {"type": "string"}}}},
    {"name": "get_rate_insights", "inputSchema": {}},
    {"name": "create_proposal_draft", "inputSchema": {
        "type": "object", "required": ["job_id", "cover_letter"],
        "properties": {"job_id": {"type": "string"}, "cover_letter": {"type": "string"},
                       "amount": {"type": "number"}}}},
    {"name": "confirm_draft", "inputSchema": {"type": "object", "required": ["draft_id"],
                                              "properties": {"draft_id": {"type": "string"}}}},
]
JOBS = {"jobs": [
    {"id": "~01abc", "title": "Django REST API for a clinic", "client": {"name": "HealthCo"},
     "description": "<p>Build the <b>API</b></p>", "budget": {"amount": 1500, "currency": "USD"},
     "skills": ["python", "django"], "url": "https://www.upwork.com/jobs/~01abc"},
    {"id": "~02def", "title": "Fix a React form", "hourly_budget_min": 30, "hourly_budget_max": 50},
    {"id": "~03", "title": "Evil link", "url": "javascript:alert(1)"},
]}


class FakeMCP:
    def __init__(self, tools=UPWORK_TOOLS, sse=("tools/list", "tools/call"), token=TOKEN, echo_token=False):
        self.tools, self.sse, self.token, self.echo_token = tools, set(sse), token, echo_token
        self.calls: list[tuple[str, dict]] = []
        self.methods: list[str] = []
        self.sessions_seen: list[str] = []
        self.fail_confirm = False
        fake = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
                if self.headers.get("Authorization") != f"Bearer {fake.token}":
                    return self._send(401, {"error": "unauthorized"})
                method = body.get("method", "")
                fake.methods.append(method)
                if method != "initialize":
                    fake.sessions_seen.append(self.headers.get("Mcp-Session-Id", ""))
                    if self.headers.get("Mcp-Session-Id") != "sess-42":
                        return self._send(400, {"error": "no session"})
                if "id" not in body:                       # a notification
                    self.send_response(202)
                    self.end_headers()
                    return
                result = fake.handle(method, body.get("params") or {})
                msg = {"jsonrpc": "2.0", "id": body["id"], **result}
                if method in fake.sse:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.end_headers()
                    note = {"jsonrpc": "2.0", "method": "notifications/progress", "params": {"progress": 1}}
                    self.wfile.write(b": keepalive\n\n")
                    self.wfile.write(f"event: message\ndata: {json.dumps(note)}\n\n".encode())
                    self.wfile.write(f"event: message\ndata: {json.dumps(msg)}\n\n".encode())
                    return
                extra = {"Mcp-Session-Id": "sess-42"} if method == "initialize" else {}
                self._send(200, msg, extra)

            def _send(self, code, obj, headers=None):
                data = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}/mcp"

    def handle(self, method, params):
        if method == "initialize":
            return {"result": {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                               "serverInfo": {"name": "fake-upwork", "version": "0.1"}}}
        if method == "tools/list":
            if not params.get("cursor"):                  # two pages
                return {"result": {"tools": self.tools[:2], "nextCursor": "p2"}}
            return {"result": {"tools": self.tools[2:]}}
        if method == "tools/call":
            name, args = params["name"], params.get("arguments") or {}
            self.calls.append((name, args))
            if name in ("find_jobs", "search_jobs"):
                return {"result": {"content": [{"type": "text", "text": json.dumps(JOBS)}]}}
            if name in ("create_proposal_draft", "prepare_proposal"):
                return {"result": {"structuredContent": {"draft_id": "D-9", "connects": 16},
                                   "content": [{"type": "text", "text": "draft ready"}]}}
            if name in ("confirm_draft", "confirm_proposal"):
                if self.fail_confirm:
                    return {"result": {"isError": True, "content": [
                        {"type": "text", "text": f"boom {self.token if self.echo_token else ''}"}]}}
                return {"result": {"structuredContent": {"status": "submitted"}}}
            return {"error": {"code": -32601, "message": f"unknown tool {name}"}}
        return {"error": {"code": -32601, "message": "unknown method"}}

    def close(self):
        self.srv.shutdown()


@pytest.fixture
def loopback(monkeypatch):
    """The fake server is plain http on 127.0.0.1: allow only that through the public-address check and the https
    rule (the same way tests/test_tools_web.py does); every other rule stays."""
    real = web._ip_allowed
    monkeypatch.setattr(web, "_ip_allowed", lambda ip: str(ip) == "127.0.0.1" or real(ip))
    monkeypatch.setattr(mcp, "SCHEMES", ("https", "http"))


@pytest.fixture
def server(loopback):
    s = FakeMCP()
    yield s
    s.close()


def test_client_handshake_session_sse_and_pagination(server):
    c = MCPClient(server.url, TOKEN)
    c.initialize()
    assert c.session == "sess-42" and c.protocol == "2025-06-18"
    names = [t["name"] for t in c.list_tools()]
    assert names == [t["name"] for t in UPWORK_TOOLS]                   # both pages, SSE answer
    assert server.methods[:3] == ["initialize", "notifications/initialized", "tools/list"]
    assert set(server.sessions_seen) == {"sess-42"}
    out = c.call_tool("find_jobs", {"query": "django"})
    assert out["jobs"][0]["id"] == "~01abc"


def test_non_https_and_private_addresses_are_refused():
    for url in ("http://mcp.upwork.com/mcp", "ftp://x/y", "https://127.0.0.1/mcp", "https://10.0.0.5/mcp",
                "https://user:pw@mcp.upwork.com/mcp", ""):
        with pytest.raises(MCPError):
            MCPClient(url, TOKEN)
    with pytest.raises(ValueError, match="https"):
        op.parse_profile({"upwork_mcp_url": "http://mcp.upwork.com/mcp"})


def test_bad_token_is_reported_without_the_token(loopback):
    s = FakeMCP(token="right")
    try:
        with pytest.raises(MCPError, match="refused the token") as e:
            MCPClient(s.url, TOKEN).initialize()
        assert TOKEN not in str(e.value)
    finally:
        s.close()


def test_discovery_alias_matching_and_mismatch_message(server, loopback):
    out = cbase.discover(upwork.SPEC, server.url, TOKEN)
    assert out["matched"] == {"search": "find_jobs", "job": "get_job_posting", "rates": "get_rate_insights",
                              "draft": "create_proposal_draft", "confirm": "confirm_draft"}
    assert out["missing"] == ["messages"] and not server.calls             # discovery calls no tool
    prefixed = [{"name": "upwork.find_jobs"}, {"name": "Upwork_Confirm_Draft"}]
    assert set(cbase.match(upwork.SPEC, prefixed)) == {"search", "confirm"}
    odd = FakeMCP(tools=[{"name": "list_invoices"}, {"name": "whoami"}])
    try:
        with pytest.raises(cbase.ConnectorError, match="don't match what Foundry expects: list_invoices, whoami"):
            cbase.search_jobs(upwork.SPEC, odd.url, TOKEN, ["django"])
    finally:
        odd.close()


def test_jobs_are_normalised_into_opportunity_rows(server):
    rows = cbase.search_jobs(upwork.SPEC, server.url, TOKEN, ["django", "api"])
    assert server.calls == [("find_jobs", {"query": "django api", "limit": 30})]
    a, b, c = rows
    assert a["id"] == op.oid("upwork", "~01abc") and a["platform"] == "upwork" and a["client"] == "HealthCo"
    assert a["budget"] == "1500 USD" and a["description"] == "Build the API" and a["tags"] == ["python", "django"]
    assert b["budget"] == "30–50/h" and b["url"] == "https://www.upwork.com/jobs/~02def"
    assert c["url"] == ""                                                    # a javascript: link is dropped


def _connect_upwork(app, server, approval="first_use", auto=False):
    if "sales" not in app.rt.cfg.projects:
        app.project_save({"name": "Sales"})
    eid = app.vault_post({"platform": "Upwork", "kind": "token", "mode": "act", "approval": approval,
                          "projects": ["sales"], "agents": ["ravi"], "secret": TOKEN})["id"]
    app.opportunities_profile({"upwork_mcp_url": server.url, "upwork_entry": eid, "upwork_auto": auto,
                               "sources": ["upwork"]})
    return eid


def test_mode_switches_to_api_only_when_url_and_entry_are_set(app, server):
    st = app.opportunities_state()
    assert st["platforms"]["upwork"]["mode"] == "assisted" and st["platforms"]["contra"]["mode"] == "assisted"
    assert st["profile"]["upwork_mcp_url"] == "https://mcp.upwork.com/mcp" and not st["connectors"]["upwork"]["ready"]
    eid = _connect_upwork(app, server)
    st = app.opportunities_state()
    assert st["platforms"]["upwork"]["mode"] == "api" and st["connectors"]["upwork"]["ready"]
    assert st["platforms"]["contra"]["mode"] == "assisted"
    assert app.rt.vault.get(eid)["system"] == "opportunities"                # agents can't call_api it
    assert not app.rt.vault.for_member("ravi", "sales")
    with pytest.raises(PermissionError):                                     # only the owner picks Vault entries
        app.opportunities_post({"action": "profile", "profile": {"upwork_entry": ""}}, {"name": "Tom", "role": "admin"})
    app.opportunities_post({"action": "profile", "profile": {"ai_label": "AI-assisted, human-reviewed."}},
                           {"name": "Tom", "role": "admin"})
    app.opportunities_profile({"upwork_entry": ""})
    assert "system" not in app.rt.vault.get(eid)
    assert app.opportunities_state()["platforms"]["upwork"]["mode"] == "assisted"


def test_test_connection_lists_tools_and_calls_none(app, server):
    with pytest.raises(ValueError, match="MCP URL and Vault entry"):
        app.opportunities_post({"action": "test_connector", "platform": "upwork"})
    eid = _connect_upwork(app, server)
    out = app.opportunities_post({"action": "test_connector", "platform": "upwork"})
    assert "waiting" in out and not out["ok"]                                # first use per project: approve first
    app.rt.vault.grant(eid, "ravi", "sales")
    out = app.opportunities_post({"action": "test_connector", "platform": "upwork"})
    assert out["ok"] and "find_jobs" in out["tools"] and out["matched"]["confirm"] == "confirm_draft"
    assert not server.calls and TOKEN not in json.dumps(out)


def test_scheduled_hunts_need_the_upwork_opt_in(app, server):
    eid = _connect_upwork(app, server)
    app.rt.vault.grant(eid, "ravi", "sales")
    prof = app.rt.cfg.opportunities
    app.submit(op.hunt(app.rt, app._opps(), prof))                          # the scheduler's call
    assert not server.calls
    app.fake.push({"scores": []})
    res = app.opportunities_post({"action": "hunt"})                        # "Hunt now"
    assert res["new"] == 3 and len(server.calls) == 1
    assert app._opps().get(op.oid("upwork", "~01abc"))["client"] == "HealthCo"
    app.opportunities_profile({"upwork_auto": True})
    app.fake.push({"scores": []})
    app.submit(op.hunt(app.rt, app._opps(), app.rt.cfg.opportunities))
    assert len(server.calls) == 2


def _upwork_draft(app):
    o = app.opportunities_post({"action": "add", "platform": "upwork", "title": "Django REST API",
                                "url": "https://www.upwork.com/jobs/~01abc", "qualified": True})
    app._opps().update(o["id"], ext="~01abc")
    app.fake.push({"proposal": PROPOSAL, "price": "$900", "amount": 900, "days": 6})
    app.opportunities_post({"action": "draft", "id": o["id"]})
    return o["id"], app._opps().get(o["id"])["ask"]


def test_approval_drafts_then_confirms_exactly_once_with_the_label(app, server):
    eid = _connect_upwork(app, server)
    oid_, ask = _upwork_draft(app)
    out = app.decide(ask, "approved")["result"]                              # first use: Vault approval first
    assert "waiting on the vault request" in out and not server.calls
    assert app.rt.asks.get(ask).status == "pending" and not app.rt.asks.get(ask).execution
    vask = next(x for x in app.rt.asks.pending() if x.kind == "vault_use")
    app.decide(vask.id, "approved")
    assert "proposal sent on Upwork" in app.decide(ask, "approved")["result"]
    (d_name, d_args), (c_name, c_args) = server.calls
    assert d_name == "create_proposal_draft" and d_args["job_id"] == "~01abc" and d_args["amount"] == 900
    assert d_args["cover_letter"].endswith("— Drafted with AI assistance, reviewed by me.")
    assert (c_name, c_args) == ("confirm_draft", {"draft_id": "D-9"})
    lead = app._opps().get(oid_)
    assert lead["status"] == "sent" and app.rt.asks.get(ask).execution["status"] == "succeeded"
    with pytest.raises(Exception):
        app.decide(ask, "approved")                                          # never twice
    assert len(server.calls) == 2
    audited = [f for d in (app.rt.audit.dir, app.rt.ws.root / ".jm") for f in d.rglob("*") if f.is_file()]
    assert audited and not [f for f in audited if TOKEN in f.read_text(errors="replace")]


def test_failed_confirm_is_uncertain_failed_draft_is_not(app, server):
    eid = _connect_upwork(app, server)
    app.rt.vault.grant(eid, "ravi", "sales")
    oid_, ask = _upwork_draft(app)
    server.tools = [t for t in UPWORK_TOOLS if t["name"] != "confirm_draft"]
    with pytest.raises(Exception, match="don't match"):
        app.decide(ask, "approved")                                          # mismatch: nothing sent, still pending
    assert not server.calls and not app.rt.asks.get(ask).execution and app.rt.asks.get(ask).status == "pending"
    server.tools, server.fail_confirm, server.echo_token = UPWORK_TOOLS, True, True
    with pytest.raises(Exception, match="uncertain") as e:
        app.decide(ask, "approved")
    assert TOKEN not in str(e.value)
    assert app.rt.asks.get(ask).execution["status"] == "uncertain"
    lead = next(o for o in app.opportunities_state()["items"] if o["id"] == oid_)
    assert lead["ask_execution"] == "uncertain"
    with pytest.raises(Exception):
        app.decide(ask, "approved")                                          # no retry after an uncertain send
    assert [n for n, _ in server.calls].count("confirm_draft") == 1


def test_contra_uses_its_own_aliases_and_no_label(app, loopback):
    tools = [{"name": "contra_search_jobs", "inputSchema": {"properties": {"q": {"type": "string"}}}},
             {"name": "prepare_proposal", "inputSchema": {"properties": {"opportunityId": {"type": "string"},
                                                                         "message": {"type": "string"}}}},
             {"name": "confirm_proposal", "inputSchema": {"required": ["confirmationToken"],
                                                          "properties": {"confirmationToken": {"type": "string"}}}}]
    s = FakeMCP(tools=tools)
    try:
        app.project_save({"name": "Sales"})
        eid = app.vault_post({"platform": "Contra", "kind": "token", "mode": "act", "approval": "first_use",
                              "projects": ["sales"], "agents": ["ravi"], "secret": TOKEN})["id"]
        app.opportunities_profile({"contra_mcp_url": s.url, "contra_entry": eid})
        app.rt.vault.grant(eid, "ravi", "sales")
        assert app.opportunities_state()["platforms"]["contra"]["mode"] == "api"
        o = app.opportunities_post({"action": "add", "platform": "contra", "title": "Brand site", "qualified": True})
        app._opps().update(o["id"], ext="opp-7")
        app.fake.push({"proposal": PROPOSAL, "amount": 0, "days": 0})
        app.opportunities_post({"action": "draft", "id": o["id"]})
        ask = app._opps().get(o["id"])["ask"]
        assert "sent on Contra" in app.decide(ask, "approved")["result"]
        (dn, da), (cn, ca) = s.calls
        assert dn == "prepare_proposal" and da == {"opportunityId": "opp-7", "message": PROPOSAL.rstrip()}
        assert cn == "confirm_proposal" and ca == {"confirmationToken": "D-9"}
    finally:
        s.close()
