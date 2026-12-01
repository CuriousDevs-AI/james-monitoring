"""What an official-platform MCP connector does for Foundry, independent of the platform.

Tool names and arguments of the platforms' MCP servers are not guaranteed, so nothing is hard-wired: the server's
tools are discovered with `tools/list`, matched to Foundry's operations through a small alias table, and the
arguments are filled from each tool's input schema. When the tools don't match, the founder gets the list of what
the server offers instead of a guess.

Operations:
  * search  — find jobs (read) → opportunity rows
  * draft   — create a proposal draft on the platform (nothing is sent yet)
  * confirm — confirm that draft (the send). Called only after the founder approved the proposal in the console.

Safety rules kept here (audit 3.C1/3.H1/3.M7/3.L3):
  * each connector is bound to its platform's hosts (`Spec.hosts`): any other MCP URL is refused before a token is
    read (`check_endpoint`);
  * the draft step only uses draft/prepare-named tools (never submit/apply/create-proposal), and never one the server
    marks `destructiveHint: true`; the confirm tool is matched by exact name, from the same family as the draft tool,
    and both it and its argument are resolved before anything is written;
  * the caller records an execution before the first write-capable call (the draft), so a failure after it is
    "uncertain", never "approve again";
  * the token is scrubbed from every error, also JSON-escaped, URL-encoded and base64 forms of it.
"""
from __future__ import annotations

import base64
import contextlib
import json
import re
import urllib.parse
from dataclasses import dataclass, field

from .mcp import MCPClient, MCPError, connect

QUERY_KEYS = ("query", "q", "keywords", "search", "search_query", "searchQuery", "term", "text")
LIMIT_KEYS = ("limit", "count", "page_size", "pageSize", "per_page", "max_results", "maxResults", "first")
JOB_ID_KEYS = ("job_id", "jobId", "job_posting_id", "jobPostingId", "posting_id", "opportunity_id",
               "opportunityId", "project_id", "projectId", "id")
TEXT_KEYS = ("cover_letter", "coverLetter", "proposal", "proposal_text", "message", "text", "body", "content",
             "description", "pitch")
AMOUNT_KEYS = ("amount", "bid_amount", "bidAmount", "rate", "price", "hourly_rate", "hourlyRate", "charge_amount")
DAYS_KEYS = ("duration_days", "durationDays", "days", "timeline_days", "delivery_days", "deliveryDays")
DRAFT_ID_KEYS = ("draft_id", "draftId", "confirmation_token", "confirmationToken", "confirmation_id",
                 "confirmationId", "prepared_action_id", "preparedActionId", "action_id", "actionId", "token", "id")


class ConnectorError(ValueError):
    pass


@dataclass
class Spec:
    platform: str
    label: str
    aliases: dict[str, tuple[str, ...]]          # op → tool names (normalised), in preference order
    job_url: str = ""                              # fallback link with {id}, when the job has none
    needs_label: bool = False                      # the platform requires agent output to be labelled
    notes: list[str] = field(default_factory=list)
    hosts: tuple[str, ...] = ()                    # the MCP URL's host must be one of these or a subdomain
    confirm_for: dict[str, tuple[str, ...]] = field(default_factory=dict)   # draft tool → its confirm tools


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(name).lower()).strip("_")


def check_endpoint(spec: Spec, url: str) -> str:
    """The connector's MCP URL, only on the platform's own hosts. Checked before any token is read."""
    host = (urllib.parse.urlparse(str(url or "").strip()).hostname or "").lower().rstrip(".")
    if not host or not any(host == h or host.endswith("." + h) for h in spec.hosts):
        allowed = ", ".join(spec.hosts) or "(none)"
        raise ConnectorError(f"{spec.label}: the MCP URL must be on {allowed} — {host or 'no host'} isn't. "
                             "No token was read and nothing was sent.")
    return url


def scrub(text, token: str) -> str:
    """The text without the token — also its JSON-escaped, URL-encoded and base64 forms."""
    text = str(text if text is not None else "")
    token = str(token or "")
    if not token:
        return text
    forms = {token, json.dumps(token)[1:-1], urllib.parse.quote(token, safe=""), urllib.parse.quote_plus(token),
             urllib.parse.quote(token)}
    for raw in (token.encode(), f"Bearer {token}".encode()):
        for enc in (base64.b64encode(raw), base64.urlsafe_b64encode(raw)):
            b = enc.decode()
            forms |= {b, b.rstrip("=")}
    for f in sorted((f for f in forms if len(f) >= 4), key=len, reverse=True):
        text = text.replace(f, "[secret]")
    return text


@contextlib.contextmanager
def _scrubbed(token: str):
    """MCP/connector errors leave this layer with the token scrubbed in every form."""
    try:
        yield
    except (MCPError, ConnectorError) as e:
        msg = scrub(str(e), token)
        if msg == str(e):
            raise
        raise type(e)(msg) from None


def _exact(spec: Spec, by: dict[str, dict], alias: str) -> dict | None:
    """A tool named exactly `alias` (normalised), or `<platform>_<alias>`."""
    a = _norm(alias)
    return by.get(a) or by.get(f"{_norm(spec.platform)}_{a}")


DRAFT_NAME = re.compile(r"(^|_)(draft|prepare)(_|$)")
SEND_WORDS = re.compile(r"(^|_)(submit|send|apply|confirm|execute|publish|post)(_|$)")


def _draft_ok(spec: Spec, tool: dict) -> bool:
    """A draft step: draft/prepare-named (a send word only after `prepare_`), not marked destructive."""
    n = _norm(tool["name"])
    if n.startswith(_norm(spec.platform) + "_"):
        n = n[len(_norm(spec.platform)) + 1:]
    if not DRAFT_NAME.search(n):
        return False
    if SEND_WORDS.search(n) and not n.startswith("prepare_"):
        return False
    ann = tool.get("annotations") if isinstance(tool.get("annotations"), dict) else {}
    return ann.get("destructiveHint") is not True


def _confirm_for(spec: Spec, tools: list[dict], draft_tool: dict | None) -> dict | None:
    """The confirm tool of the same family as the chosen draft tool (exact names only); the generic `confirm` only
    when it's the only confirm tool the server offers."""
    if not draft_tool:
        return None
    by = {_norm(t["name"]): t for t in tools}
    d = _norm(draft_tool["name"])
    family = next((names for alias, names in spec.confirm_for.items()
                   if d in (_norm(alias), f"{_norm(spec.platform)}_{_norm(alias)}")), ())
    for alias in family:
        hit = _exact(spec, by, alias)
        if hit:
            return hit
    confirms = [t for n, t in by.items() if "confirm" in n.split("_")]
    generic = _exact(spec, by, "confirm")
    if generic is not None and len(confirms) == 1 and confirms[0] is generic:
        return generic
    return None


def match(spec: Spec, tools: list[dict]) -> dict[str, dict]:
    """op → the server's tool. Reads match an alias by exact (normalised) name or with a platform prefix
    (`upwork_find_jobs`, `upwork.find_jobs`). The draft and confirm steps match exact names only (optionally with
    the platform prefix): the draft must be draft/prepare-named and not destructive, the confirm from its family."""
    by = {_norm(t["name"]): t for t in tools}
    out = {}
    for op, names in spec.aliases.items():
        if op == "confirm":
            continue
        for alias in names:
            a = _norm(alias)
            if op == "draft":
                hit = _exact(spec, by, alias)
                hit = hit if hit and _draft_ok(spec, hit) else None
            else:
                hit = by.get(a) or next((t for n, t in by.items() if n.endswith("_" + a)), None)
            if hit:
                out[op] = hit
                break
    if "confirm" in spec.aliases:
        c = _confirm_for(spec, tools, out.get("draft"))
        if c:
            out["confirm"] = c
    return out


def mismatch(spec: Spec, tools: list[dict], ops: tuple[str, ...]) -> str:
    names = ", ".join(sorted(t["name"] for t in tools)[:60]) or "(none)"
    wanted = "; ".join(f"{op}: {' / '.join(spec.aliases[op][:4])}" for op in ops)
    return (f"{spec.label}: this server's tools don't match what Foundry expects: {names}. Foundry looks for "
            f"{wanted}. Check the MCP URL, or tell us the tool names so the alias table can be updated.")


def need(spec: Spec, tools: list[dict], ops: tuple[str, ...]) -> dict[str, dict]:
    found = match(spec, tools)
    if any(op not in found for op in ops):
        raise ConnectorError(mismatch(spec, tools, ops))
    return found


def _props(tool: dict) -> tuple[dict, list[str]]:
    s = tool.get("inputSchema") or {}
    props = s.get("properties") if isinstance(s.get("properties"), dict) else {}
    req = [str(x) for x in s.get("required") or [] if isinstance(x, str)]
    return props, req


def _pick(props: dict, keys: tuple[str, ...]) -> str:
    return next((k for k in keys if k in props), "")


def build_args(spec: Spec, tool: dict, values: dict[tuple[str, ...], object]) -> dict:
    """Fill a tool's arguments from its schema: each value goes to the first schema property among its candidate
    names. Without a schema, the first candidate name is used. A required property Foundry can't fill → error."""
    props, req = _props(tool)
    args: dict = {}
    for keys, value in values.items():
        if value in (None, "", 0):
            continue
        k = _pick(props, keys) if props else keys[0]
        if k:
            t = (props.get(k) or {}).get("type") if props else None
            if t == "string" and not isinstance(value, str):
                value = str(value)
            elif t == "integer" and not isinstance(value, int):
                try:
                    value = int(float(value))
                except (TypeError, ValueError):
                    continue
            elif t == "array" and isinstance(value, str):
                value = [value]
            args[k] = value
    missing = [r for r in req if r not in args]
    if missing:
        raise ConnectorError(f"{spec.label}: the tool {tool['name']} needs {', '.join(missing)}, which Foundry "
                             "can't fill. Nothing was sent.")
    return args


# -- reading results -------------------------------------------------------------------------------------
def _job_list(data, depth: int = 0) -> list[dict]:
    """The first list of job-like dicts in a result (any of: a bare list, {jobs|results|items|data|edges|…})."""
    if depth > 5:
        return []
    if isinstance(data, list):
        dicts = [x.get("node") if isinstance(x, dict) and isinstance(x.get("node"), dict) else x for x in data]
        dicts = [x for x in dicts if isinstance(x, dict)]
        if dicts and any(("title" in x or "name" in x) for x in dicts):
            return dicts
        for x in dicts:
            hit = _job_list(x, depth + 1)
            if hit:
                return hit
        return []
    if isinstance(data, dict):
        for k in ("jobs", "results", "items", "data", "edges", "nodes", "opportunities", "postings", "projects"):
            if k in data:
                hit = _job_list(data[k], depth + 1)
                if hit:
                    return hit
        for v in data.values():
            if isinstance(v, (list, dict)):
                hit = _job_list(v, depth + 1)
                if hit:
                    return hit
    return []


def _s(v, limit: int = 300) -> str:
    if isinstance(v, dict):
        v = v.get("name") or v.get("title") or v.get("displayName") or ""
    return str(v or "").strip()[:limit]


def _budget(j: dict) -> str:
    for k in ("budget", "amount", "fixed_price", "fixedPrice", "price"):
        b = j.get(k)
        if isinstance(b, dict):
            amt = b.get("amount") or b.get("value") or b.get("rawValue") or ""
            cur = b.get("currency") or b.get("currencyCode") or ""
            if amt:
                return f"{amt} {cur}".strip()[:80]
        elif b not in (None, ""):
            return str(b)[:80]
    lo = j.get("hourly_budget_min") or j.get("hourlyBudgetMin") or j.get("hourly_min")
    hi = j.get("hourly_budget_max") or j.get("hourlyBudgetMax") or j.get("hourly_max")
    if lo or hi:
        return f"{lo or '?'}–{hi or '?'}/h"[:80]
    return ""


def normalise_jobs(spec: Spec, data, limit: int = 40) -> list[dict]:
    from ..opportunities import clean, oid, safe_url
    rows = []
    for j in _job_list(data)[:limit]:
        ext = _s(j.get("id") or j.get("ciphertext") or j.get("job_id") or j.get("jobId") or j.get("uid")
                 or j.get("key") or j.get("url") or j.get("link"), 200)
        title = clean(_s(j.get("title") or j.get("name"), 400), 200)
        if not ext or not title:
            continue
        url = safe_url(j.get("url") or j.get("link") or j.get("job_url") or j.get("jobUrl")
                       or (spec.job_url.format(id=ext) if spec.job_url else ""))
        client = j.get("client") or j.get("buyer") or j.get("company") or j.get("client_name") or j.get("clientName")
        skills = j.get("skills") or j.get("tags") or []
        rows.append({"id": oid(spec.platform, ext), "platform": spec.platform, "ext": ext, "title": title,
                     "client": clean(_s(client, 200), 120), "url": url,
                     "description": clean(_s(j.get("description") or j.get("snippet") or j.get("summary"), 6000)),
                     "tags": [clean(_s(x, 60), 60) for x in skills if _s(x, 60)][:10] if isinstance(skills, list) else [],
                     "budget": clean(_budget(j), 80),
                     "posted": _s(j.get("posted") or j.get("createdDateTime") or j.get("created_at")
                                  or j.get("publishedAt"), 60)})
    return rows


def draft_id(data) -> tuple[str, object]:
    """(key, value) of the draft/confirmation id in a draft tool's result."""
    if isinstance(data, dict):
        for k in DRAFT_ID_KEYS:
            v = data.get(k)
            if isinstance(v, (str, int)) and str(v):
                return k, v
        for k in ("draft", "result", "data", "proposal", "preparedAction"):
            if isinstance(data.get(k), dict):
                hit = draft_id(data[k])
                if hit[0]:
                    return hit
    elif isinstance(data, str):
        m = re.search(r"(?i)(draft|confirmation)[ _-]?(id|token)\W+([A-Za-z0-9_\-:.~]{4,200})", data)
        if m:
            return "draft_id", m.group(3)
    return "", None


def with_label(text: str, label: str) -> str:
    label = " ".join(str(label or "").split())[:200]
    text = str(text or "").rstrip()
    if not label or label in text:
        return text
    return f"{text}\n\n— {label}"


# -- the operations ----------------------------------------------------------------------------------------
def discover(spec: Spec, url: str, token: str) -> dict:
    """initialize + tools/list only (no tool calls): what the server offers and what Foundry would use."""
    check_endpoint(spec, url)
    with _scrubbed(token):
        c = connect(url, token)
        tools = c.list_tools()
    found = match(spec, tools)
    return {"platform": spec.platform, "server": {k: str(v)[:80] for k, v in c.server_info.items()
                                                  if k in ("name", "version", "title")},
            "protocol": c.protocol, "tools": [t["name"] for t in tools],
            "matched": {op: t["name"] for op, t in found.items()},
            "missing": [op for op in spec.aliases if op not in found]}


def search_jobs(spec: Spec, url: str, token: str, keywords: list[str], limit: int = 30) -> list[dict]:
    check_endpoint(spec, url)
    with _scrubbed(token):
        c = connect(url, token)
        tool = need(spec, c.list_tools(), ("search",))["search"]
        args = build_args(spec, tool, {QUERY_KEYS: " ".join(keywords[:5]), LIMIT_KEYS: limit})
        return normalise_jobs(spec, c.call_tool(tool["name"], args), limit)


@dataclass
class Prepared:
    client: MCPClient
    confirm_tool: dict
    confirm_args: dict
    draft_result: object
    token: str = ""


def prepare_proposal(spec: Spec, url: str, token: str, job_id: str, text: str, amount: float = 0,
                     days: int = 0, before_write=None) -> Prepared:
    """Create the platform-side draft. Everything that can be settled without writing is settled first: the host,
    the draft and confirm tools (same family) and the confirm tool's draft-id argument. `before_write()` runs right
    before the draft call (the caller records its execution there): an error raised before it means nothing was
    written; anything after it is uncertain."""
    check_endpoint(spec, url)
    with _scrubbed(token):
        c = connect(url, token)
        tools = need(spec, c.list_tools(), ("draft", "confirm"))
        args = build_args(spec, tools["draft"], {JOB_ID_KEYS: job_id, TEXT_KEYS: text,
                                                 AMOUNT_KEYS: amount or None, DAYS_KEYS: days or None})
        props, req = _props(tools["confirm"])
        pre_key = ""
        if props:
            pre_key = _pick(props, DRAFT_ID_KEYS) or (req[0] if len(req) == 1 else "")
            if not pre_key:
                raise ConnectorError(f"{spec.label}: can't tell which argument of {tools['confirm']['name']} takes "
                                     "the draft id. Nothing was sent.")
        if before_write is not None:
            before_write()
        res = c.call_tool(tools["draft"]["name"], args)
        key, value = draft_id(res)
        if not key:
            raise ConnectorError(f"{spec.label}: the draft tool {tools['draft']['name']} didn't return a draft id "
                                 "to confirm. Check the draft on the platform.")
        k = key if (not props or key in props) else pre_key
        return Prepared(c, tools["confirm"], {k: value}, res, token)


def confirm(p: Prepared):
    """The send. The caller recorded the execution before the draft step."""
    with _scrubbed(p.token):
        return p.client.call_tool(p.confirm_tool["name"], p.confirm_args)


__all__ = ["Spec", "ConnectorError", "MCPError", "discover", "search_jobs", "prepare_proposal", "confirm",
           "match", "mismatch", "normalise_jobs", "with_label", "check_endpoint", "scrub"]
