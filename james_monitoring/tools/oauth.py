"""Connected accounts: "Connect Google" (OAuth 2.0 for installed apps, loopback redirect + PKCE).

The founder registers their own Google OAuth client (type "Desktop app") and pastes its id and secret in
Integrations. "Connect Google" gives the console a consent URL that the founder opens in a new tab of their own
browser (nothing is automated). Google sends the browser back to Foundry's own `/oauth/google/callback` on
localhost; the `state` must match a flow this process started in the last 10 minutes (single use), and the code is
exchanged with the PKCE verifier only this process knows.

Tokens live in the Vault: a system-managed entry (`google_oauth`, agents can't use it) whose secret is the token
bundle (access + refresh token, expiry, scopes). For each Google API the founder picked, an agent-facing entry
(`google_sheets`, `google_docs`, `google_drive`) with that API's base URL points at the token entry (`oauth`), so
`call_api` works through the normal Vault rules; its access token is refreshed through the token endpoint when it
has expired. Every HTTP call goes through the pinned opener (public addresses only, no redirects followed).

Not verified against live Google — the flow follows Google's documented installed-app flow and is unit-tested
against a fake token endpoint.
"""
from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

PROVIDER = "google"
TOKEN_ENTRY = "google_oauth"                              # system-managed Vault entry holding the token bundle
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
CLIENT_ID_ENV = "GOOGLE_OAUTH_CLIENT_ID"
CLIENT_SECRET_ENV = "GOOGLE_OAUTH_CLIENT_SECRET"
CALLBACK_PATH = "/oauth/google/callback"
FLOW_TTL = 600                                            # seconds a started connect flow stays valid
REFRESH_MARGIN = 60                                       # refresh this many seconds before expiry
_S = "https://www.googleapis.com/auth/"
# The Google APIs a founder can connect: agent-facing Vault entry, base URL, and the scope for read-only / read+write.
APIS = {
    "sheets": {"entry": "google_sheets", "label": "Google Sheets", "base_url": "https://sheets.googleapis.com",
               "read": _S + "spreadsheets.readonly", "write": _S + "spreadsheets"},
    "docs": {"entry": "google_docs", "label": "Google Docs", "base_url": "https://docs.googleapis.com",
             "read": _S + "documents.readonly", "write": _S + "documents"},
    "drive": {"entry": "google_drive", "label": "Google Drive", "base_url": "https://www.googleapis.com",
              "read": _S + "drive.readonly", "write": _S + "drive.file"},
}


class OAuthError(ValueError):
    pass


_pending: dict[str, dict] = {}                            # state → flow (in memory: a restart ends open flows)
_lock = threading.RLock()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def loopback_redirect(host_header: str) -> str:
    """The redirect URI for this console: only a loopback address (Google's installed-app flow), any port."""
    host = str(host_header or "").strip()
    name = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
    port = host[len(name) + 1:] if len(host) > len(name) else ""
    if name.lower() not in ("127.0.0.1", "localhost", "[::1]") or (port and not port.isdigit()):
        raise OAuthError("Connect Google from the console on this machine (http://127.0.0.1:<port> or "
                         "http://localhost:<port>) — Google sends you back to that local address.")
    return f"http://{name.lower()}{':' + port if port else ''}{CALLBACK_PATH}"


def scopes_for(apis: list[str], write: bool) -> list[str]:
    bad = [a for a in apis if a not in APIS]
    if bad or not apis:
        raise OAuthError(f"Pick at least one of {', '.join(APIS)}.")
    return [APIS[a]["write" if write else "read"] for a in apis]


def client(store) -> tuple[str, str]:
    cid, sec = store.get(CLIENT_ID_ENV), store.get(CLIENT_SECRET_ENV)
    if not cid or not sec:
        raise OAuthError("Paste your Google OAuth client id and secret (a \"Desktop app\" client from Google Cloud "
                         "Console → APIs & Services → Credentials) first.")
    return cid, sec


def start(store, apis: list[str], write: bool, projects: list[str], redirect: str, by: str = "") -> dict:
    """Begin a connect flow: returns the consent URL the founder opens in a new tab of their own browser."""
    cid, _ = client(store)
    apis = list(dict.fromkeys(str(a) for a in apis))
    scopes = scopes_for(apis, write)
    if not projects:
        raise OAuthError("Pick at least one project the Google APIs are for.")
    verifier = secrets.token_urlsafe(64)
    state = secrets.token_urlsafe(32)
    now = time.time()
    with _lock:
        for k in [k for k, f in _pending.items() if now - f["created"] > FLOW_TTL]:
            del _pending[k]
        _pending[state] = {"verifier": verifier, "redirect": redirect, "apis": apis, "write": bool(write),
                           "projects": list(projects), "by": by, "created": now}
    q = {"client_id": cid, "redirect_uri": redirect, "response_type": "code", "scope": " ".join(scopes),
         "access_type": "offline", "prompt": "consent", "include_granted_scopes": "false", "state": state,
         "code_challenge": _b64(hashlib.sha256(verifier.encode()).digest()), "code_challenge_method": "S256"}
    return {"url": AUTH_URL + "?" + urllib.parse.urlencode(q), "expires_in": FLOW_TTL, "scopes": scopes}


def _post_form(url: str, fields: dict, blocked: list[str] | None) -> dict:
    """POST a form to Google's OAuth endpoint through the pinned opener (public IPs only, no redirects)."""
    from .web import ToolError, _open, check_public_url
    try:
        check_public_url(url, blocked)
    except ToolError as e:
        raise OAuthError(str(e)) from None
    req = urllib.request.Request(url, data=urllib.parse.urlencode(fields).encode(), method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded",
                                          "Accept": "application/json"})
    try:
        with _open(req, blocked or [], follow_redirects=False) as r:
            raw = r.read(200_000)
    except urllib.error.HTTPError as e:
        try:
            err = json.loads(e.read(20_000) or b"{}")
        except ValueError:
            err = {}
        what = str(err.get("error") or e.code)
        desc = str(err.get("error_description") or "")[:200]
        raise OAuthError(f"Google refused ({what}{': ' + desc if desc else ''})") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise OAuthError(f"Google's token endpoint is unreachable: {getattr(e, 'reason', e)}") from None
    if not raw:
        return {}
    try:
        out = json.loads(raw)
    except ValueError:
        raise OAuthError("Google's token endpoint answered something that isn't JSON") from None
    return out if isinstance(out, dict) else {}


def _bundle(store, vault) -> dict:
    raw = store.get(vault.secret_name(TOKEN_ENTRY))
    if not raw:
        raise OAuthError("Google isn't connected — the founder connects it in Integrations → Web tools.")
    try:
        b = json.loads(base64.urlsafe_b64decode(raw.encode()))
    except ValueError:
        raise OAuthError("The stored Google token is unreadable — reconnect Google in Integrations.") from None
    return b if isinstance(b, dict) else {}


def _save_bundle(store, vault, b: dict) -> None:
    # base64: one opaque line in any store (.env lines are KEY=VALUE, quotes stripped on load)
    store.save({vault.secret_name(TOKEN_ENTRY): base64.urlsafe_b64encode(json.dumps(b).encode()).decode()})


def finish(store, vault, state: str, code: str, error: str, blocked: list[str] | None = None) -> dict:
    """The browser came back to /oauth/google/callback. Single-use, unexpired state only; code + PKCE verifier are
    exchanged for tokens, which go into the Vault. Returns what was connected (no token values)."""
    with _lock:
        flow = _pending.pop(str(state or ""), None)
    if not flow or time.time() - flow["created"] > FLOW_TTL:
        raise OAuthError("This sign-in link is unknown or expired — start again with \"Connect Google\".")
    if error:
        raise OAuthError(f"Google didn't connect: {str(error)[:100]}")
    if not code:
        raise OAuthError("Google sent no authorization code.")
    cid, sec = client(store)
    tok = _post_form(TOKEN_URL, {"grant_type": "authorization_code", "code": code, "client_id": cid,
                                 "client_secret": sec, "redirect_uri": flow["redirect"],
                                 "code_verifier": flow["verifier"]}, blocked)
    if not tok.get("access_token") or not tok.get("refresh_token"):
        raise OAuthError("Google gave no refresh token — remove Foundry's access at "
                         "myaccount.google.com/permissions and connect again.")
    granted = str(tok.get("scope") or "").split()
    apis = [a for a in flow["apis"] if not granted or APIS[a]["write" if flow["write"] else "read"] in granted]
    if not apis:
        raise OAuthError("Google granted none of the requested scopes.")
    bundle = {"access_token": tok["access_token"], "refresh_token": tok["refresh_token"],
              "expires_at": int(time.time() + int(tok.get("expires_in") or 3600)), "scope": " ".join(granted),
              "token_type": str(tok.get("token_type") or "Bearer"), "connected": int(time.time()),
              "by": flow["by"], "apis": apis, "write": flow["write"]}
    projects = flow["projects"]
    vault.put_managed(TOKEN_ENTRY, {"platform": "Google account (connected)", "label": "", "kind": "token",
                                    "mode": "act" if flow["write"] else "read", "approval": "every_use",
                                    "projects": projects, "agents": [], "base_url": "", "auth": "bearer",
                                    "username": "", "notes": "Managed by Connect Google: holds the refresh token. "
                                    "Foundry itself uses it; agents use the Google API entries.",
                                    "system": "google_oauth", "managed": PROVIDER})
    _save_bundle(store, vault, bundle)
    keep = set()
    for a in apis:
        spec = APIS[a]
        keep.add(spec["entry"])
        vault.put_managed(spec["entry"], {
            "platform": spec["label"], "label": "connected", "kind": "token",
            "mode": "act" if flow["write"] else "read", "approval": "first_use", "projects": projects,
            "agents": [], "base_url": spec["base_url"], "auth": "bearer", "username": "",
            "notes": f"Connected Google account ({' '.join(s.rsplit('/', 1)[-1] for s in granted) or 'scopes'}). "
                     "The access token refreshes itself.", "oauth": TOKEN_ENTRY, "managed": PROVIDER})
    for e in vault.entries():
        if e.get("oauth") == TOKEN_ENTRY and e["id"] not in keep:
            vault.remove(e["id"])
    return {"apis": apis, "write": flow["write"], "projects": projects, "entries": sorted(keep)}


_refresh_lock = threading.Lock()


def access_token(store, vault, token_entry: str, blocked: list[str] | None = None) -> str:
    """A current access token for an entry backed by a connected account, refreshed when it has expired."""
    if token_entry != TOKEN_ENTRY:
        raise OAuthError(f"Unknown connected account {token_entry}.")
    with _refresh_lock:
        b = _bundle(store, vault)
        if b.get("access_token") and int(b.get("expires_at") or 0) - REFRESH_MARGIN > time.time():
            return str(b["access_token"])
        if not b.get("refresh_token"):
            raise OAuthError("The Google connection has no refresh token — reconnect Google in Integrations.")
        cid, sec = client(store)
        tok = _post_form(TOKEN_URL, {"grant_type": "refresh_token", "refresh_token": b["refresh_token"],
                                     "client_id": cid, "client_secret": sec}, blocked)
        if not tok.get("access_token"):
            raise OAuthError("Google gave no access token on refresh — reconnect Google in Integrations.")
        b["access_token"] = tok["access_token"]
        b["expires_at"] = int(time.time() + int(tok.get("expires_in") or 3600))
        if tok.get("refresh_token"):
            b["refresh_token"] = tok["refresh_token"]          # rotated
        _save_bundle(store, vault, b)
        return str(b["access_token"])


def status(store, vault) -> dict:
    from ..vault import VaultError
    try:
        vault.get(TOKEN_ENTRY)
        has_entry = True
    except VaultError:
        has_entry = False
    b: dict = {}
    if has_entry:
        try:
            b = _bundle(store, vault)
        except OAuthError:
            b = {}
        except Exception:  # noqa: BLE001 — an unavailable secret store is shown, not raised
            b = {}
    return {"client": bool(store.status(CLIENT_ID_ENV) == "configured"
                           and store.status(CLIENT_SECRET_ENV) == "configured"),
            "connected": bool(has_entry and b.get("refresh_token")),
            "apis": list(b.get("apis") or []), "write": bool(b.get("write")),
            "scopes": str(b.get("scope") or "").split(), "connected_at": int(b.get("connected") or 0),
            "entries": [e["id"] for e in vault.entries() if e.get("oauth") == TOKEN_ENTRY],
            "projects": list(vault.get(TOKEN_ENTRY).get("projects", [])) if has_entry else []}


def disconnect(store, vault, blocked: list[str] | None = None) -> dict:
    """Revoke the grant at Google (best effort), then remove the token and every entry that used it."""
    revoked, why = False, ""
    try:
        b = _bundle(store, vault)
        tok = b.get("refresh_token") or b.get("access_token")
        if tok:
            _post_form(REVOKE_URL, {"token": tok}, blocked)
            revoked = True
    except OAuthError as e:
        why = str(e)
    removed = []
    for e in vault.entries():
        if e.get("oauth") == TOKEN_ENTRY or e["id"] == TOKEN_ENTRY:
            vault.remove(e["id"])
            removed.append(e["id"])
    store.delete([vault.secret_name(TOKEN_ENTRY)])
    return {"revoked": revoked, "removed": removed,
            **({"note": f"Not revoked at Google ({why}) — remove Foundry's access at "
                        "myaccount.google.com/permissions. The token was deleted here."} if not revoked else {})}
