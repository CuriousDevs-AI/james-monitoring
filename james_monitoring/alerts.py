"""Alerts & health notifications: anything that needs the founder, or is broken, without spam.

Each rule looks at recorded state only (no model call) and yields *conditions*. The store turns conditions into
alerts with a stable id (the dedupe key):

    condition seen  → open alert (first_seen/last_seen)          → notified once (cooldown between re-fires)
    condition gone  → alert auto-resolves (resolved_at)
    critical + open → re-notified every `critical_repeat_hours` until acknowledged, snoozed or resolved

Delivery: always in the console (the Notifications bell, the Mission control banner, Activity → Alerts); critical
and warning alerts are also pushed to the founder's Telegram/Slack (`bus.send_alert` / `bus.send_owner`) unless it is
quiet hours (critical bypasses quiet hours unless turned off). Info alerts are console-only, and open warning/info
alerts are summarised in one daily digest at the daily report time.

Settings live under `alerts:` in config.yaml (see `parse_alert_settings`).
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import shutil
from dataclasses import asdict, dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from .fileio import atomic_write, path_lock
from .util import in_quiet_hours, now

log = logging.getLogger("jm.alerts")

SEVERITIES = ("info", "warn", "critical")
RANK = {s: i for i, s in enumerate(SEVERITIES)}

# rule id → (label, what it watches) — the Settings card and the API list these
RULES: dict[str, tuple[str, str]] = {
    "model": ("Model failing", "An agent's model calls keep failing, or the Models check found a broken model."),
    "signin": ("CLI sign-in expired", "Claude/Codex CLI (or a provider key) was rejected — sign in again."),
    "budget": ("Over token budget", "An agent used today's token budget and stopped."),
    "engine": ("Engine & scheduled jobs", "An engine tick failed, or a scheduled job failed and waits for acknowledgement."),
    "approvals": ("Approvals waiting", "Approvals waiting longer than the threshold (money, bids, starts, deliveries sooner)."),
    "stuck": ("Tasks stuck", "Tasks in review or blocked longer than the threshold."),
    "no_progress": ("Project not moving", "An active project with no task progress while the engine is on."),
    "push": ("Repo sync failing", "The team repo can't push or commit, or GitHub sync fails."),
    "vault": ("Vault credential missing", "A configured connector's Vault entry or secret is missing."),
    "disk": ("Disk space low", "Free disk space below the threshold."),
}
# Approvals that cost money, bid for work, start projects or deliver them: these wait less before alerting.
URGENT_ASK_KINDS = {"proposal", "award", "client_reply", "start_project", "project_delivery", "merge", "money",
                    "payment", "invoice", "payout", "spend", "purchase"}
SIGNIN_RE = re.compile(
    r"not (logged|signed) in|log ?in again|sign ?in again|please (run )?/?login|(sign[- ]?in|session|token|login|"
    r"credentials?) (has |have |is |are )?(expired|invalid|revoked)|invalid (api )?key|invalid x-api-key|"
    r"authentication[_ ](error|failed)|\bunauthori[sz]ed\b|\b401\b|re-?authenticate|(claude|codex) login|"
    r"oauth token", re.I)
RESOLVED_KEEP_DAYS = 7
MAX_PROBE_AGE_H = 24


# -- settings ---------------------------------------------------------------------------------------------------
@dataclass
class AlertSettings:
    rules: dict[str, bool] = field(default_factory=lambda: {k: True for k in RULES})
    model_fails: int = 3                 # consecutive model failures before "model failing"
    approval_hours: float = 8.0          # any approval waiting this long
    approval_urgent_hours: float = 2.0   # money / bids / starts / deliveries
    stuck_hours: float = 48.0            # a task in review or blocked this long
    no_progress_hours: float = 12.0      # an active project with no task change this long, engine on
    disk_min_gb: float = 2.0
    cooldown_hours: float = 6.0          # the same alert never re-notifies sooner (after it cleared and came back)
    critical_repeat_hours: float = 4.0   # open critical alerts re-notify this often (0 = once)
    telegram: bool = True                # push channels (the console always shows alerts)
    slack: bool = True
    critical_bypass_quiet: bool = True   # critical alerts ring during quiet hours
    digest: bool = True                  # one daily message with open warning/info alerts

    def on(self, rule: str) -> bool:
        return bool(self.rules.get(rule, True))


_NUMBERS = {  # key → (type, min, max)
    "model_fails": (int, 1, 100), "approval_hours": (float, 0.25, 24 * 30),
    "approval_urgent_hours": (float, 0.25, 24 * 30), "stuck_hours": (float, 1, 24 * 60),
    "no_progress_hours": (float, 1, 24 * 30), "disk_min_gb": (float, 0.1, 100_000),
    "cooldown_hours": (float, 0, 24 * 7), "critical_repeat_hours": (float, 0, 24 * 7),
}
_FLAGS = ("telegram", "slack", "critical_bypass_quiet", "digest")


def parse_alert_settings(raw) -> AlertSettings:
    """`alerts:` from config.yaml (or the Settings card). Raises ValueError with a readable message."""
    if raw in (None, ""):
        return AlertSettings()
    if not isinstance(raw, dict):
        raise ValueError("alerts must be a mapping")
    known = {"rules", "channels", *_NUMBERS, *_FLAGS}
    if bad := sorted(set(raw) - known):
        raise ValueError(f"alerts: unknown setting {', '.join(map(str, bad))}")
    s = AlertSettings()
    rules = raw.get("rules") or {}
    if not isinstance(rules, dict):
        raise ValueError("alerts.rules must map an alert type to on/off")
    for k, v in rules.items():
        if k not in RULES:
            raise ValueError(f"alerts.rules: unknown alert type `{k}` (known: {', '.join(RULES)})")
        if not isinstance(v, bool):
            raise ValueError(f"alerts.rules.{k} must be true or false")
        s.rules[k] = v
    for k, (typ, lo, hi) in _NUMBERS.items():
        if k not in raw or raw[k] in (None, ""):
            continue
        v = raw[k]
        if isinstance(v, bool):
            raise ValueError(f"alerts.{k} must be a number")
        try:
            n = typ(float(v)) if typ is int else float(v)
        except (TypeError, ValueError):
            raise ValueError(f"alerts.{k} must be a number") from None
        if typ is int and float(v) != int(float(v)):
            raise ValueError(f"alerts.{k} must be a whole number")
        if not lo <= n <= hi:
            raise ValueError(f"alerts.{k} must be between {lo:g} and {hi:g}")
        setattr(s, k, n)
    ch = raw.get("channels")
    if ch is not None:                         # channels: {telegram: bool, slack: bool} or a list of names
        if isinstance(ch, list):
            if bad := [c for c in ch if c not in ("console", "telegram", "slack")]:
                raise ValueError(f"alerts.channels: unknown channel {', '.join(map(str, bad))}")
            s.telegram, s.slack = "telegram" in ch, "slack" in ch
        elif isinstance(ch, dict):
            for c, v in ch.items():
                if c not in ("console", "telegram", "slack") or not isinstance(v, bool):
                    raise ValueError("alerts.channels maps telegram/slack to true or false")
                if c != "console":
                    setattr(s, c, v)
        else:
            raise ValueError("alerts.channels must be a list or a mapping")
    for k in _FLAGS:
        if k in raw and raw[k] is not None:
            if not isinstance(raw[k], bool):
                raise ValueError(f"alerts.{k} must be true or false")
            setattr(s, k, raw[k])
    if s.approval_urgent_hours > s.approval_hours:
        raise ValueError("alerts: urgent approvals (money, bids, starts, deliveries) can't wait longer than other "
                         "approvals")
    return s


def settings_raw(s: AlertSettings) -> dict:
    """What config.yaml stores (and GET /api/settings returns)."""
    d = asdict(s)
    d["rules"] = {k: bool(s.rules.get(k, True)) for k in RULES}
    d["channels"] = {"console": True, "telegram": d.pop("telegram"), "slack": d.pop("slack")}
    return d


def settings_of(cfg) -> AlertSettings:
    s = getattr(cfg, "alerts", None)
    return s if isinstance(s, AlertSettings) else AlertSettings()


# -- conditions (the rules) -----------------------------------------------------------------------------------
def _cond(cid: str, rule: str, severity: str, title: str, detail: str = "", link: dict | None = None) -> dict:
    return {"id": cid, "rule": rule, "severity": severity, "title": title, "detail": (detail or "")[:500],
            "link": link or {}}


def _h(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:8]


def signin_problem(text: str) -> bool:
    return bool(SIGNIN_RE.search(text or ""))


def _signin_title(model: str) -> tuple[str, str]:
    """(dedupe key, title) for a sign-in problem, from "provider/model" or a Models-page label."""
    m = (model or "").lower()
    prov = re.split(r"[/\s(]", m, maxsplit=1)[0] or "model"
    if "codex" in prov or prov in ("chatgpt",) or "codex cli" in m:
        return "codex", "Codex CLI sign-in expired"
    if prov in ("claude-code", "claude_code", "claude-cli", "subscription") or "claude code" in m:
        return "claude", "Claude CLI sign-in expired"
    return prov, f"{prov}: sign-in or API key rejected"


def disk_free(path: Path) -> int:
    return shutil.disk_usage(path).free


def _hours(a: datetime, b: datetime) -> float:
    return (a - b).total_seconds() / 3600


def collect(rt, s: AlertSettings, at: datetime, track: dict) -> tuple[list[dict], set[str]]:
    """Every condition that holds now, and the set of rules that were evaluated (a rule that crashed or is off
    doesn't resolve anything it can't see — off rules close their alerts in `sync`)."""
    out: list[dict] = []
    ran: set[str] = set()
    for rule in RULES:
        if not s.on(rule):
            continue
        fn = _RULE_FNS.get(rule)
        if fn is None:
            continue
        try:
            out += fn(rt, s, at, track)
            ran.add(rule)
        except Exception:  # noqa: BLE001 - one broken rule never hides the others
            log.exception("alert rule %s failed", rule)
    if "signin" in ran or "model" in ran:     # one problem, one alert: sign-in wins over "model failing"
        signin_members = {c["_member"] for c in out if c["rule"] == "signin" and c.get("_member")}
        out = [c for c in out if not (c["rule"] == "model" and c.get("_member") in signin_members)]
    seen, uniq = set(), []
    for c in out:
        if c["id"] not in seen:
            seen.add(c["id"])
            uniq.append(c)
    return uniq, ran


def _label(c) -> str:
    """The model name heartbeats record (Runtime.model_name)."""
    if not c:
        return ""
    if c.provider in ("opencode", "open-code"):
        return f"opencode:{c.model}"
    return c.provider + (f"/{c.model}" if c.model else "")


def member_models(cfg, m) -> set[str]:
    """Every model this person can run on: each purpose route, on each of their projects, with fallbacks."""
    from .config import ROUTE_KEYS, model_chain
    out: set[str] = set()
    for pid in ["", *(getattr(m, "projects", None) or [])]:
        for purpose in ("", *ROUTE_KEYS):
            try:
                c = cfg.llm_for(m, pid, purpose)
            except Exception:  # noqa: BLE001 - a half-configured project never hides an alert
                continue
            for x in model_chain(c) if c else []:
                out.add(_label(x))
    out.discard("")
    return out


def _team_heartbeats(rt):
    cfg = rt.cfg
    for mid, hb in (rt.ws.state().get("heartbeat") or {}).items():
        m = cfg.member(mid)
        if not m or m.assistant or not hb.get("error"):      # the personal assistant's problems stay private
            continue
        models = member_models(cfg, m)
        if hb.get("model") and models and hb["model"] not in models:
            continue                                          # an old model they no longer use anywhere
        yield m, hb


def _rule_model(rt, s, at, track):
    out = []
    for m, hb in _team_heartbeats(rt):
        fails = int(hb.get("fails", 1) or 1)
        if fails >= s.model_fails:
            c = _cond(f"model:{m.id}", "model", "critical", f"{m.name}'s AI model keeps failing ({fails}×)",
                      str(hb["error"]), {"view": "models"})
            c["_member"] = m.id
            out.append(c)
    probe = rt.ws.state().get("models_probe") or {}
    try:
        fresh = probe.get("at") and _hours(at, datetime.fromisoformat(probe["at"])) <= MAX_PROBE_AGE_H
    except (TypeError, ValueError):
        fresh = False
    if fresh:
        for p in probe.get("problems") or []:
            if signin_problem(str(p.get("detail", ""))):
                continue                                      # reported by the sign-in rule
            label = f"{p.get('label', '')} {p.get('model', '')}".strip()
            who = ", ".join(map(str, p.get("who") or []))[:200]
            out.append(_cond(f"probe:{_h(label)}", "model", "warn", f"Model check failed: {label or 'a model'}",
                             f"{p.get('detail', '')}" + (f" — used by {who}" if who else "")
                             + (f". Fix: {p['fix']}" if p.get("fix") else ""), {"view": "models"}))
    return out


def _rule_signin(rt, s, at, track):
    out = []
    for m, hb in _team_heartbeats(rt):
        if signin_problem(str(hb.get("error", ""))):
            prov, title = _signin_title(str(hb.get("model", "")))
            c = _cond(f"signin:{prov}", "signin", "critical", title,
                      f"{m.name}: {hb['error']} — open Models and sign in again.", {"view": "models"})
            c["_member"] = m.id
            out.append(c)
    probe = rt.ws.state().get("models_probe") or {}
    try:
        fresh = probe.get("at") and _hours(at, datetime.fromisoformat(probe["at"])) <= MAX_PROBE_AGE_H
    except (TypeError, ValueError):
        fresh = False
    for p in (probe.get("problems") or []) if fresh else []:
        if signin_problem(str(p.get("detail", ""))):
            prov, title = _signin_title(f"{p.get('label', '')} {p.get('model', '')}")
            out.append(_cond(f"signin:{prov}", "signin", "critical", title, str(p.get("detail", "")),
                             {"view": "models"}))
    return out


def _rule_budget(rt, s, at, track):
    cap = int(getattr(rt.cfg, "daily_tokens_per_agent", 0) or 0)
    if not cap:
        return []
    day = at.date().isoformat()
    usage = (rt.ws.state().get("usage") or {}).get(day) or {}
    out = []
    for mid, used in usage.items():
        m = rt.cfg.member(mid)
        if m and not m.assistant and int(used) >= cap:
            out.append(_cond(f"budget:{m.id}", "budget", "warn", f"{m.name} is over today's token budget",
                             f"{int(used):,} of {cap:,} tokens used — they stop until tomorrow or until you raise "
                             f"the budget.", {"view": "settings", "tab": "company"}))
    return out


def _rule_engine(rt, s, at, track):
    out = []
    fe = rt.ws.state().get("flow_error") or {}
    if fe and int(getattr(rt.cfg, "flow_minutes", 0) or 0) > 0:
        out.append(_cond("engine:flow", "engine", "critical", "The engine's last tick failed",
                         f"{fe.get('error', 'unknown error')} (at {fe.get('at', '?')}) — the team may have stopped "
                         f"moving on its own.", {"view": "activity"}))
    from .schedule_history import ScheduleHistory
    try:
        hist = ScheduleHistory(rt.ws.root)
        held = [r for r in hist.all() if hist.unresolved(r)] if hist.directory.exists() else []
    except (ValueError, OSError, KeyError):
        out.append(_cond("sched:unreadable", "engine", "critical", "Schedule history is unreadable",
                         "Scheduled jobs are stopped until verified receipts are restored.", {"view": "activity"}))
        held = []
    for r in held:
        out.append(_cond(f"sched:{r['id']}", "engine", "critical",
                         f"Scheduled {r['job']} {r['status']} — waiting for your acknowledgement",
                         f"{r.get('error_type') or 'stopped'} at {r.get('finished_at') or r.get('scheduled_at')}. "
                         f"That job family stays stopped until you acknowledge it.", {"view": "activity"}))
    return out


def _ask_urgent(a) -> bool:
    if a.kind in URGENT_ASK_KINDS:
        return True
    payload = a.doc.meta.get("payload")
    action = payload.get("action") if isinstance(payload, dict) else None       # kind "action": the gated action
    typ = str(action.get("type", "")) if isinstance(action, dict) else ""
    return any(w in typ for w in ("deploy", "pay", "spend", "invoice", "bid", "purchase"))


def _rule_approvals(rt, s, at, track):
    personal = {m.id for m in rt.cfg.assistants}
    out = []
    for a in rt.asks.pending():
        if a.requester in personal:
            continue
        try:
            created = datetime.fromisoformat(str(a.doc.meta.get("created")))
        except (TypeError, ValueError):
            continue
        if created.tzinfo is None:
            created = created.replace(tzinfo=at.tzinfo)
        urgent = _ask_urgent(a)
        limit = s.approval_urgent_hours if urgent else s.approval_hours
        waited = _hours(at, created)
        if waited >= limit:
            out.append(_cond(f"approval:{a.id}", "approvals", "warn",
                             f"{a.id} has waited {waited:.0f}h for your decision" if waited >= 1
                             else f"{a.id} is waiting for your decision",
                             f"{a.summary} — from {rt.name_of(a.requester)}" + (" (money/bid/start/delivery)"
                                                                                if urgent else ""),
                             {"view": "approvals"}))
    return out


def _since(track: dict, key: str, status: str, since_date, at: datetime) -> datetime:
    """When a task entered `status`: the first time we saw it there if that was the same day it changed, else
    the start of the day it changed (tasks only record the date)."""
    rec = track.setdefault("tasks", {}).get(key)
    sig = f"{status}:{since_date}"
    if not rec or rec.get("sig") != sig:
        rec = {"sig": sig, "seen": at.isoformat(timespec="seconds")}
        track["tasks"][key] = rec
    seen = datetime.fromisoformat(rec["seen"])
    if since_date is None:
        return seen
    day_start = datetime.combine(since_date, datetime.min.time(), tzinfo=at.tzinfo)
    return seen if seen.date() == since_date else day_start


def _rule_stuck(rt, s, at, track):
    personal = {m.id for m in rt.cfg.assistants}
    quiet = {pid for pid, p in rt.cfg.projects.items() if p.status in ("paused", "done")}
    out, live = [], set()
    for t in rt.tasks.all():
        if t.status not in ("review", "blocked") or t.owner in personal or t.project in quiet:
            continue
        live.add(t.id)
        since = _since(track, t.id, t.status, t.date_field("status_since"), at)
        hrs = _hours(at, since)
        if hrs >= s.stuck_hours:
            what = "waiting for review" if t.status == "review" else f"blocked ({t.blocked_on or 'no reason given'})"
            out.append(_cond(f"stuck:{t.id}:{t.status}", "stuck", "warn",
                             f"{t.id} has been {what.split(' (')[0]} for {hrs / 24:.1f} days",
                             f"{t.title} — {rt.name_of(t.owner)}; {what}", {"task": t.id}))
    track["tasks"] = {k: v for k, v in (track.get("tasks") or {}).items() if k in live}
    return out


def engine_on(rt, at: datetime) -> bool:
    from .engine import in_working_hours
    if int(getattr(rt.cfg, "flow_minutes", 0) or 0) <= 0 or rt.paused("all"):
        return False
    try:
        return in_working_hours(getattr(rt.cfg, "working_hours", ""), at)
    except ValueError:
        return True


def _rule_no_progress(rt, s, at, track):
    if not engine_on(rt, at):
        track.pop("engine_on_since", None)
        return []
    on_since = datetime.fromisoformat(track.setdefault("engine_on_since", at.isoformat(timespec="seconds")))
    by_project: dict[str, list] = {}
    for t in rt.tasks.all():
        by_project.setdefault(t.project, []).append(t)
    out = []
    for pid, p in rt.cfg.projects.items():
        if p.status != "active" or not rt.project_schedulable(pid):
            continue
        tasks = by_project.get(pid) or []
        if not any(t.is_open for t in tasks):
            continue                                   # nothing to move (a delivery approval covers the rest)
        last = max((t.path.stat().st_mtime for t in tasks if t.path.exists()), default=0.0)
        last_dt = max(datetime.fromtimestamp(last, tz=at.tzinfo), on_since)
        hrs = _hours(at, last_dt)
        if hrs >= s.no_progress_hours:
            out.append(_cond(f"progress:{pid}", "no_progress", "warn",
                             f"{p.name or pid} hasn't moved in {hrs:.0f}h",
                             "The engine is on, but no task on this project changed. Check who is blocked, paused or "
                             "over budget.", {"view": "projects", "tab": pid}))
    return out


def _rule_push(rt, s, at, track):
    st = rt.ws.state()
    out = []
    if st.get("push_error"):
        out.append(_cond("repo:push", "push", "warn", "The team repo can't push to its remote",
                         str(st["push_error"]), {"view": "activity"}))
    if st.get("commit_error"):
        out.append(_cond("repo:commit", "push", "critical", "Team repo commits are failing",
                         f"Changes are saved but not committed: {st['commit_error']}", {"view": "activity"}))
    if (st.get("github") or {}).get("error"):
        out.append(_cond("repo:github", "push", "warn", "GitHub sync is failing", str(st["github"]["error"]),
                         {"view": "integrations", "tab": "github"}))
    return out


CONNECTOR_ENTRIES = (("freelancer", "freelancer_entry", "Freelancer.com"), ("upwork", "upwork_entry", "Upwork"),
                     ("contra", "contra_entry", "Contra"))


def _rule_vault(rt, s, at, track):
    opp = getattr(rt.cfg, "opportunities", None)
    if opp is None or not getattr(opp, "enabled", False):
        return []
    store = getattr(rt.cfg, "secret_store", None)
    out = []
    for src, attr, label in CONNECTOR_ENTRIES:
        entry = str(getattr(opp, attr, "") or "")
        if src not in (getattr(opp, "sources", None) or []) or not entry:
            continue
        try:
            rt.vault.get(entry)
        except ValueError:
            out.append(_cond(f"vault:{entry}", "vault", "warn", f"{label} connector: Vault entry missing",
                             f"Opportunities uses Vault entry `{entry}`, which doesn't exist any more.",
                             {"view": "vault"}))
            continue
        status = store.status(rt.vault.secret_name(entry)) if store is not None else "configured"
        if status != "configured":
            out.append(_cond(f"vault:{entry}", "vault", "warn", f"{label} connector: credential missing",
                             f"Vault entry `{entry}` has no saved secret" if status == "missing"
                             else "The credential store can't be read right now.", {"view": "vault"}))
    return out


def _rule_disk(rt, s, at, track):
    free = disk_free(rt.ws.root)
    limit = s.disk_min_gb * 1e9
    if free >= limit:
        return []
    sev = "critical" if free < limit / 2 else "warn"
    return [_cond("disk", "disk", sev, "Disk space is low",
                  f"{free / 1e9:.1f} GB free (alert below {s.disk_min_gb:g} GB) — git, chat and backups need room.",
                  {"view": "activity"})]


_RULE_FNS = {"model": _rule_model, "signin": _rule_signin, "budget": _rule_budget, "engine": _rule_engine,
             "approvals": _rule_approvals, "stuck": _rule_stuck, "no_progress": _rule_no_progress,
             "push": _rule_push, "vault": _rule_vault, "disk": _rule_disk}


# -- the store --------------------------------------------------------------------------------------------------
class AlertStore:
    """`.jm/alerts.json` in the team workspace (local, not committed): alerts by id, plus rule bookkeeping."""

    def __init__(self, root: Path):
        self.path = Path(root) / ".jm" / "alerts.json"

    def read(self) -> dict:
        try:
            data = json.loads(self.path.read_text())
        except (FileNotFoundError, json.JSONDecodeError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        data.setdefault("alerts", {})
        data.setdefault("track", {})
        return data

    def _write(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(self.path, json.dumps(data, indent=1, ensure_ascii=False), mode=0o600)

    def update(self, fn):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with path_lock(self.path):
            data = self.read()
            out = fn(data)
            self._write(data)
            return out

    def all(self) -> list[dict]:
        return list(self.read()["alerts"].values())


def _ts(v) -> datetime | None:
    try:
        return datetime.fromisoformat(str(v)) if v else None
    except ValueError:
        return None


def is_open(a: dict) -> bool:
    return not a.get("resolved_at")


def is_snoozed(a: dict, at: datetime) -> bool:
    until = _ts(a.get("snoozed_until"))
    return bool(until and at < until)


def due(a: dict, at: datetime, s: AlertSettings) -> bool:
    """Should this open alert be pushed now? (Dedupe, cooldown, re-notify for critical.)"""
    if not is_open(a) or a.get("acked_at") or is_snoozed(a, at):
        return False
    last = _ts(a.get("notified_at"))
    if not a.get("notified"):                         # this incident hasn't been announced yet
        return last is None or _hours(at, last) >= s.cooldown_hours
    if RANK.get(a["severity"], 0) > RANK.get(a.get("notified_severity", "info"), 0):
        return True                                   # it got worse
    if a["severity"] == "critical" and s.critical_repeat_hours and last and _hours(at, last) >= s.critical_repeat_hours:
        return True
    return False


def sync(data: dict, conds: list[dict], ran: set[str], at: datetime, s: AlertSettings) -> None:
    """Merge the conditions seen now into the stored alerts (open, update, auto-resolve)."""
    stamp = at.isoformat(timespec="seconds")
    alerts = data["alerts"]
    seen = set()
    for c in conds:
        seen.add(c["id"])
        pub = {k: v for k, v in c.items() if not k.startswith("_")}
        a = alerts.get(c["id"])
        if a is None:
            alerts[c["id"]] = {**pub, "first_seen": stamp, "last_seen": stamp, "resolved_at": None, "notified": False,
                               "notified_at": None, "notify_count": 0}
            continue
        if a.get("resolved_at"):
            if a.get("hold"):                             # resolved by hand: stays closed until it really clears
                a["last_seen"] = stamp
                continue
            a.update(first_seen=stamp, resolved_at=None, resolved_by=None, notified=False, acked_at=None,
                     acked_by=None, snoozed_until=None)
        a.update(pub, last_seen=stamp)
    for aid, a in alerts.items():
        if aid in seen:
            continue
        if a.get("hold"):
            a.pop("hold", None)                           # cleared: next time it fires it's a new incident
        rule = a.get("rule", "")
        if is_open(a) and (rule in ran or not s.on(rule) or rule not in RULES):
            a["resolved_at"] = stamp
            a["resolved_by"] = "auto" if s.on(rule) else "rule turned off"
    cut = at - timedelta(days=RESOLVED_KEEP_DAYS)
    for aid in [k for k, a in alerts.items() if a.get("resolved_at") and not a.get("hold")    # held: still failing
                and (_ts(a["resolved_at"]) or at) < cut]:
        del alerts[aid]


# -- delivery ---------------------------------------------------------------------------------------------------
ICON = {"critical": "🚨", "warn": "⚠️", "info": "ℹ️"}


def message(a: dict) -> str:
    return f"{ICON.get(a['severity'], '•')} {a['title']}" + (f"\n{a['detail']}" if a.get("detail") else "")


def quiet_now(cfg) -> bool:
    try:
        return in_quiet_hours(cfg.timezone, cfg.quiet_hours)
    except Exception:  # noqa: BLE001 - a malformed quiet_hours never drops alerts
        return False


def push_channels(s: AlertSettings) -> tuple[str, ...]:
    return tuple(c for c in ("telegram", "slack") if getattr(s, c))


async def push(rt, text: str, urgent: bool, s: AlertSettings) -> None:
    """To the founder: the manager's DM in the console, plus the enabled outside channels."""
    bus, mgr = rt.bus, rt.cfg.monitor.id
    send_alert = getattr(bus, "send_alert", None)
    if send_alert is not None:
        await send_alert(mgr, text, urgent=urgent, channels=push_channels(s))
    else:
        await bus.send_owner(mgr, text, urgent=urgent)


def plan_delivery(a: dict, at: datetime, s: AlertSettings, quiet: bool) -> str:
    """'push' | 'console' (in-app only, counts as notified) | 'hold' (quiet hours: try again later) | ''."""
    if not due(a, at, s):
        return ""
    if a["severity"] == "info":
        return "console"
    if quiet and not (a["severity"] == "critical" and s.critical_bypass_quiet):
        return "hold"
    return "push"


_CLAIM_KEYS = ("notified", "notified_at", "notified_severity", "held_quiet", "notify_count")


def _lock(rt) -> asyncio.Lock:
    """One alert run at a time per runtime (the scheduled checks and the engine tick both call run_alerts)."""
    loop = asyncio.get_running_loop()
    held = getattr(rt, "_alerts_lock", None)
    if held is None or held[0] is not loop:                   # a lock belongs to one event loop
        held = (loop, asyncio.Lock())
        setattr(rt, "_alerts_lock", held)
    return held[1]


async def run_alerts(rt, at: datetime | None = None) -> list[dict]:
    """Evaluate every rule, update the store, notify what's due. Returns the alerts that were pushed."""
    async with _lock(rt):
        sent = await _run_alerts(rt, at)
    if not quiet_now(rt.cfg) and AlertStore(rt.ws.root).read().get("digest_pending"):
        try:
            await send_digest(rt, at, pending=True)           # held through quiet hours (or failed): send it now
        except Exception:  # noqa: BLE001 - stays pending for the next run
            log.exception("alert digest could not be delivered")
    return sent


async def _run_alerts(rt, at: datetime | None) -> list[dict]:
    cfg = rt.cfg
    s = settings_of(cfg)
    at = at or now(cfg.timezone)
    store = AlertStore(rt.ws.root)
    quiet = quiet_now(cfg)
    stamp = at.isoformat(timespec="seconds")

    def apply(data):
        conds, ran = collect(rt, s, at, data["track"])        # rule bookkeeping is read and written under the lock
        sync(data, conds, ran, at, s)
        plans = {}
        for aid, a in data["alerts"].items():
            p = plan_delivery(a, at, s, quiet)
            if p == "console":
                a.update(notified=True, notified_at=stamp, notified_severity=a["severity"])
            elif p == "hold":
                a["held_quiet"] = True
            elif p == "push":                                 # claim it now so an overlapping run can't push it too
                plans[aid] = (dict(a), {k: a.get(k) for k in _CLAIM_KEYS})
                a.update(notified=True, notified_at=stamp, notified_severity=a["severity"], held_quiet=False,
                         notify_count=int(a.get("notify_count") or 0) + 1)
        return plans
    plans = store.update(apply)
    sent = []
    for aid, (a, before) in plans.items():
        try:
            await push(rt, message(a), urgent=a["severity"] == "critical", s=s)
        except Exception:  # noqa: BLE001 - roll the claim back and try again on the next check
            log.exception("alert %s could not be delivered", aid)

            def rollback(data, aid=aid, before=before):
                x = data["alerts"].get(aid)
                if x and x.get("notified_at") == stamp:
                    x.update(before)
            store.update(rollback)
            continue
        sent.append(a)
    return sent


def digest_text(alerts: list[dict], at: datetime) -> str:
    rows = [a for a in alerts if is_open(a) and a["severity"] in ("warn", "info") and not is_snoozed(a, at)]
    if not rows:
        return ""
    rows.sort(key=lambda a: (-RANK[a["severity"]], a.get("first_seen") or ""))
    lines = [f"🔔 Daily alert digest — {len(rows)} open"]
    for a in rows[:25]:
        lines.append(f"{ICON[a['severity']]} {a['title']}" + (" (acknowledged)" if a.get("acked_at") else ""))
    if len(rows) > 25:
        lines.append(f"… and {len(rows) - 25} more in Activity → Alerts")
    return "\n".join(lines)


async def send_digest(rt, at: datetime | None = None, pending: bool = False) -> str:
    """Once a day at the daily report time: one message with the open warning/info alerts (if any). During quiet
    hours it waits (`digest_pending`) and goes out from the first alert run after quiet hours end. The day counts as
    sent only after the push succeeded."""
    s = settings_of(rt.cfg)
    store = AlertStore(rt.ws.root)
    if not s.digest:
        if pending:
            store.update(lambda d: d.pop("digest_pending", None))
        return ""
    at = at or now(rt.cfg.timezone)
    async with _lock(rt):
        data = store.read()
        day = (data.get("digest_pending") if pending else None) or at.date().isoformat()
        if data.get("digest_day") == day:
            if data.get("digest_pending"):
                store.update(lambda d: d.pop("digest_pending", None))
            return ""
        if quiet_now(rt.cfg):
            store.update(lambda d: d.__setitem__("digest_pending", day))
            return ""
        text = digest_text(list(data["alerts"].values()), at)
        if text:
            store.update(lambda d: d.__setitem__("digest_pending", day))
            await push(rt, text, urgent=False, s=s)          # raises → stays pending, the next alert run retries

        def done(d):
            d["digest_day"] = day
            d.pop("digest_pending", None)
        store.update(done)
        return text


# -- what the console reads and does ------------------------------------------------------------------------------
def public(a: dict, at: datetime) -> dict:
    out = {k: v for k, v in a.items() if not k.startswith("_") and k not in ("hold",)}
    out["open"] = is_open(a)
    out["snoozed"] = is_snoozed(a, at)
    out["acked"] = bool(a.get("acked_at"))
    out["rule_label"] = RULES.get(a.get("rule", ""), (a.get("rule", ""), ""))[0]
    return out


# Rules whose detail names credentials, Vault entries, repo/GitHub or model error text: owner and admins only.
PRIVATE_DETAIL_RULES = frozenset({"vault", "push", "model", "signin", "engine"})


def redacted(a: dict) -> dict:
    return {**a, "detail": "", "redacted": True}


def listing(rt, at: datetime | None = None, view=None) -> dict:
    """Open and recent alerts. `view(alert) -> alert | None` filters/redacts them for the person asking (the
    server passes one for members and viewers)."""
    at = at or now(rt.cfg.timezone)
    rows = [public(a, at) for a in AlertStore(rt.ws.root).all()]
    if view is not None:
        rows = [r for r in map(view, rows) if r is not None]
    key = lambda a: (-RANK.get(a["severity"], 0), a.get("first_seen") or "")   # noqa: E731
    open_ = sorted([a for a in rows if a["open"]], key=key)
    resolved = sorted([a for a in rows if not a["open"]], key=lambda a: a.get("resolved_at") or "", reverse=True)
    return {"open": open_, "resolved": resolved[:100],
            "critical": sum(1 for a in open_ if a["severity"] == "critical" and not a["acked"] and not a["snoozed"]),
            "rules": {k: {"label": v[0], "detail": v[1]} for k, v in RULES.items()},
            "quiet": quiet_now(rt.cfg)}


def act(rt, action: str, aid: str, by: str, hours=None, at: datetime | None = None) -> dict:
    """ack | snooze | resolve one alert. Raises ValueError for a bad request."""
    if action not in ("ack", "snooze", "resolve", "unack"):
        raise ValueError("action is ack, snooze or resolve")
    at = at or now(rt.cfg.timezone)
    stamp = at.isoformat(timespec="seconds")
    if action == "snooze":
        try:
            h = float(hours if hours not in (None, "") else 4)
        except (TypeError, ValueError):
            raise ValueError("Snooze for a number of hours.") from None
        if not 0.25 <= h <= 24 * 14:
            raise ValueError("Snooze for between 15 minutes and 14 days.")

    def fn(data):
        a = data["alerts"].get(aid)
        if not a:
            raise ValueError(f"There's no alert {aid}.")
        if action == "ack":
            if not is_open(a):
                raise ValueError("That alert is already resolved.")
            a.update(acked_at=stamp, acked_by=by)
        elif action == "unack":
            a.update(acked_at=None, acked_by=None)
        elif action == "snooze":
            if not is_open(a):
                raise ValueError("That alert is already resolved.")
            a["snoozed_until"] = (at + timedelta(hours=h)).isoformat(timespec="seconds")
            a["snoozed_by"] = by
        else:
            if is_open(a):
                a.update(resolved_at=stamp, resolved_by=by, hold=True)
        return dict(a)
    a = AlertStore(rt.ws.root).update(fn)
    detail = {"title": a.get("title", ""), "severity": a.get("severity", "")}
    if action == "snooze":
        detail["until"] = a.get("snoozed_until")
    label = {"ack": "acknowledge alert", "unack": "re-open alert", "snooze": "snooze alert",
             "resolve": "resolve alert"}[action]
    rt._audit("console", by, label, aid, detail, via="console")
    return public(a, at)
