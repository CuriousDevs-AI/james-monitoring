"""A small, dependency-free MCP client over the Streamable HTTP transport (JSON-RPC 2.0).

Used only by Foundry's own official-platform connectors (Upwork, Contra). The bearer token comes from the Vault
through `Runtime.vault_use` and is passed in here by the caller; it goes only into the `Authorization` header and is
scrubbed from every error text. Network rules are the agent tools' rules (`tools/web.py`): https only, every
connection pinned to a validated public IP, no environment proxies, redirects never followed, bounded reads.

Flow: `initialize` → `notifications/initialized` → `tools/list` (paginated) → `tools/call`. A response may come as
`application/json` or as a `text/event-stream` (SSE) whose events carry JSON-RPC messages; the server's
`Mcp-Session-Id` header is sent back on every later request.

Every read is chunked against a wall-clock deadline (the client's `timeout`, for the whole answer) and a byte cap, so
a server that trickles bytes can't hold a caller longer than that. A 404 on a request that carried a session id means
the session expired: a read (`tools/list`, a search) re-initialises once and retries; a write is never retried.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request

from ..tools import web

PROTOCOL_VERSION = "2025-06-18"
SCHEMES = ("https",)               # tests widen this to http for a loopback fake server; nothing else does
MAX_BYTES = 2_000_000              # per response
MAX_TOOLS = 500
MAX_PAGES = 10
CHUNK = 16_384
READ_VERBS = {"find", "search", "get", "list", "fetch", "read", "lookup", "query"}
WRITE_WORDS = {"create", "confirm", "submit", "send", "draft", "drafts", "prepare", "update", "delete", "apply", "post",
               "proposal", "propose", "accept", "withdraw", "set", "add", "remove", "edit", "save", "publish"}
UA = "Foundry-connector/1.0 (self-hosted)"
CLIENT_INFO = {"name": "foundry", "version": "1.0"}


class MCPError(ValueError):
    pass


class SessionExpired(MCPError):
    pass


def read_bounded(r, cap: int, deadline: float, what: str = "The server", err=MCPError) -> bytes:
    """The whole body of `r`, read in chunks: at most `cap` bytes, finished by the monotonic `deadline`. Each chunk is
    one socket read (`read1`), so a trickling server is caught between chunks, not after the cap fills."""
    read1 = getattr(r, "read1", None)
    if read1 is None:                                    # not a socket stream (a test double): one bounded read
        body = r.read(cap + 1) or b""
        if len(body) > cap:
            raise err(f"{what}'s answer is too large.")
        return body
    buf = bytearray()
    while True:
        if time.monotonic() > deadline:
            raise err(f"{what} didn't answer in time.")
        chunk = read1(min(CHUNK, cap + 1 - len(buf)))
        if not chunk:
            return bytes(buf)
        buf += chunk
        if len(buf) > cap:
            raise err(f"{what}'s answer is too large.")


def _loads(payload):
    """json.loads that turns a hostile nesting depth / size into a clean MCPError."""
    try:
        return json.loads(payload)
    except (RecursionError, MemoryError):
        raise MCPError("The MCP server sent JSON that is too deeply nested or too large.") from None


def is_read_tool(name: str) -> bool:
    """A tool whose name says it only reads (find_jobs, get_job_posting, …) — safe to retry on an expired session."""
    words = [w for w in re.split(r"[^a-z]+", re.sub(r"([a-z])([A-Z])", r"\1_\2", name or "").lower()) if w]
    return bool(words) and words[0] in READ_VERBS and not WRITE_WORDS.intersection(words)


def check_url(url: str) -> str:
    """The server URL: https (no credentials in it, no fragment), a public host. Returns it normalised."""
    url = str(url or "").strip()
    u = urllib.parse.urlparse(url)
    if u.scheme not in SCHEMES or not u.hostname:
        raise MCPError("The MCP server URL must be an https:// address.")
    if u.username or u.password or u.fragment:
        raise MCPError("The MCP server URL can't carry a user name, password or #fragment.")
    try:
        web.check_public_url(url)
    except web.ToolError as e:
        raise MCPError(f"The MCP server URL isn't reachable safely: {e}.") from None
    return url


class MCPClient:
    def __init__(self, url: str, token: str, timeout: float = 30, max_bytes: int = MAX_BYTES,
                 blocked: list[str] | None = None):
        self.url = check_url(url)
        self.token = str(token or "")
        self.timeout = timeout
        self.max_bytes = max_bytes
        self.blocked = blocked or []
        self.session = ""
        self.protocol = ""
        self.server_info: dict = {}
        self._next = 0

    # -- helpers -----------------------------------------------------------------------------
    def _scrub(self, text) -> str:
        text = str(text or "")
        return text.replace(self.token, "[secret]") if self.token else text

    def _headers(self) -> dict:
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream", "User-Agent": UA}
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        if self.session:
            h["Mcp-Session-Id"] = self.session
        if self.protocol:
            h["MCP-Protocol-Version"] = self.protocol
        return h

    def _send(self, message: dict):
        req = urllib.request.Request(self.url, data=json.dumps(message).encode(), method="POST",
                                     headers=self._headers())
        try:
            return web._open(req, self.blocked, timeout=self.timeout, follow_redirects=False)
        except urllib.error.HTTPError as e:
            if 300 <= e.code < 400:
                raise MCPError(f"The MCP server answered with a redirect ({e.code}); Foundry never follows "
                               "redirects with a credential. Check the server URL.") from None
            body = ""
            try:
                body = (e.read(2000) or b"").decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                pass
            if e.code in (401, 403):
                raise MCPError(f"The MCP server refused the token ({e.code}) — check the Vault entry.") from None
            if e.code == 404 and self.session:
                raise SessionExpired("The MCP session expired (404).") from None
            raise MCPError(f"The MCP server answered {e.code}: {self._scrub(body)[:300]}") from None
        except (urllib.error.URLError, TimeoutError, OSError, web.ToolError) as e:
            raise MCPError(f"Couldn't reach the MCP server: {self._scrub(getattr(e, 'reason', e))}"[:300]) from None

    def _read_json(self, r, deadline: float | None = None) -> object:
        deadline = time.monotonic() + self.timeout if deadline is None else deadline
        body = read_bounded(r, self.max_bytes, deadline, "The MCP server")
        try:
            return _loads(body or b"null")
        except MCPError:
            raise
        except ValueError:
            raise MCPError("The MCP server sent invalid JSON.") from None

    def _lines(self, r, deadline: float):
        """The stream's lines, read in chunks (never a blocking readline): bounded by size and the deadline."""
        read1 = getattr(r, "read1", None) or r.read
        total, buf = 0, b""
        while True:
            if time.monotonic() > deadline:
                raise MCPError("The MCP server didn't answer in time.")
            chunk = read1(CHUNK)
            total += len(chunk or b"")
            if total > self.max_bytes:
                raise MCPError("The MCP server's answer is too large.")
            if not chunk:
                if buf:
                    yield buf
                return
            buf += chunk
            *done, buf = buf.split(b"\n")
            yield from done

    def _read_sse(self, r, want_id: int, deadline: float | None = None):
        """Read events until the response with our id arrives (server notifications/requests in between are
        skipped). Bounded by size and time."""
        deadline = time.monotonic() + self.timeout if deadline is None else deadline
        data: list[str] = []
        for line in self._lines(r, deadline):
            text = line.decode("utf-8", "replace").rstrip("\r\n")
            if text == "":
                if data:
                    found = self._match("\n".join(data), want_id)
                    data = []
                    if found is not None:
                        return found
                continue
            if text.startswith(":"):
                continue
            field, _, value = text.partition(":")
            if field == "data":
                data.append(value[1:] if value.startswith(" ") else value)
        if data:                                           # stream ended
            found = self._match("\n".join(data), want_id)
            if found is not None:
                return found
        raise MCPError("The MCP server closed the stream without an answer.")

    @staticmethod
    def _match(payload: str, want_id: int):
        try:
            msg = _loads(payload)
        except MCPError:
            raise
        except ValueError:
            return None
        for m in msg if isinstance(msg, list) else [msg]:
            if isinstance(m, dict) and m.get("id") == want_id and ("result" in m or "error" in m):
                return m
        return None

    def _session_from(self, r) -> None:
        sid = r.headers.get("Mcp-Session-Id") or ""
        if sid:
            if not re.fullmatch(r"[\x21-\x7e]{1,256}", sid):
                raise MCPError("The MCP server sent an invalid session id.")
            self.session = sid

    # -- JSON-RPC ----------------------------------------------------------------------------
    def request(self, method: str, params: dict | None = None, read_only: bool = False):
        """One JSON-RPC call. `read_only`: on an expired session (404) re-initialise once and retry; otherwise an
        expired session is reported and the call is never repeated (a write must not be sent twice)."""
        try:
            return self._request(method, params)
        except SessionExpired:
            if not read_only:
                raise MCPError(f"The MCP session expired (404) before {method} — nothing was confirmed and nothing "
                               "will be retried. Try again.") from None
        self.session, self.protocol = "", ""
        self.initialize()
        try:
            return self._request(method, params)
        except SessionExpired:
            raise MCPError("The MCP session expired again right after reconnecting — try again later.") from None

    def _request(self, method: str, params: dict | None = None):
        deadline = time.monotonic() + self.timeout
        self._next += 1
        rid = self._next
        msg = {"jsonrpc": "2.0", "id": rid, "method": method, **({"params": params} if params is not None else {})}
        with self._send(msg) as r:
            if method == "initialize":
                self._session_from(r)
            ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype == "text/event-stream":
                resp = self._read_sse(r, rid, deadline)
            elif ctype == "application/json":
                resp = self._read_json(r, deadline)
                if isinstance(resp, list):
                    resp = next((m for m in resp if isinstance(m, dict) and m.get("id") == rid), None)
            else:
                raise MCPError(f"The MCP server answered with {ctype or 'no content type'}, not JSON or SSE.")
        if not isinstance(resp, dict) or resp.get("id") != rid:
            raise MCPError(f"The MCP server's answer to {method} didn't match the request.")
        if "error" in resp:
            err = resp.get("error") or {}
            raise MCPError(f"{method} failed: {self._scrub(err.get('message') if isinstance(err, dict) else err)[:300]}")
        return resp.get("result")

    def notify(self, method: str, params: dict | None = None) -> None:
        msg = {"jsonrpc": "2.0", "method": method, **({"params": params} if params is not None else {})}
        with self._send(msg) as r:
            read_bounded(r, 64_000, time.monotonic() + self.timeout, "The MCP server")   # 202, normally empty

    def initialize(self) -> dict:
        res = self.request("initialize", {"protocolVersion": PROTOCOL_VERSION, "capabilities": {},
                                          "clientInfo": CLIENT_INFO})
        if not isinstance(res, dict):
            raise MCPError("The MCP server's initialize answer is malformed.")
        self.protocol = str(res.get("protocolVersion") or PROTOCOL_VERSION)[:40]
        self.server_info = res.get("serverInfo") if isinstance(res.get("serverInfo"), dict) else {}
        self.notify("notifications/initialized")
        return res

    def list_tools(self) -> list[dict]:
        tools, cursor = [], None
        for _ in range(MAX_PAGES):
            res = self.request("tools/list", {"cursor": cursor} if cursor else {}, read_only=True)
            if not isinstance(res, dict):
                raise MCPError("The MCP server's tools/list answer is malformed.")
            for t in res.get("tools") or []:
                if isinstance(t, dict) and isinstance(t.get("name"), str):
                    tools.append({"name": t["name"][:120], "description": str(t.get("description") or "")[:500],
                                  "inputSchema": t.get("inputSchema") if isinstance(t.get("inputSchema"), dict)
                                  else {}})
            cursor = res.get("nextCursor")
            if not cursor or len(tools) >= MAX_TOOLS:
                break
        return tools[:MAX_TOOLS]

    def call_tool(self, name: str, arguments: dict, read_only: bool | None = None):
        """The tool's result: its structured content if any, else its text parsed as JSON when possible, else the
        text. A tool-level error (`isError`) raises with the tool's message (scrubbed). `read_only` (default: from
        the tool's name, see `is_read_tool`) allows one reconnect on an expired session."""
        if read_only is None:
            read_only = is_read_tool(name)
        res = self.request("tools/call", {"name": name, "arguments": arguments}, read_only=read_only)
        if not isinstance(res, dict):
            raise MCPError(f"{name}: malformed result.")
        texts = [str(c.get("text") or "") for c in res.get("content") or []
                 if isinstance(c, dict) and c.get("type") == "text"]
        if res.get("isError"):
            raise MCPError(f"{name} failed: {self._scrub(' '.join(texts))[:400] or 'no details'}")
        if isinstance(res.get("structuredContent"), (dict, list)):
            return res["structuredContent"]
        joined = "\n".join(texts)
        try:
            return _loads(joined)
        except MCPError:
            raise
        except ValueError:
            return joined


def connect(url: str, token: str, timeout: float = 30) -> MCPClient:
    c = MCPClient(url, token, timeout=timeout)
    c.initialize()
    return c
