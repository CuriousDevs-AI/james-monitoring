"""Tools round 2: reading fetched files (PDF/CSV/JSON/Markdown, binaries refused), per-tool daily caps, GitHub Pages
deploys (local bare repo) and Connect Google (installed-app loopback + PKCE, against a fake token endpoint)."""
import base64
import hashlib
import json
import subprocess
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from james_monitoring.llm.fake import FakeLLM
from james_monitoring.runtime import Event
from james_monitoring.server import GET_PERMS, POST_PERMS, App
from james_monitoring.tools import oauth, web
from james_monitoring.tools.web import ToolError, ToolSettings


def make_pdf(lines: list[str]) -> bytes:
    """A minimal one-page PDF with real text (Helvetica), xref offsets computed."""
    text = "BT /F1 12 Tf 72 720 Td " + " ".join(f"({ln}) Tj 0 -16 Td" for ln in lines) + " ET"
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>",
            b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
            b"/Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length %d >>\nstream\n" % len(text) + text.encode() + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offs)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return out


FILES = {
    "/data.csv": ("text/csv", b"name,score\nada,9\nlin,7\n"),
    "/data.json": ("application/json", b'{"ok": true, "items": [1, 2]}'),
    "/notes.md": ("text/markdown; charset=utf-8", b"# Plan\n\n- ship it\n"),
    "/report.pdf": ("application/pdf", make_pdf(["Quarterly report", "Revenue grew 12 percent"])),
    "/blob.pdf": ("application/octet-stream", make_pdf(["Sniffed by magic bytes"])),
    "/broken.pdf": ("application/pdf", b"%PDF-1.4\nthis is not really a pdf"),
    "/app.zip": ("application/zip", b"PK\x03\x04" + b"\0" * 64),
    "/raw.bin": ("application/octet-stream", b"\x7fELF\0\0\0binary"),
    "/plain": ("", b"just some unlabelled text\n"),
}


class _H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        ctype, body = FILES.get(self.path, ("text/plain", b"?"))
        self.send_response(200)
        if ctype:
            self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@pytest.fixture
def site(monkeypatch):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    real = web._ip_allowed
    monkeypatch.setattr(web, "_ip_allowed", lambda ip: str(ip) == "127.0.0.1" or real(ip))
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


# -- 1. reading fetched files -------------------------------------------------------------------
def test_fetch_reads_text_files_with_their_kind(site):
    out = web.fetch_url(site + "/data.csv", ToolSettings())
    assert "— CSV" in out and "ada,9" in out
    out = web.fetch_url(site + "/data.json", ToolSettings())
    assert "— JSON" in out and '"items": [1, 2]' in out
    out = web.fetch_url(site + "/notes.md", ToolSettings())
    assert "— Markdown" in out and "# Plan" in out and "- ship it" in out
    assert "unlabelled text" in web.fetch_url(site + "/plain", ToolSettings())


def test_fetch_reads_pdf_text_and_sniffs_magic_bytes(site):
    out = web.fetch_url(site + "/report.pdf", ToolSettings())
    assert "PDF, 1 page" in out and "Quarterly report" in out and "Revenue grew 12 percent" in out
    assert "[page 1]" in out
    assert "Sniffed by magic bytes" in web.fetch_url(site + "/blob.pdf", ToolSettings())
    with pytest.raises(ToolError, match="couldn't read the PDF"):
        web.fetch_url(site + "/broken.pdf", ToolSettings())


def test_fetch_refuses_binaries_with_their_type(site):
    with pytest.raises(ToolError, match=r"application/zip \(68 bytes\).*never opens or runs"):
        web.fetch_url(site + "/app.zip", ToolSettings())
    with pytest.raises(ToolError, match="application/octet-stream"):
        web.fetch_url(site + "/raw.bin", ToolSettings())


def test_pdf_size_and_page_caps(site, monkeypatch):
    monkeypatch.setattr(web, "MAX_FILE_BYTES", 100)
    with pytest.raises(ToolError, match="limit|too large"):
        web.fetch_url(site + "/report.pdf", ToolSettings())
    monkeypatch.undo()
    monkeypatch.setattr(web, "MAX_PDF_PAGES", 0)
    assert "text of the first 0" in web._pdf_text(FILES["/report.pdf"][1], "u")[0]


def test_pdf_without_pypdf_says_how_to_install(site, monkeypatch):
    import sys
    monkeypatch.setitem(sys.modules, "pypdf", None)
    with pytest.raises(ToolError, match=r"james-monitoring\[pdf\]"):
        web.fetch_url(site + "/report.pdf", ToolSettings())


# -- app fixture ----------------------------------------------------------------------------------
@pytest.fixture
def app(tmp_path, monkeypatch):
    for k in (oauth.CLIENT_ID_ENV, oauth.CLIENT_SECRET_ENV, "VAULT_GOOGLE_OAUTH"):
        monkeypatch.delenv(k, raising=False)            # restored (absent) after the test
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


def test_fetched_pdf_is_untrusted_and_taints_the_turn(app, site):
    riya = app.rt.cfg.member("riya")
    ev = Event("dm", "read the report", sender="maria", project="shop")
    out = app.submit(app.rt._do_tool(riya, {"type": "fetch_url", "url": site + "/report.pdf"}, ev), timeout=30)
    assert "Revenue grew" in out and ev.meta["tainted"] == "fetch_url"
    assert "PDFs" in web.spec_for(ToolSettings(), has_api=False)


# -- 2. per-tool daily caps -------------------------------------------------------------------------
def test_caps_are_validated():
    assert web.parse_settings({"caps": {"fetch_url": 3, "web_search": 0}}).caps == {"fetch_url": 3}
    for bad in ({"teleport": 1}, {"fetch_url": -1}, {"fetch_url": "lots"}, {"fetch_url": True}, [1]):
        with pytest.raises(ValueError):
            web.parse_settings({"caps": bad})


def test_fetch_cap_refuses_after_n_uses_and_names_the_cap(app, site):
    st = app.tools_save({"caps": {"fetch_url": 2, "web_search": ""}})
    assert st["caps"] == {"fetch_url": 2} and "browser_steps" in st["cap_keys"]
    riya, rt = app.rt.cfg.member("riya"), app.rt
    ev = Event("dm", "read", sender="maria", project="shop")
    a = {"type": "fetch_url", "url": site + "/data.csv"}
    for _ in range(2):
        assert "ada,9" in app.submit(rt._do_tool(riya, a, ev), timeout=30)
    with pytest.raises(ToolError, match=r"cap of 2 fetch url uses \(tools\.caps\.fetch_url\)"):
        app.submit(rt._do_tool(riya, a, ev), timeout=30)
    assert rt.tool_uses_today("riya") == {"fetch_url": 2}
    assert app.tools_state()["usage_today"]["riya"] == {"fetch_url": 2}
    assert any(e["action"] == "tool cap reached" for e in rt.audit.entries(limit=20))
    # inside a turn the refusal comes back to the model as a tool error, not a crash
    fed = app.submit(rt._browse_for_model(riya, [a], ev), timeout=30)
    assert "tools.caps.fetch_url" in fed
    # a per-person override lifts it (0 = no cap)
    raw = app.raw()
    next(t for t in raw["team"] if t["id"] == "riya")["tool_caps"] = {"fetch_url": 0}
    app.save_raw(raw)
    app.load()
    assert app.rt.cfg.tool_caps(app.rt.cfg.member("riya")) == {}
    assert "ada,9" in app.submit(app.rt._do_tool(app.rt.cfg.member("riya"), a, ev), timeout=30)


def test_call_api_cap_counts_only_uses_that_ran(app, monkeypatch):
    monkeypatch.setattr(web, "check_public_url", lambda url, blocked=None: url)

    class R:
        status = 200

        def read(self, n=-1):
            return b"{}"

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    monkeypatch.setattr(web, "_open", lambda req, blocked, timeout=20, follow_redirects=True: R())
    eid = app.vault_post({"platform": "Shop API", "kind": "token", "mode": "read", "approval": "first_use",
                          "projects": ["shop"], "base_url": "https://api.shop.test", "secret": "tok"})["id"]
    app.tools_save({"caps": {"call_api": 1}})
    rt, riya = app.rt, app.rt.cfg.member("riya")
    ev = Event("dm", "x", sender="maria", project="shop")
    a = {"type": "call_api", "entry": eid, "method": "GET", "path": "/v1"}
    assert app.submit(rt._do_tool(riya, a, ev), timeout=30).startswith("⏳")      # waiting: not counted
    assert rt.tool_uses_today("riya") == {}
    app.decide(next(x for x in rt.asks.pending() if x.kind == "vault_use").id, "approved")
    assert "→ 200" in app.submit(rt._do_tool(riya, a, ev), timeout=30)
    with pytest.raises(ToolError, match="tools.caps.call_api"):
        app.submit(rt._do_tool(riya, a, ev), timeout=30)


def test_browser_steps_are_capped(app, monkeypatch):
    app.tools_save({"caps": {"browser_steps": 1}})
    rt, riya = app.rt, app.rt.cfg.member("riya")
    monkeypatch.setattr(rt, "_browser_precheck", lambda *a, **k: None)

    class Res:
        status, summary, content, reason = "ok", "opened", "", ""

    async def run(*a, **k):
        return Res()
    monkeypatch.setattr(rt.browser, "run", run)
    ev = Event("dm", "x", sender="maria", project="shop")
    a = {"type": "browser_open", "integration": "x", "url": "https://example.com"}
    assert app.submit(rt._do_browser(riya, a, ev), timeout=30) == "opened"
    with pytest.raises(ToolError, match="browser steps.*tools.caps.browser_steps"):
        app.submit(rt._do_browser(riya, a, ev), timeout=30)


def test_member_detail_shows_caps_and_usage(app):
    app.tools_save({"caps": {"web_search": 5}})
    d = app._member_tools(app.rt.cfg.member("riya"))
    assert d["tool_caps"] == {"web_search": 5} and d["tool_uses_today"] == {}


# -- 3. GitHub Pages ----------------------------------------------------------------------------------
def _git(*a, cwd=None):
    return subprocess.run(["git", *a], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


@pytest.fixture
def pages_repo(tmp_path):
    remote = tmp_path / "remote.git"
    _git("init", "--quiet", "--bare", "-b", "main", str(remote))
    repo = tmp_path / "repo"
    repo.mkdir()
    _git("init", "--quiet", "-b", "main", cwd=repo)
    _git("config", "user.email", "t@t", cwd=repo)
    _git("config", "user.name", "t", cwd=repo)
    (repo / "README.md").write_text("hi\n")
    (repo / "dist").mkdir()
    (repo / "dist" / "index.html").write_text("<h1>v1</h1>")
    _git("add", ".", cwd=repo)
    _git("commit", "--quiet", "-m", "init", cwd=repo)
    _git("remote", "add", "origin", str(remote), cwd=repo)
    _git("push", "--quiet", "origin", "main", cwd=repo)
    return repo, remote


def test_github_pages_pushes_the_folder_as_a_fast_forward(pages_repo):
    repo, remote = pages_repo
    main_before = _git("rev-parse", "main", cwd=remote)
    out = web.run_deploy("github-pages", repo, "dist", "")
    assert "pushed" in out and "gh-pages" in out
    first = _git("rev-parse", "gh-pages", cwd=remote)
    assert _git("show", "gh-pages:index.html", cwd=remote) == "<h1>v1</h1>"
    assert "README.md" not in _git("ls-tree", "--name-only", "gh-pages", cwd=remote)   # only the folder
    (repo / "dist" / "index.html").write_text("<h1>v2</h1>")
    web.run_deploy("github-pages", repo, "dist", "")
    assert _git("show", "gh-pages:index.html", cwd=remote) == "<h1>v2</h1>"
    assert _git("rev-parse", "gh-pages^", cwd=remote) == first                      # parent = old tip
    assert "already up to date" in web.run_deploy("github-pages", repo, "dist", "")
    assert _git("rev-parse", "main", cwd=remote) == main_before                     # other branches untouched
    assert _git("status", "--porcelain", cwd=repo) == "" or "dist" in _git("status", "--porcelain", cwd=repo)
    assert _git("rev-parse", "--abbrev-ref", "HEAD", cwd=repo) == "main"            # checkout untouched


def test_github_pages_never_forces_over_a_moved_branch(pages_repo, monkeypatch):
    repo, remote = pages_repo
    web.run_deploy("github-pages", repo, "dist", "")
    real = subprocess.run

    def racing(cmd, *a, **k):          # someone else pushes gh-pages between our fetch and our push
        if isinstance(cmd, list) and "push" in cmd and "--git-dir" in cmd:
            other = Path(str(remote)).parent / "other"
            if not other.exists():
                real(["git", "clone", "--quiet", "-b", "gh-pages", str(remote), str(other)], check=True)
                (other / "x.txt").write_text("theirs")
                real(["git", "-C", str(other), "add", "."], check=True)
                real(["git", "-C", str(other), "-c", "user.name=o", "-c", "user.email=o@o", "commit", "-qm", "o"],
                     check=True)
                real(["git", "-C", str(other), "push", "-q", "origin", "gh-pages"], check=True)
        return real(cmd, *a, **k)
    monkeypatch.setattr(subprocess, "run", racing)
    (repo / "dist" / "index.html").write_text("<h1>v3</h1>")
    with pytest.raises(ToolError, match="git push"):
        web.run_deploy("github-pages", repo, "dist", "")
    monkeypatch.undo()
    assert _git("show", "gh-pages:x.txt", cwd=remote) == "theirs"                     # their work kept


def test_github_pages_guards(pages_repo):
    repo, _ = pages_repo
    with pytest.raises(ToolError, match="not the whole repo"):
        web.run_deploy("github-pages", repo, ".", "")
    (repo / "dist" / ".foundry").mkdir()
    with pytest.raises(ToolError, match=".foundry"):
        web.run_deploy("github-pages", repo, "dist", "")
    (repo / "dist" / ".foundry").rmdir()
    (repo / "dist" / "sub" / ".git").mkdir(parents=True)
    with pytest.raises(ToolError, match="contains .git"):
        web.run_deploy("github-pages", repo, "dist", "")
    (repo / "dist" / "sub" / ".git").rmdir()
    with pytest.raises(ToolError, match="owner/name"):
        web.run_deploy("github-pages", repo, "dist", "", gh_repo="../evil")
    assert web._pages_site("https://github.com/acme/site.git") == "https://acme.github.io/site/"
    assert web._pages_site("git@github.com:acme/acme.github.io.git") == "https://acme.github.io/"
    assert web._shown_remote("https://x-access-token:abc@github.com/a/b.git") == "https://github.com/a/b.git"


def test_github_pages_deploy_from_an_agent_waits_for_the_owner_and_needs_no_vault(app, pages_repo):
    repo, remote = pages_repo
    raw = app.raw()
    raw["projects"]["shop"]["repo"] = str(repo)
    app.save_raw(raw)
    app.load()
    rt, riya = app.rt, app.rt.cfg.member("riya")
    a = {"type": "deploy", "target": "github-pages", "dir": "dist", "project": "shop"}
    out = app.submit(rt._apply(riya, a, Event("dm", "publish", sender="maria", project="shop")), timeout=30)
    ask = next(x for x in rt.asks.pending() if x.kind == "action")
    assert ask.id in out and not any(x.kind == "vault_use" for x in rt.asks.pending())
    with pytest.raises(subprocess.CalledProcessError):
        _git("rev-parse", "--verify", "gh-pages", cwd=remote)                          # nothing ran yet
    app.decide(ask.id, "approved")
    assert _git("show", "gh-pages:index.html", cwd=remote) == "<h1>v1</h1>"
    assert rt.tool_uses_today("riya") == {"deploy": 1}


# -- 4. Connect Google ---------------------------------------------------------------------------------
class _Google(BaseHTTPRequestHandler):
    """A fake Google token + revoke endpoint."""
    calls: list = []

    def log_message(self, *a):
        pass

    def do_POST(self):
        form = dict(urllib.parse.parse_qsl(self.rfile.read(int(self.headers["Content-Length"])).decode()))
        type(self).calls.append((self.path, form))
        if self.path == "/revoke":
            self.send_response(200)
            self.end_headers()
            return
        if form.get("grant_type") == "authorization_code":
            if form.get("code") != "good-code":
                body, code = {"error": "invalid_grant", "error_description": "Bad Request"}, 400
            else:
                body, code = {"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3599,
                              "token_type": "Bearer", "scope": oauth.APIS["sheets"]["read"]}, 200
        else:
            n = sum(1 for p, f in type(self).calls if f.get("grant_type") == "refresh_token")
            body, code = {"access_token": f"at-r{n}", "expires_in": 3599}, 200
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


@pytest.fixture
def google(monkeypatch):
    _Google.calls = []
    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Google)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    real = web._ip_allowed
    monkeypatch.setattr(web, "_ip_allowed", lambda ip: str(ip) == "127.0.0.1" or real(ip))
    monkeypatch.setattr(oauth, "TOKEN_URL", base + "/token")
    monkeypatch.setattr(oauth, "REVOKE_URL", base + "/revoke")
    yield _Google
    srv.shutdown()


def test_loopback_redirect_only():
    assert oauth.loopback_redirect("127.0.0.1:8765") == "http://127.0.0.1:8765/oauth/google/callback"
    assert oauth.loopback_redirect("localhost:9000").startswith("http://localhost:9000/")
    assert oauth.loopback_redirect("[::1]:8765") == "http://[::1]:8765/oauth/google/callback"
    for bad in ("foundry.example.com", "10.0.0.5:8765", "127.0.0.1.evil.com:80", "localhost:x", ""):
        with pytest.raises(oauth.OAuthError, match="on this machine"):
            oauth.loopback_redirect(bad)


def test_google_routes_are_owner_only():
    assert GET_PERMS["/api/oauth/google"] == POST_PERMS["/api/oauth/google"] == "owner"


def _connect(app, apis=("sheets",), write=False):
    app.google_oauth_post({"action": "client", "client_id": "123-abc.apps.googleusercontent.com",
                           "client_secret": "GOCSPX-secret_1"})
    out = app.google_oauth_post({"action": "start", "apis": list(apis), "write": write, "projects": ["shop"]},
                                host="127.0.0.1:8765")
    q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(out["url"]).query))
    return out, q


def test_connect_google_flow_with_pkce_and_state(app, google):
    with pytest.raises(ValueError, match="client id"):
        app.google_oauth_post({"action": "start", "apis": ["sheets"], "projects": ["shop"]}, host="127.0.0.1:1")
    out, q = _connect(app)
    assert out["url"].startswith(oauth.AUTH_URL) and q["code_challenge_method"] == "S256"
    assert q["redirect_uri"] == "http://127.0.0.1:8765/oauth/google/callback" and q["access_type"] == "offline"
    assert q["scope"] == oauth.APIS["sheets"]["read"] and q["client_id"].startswith("123-abc")
    with pytest.raises(ValueError, match="on this machine"):
        app.google_oauth_post({"action": "start", "apis": ["sheets"], "projects": ["shop"]}, host="evil.com")
    code, text = app.google_oauth_callback({"state": "forged", "code": "good-code"})
    assert code == 400 and "unknown or expired" in text and not google.calls
    code, text = app.google_oauth_callback({"state": q["state"], "code": "good-code"})
    assert code == 200 and "Google Sheets" in text
    path, form = google.calls[-1]
    assert path == "/token" and form["grant_type"] == "authorization_code"
    assert form["redirect_uri"] == q["redirect_uri"] and form["client_secret"] == "GOCSPX-secret_1"
    challenge = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=")
    assert challenge.decode() == q["code_challenge"]                                     # PKCE verifier matches
    code, text = app.google_oauth_callback({"state": q["state"], "code": "good-code"})  # single use
    assert code == 400
    st = app.google_oauth_state()
    assert st["connected"] and st["apis"] == ["sheets"] and st["entries"] == ["google_sheets"]
    assert st["verified_live"] is False
    v = app.rt.vault
    tok = v.get("google_oauth")
    assert tok["system"] == "google_oauth" and tok["managed"] == "google"
    sheets = v.get("google_sheets")
    assert sheets["oauth"] == "google_oauth" and sheets["base_url"] == "https://sheets.googleapis.com"
    assert sheets["mode"] == "read" and not sheets.get("system")
    rows = {e["id"]: e for e in app.vault_state()["entries"]}
    assert rows["google_sheets"]["secret"] == "connected account"
    assert "rt-1" not in json.dumps(app.vault_state()) and "at-1" not in json.dumps(app.google_oauth_state())
    assert "rt-1" not in json.dumps(app.rt.audit.entries(limit=50))
    with pytest.raises(ValueError, match="managed by Connect Google"):
        app.vault_post({"action": "secret", "id": "google_sheets", "secret": "x"})


def test_google_error_and_bad_code_are_reported(app, google):
    _, q = _connect(app)
    code, text = app.google_oauth_callback({"state": q["state"], "error": "access_denied"})
    assert code == 400 and "access_denied" in text
    _, q = _connect(app)
    code, text = app.google_oauth_callback({"state": q["state"], "code": "bad"})
    assert code == 400 and "invalid_grant" in text and not app.google_oauth_state()["connected"]


def test_expired_flow_is_refused(app, google, monkeypatch):
    _, q = _connect(app)
    real = time.time
    monkeypatch.setattr(oauth.time, "time", lambda: real() + oauth.FLOW_TTL + 5)
    code, text = app.google_oauth_callback({"state": q["state"], "code": "good-code"})
    assert code == 400 and "expired" in text


def test_call_api_uses_and_refreshes_the_google_token(app, google, monkeypatch):
    _, q = _connect(app)
    assert app.google_oauth_callback({"state": q["state"], "code": "good-code"})[0] == 200
    seen = []

    class R:
        status = 200

        def __init__(self, body):
            self.b = body

        def read(self, n=-1):
            return self.b

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False
    real_open = web._open

    def fake_open(req, blocked, timeout=20, follow_redirects=True):
        if "googleapis.com" in req.full_url and "oauth2" not in req.full_url:
            seen.append(req.get_header("Authorization"))
            return R(json.dumps({"values": [["a", "b"]]}).encode())
        return real_open(req, blocked, timeout, follow_redirects)
    monkeypatch.setattr(web, "_open", fake_open)
    real_check = web.check_public_url
    monkeypatch.setattr(web, "check_public_url",
                        lambda url, blocked=None: url if "googleapis.com" in url else real_check(url, blocked))
    rt, riya = app.rt, app.rt.cfg.member("riya")
    ev = Event("dm", "read the sheet", sender="maria", project="shop")
    a = {"type": "call_api", "entry": "google_sheets", "method": "GET", "path": "/v4/spreadsheets/S1/values/A1:B2"}
    assert app.submit(rt._do_tool(riya, a, ev), timeout=30).startswith("⏳")              # first use: approval
    app.decide(next(x for x in rt.asks.pending() if x.kind == "vault_use").id, "approved")
    out = app.submit(rt._do_tool(riya, a, ev), timeout=30)
    assert "→ 200" in out and seen[-1] == "Bearer at-1" and "at-1" not in out
    n_token_calls = len(google.calls)
    # expire the stored access token: the next call refreshes it through the token endpoint first
    store = app.rt.cfg.secret_store
    b = oauth._bundle(store, rt.vault)
    b["expires_at"] = int(time.time()) - 10
    oauth._save_bundle(store, rt.vault, b)
    out = app.submit(rt._do_tool(riya, a, ev), timeout=30)
    path, form = google.calls[-1]
    assert len(google.calls) == n_token_calls + 1 and form["grant_type"] == "refresh_token"
    assert form["refresh_token"] == "rt-1" and seen[-1] == "Bearer at-r1"
    assert oauth._bundle(store, rt.vault)["refresh_token"] == "rt-1"                     # kept (not rotated)
    out = app.submit(rt._do_tool(riya, a, ev), timeout=30)                              # still fresh: no refresh
    assert len(google.calls) == n_token_calls + 1 and seen[-1] == "Bearer at-r1"
    # agents can't use the token entry itself
    a2 = {**a, "entry": "google_oauth"}
    with pytest.raises(ValueError, match="reserved for Foundry itself"):
        app.submit(rt._do_tool(riya, a2, ev), timeout=30)


def test_disconnect_revokes_and_removes(app, google):
    _, q = _connect(app)
    assert app.google_oauth_callback({"state": q["state"], "code": "good-code"})[0] == 200
    out = app.google_oauth_post({"action": "disconnect"})
    assert out["revoked"] and set(out["removed"]) >= {"google_oauth"}
    path, form = google.calls[-1]
    assert path == "/revoke" and form["token"] == "rt-1"
    assert not app.google_oauth_state()["connected"]
    assert not [e for e in app.rt.vault.entries() if e.get("managed")]
    assert app.rt.cfg.secret_store.get("VAULT_GOOGLE_OAUTH") == ""
    assert any(e["action"] == "google disconnected" for e in app.rt.audit.entries(limit=20))


def test_only_granted_scopes_become_entries(app, google):
    _, q = _connect(app, apis=("sheets", "docs"))     # the fake grants only sheets (read)
    assert app.google_oauth_callback({"state": q["state"], "code": "good-code"})[0] == 200
    assert app.google_oauth_state()["entries"] == ["google_sheets"]


def test_callback_route_needs_no_console_key_but_a_valid_state(app, google):
    from james_monitoring.server import make_handler
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app, "k"))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}"
    import urllib.error
    import urllib.request
    try:
        hdr = {"X-JM-Key": "k", "Content-Type": "application/json", "Host": f"127.0.0.1:{srv.server_address[1]}"}
        app.google_oauth_post({"action": "client", "client_id": "123-abc.apps.googleusercontent.com",
                               "client_secret": "GOCSPX-secret_1"})
        r = urllib.request.urlopen(urllib.request.Request(base + "/api/oauth/google", method="POST", headers=hdr,
                                   data=json.dumps({"action": "start", "apis": ["sheets"],
                                                    "projects": ["shop"]}).encode()))
        url = json.loads(r.read())["url"]
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlparse(url).query))
        assert q["redirect_uri"] == base + "/oauth/google/callback"
        with pytest.raises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(base + "/oauth/google/callback?state=nope&code=good-code")
        assert e.value.code == 400
        page = urllib.request.urlopen(base + "/oauth/google/callback?" + urllib.parse.urlencode(
            {"state": q["state"], "code": "good-code"})).read().decode()
        assert "Google is connected" in page
        with pytest.raises(urllib.error.HTTPError) as e:            # the state API itself still needs the key
            urllib.request.urlopen(base + "/api/oauth/google")
        assert e.value.code == 403
    finally:
        srv.shutdown()
