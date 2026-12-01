"""The company console: one process that runs everything.

    jm run   →  web console (setup, dashboard, chat, board, projects, team, approvals, reports, settings)
               + the team runtime + Telegram (if bots are connected) + the scheduler

The asyncio loop (runtime, Telegram, scheduler) lives in a background thread; the HTTP server hands work to it.
Localhost by default; every API call needs the key from the URL that `jm run` prints.
"""
from __future__ import annotations

import asyncio
import base64
import concurrent.futures
import json
import logging
import os
import re
import secrets
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import resources
from pathlib import Path

import yaml

from .alerts import RULES as ALERT_RULES
from .alerts import parse_alert_settings
from .alerts import settings_of as alert_settings_of
from .alerts import settings_raw as alert_settings_raw
from .asks import AskError
from .chat import BACKCHANNEL, PROJECT_ROOM, TEAM_ROOM
from .commands import ack_assignment
from .config import ACTION_TYPES, LEVELS, ROUTE_KEYS, ConfigError, load_config
from .fileio import path_lock, read_config, write_config
from .secret_store import SecretStoreError, save_secrets, store_for
from .hub import Hub
from .llm import LLMError, LLMResult, make_llm
from .monitor import open_decisions, team_status_lines
from .runtime import Event, Runtime
from .scheduler import Scheduler
from .schedule_history import ScheduleHistory
from .setup import detect_git_identity, detect_timezone, scaffold, slug
from .tasks import PRIORITIES, TaskError
from .ui import TeamAdmin
from .util import normalize_tz, today

log = logging.getLogger("jm.server")

# Approvals only the founder may give (admins may reject them): credentials, money/bids, client words, starts, deliveries.
OWNER_ONLY_ASKS = frozenset({"vault_use", "proposal", "client_reply", "start_project", "project_delivery",
                             "award"})
PROVIDERS = ("claude-code", "codex-cli", "opencode", "anthropic", "openai", "openrouter", "gemini", "groq", "mistral", "bedrock", "ollama", "fake")


class _BrokenLLM:
    """Used when the model can't be created (e.g. `claude` not installed) so the console still works."""
    name = "unavailable"

    def __init__(self, err: str):
        self.err = err

    def complete(self, system, messages) -> LLMResult:
        raise LLMError(self.err)


def config_txn(fn):
    """Hold the config lock for the whole request: read → change → validate → write → reload is one step."""
    import functools

    @functools.wraps(fn)
    def wrapper(self, *a, **kw):
        with path_lock(self.cfg_path):
            return fn(self, *a, **kw)
    return wrapper


CLIENT_ASK_KINDS = ("proposal", "client_reply", "award")     # client text and prices: owner/admin only


def _scrub(err, token) -> str:
    """An error text without the token (raw, JSON-escaped, URL-encoded or base64)."""
    from .connectors.base import scrub
    return scrub(str(err), str(token or ""))


def _clean_tools(v) -> list[str] | None:
    """A tools grant from the console: None = everything the company enabled; a list = exactly those tools."""
    from .config import parse_tool_grant
    try:
        return parse_tool_grant(v, "tools")
    except ConfigError as e:
        raise ValueError(str(e).removeprefix("config: ")) from None


class App:
    def __init__(self, base_dir: Path, telegram: bool = True):
        self.base = Path(base_dir).resolve()
        self.cfg_path = self.base / "config.yaml"
        self.telegram_enabled = telegram
        self.loop = asyncio.new_event_loop()
        self._closing = False
        self.thread = threading.Thread(target=self._run_loop, daemon=True, name="jm-loop")
        self.thread.start()
        self.rt: Runtime | None = None
        self.hub: Hub | None = None
        self.gw = None
        self.slack = None
        self.sched: Scheduler | None = None
        self.admin: TeamAdmin | None = None
        self.llm_error = ""
        self.telegram_error = ""
        self.slack_error = ""
        self._lock = threading.RLock()

    @property
    def chat(self):
        return self.hub.chat if self.hub else None

    @property
    def pending(self) -> dict[str, int]:
        return self.hub.pending if self.hub else {}

    # -- lifecycle ----------------------------------------------------------------------
    def _run_loop(self) -> None:
        asyncio.set_event_loop(self.loop)
        try:
            self.loop.run_forever()
        finally:
            self.loop.run_until_complete(self.loop.shutdown_asyncgens())
            self.loop.run_until_complete(self.loop.shutdown_default_executor())
            self.loop.close()

    def submit(self, coro, timeout: float | None = 600):
        if self._closing or self.loop.is_closed():
            coro.close()
            raise RuntimeError("The company console is shutting down.")
        fut = asyncio.run_coroutine_threadsafe(coro, self.loop)
        return fut.result(timeout) if timeout is not None else fut

    async def _shutdown(self) -> None:
        try:
            await self._stop_services(self.sched, self.gw, self.slack)
        finally:
            if self.rt is not None:
                try:
                    await asyncio.wait_for(asyncio.to_thread(self.rt.flush_repo_syncs), 60)
                except Exception:  # noqa: BLE001 - never block shutdown on a repo sync
                    log.exception("flushing repo syncs")
                try:
                    await asyncio.wait_for(self.rt.browser.close_all(), 30)
                except Exception:  # noqa: BLE001 - never block shutdown on a browser
                    log.exception("closing browsers")
            # This loop belongs only to this App, including work from pre-reload runtimes.
            pending = asyncio.all_tasks() - {asyncio.current_task()}
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)

    def close(self, timeout: float = 120) -> None:
        """Stop intake, cancel/await async work, then join the loop and its worker threads.

        Synchronous provider calls cannot be interrupted by asyncio cancellation; their own timeouts still
        apply. If they outlast this wait, report it instead of claiming shutdown finished.
        """
        if threading.current_thread() is self.thread:
            raise RuntimeError("Close the console from outside its event-loop thread.")
        with self._lock:
            if not self._closing:
                self._closing = True
                self._close_future = asyncio.run_coroutine_threadsafe(self._shutdown(), self.loop)
                self._close_future.add_done_callback(lambda _: self.loop.call_soon_threadsafe(self.loop.stop))
            self.thread.join(timeout)
            if self.thread.is_alive():
                raise TimeoutError("Console shutdown is still waiting for background work; no new work is accepted.")
            self._close_future.result()

    @property
    def ready(self) -> bool:
        return self.rt is not None

    def load(self) -> None:
        """(Re)build the team from config.yaml.

        The new runtime is built completely first and swapped in in one step, so requests never see a half-loaded
        app. The old runtime's work in flight (an agent mid-reply, a coding run) keeps running: it shares the
        per-person locks — one person never handles two messages at once — and its messages are forwarded to the
        new hub. Nothing waits for it, so saving Settings is instant even during a 30-minute coding run."""
        with self._lock:
            if self._closing:
                raise RuntimeError("The company console is shutting down.")
            if not self.cfg_path.exists():
                if self.rt:
                    self.submit(self._stop_services(self.sched, self.gw, self.slack), timeout=60)
                self.rt = None
                return
            cfg = load_config(self.cfg_path)
            try:
                llm, llm_error = make_llm(cfg.llm), ""
            except LLMError as e:
                llm, llm_error = _BrokenLLM(str(e)), str(e)
            gw, tg_error, slack, slack_error = None, "", None, ""
            if self.telegram_enabled:
                try:
                    if any(m.bot_token for m in cfg.team) and cfg.monitor.bot_token:
                        from .gateway import TelegramGateway
                        gw = TelegramGateway(cfg)
                        gw.build()
                except Exception as e:  # noqa: BLE001
                    gw, tg_error = None, str(e)
                try:
                    if cfg.slack.configured:
                        from .slack import SlackTransport
                        slack = SlackTransport(cfg)
                except Exception as e:  # noqa: BLE001 - keep the console available to repair the connection
                    slack_error = str(e)
            hub = Hub()
            rt = Runtime(cfg, llm, bus=hub, shared=self.rt)
            hub.attach(rt)
            admin = TeamAdmin(self.cfg_path)

            old_hub, old = self.hub, (self.sched, self.gw, self.slack)
            if self.rt:                          # stop polling/schedule before the new ones start (no 409s)
                self.submit(self._stop_services(*old), timeout=60)
            if old_hub:
                old_hub.successor = hub
            (self.hub, self.rt, self.gw, self.slack, self.admin, self.llm_error, self.telegram_error,
             self.slack_error, self.sched) = (hub, rt, gw, slack, admin, llm_error, tg_error, slack_error, None)
            self.submit(self._start_services(), timeout=120)

    async def _start_services(self) -> None:
        rt, hub = self.rt, self.hub
        if self.gw:
            try:
                await self.gw.start(rt, hub)
            except Exception as e:  # noqa: BLE001 - the console must keep working without Telegram
                self.telegram_error = str(e)
                log.exception("telegram failed to start")
                hub.remove("telegram")
                self.gw = None
        if self.slack:
            try:
                await self.slack.start(rt, hub)
            except Exception as e:  # noqa: BLE001 - …or without Slack
                self.slack_error = str(e)[:300]
                log.exception("slack failed to start")
                hub.remove("slack")
                self.slack = None

        async def digest(text):
            await rt.bus.send_owner(rt.cfg.monitor.id, "🛠 Work session:\n" + text)
        self.sched = Scheduler(rt, on_digest=digest)
        self.sched.start()

    async def _stop_services(self, sched=None, gw=None, slack=None, drain: bool = False) -> None:
        for what, stop in (("scheduler", sched and sched.stop), ("telegram", gw and gw.shutdown),
                           ("slack", slack and slack.shutdown)):
            if stop:
                try:
                    await asyncio.wait_for(stop(), 30)
                except Exception:  # noqa: BLE001 - a stuck channel must not block the reload
                    log.exception("stopping %s failed", what)
        if drain and self.rt:
            try:
                await asyncio.wait_for(self.rt.drain(), 30)
            except asyncio.TimeoutError:
                pass

    def raw(self) -> dict:
        return read_config(self.cfg_path)

    def save_raw(self, raw: dict) -> None:
        write_config(self.cfg_path, raw)          # validated, backed up (.bak), atomic

    # -- who is asking, and what may they see -------------------------------------------------
    def owner_user(self) -> dict:
        cfg = self.rt.cfg if self.rt else None
        return {"id": cfg.owner_key if cfg else "owner", "name": cfg.owner_name if cfg else "Owner", "role": "owner"}

    def user_for_key(self, key: str, console_key: str) -> dict | None:
        from .users import find_user
        if secrets.compare_digest(key or "", console_key):
            return self.owner_user()
        u = find_user(self.rt.cfg if self.rt else None, key)
        return {"id": u.id, "name": u.name, "role": u.role} if u else None

    def private_rooms(self) -> set[str]:
        """The personal assistant's room: the founder's alone."""
        return {m.id for m in self.rt.cfg.assistants}

    def can_see_room(self, user: dict, room: str) -> bool:
        role = user["role"]
        if role == "owner":
            return True
        if room in self.private_rooms():
            return False
        if role == "admin":
            return True
        return room in (TEAM_ROOM, BACKCHANNEL) or room.startswith(PROJECT_ROOM)     # not the founder's 1:1s

    def can_write_room(self, user: dict, room: str) -> bool:
        from .users import can
        if room == BACKCHANNEL or not can(user, "chat") or not self.can_see_room(user, room):
            return False
        return user["role"] in ("owner", "admin") or room == TEAM_ROOM or room.startswith(PROJECT_ROOM)

    def can_see_ask(self, user: dict, a) -> bool:
        """Requests from the personal assistant are the founder's alone; proposals, client replies and awards
        (client text, prices) are for the owner and admins only."""
        if user["role"] == "owner":
            return True
        if a.kind in CLIENT_ASK_KINDS and user["role"] != "admin":
            return False
        return a.requester not in self.private_rooms()

    def is_personal(self, t) -> bool:
        return any(m.id == t.owner for m in self.rt.cfg.assistants)

    def can_see_task(self, user: dict, t) -> bool:
        return user["role"] == "owner" or not self.is_personal(t)

    # -- sign-in links (owner only) -----------------------------------------------------------
    def users_list(self) -> list[dict]:
        from .users import ROLE_TEXT
        return [{"id": u.id, "name": u.name, "role": u.role, "role_text": ROLE_TEXT.get(u.role, ""),
                 "has_link": bool(u.key_sha256)} for u in self.rt.cfg.users]

    @config_txn
    def users_save(self, b: dict) -> dict:
        """Add a person (returns their link once), change their role, give them a new link, or remove them."""
        from .config import USER_ROLES
        from .users import hash_key, new_key
        act = str(b.get("action") or "add")
        raw = self.raw()
        users = raw.setdefault("users", [])
        uid = slug(str(b.get("id") or b.get("name") or ""))
        key = ""
        if act == "add":
            name = " ".join(str(b.get("name") or "").split())
            if not name:
                raise ValueError("Give their name.")
            if any(str(u.get("id")) == uid for u in users):
                raise ValueError(f"There's already someone called {uid} — pick another name.")
            role = str(b.get("role") or "viewer")
            if role not in USER_ROLES:
                raise ValueError(f"Role must be one of {', '.join(USER_ROLES)}.")
            key = new_key()
            users.append({"id": uid, "name": name, "role": role, "key_sha256": hash_key(key)})
        else:
            u = next((x for x in users if str(x.get("id")) == uid), None)
            if not u:
                raise ValueError(f"No sign-in for {uid}.")
            if act == "remove":
                users.remove(u)
            elif act == "rotate":
                key = new_key()
                u["key_sha256"] = hash_key(key)
            elif act == "update":
                if b.get("role"):
                    if str(b["role"]) not in USER_ROLES:
                        raise ValueError(f"Role must be one of {', '.join(USER_ROLES)}.")
                    u["role"] = str(b["role"])
            else:
                raise ValueError(f"unknown action {act}")
        if not users:
            raw.pop("users", None)
        self.save_raw(raw)
        self.load()
        return {"users": self.users_list(), "id": uid, "key": key}

    # -- setup ----------------------------------------------------------------------------
    @config_txn
    def setup(self, b: dict) -> dict:
        hhmm = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
        sessions = sorted({str(x).strip() for x in (b.get("work_sessions") or ["10:00", "15:00"]) if str(x).strip()})
        report_at = str(b.get("daily_report") or "18:30").strip()
        if any(not hhmm.match(x) for x in sessions) or not hhmm.match(report_at):
            raise ValueError("Times are HH:MM, like 09:30.")
        if self.cfg_path.exists():
            raise ValueError("This folder already has a team. Use Settings to change it.")
        company = str(b.get("company", "")).strip()
        owner = str(b.get("owner", "")).strip()
        if not company or not owner:
            raise ValueError("Company and your name are required.")
        provider = str(b.get("provider") or "claude-code")
        from .config import KEY_ENV
        key_env = KEY_ENV.get(provider, "")
        mgr_name = str(b.get("manager_name") or "James").strip()
        mid = slug(mgr_name)
        if mid == re.sub(r"[^a-z0-9]+", "_", owner.lower()).strip("_"):
            raise ValueError("The manager can't have your name — pick another (e.g. James).")
        raw = {
            "company": company, "timezone": normalize_tz(str(b.get("timezone") or detect_timezone())),
            "owner": {"name": owner, "telegram_user_id": 0,
                      "git_name": str(b.get("git_name") or "").strip() or detect_git_identity()[0],
                      "git_email": str(b.get("git_email") or "").strip() or detect_git_identity()[1]},
            "llm": {"provider": provider, "model": str(b.get("model") or ""), "base_url": str(b.get("base_url") or ""),
                    "api_key_env": key_env, "max_tokens": 8000, **({"allow_free": True} if b.get("allow_free") else {})},
            "workspace": {"path": str(b.get("workspace") or "./team-workspace"), "push": bool(b.get("push"))},
            "telegram": {"group_chat_id": 0, "quiet_hours": ["22:00", "08:00"]},
            "monitor": {"daily_report": report_at, "check_every_minutes": 60, "work_sessions": sessions,
                        "stale_days": 7, "blocked_escalate_days": 2, "ask_default_hours": 24},
            "budget": {"daily_tokens_per_agent": 300000},
            "executor": {"command": [], "timeout_minutes": 30},
            "limits": {"max_agent_hops": 4},
            "projects": {},
            "team": [{"id": mid, "name": mgr_name, "role": str(b.get("manager_role") or
                                                                  "Delivery manager and chief of staff"),
                      "monitor": True, "bot_token_env": f"TG_TOKEN_{mid.upper()}"}],
        }
        goals = [g.strip() for g in str(b.get("goals") or "").split("\n") if g.strip()]
        scaffold(raw, goals=goals, api_key=str(b.get("api_key") or ""), base_dir=self.base,
                 clone_url=str(b.get("clone_url") or "").strip())
        self.load()
        return {"ok": True}

    # -- read views ----------------------------------------------------------------------
    def state(self, user: dict | None = None) -> dict:
        user = user or (self.owner_user() if self.ready else {"role": "owner"})
        if not self.ready:
            gn, ge = detect_git_identity()
            return {"setup_needed": True, "timezone": detect_timezone(), "folder": str(self.base),
                    "git_name": gn, "git_email": ge}
        cfg = self.rt.cfg
        s = self.rt.ws.state()
        token_status = {m.id: m.bot_token_status for m in cfg.team}
        slack_status = cfg.slack.credential_status
        out = {
            "setup_needed": False, "company": cfg.company, "owner": cfg.owner_name, "owner_key": cfg.owner_key,
            "me": user,
            "timezone": cfg.timezone, "manager": cfg.monitor.id, "model": f"{cfg.llm.provider}"
            f"{('/' + cfg.llm.model) if cfg.llm.model else ''}", "llm_error": self.llm_error,
            "telegram": {"connected": bool(self.gw), "error": self.telegram_error or (
                         "Credential store unavailable." if token_status[cfg.monitor.id] == "unavailable" else ""),
                         "health": {k: v for k, v in (s.get("telegram_health") or {}).items() if v},
                         "owner_id": cfg.owner_user_id, "group_id": cfg.group_chat_id,
                         "manager_token": token_status[cfg.monitor.id] == "configured",
                         "credential_status": token_status[cfg.monitor.id]},
            "slack": {"connected": bool(self.slack), "error": self.slack_error or (self.slack.error if self.slack else "")
                      or ("Credential store unavailable." if slack_status == "unavailable" else ""),
                      "tokens": slack_status == "configured", "credential_status": slack_status,
                      "owner_ids": cfg.slack.owner_user_ids, "channels": cfg.slack.channels,
                      "workspace": self.slack.team_name if self.slack else ""},
            "paused_all": bool(s.get("paused_all")), "paused": s.get("paused", []),
            "members": [{"id": m.id, "name": m.name, "role": m.role, "manager": m.monitor,
                         "projects": m.projects, "paused": m.id in s.get("paused", []),
                         "telegram": token_status[m.id] == "configured", "telegram_credential_status": token_status[m.id],
                         "model": self.rt.model_name(m),
                         "own_model": bool(m.llm), "department": m.department, "assistant": m.assistant}
                        for m in cfg.team],
            "departments": [{"id": d.id, "name": d.name, "head": d.head} for d in cfg.departments.values()],
            "users": [{"id": u.id, "name": u.name, "role": u.role} for u in cfg.users],
            "projects": [self._project_json(p) for p in cfg.projects.values()],
            "priorities": PRIORITIES, "workspace": str(cfg.workspace_path),
            "permissions": cfg.permissions, "action_types": ACTION_TYPES, "backchannel": BACKCHANNEL,
            "git": {"name": cfg.git_author[0], "email": cfg.git_author[1]},
            "delivery": {"choice": cfg.default_channel_raw, "home": self.hub.home("team") if self.hub else "",
                         "connected": [t.name for t in (self.hub.transports if self.hub else []) if t.name in ("telegram", "slack")]},
            "github": {"enabled": cfg.github.enabled, "owner": cfg.github.owner, "repo": cfg.github.repo,
                       "project": cfg.github.project, "prs": cfg.github.prs, **{k: v for k, v in (s.get("github") or {}).items()
                                                                                if k in ("error", "last_sync", "url")}},
        }
        if user["role"] != "owner":             # the personal assistant is the founder's alone
            out["members"] = [m for m in out["members"] if not m["assistant"]]
        return out

    def _team_of(self, p) -> list:
        """Who is on a project — for one waiting to start, who would be (its draft; nobody is on it yet)."""
        cfg = self.rt.cfg
        if p.status == "proposed":
            return [m for m in (cfg.member(x) for x in p.draft_members) if m and not m.assistant]
        return cfg.project_members(p.id)

    def _project_json(self, p, all_tasks: list | None = None) -> dict:
        all_tasks = all_tasks if all_tasks is not None else self.rt.tasks.all()
        tasks = [t for t in all_tasks if t.project == p.id and t.status != "cut"]   # cut ≠ progress
        tz = self.rt.cfg.timezone
        return {"id": p.id, "name": p.name or p.id, "description": p.description,
                "lead": p.lead or (p.draft_lead if p.status == "proposed" else ""),
                "status": p.status, "repo": p.repo, "members": [m.id for m in self._team_of(p)],
                "draft": p.status == "proposed",
                "telegram_chat_id": p.telegram_chat_id, "slack": bool(self.rt.cfg.slack.channels.get(PROJECT_ROOM + p.id)),
                "channel": p.channel, "home": self.hub.home(PROJECT_ROOM + p.id) if self.hub else "",
                "room": PROJECT_ROOM + p.id,
                "auto_tasks": p.auto_tasks,
                "counts": {"total": len(tasks), "done": sum(1 for t in tasks if t.status == "done"),
                           "open": sum(1 for t in tasks if t.is_open),
                           "blocked": sum(1 for t in tasks if t.status == "blocked"),
                           "review": sum(1 for t in tasks if t.status == "review"),
                           "overdue": sum(1 for t in tasks if t.is_open and t.overdue(tz))},
                "agent_time": self._agent_time(tasks)}

    @staticmethod
    def _agent_time(tasks: list) -> dict:
        """Agent-speed progress: estimated minutes left on open work (measured time replaces estimates)."""
        open_ = [t for t in tasks if t.is_open]
        left = sum(max(int(t.doc.meta.get("estimate_min") or 0) * 60 - int(t.doc.meta.get("spent_sec") or 0), 0)
                   for t in open_) // 60
        return {"minutes_left": left, "unestimated": sum(1 for t in open_ if not t.doc.meta.get("estimate_min")),
                "spent_min": sum(int(t.doc.meta.get("spent_sec") or 0) for t in tasks) // 60}

    def project_live(self, pid: str, user: dict | None = None) -> dict:
        """The project's Live view: each agent's state, what they're on, their latest log lines, measured agent
        time, recent commits in the project's repo and the latest room messages — all from recorded facts.
        Agents' log lines include their 1:1s with the founder, so only the owner and admins see them."""
        import subprocess
        user = user or self.owner_user()
        show_log = user.get("role") in ("owner", "admin")
        cfg, rt = self.rt.cfg, self.rt
        p = cfg.projects.get(pid)
        if not p:
            raise ValueError(f"no project {pid}")
        snap = rt.snapshot()                                  # one read of the board for every agent below
        tasks = [t for t in snap.tasks if t.project == pid and t.status != "cut"]
        usage = snap.state.get("usage", {}).get(today(cfg.timezone).isoformat(), {})
        agents = []
        browsing = ([x for x in rt.browser.live_sessions() if x["mode"] == "agent" and x["open"]
                     and x.get("project") == pid] if show_log else [])
        for m in cfg.project_members(pid):
            mine = [t for t in tasks if t.owner == m.id and t.is_open]
            live = rt.member_state(m, snap)
            if live.get("state") == "working" and not live.get("task"):
                live["task"] = (rt.turns.get(m.id) or {}).get("task", "")
            agents.append({"id": m.id, "name": m.name, "role": (p.agents[m.id].role if m.id in p.agents and
                                                                 p.agents[m.id].role else m.role),
                           "lead": m.id == p.lead, "live": live, "tokens_today": int(usage.get(m.id, 0)),
                           "tasks": [self._task_json(t) for t in sorted(mine, key=lambda t: (t.status != "doing",
                                                                                             t.priority, t.id))][:6],
                           "log": rt.ws.tail_log(m.id, 8).splitlines() if show_log else [],
                           "browser": [x for x in browsing if x["holder"] == m.id] if show_log else []})
        commits = []
        if p.repo and (Path(p.repo).expanduser() / ".git").exists():
            try:
                out = subprocess.run(["git", "log", "-12", "--date=iso-strict", "--format=%h%x1f%ad%x1f%an%x1f%s"],
                                     cwd=Path(p.repo).expanduser(), capture_output=True, text=True, timeout=10).stdout
                for line in out.splitlines():
                    h, at, who, subject = (line.split("\x1f") + ["", "", "", ""])[:4]
                    commits.append({"hash": h, "at": at, "author": who, "subject": subject})
            except (OSError, subprocess.SubprocessError):
                pass
        room = PROJECT_ROOM + pid
        msgs = self.chat_since(room, -1).get("messages", [])[-8:] if self.chat else []
        counts: dict[str, int] = {}
        for a in agents:
            counts[a["live"]["state"]] = counts.get(a["live"]["state"], 0) + 1
        return {"id": pid, "status": p.status, "repo": p.repo, "agent_time": self._agent_time(tasks),
                "counts": counts, "agents": agents, "commits": commits,
                "room": [{"i": m.get("i"), "who": m.get("who"), "text": str(m.get("text", ""))[:300],
                          "ts": m.get("ts"), "kind": m.get("kind")} for m in msgs],
                "doing": [self._task_json(t) for t in tasks if t.status == "doing"],
                "blocked": [{**self._task_json(t), "since": t.doc.meta.get("status_since", "")}
                            for t in tasks if t.status == "blocked"]}

    def project_detail(self, pid: str) -> dict:
        cfg = self.rt.cfg
        p = cfg.projects.get(pid)
        if not p:
            raise ValueError(f"no project {pid}")
        people = []
        for m in self._team_of(p):
            mine = [t for t in self.rt.tasks.for_owner(m.id) if t.project == pid]
            st = ("blocked" if any(t.status == "blocked" for t in mine) else
                  "at risk" if any(t.overdue(cfg.timezone) for t in mine) else
                  "on track" if any(t.status == "doing" for t in mine) else
                  "not started" if not mine else "queued")
            people.append({"id": m.id, "name": m.name, "role": m.role, "status": st, "open": len(mine),
                           "lead": m.id == (p.lead or p.draft_lead), "other_projects": [x for x in m.projects if x != pid]})
        tasks = [self._task_json(t) for t in self.rt.tasks.all() if t.project == pid]
        return {**self._project_json(p), "people": people, "tasks": tasks,
                "last": (self.chat.since(PROJECT_ROOM + pid, -1) or [])[-3:]}

    # -- project settings: this project's own model, rules and instructions — for everyone, or per person --------
    def project_resources(self, pid: str, rid: str = "") -> dict:
        from .project_resources import ProjectResources
        if pid not in self.rt.cfg.projects:
            raise ValueError("Unknown project.")
        store = ProjectResources(self.rt.ws.root, pid)
        return store.get(rid) if rid else {"resources": [store.view(r) for r in store.all()]}

    def project_resource_save(self, b: dict, user: dict) -> dict:
        from .project_resources import ProjectResources
        pid = str(b.get("id", ""))
        if pid not in self.rt.cfg.projects:
            raise ValueError("Unknown project.")
        result = ProjectResources(self.rt.ws.root, pid).save(b, user["name"])
        self.rt.ws.commit(f"project {pid}: resource updated", user["name"])
        return result

    def project_plan(self, pid: str) -> dict:
        from .project_plans import ProjectPlan
        planner = ProjectPlan(self.rt, pid)
        members = planner.members()
        m = next((m for m in members if m.id == planner.project.lead), members[0] if members else None)
        from .config import model_chain
        conf = self.rt.cfg.llm_for(m, pid, "planning") if m else None
        return {"plan": planner.read(), "planner": m.id if m else "", "signature": planner.signature(),
                "model": " → ".join(c.provider + "/" + c.model for c in model_chain(conf)) if conf
                else "Assign a project teammate first"}

    def project_plan_generate(self, b: dict) -> dict:
        from .project_plans import ProjectPlan
        if b.get("consent") is not True:
            raise ValueError("Confirm the selected model may read the included project context.")
        return self.submit(ProjectPlan(self.rt, str(b.get("id", ""))).generate(
            str(b.get("instructions", "")), str(b.get("signature", ""))), timeout=120)

    def project_plan_accept(self, b: dict, user: dict) -> dict:
        from .project_plans import ProjectPlan
        task = ProjectPlan(self.rt, str(b.get("id", ""))).accept(b, self.rt.owner_id)
        return self._task_json(task)

    def project_settings(self, pid: str) -> dict:
        cfg = self.rt.cfg
        p = cfg.projects.get(pid)
        if not p:
            raise ValueError(f"no project {pid}")
        raw = (self.raw().get("projects") or {}).get(pid) or {}
        llm_view = lambda c: {"provider": c.provider, "model": c.model, "allow_free": c.allow_free}   # noqa: E731

        def perm_source(m, a):
            pa = p.agents.get(m.id)
            if pa and pa.permissions.get(a):
                return "person_project"
            if p.permissions.get(a):
                return "project"
            return "person" if m.permissions.get(a) else "company"
        from .config import AGENT_TOOLS
        avail = self.tools_available()
        people = []
        for m in cfg.project_members(pid):
            pa = p.agents.get(m.id)
            grant = cfg.tool_grant(m, pid)
            people.append({"id": m.id, "name": m.name, "role": m.role, "assistant": m.assistant,
                           "model": self.rt.model_name(m, pid), "model_source": cfg.llm_source(m, pid),
                           "permissions": {a: {"level": cfg.permission(m, a, pid), "source": perm_source(m, a)}
                                           for a in ACTION_TYPES},
                           # tools: this project's grant (None = inherit theirs); tools_own: their person grant
                           "tools": None if pa is None or pa.tools is None else list(pa.tools),
                           "tools_own": None if m.tools is None else list(m.tools),
                           "tools_effective": [] if m.assistant else
                           [t for t in AGENT_TOOLS if avail[t] and (grant is None or t in grant)]})
        agents = {}
        for mid, a in (raw.get("agents") or {}).items():      # each override carries `tools` (null = inherit)
            a = dict(a or {})
            a.setdefault("tools", None)
            agents[str(mid)] = a
        return {"id": pid, "llm": raw.get("llm") or {}, "permissions": raw.get("permissions") or {},
                "instructions": raw.get("instructions") or "", "agents": agents,
                "company": {"llm": llm_view(cfg.llm), "permissions": cfg.permissions, "tools_available": avail},
                "tool_names": list(AGENT_TOOLS), "people": people}

    @config_txn
    def project_settings_save(self, b: dict) -> dict:
        """Save a project's settings. Anything left empty falls back (the person's own → the company's)."""
        pid = str(b.get("id") or "")
        raw = self.raw()
        p = (raw.get("projects") or {}).get(pid)
        if p is None:
            raise ValueError(f"no project {pid}")
        team = {str(m.get("id")) for m in raw.get("team", [])}

        def clean_llm(d):
            d = d or {}
            if not d.get("provider"):
                return None
            if d["provider"] not in PROVIDERS:
                raise ValueError(f"Unknown AI provider {d['provider']}.")
            out = {k: str(d[k]).strip() for k in ("provider", "model", "base_url") if str(d.get(k) or "").strip()}
            if d.get("allow_free"):
                out["allow_free"] = True
            if out["provider"] == "opencode" and "/" not in out.get("model", ""):
                raise ValueError("Pick an OpenCode model (provider/model) for this project.")
            return out

        def clean_perms(d):
            return {k: v for k, v in (d or {}).items() if k in ACTION_TYPES and v in LEVELS}

        def put(target, key, value):
            if value:
                target[key] = value
            else:
                target.pop(key, None)
        if "llm" in b:
            put(p, "llm", clean_llm(b.get("llm")))
        if "permissions" in b:
            put(p, "permissions", clean_perms(b.get("permissions")))
        if "instructions" in b:
            put(p, "instructions", str(b.get("instructions") or "").strip())
        if isinstance(b.get("agents"), dict):
            agents = {}
            before = p.get("agents") or {}
            for mid, a in b["agents"].items():
                if str(mid) not in team:
                    raise ValueError(f"{mid} isn't on the team.")
                a = a or {}
                entry = {}
                put(entry, "role", " ".join(str(a.get("role") or "").split()))
                put(entry, "llm", clean_llm(a.get("llm")))
                put(entry, "permissions", clean_perms(a.get("permissions")))
                put(entry, "instructions", str(a.get("instructions") or "").strip())
                if "tools" in a:                                     # [] is a real grant; null clears it
                    if a["tools"] is not None:
                        entry["tools"] = _clean_tools(a["tools"])
                elif isinstance(before.get(str(mid)), dict) and before[str(mid)].get("tools") is not None:
                    entry["tools"] = list(before[str(mid)]["tools"])  # a form without tools keeps the grant
                if entry:
                    agents[str(mid)] = entry
            put(p, "agents", agents)
        self.save_raw(raw)                   # config.yaml (validated, .bak); the change is in the audit log
        self.load()
        return self.project_settings(pid)

    def remove_person(self, mid: str) -> dict:
        """Take someone off the team. Their open tasks go to the manager (logged), so nothing is left without an
        owner; their settings on projects and a department they headed are cleared; their files stay in git."""
        rt = self.rt
        m = rt.cfg.member(mid)
        if not m:
            raise ValueError(f"no member {mid}")
        name = self.admin.remove(m.id)["removed"]
        self.load()
        rt = self.rt
        mgr = rt.cfg.monitor
        moved = []
        for t in rt.tasks.all():                              # reviews they'd have done come back to you
            if t.is_open and str(t.doc.meta.get("reviewer") or "") == m.id:
                rt.tasks.update_fields(t.id, rt.owner_id, reviewer=rt.owner_id)
        for t in rt.tasks.for_owner(m.id):
            rt.tasks.update_fields(t.id, rt.owner_id, owner=mgr.id)
            rt.tasks.add_log(t.id, rt.owner_id, f"{name} left the team — handed to {mgr.name} to reassign")
            moved.append(t.id)
        rt.ws.commit(f"{name} left the team" + (f"; {', '.join(moved)} → {mgr.name}" if moved else ""),
                     author=rt.cfg.owner_name)
        if moved:
            self.submit(rt.bus.send_owner(mgr.id, f"{name} left the team. Their open tasks are with me now: "
                                                  f"{', '.join(moved)} — tell me who should take them."), timeout=None)
        return {"removed": name, "tasks_moved": moved}

    @config_txn
    def project_pause(self, pid: str, pause: bool) -> dict:
        """Pause a project: nobody works on it — its room's messages, its tasks and coding wait in the queue."""
        raw = self.raw()
        p = (raw.get("projects") or {}).get(pid)
        if p is None:
            raise ValueError(f"no project {pid}")
        name = p.get("name") or pid
        if p.get("status") == "proposed":
            raise ValueError(f"{name} hasn't started — it starts only when its start request is approved.")
        p["status"] = "paused" if pause else "active"
        self.save_raw(raw)
        if pause:
            self.rt.browser.request_stop(project=pid, why=f"project {pid} paused")
        self.rt.ws.write(f"projects/{pid}.md", re.sub(r"(?m)^Status: .*$", f"Status: {p['status']}",
                                                      self.rt.ws.read(f"projects/{pid}.md") or f"# {name}\n\nStatus: {p['status']}\n"))
        self.rt.ws.commit(f"project {pid} {'paused' if pause else 'resumed'}", author=self.rt.cfg.owner_name)
        self.load()
        msg = f"{name} is paused — nobody works on it; messages and tasks wait." if pause else f"{name} is running again."
        waiting = sum(1 for it in self.rt.queued() if self.rt.project_of(Event(**it["event"])) == pid) if not pause else 0
        if waiting:
            msg += f" {waiting} waiting message{'s' if waiting != 1 else ''} being answered."
        # the notice first: whoever answers what waited reads that the project is running again
        self.submit(self.hub.post(PROJECT_ROOM + pid, self.rt.cfg.monitor.id,
                                  ("⏸ " if pause else "▶️ ") + msg, kind="notice"), timeout=30)
        if not pause:
            self.submit(self.rt.drain_queue(), timeout=30)
        return {"message": msg, "project": self._project_json(self.rt.cfg.projects[pid])}

    @config_txn
    def project_members(self, pid: str, members: list[str]) -> dict:
        raw = self.raw()
        if pid not in (raw.get("projects") or {}):
            raise ValueError(f"no project {pid}")
        if (raw["projects"][pid] or {}).get("status") == "proposed":
            raise ValueError("This project hasn't started — change its team by editing the draft.")
        self._set_members(raw, pid, members)
        self.save_raw(raw)
        names = [m.name for m in self.rt.cfg.team if m.id in {str(x) for x in members}]
        self.rt.ws.commit(f"project {pid}: team is {', '.join(names) or 'empty'}", author=self.rt.cfg.owner_name)
        self.load()
        return self._project_json(self.rt.cfg.projects[pid])

    @staticmethod
    def _set_members(raw: dict, pid: str, members: list[str]) -> None:
        """Exactly these people on the project (in `raw`, not written); a lead who left is cleared."""
        want = {str(x) for x in members}
        for m in raw.get("team", []):
            cur = [str(x) for x in (m.get("projects") or [])]
            if str(m.get("id")) in want and pid not in cur:
                cur.append(pid)
            elif str(m.get("id")) not in want and pid in cur:
                cur.remove(pid)
            if cur:
                m["projects"] = cur
            else:
                m.pop("projects", None)
        lead = raw["projects"][pid].get("lead")
        if lead and lead not in want:
            raw["projects"][pid]["lead"] = ""

    def dashboard(self, user: dict | None = None) -> dict:
        user = user or self.owner_user()
        rt, cfg = self.rt, self.rt.cfg
        tz = cfg.timezone
        snap = rt.snapshot()                                  # one read of tasks/asks/state for the whole view
        everything = snap.tasks
        tasks = [t for t in everything if not self.is_personal(t)]      # company numbers: the company's work
        open_ = [t for t in tasks if t.is_open]
        rows = team_status_lines(cfg, rt.tasks, everything)
        counts = {k: sum(1 for r in rows if r[1] == k) for k in ["on track", "at risk", "blocked", "not started"]}
        usage = snap.state.get("usage", {}).get(today(tz).isoformat(), {})
        return {
            "counts": counts,
            "tasks": {"open": len(open_), "done": sum(1 for t in tasks if t.status == "done"),
                      "review": sum(1 for t in tasks if t.status == "review"),
                      "blocked": sum(1 for t in tasks if t.status == "blocked"),
                      "overdue": sum(1 for t in open_ if t.overdue(tz))},
            "people": [{"name": n, "status": st, "line": line,
                        "id": next((m.id for m in cfg.team if m.name == n), ""),
                        "tokens": usage.get(next((m.id for m in cfg.team if m.name == n), ""), 0),
                        "error": rt.model_error(next((m.id for m in cfg.team if m.name == n), "")),
                        "live": self._live_of(next((m.id for m in cfg.team if m.name == n), ""), snap)}
                       for n, st, line in rows],
            "asks": [self._ask_json(a, user) for a in snap.pending if self.can_see_ask(user, a)],
            "decisions": open_decisions(rt.ws),
            "review": [self._task_json(t) for t in tasks if t.status == "review" and self._owner_review(t)],
            "blocked_on_you": [self._task_json(t) for t in self._blocked_on_owner(everything)]
            if user["role"] == "owner" else [],
            "queued": len(rt.queued()),
            "attention": [self._task_json(t) for t in open_ if t.status == "blocked" or t.overdue(tz)],
            "critical": [self._task_json(t) for t in sorted(open_, key=lambda t: str(t.doc.meta.get("due") or "9999"))
                         if t.priority == "P0"][:5],
            "commits": rt.ws.git_log(12).splitlines(),
            "projects": [self._project_json(p, everything) for p in cfg.projects.values()],
            "budget": cfg.daily_tokens_per_agent, "push_error": snap.state.get("push_error", ""),
            "departments": [{"id": d.id, "name": d.name, "head": d.head,
                             "people": [m.id for m in cfg.workers if m.department == d.id],
                             "open": sum(1 for t in open_ if cfg.member(t.owner) and cfg.member(t.owner).department == d.id),
                             "blocked": sum(1 for t in open_ if t.status == "blocked" and cfg.member(t.owner)
                                            and cfg.member(t.owner).department == d.id)}
                            for d in cfg.departments.values()],
            "my_day": self._my_day() if user["role"] == "owner" and cfg.assistants else None,
        }

    def _my_day(self) -> dict:
        """The founder's own list (from the personal assistant): personal tasks and today's reminders."""
        from .assistant import Reminders
        cfg, rt = self.rt.cfg, self.rt
        a = cfg.assistants[0]
        d = today(cfg.timezone).isoformat()
        mine = [self._task_json(t) for m in cfg.assistants for t in rt.tasks.for_owner(m.id)]
        return {"assistant": a.id, "name": a.name, "tasks": sorted(mine, key=lambda t: t["due"] or "9999")[:8],
                "reminders": [r for r in Reminders(rt).all() if r["at"][:10] <= d]}

    def pulse(self, user: dict | None = None) -> dict:
        """Small and cheap, polled every few seconds: what changed, what's unread, what needs you."""
        from .users import can
        user = user or self.owner_user()
        rt = self.rt
        snap = rt.snapshot()
        rooms = {r: self.chat.last_index(r) for r in self.hub.rooms() if self.can_see_room(user, r)}
        versions = self._pulse_versions(snap, rooms)
        last_who = {}
        for r, i in rooms.items():
            if i >= 0:
                m = self.chat.since(r, i - 1)[-1:]
                last_who[r] = m[0]["who"] if m else ""
        pend = [a for a in snap.pending if self.can_see_ask(user, a)]
        review = [t for t in snap.tasks if t.status == "review" and self._owner_review(t)
                  and self.can_see_task(user, t)]
        approver = can(user, "approve")
        return {"version": versions["all"], "versions": {k: v for k, v in versions.items() if k != "all"},
                "rooms": rooms, "last_who": last_who,
                "thinking": {k: v for k, v in self.pending.items() if k in rooms},
                "asks": [a.id for a in pend] if approver else [], "red": sum(1 for a in pend if a.level == "red") if approver else 0,
                "needs_you": (len(pend) + len(review) + (len(self._blocked_on_owner(snap.tasks))
                                                         if user["role"] == "owner" else 0))
                if approver else 0,
                "paused_all": bool(snap.state.get("paused_all"))}

    def _pulse_versions(self, snap, rooms: dict) -> dict:
        """One version per area, so the console refetches only what changed. Bookkeeping writes — spent time,
        `updated`, heartbeat, token usage — never change a version (they'd refetch every view every turn)."""
        import hashlib

        def digest(*parts) -> str:
            h = hashlib.sha1()
            for part in parts:
                h.update(str(part).encode())
                h.update(b"\0")
            return h.hexdigest()[:16]

        def files(*dirs) -> str:
            out = []
            for d in dirs:
                for f in sorted((self.rt.ws.root / d).glob("*.md")):
                    try:
                        st = f.stat()
                    except OSError:
                        continue
                    out.append(f"{d}/{f.name}:{st.st_mtime_ns}:{st.st_size}")
            return ";".join(out)

        try:
            cst = self.cfg_path.stat()
            cfg_key = f"{cst.st_mtime_ns}:{cst.st_size}"
        except OSError:
            cfg_key = ""
        st = snap.state
        v = {"tasks": self.rt.tasks.content_version(),
             "asks": digest(files("asks")),
             "docs": digest(files("reports", "decisions")),
             "chat": digest(json.dumps(rooms, sort_keys=True)),
             "config": digest(cfg_key, json.dumps([st.get("paused", []), bool(st.get("paused_all")),
                                                   st.get("browser_paused", [])], sort_keys=True))}
        v["all"] = digest(v["tasks"], v["asks"], v["docs"], v["config"])     # the old single version (no chat)
        return v

    def _blocked_on_owner(self, tasks: list | None = None) -> list:
        rt, cfg = self.rt, self.rt.cfg
        names = {cfg.owner_key, cfg.owner_name.lower()} | ({cfg.owner_name.split()[0].lower()}
                                                           if len(cfg.owner_name.split()[0]) >= 3 else set())
        pat = re.compile(r"\b(" + "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True) if n) + r")\b",
                         re.I)                               # whole words only: "Al" never matches "approval"
        return [t for t in (tasks if tasks is not None else rt.tasks.all()) if t.status == "blocked"
                and pat.search(t.blocked_on)
                and "approval ask-" not in t.blocked_on.lower()]

    # -- connections: every model, login and channel in one place ---------------------------------
    def connections(self) -> dict:
        from . import connections as cx
        cfg, st = self.rt.cfg, self.rt.ws.state()
        tg_status, slack_status = cfg.monitor.bot_token_status, cfg.slack.credential_status
        hb = st.get("heartbeat", {})
        models = []
        for g in cx.providers_in_use(cfg):
            c = g["config"]
            models.append({**cx.check(c), "people": g["people"], "default": g["default"],
                           "base_url": c.base_url, "raw_provider": c.provider,
                           "failing": {mid: self.rt.model_error(mid) for mid in g["people"] if self.rt.model_error(mid)}})
        gname, gemail = cfg.git_author
        return {"models": models,
                "git": {"name": gname, "email": gemail, "ok": gemail != "jm@localhost",
                        "fix": "" if gemail != "jm@localhost" else "Set your git name and email (Company) so commits are yours."},
                "telegram": {"on": bool(self.gw), "error": self.telegram_error or (
                             "Credential store unavailable." if tg_status == "unavailable" else ""),
                             "health": {k: v for k, v in (st.get("telegram_health") or {}).items() if v},
                             "configured": tg_status == "configured", "credential_status": tg_status},
                "slack": {"on": bool(self.slack), "configured": slack_status == "configured",
                          "credential_status": slack_status,
                          "error": self.slack_error or (self.slack.error if self.slack else "") or (
                          "Credential store unavailable." if slack_status == "unavailable" else "")},
                "github": {"enabled": cfg.github.enabled, "error": (st.get("github") or {}).get("error", ""),
                           "last_sync": (st.get("github") or {}).get("last_sync", "")}}

    def connection_test(self, b: dict) -> dict:
        from . import connections as cx
        from .config import parse_llm
        if b.get("member"):
            m = self.rt.cfg.member(str(b["member"]))
            if not m:
                raise ValueError("no such person")
            conf = self.rt.cfg.llm_for(m)
        else:
            conf = parse_llm({k: v for k, v in b.items() if k in ("provider", "model", "base_url") and v},
                             {"provider": self.rt.cfg.llm.provider, "model": self.rt.cfg.llm.model,
                              "base_url": self.rt.cfg.llm.base_url, "api_key_env": self.rt.cfg.llm.api_key_env})
            conf.secret_store = self.rt.cfg.secret_store
        r = cx.test(conf)
        if r["ok"]:                                            # working again: clear the old failures
            people = [x.id for x in self.rt.cfg.team if self.rt.cfg.llm_for(x) == conf]
            def fn(s):
                for mid in people:
                    if (s.get("heartbeat") or {}).get(mid):
                        s["heartbeat"][mid].update(error="", fails=0)
            self.rt.ws.update_state(fn)
        return r

    # -- Settings → Models ---------------------------------------------------------------------
    def models_catalog(self, refresh: bool = False) -> list:
        from . import connections as cx
        if refresh:
            cx._cache.clear()
        catalog = cx._cached("catalog", 20 if not refresh else 0, cx.catalog)
        # Read from the configured store, not the process environment (Keychain may intentionally be locked).
        out = []
        for item in catalog:
            item = dict(item)
            if item.get("kind") == "api":
                store = self.rt.cfg.secret_store if self.ready else store_for(self.base)
                status = store.status(item["key_env"])
                item.update(ok=status == "configured", detail=f"{item['key_env']}: {status}")
            out.append(item)
        return out

    def models_routes(self) -> dict:
        from .config import model_settings
        return {"company": model_settings(self.rt.cfg.llm),
                **{k: model_settings(v) for k, v in self.rt.cfg.model_routes.items()}}

    def models_team(self) -> list[dict]:
        """Each person: their model, whether it's ready, the last error, and their saved sessions."""
        from . import connections as cx
        cfg, rt = self.rt.cfg, self.rt
        sess = rt.sessions()
        checks: dict = {}
        out = []
        for m in cfg.team:
            c = cfg.llm_for(m)
            key = (c.provider, c.model, c.base_url, c.api_key_env, c.allow_free)
            if key not in checks:
                checks[key] = cx.check(c)
            chk = checks[key]
            out.append({"id": m.id, "name": m.name, "role": m.role, "provider": c.provider, "model": c.model,
                        "own": bool(m.llm), "allow_free": c.allow_free, "label": chk.get("label", c.provider),
                        "ok": chk["ok"], "detail": chk["detail"], "fix": chk.get("fix", ""),
                        "error": rt.model_error(m.id), "sessions": [x for x in sess if x["member"] == m.id]})
        return out

    @config_txn
    def models_assign(self, b: dict) -> dict:
        """Use a model for the whole company (default) or for chosen people."""
        from .config import parse_llm, model_settings
        if b.get("reset") is True and b.get("who") in ROUTE_KEYS:
            raw = self.raw()
            (raw.get("model_routes") or {}).pop(b["who"], None)
            self.save_raw(raw)
            self.load()
            return {"ok": True}
        provider = str(b.get("provider") or "").strip()
        if provider not in PROVIDERS + ("openrouter", "ollama"):
            raise ValueError(f"Unknown provider {provider!r}.")
        llm = {"provider": provider}
        for k in ("model", "base_url", "api_key_env", "region"):
            if str(b.get(k) or "").strip():
                llm[k] = str(b[k]).strip()
        if b.get("allow_free"):
            llm["allow_free"] = True
        llm["free_only"] = b.get("free_only") is True
        llm["fallbacks"] = b.get("fallbacks", [])
        for k in ("max_tokens", "temperature"):
            if k in b:
                llm[k] = b[k]
        if provider == "opencode" and "/" not in llm.get("model", ""):
            raise ValueError("Pick an OpenCode model (provider/model).")
        parsed = parse_llm(llm, {"max_tokens": self.rt.cfg.llm.max_tokens,
                                 "temperature": self.rt.cfg.llm.temperature})
        if any(c.provider not in PROVIDERS for c in parsed.fallbacks):
            raise ValueError("Unknown fallback provider.")
        llm = model_settings(parsed)                            # allowlisted fields, no inline secrets
        who = b.get("who") if b.get("who") is not None else b.get("members")
        if isinstance(who, str) and who not in ("company", *ROUTE_KEYS):
            who = [who]
        if not who:
            raise ValueError("Choose who uses it — the company default or some people.")
        raw = self.raw()
        if isinstance(who, str) and who in ROUTE_KEYS:
            raw.setdefault("model_routes", {})[who] = llm
        elif who == "company":
            keep = {k: v for k, v in (raw.get("llm") or {}).items() if k in ("max_tokens", "temperature")}
            raw["llm"] = {**keep, **llm}
        else:
            if not isinstance(who, list):
                raise ValueError("`who` must be \"company\" or a list of people.")
            ids = {str(x) for x in who}
            known = {str(m.get("id")) for m in raw.get("team", [])}
            if ids - known:
                raise ValueError(f"I don't know {', '.join(sorted(ids - known))} — pick people from the team.")
            for m in raw.get("team", []):
                if str(m.get("id")) in ids:
                    m["llm"] = dict(llm)
        self.save_raw(raw)
        self.load()
        return {"ok": True, "team": self.models_team()}

    @config_txn
    def models_use_default(self, member: str) -> dict:
        raw = self.raw()
        for m in raw.get("team", []):
            if str(m.get("id")) == member:
                m.pop("llm", None)
        self.save_raw(raw)
        self.load()
        return {"ok": True}

    def models_health(self, user: dict | None = None) -> dict:
        """What the console checks when it opens: every model in use, and OpenCode."""
        from . import connections as cx
        team = self.models_team()
        problems = {}
        for t in team:
            if not t["ok"] or t["error"]:
                k = (t["label"], t["model"], t["detail"], t["fix"])
                problems.setdefault(k, []).append(t["name"])
        cfg = self.rt.cfg
        for pid, p in cfg.projects.items():                     # models a project gives its people
            for m in cfg.project_members(pid):
                if cfg.llm_source(m, pid) not in ("project", "person_project"):
                    continue
                c = cfg.llm_for(m, pid)
                chk = cx.check(c)
                if not chk["ok"]:
                    k = (chk.get("label", c.provider), c.model, chk["detail"], chk.get("fix", ""))
                    problems.setdefault(k, []).append(f"{m.name} on {p.name or pid}")
        from .config import model_chain
        candidates = [("company", cfg.llm), *cfg.model_routes.items()]
        candidates += [(m.name, m.llm) for m in cfg.team if m.llm]
        for pid, p in cfg.projects.items():
            if p.llm:
                candidates.append((pid, p.llm))
            candidates.extend((f"{mid}@{pid}", a.llm) for mid, a in p.agents.items() if a.llm)
        for scope, conf in candidates:
            for i, c in enumerate(model_chain(conf)):
                chk = cx.check(c)
                if not chk["ok"]:
                    k = (chk.get("label", c.provider), c.model, chk["detail"], chk.get("fix", ""))
                    problems.setdefault(k, []).append(f"{scope}" + (f" fallback {i}" if i else " route"))
        oc = cx._cached("opencode-info", 60, cx.opencode_info)
        found = [{"label": k[0], "model": k[1], "detail": k[2], "fix": k[3], "who": v} for k, v in problems.items()]
        from .util import now as _now
        stamp = _now(cfg.timezone).isoformat(timespec="seconds")
        record = user is None or user.get("role") in ("owner", "admin")
        try:                                    # the alert rules read the last Models check (alerts.py) — only an
            if record:                          # owner/admin check opens or closes alerts, not any reader's poll
                self.rt.ws.update_state(lambda s: s.__setitem__("models_probe", {"at": stamp, "problems": found}))
        except Exception:  # noqa: BLE001
            log.exception("could not record the models check")
        if not record:                          # a member/viewer sees which model is failing, never the provider's
            found = [{**f, "detail": "Failing — an admin can see the details in Models.", "fix": "",  # diagnostics
                      "status": "failing"} for f in found]
        else:
            found = [{**f, "status": "failing"} for f in found]
        return {"ok": not problems, "status": "ok" if not problems else "failing", "problems": found,
                "opencode": {k: oc.get(k) for k in ("installed", "version", "credentials", "install")}}

    def test_model(self, b: dict) -> dict:
        """Setup/Settings: does this provider answer? (One tiny call.)"""
        from .config import parse_llm
        conf = parse_llm({k: v for k, v in b.items() if k in
                         ("provider", "model", "base_url", "allow_free", "region", "free_only", "api_key_env") and v})
        conf.secret_store = store_for(self.base)
        if b.get("api_key") and conf.api_key_env:
            conf.api_key_override = str(b["api_key"])  # isolated probe, never process-global or persisted
        probe_key = ""
        try:
            probe_key = conf.api_key
            r = make_llm(conf).complete('Reply with exactly: {"reply": "pong", "actions": []}',
                                        [{"role": "user", "content": "ping"}])
        except (LLMError, SecretStoreError) as e:
            error = str(e).replace(probe_key, "[redacted]") if probe_key else str(e)
            return {"ok": False, "error": error[:300]}
        reply = r.text.replace(probe_key, "[redacted]") if probe_key else r.text
        return {"ok": "pong" in r.text.lower(), "reply": reply[:120], "tokens": r.total_tokens}

    def credential_names(self, models_only: bool = False) -> set[str]:
        from .config import KEY_ENV
        from .tools.web import SEARCH_KEY_ENV
        names = set(KEY_ENV.values()) | set(SEARCH_KEY_ENV.values())
        if self.rt:
            cfg = self.rt.cfg
            from .config import model_chain
            models = [cfg.llm, *cfg.model_routes.values(), *(m.llm for m in cfg.team)]
            for project in cfg.projects.values():
                models.append(project.llm)
                models.extend(a.llm for a in project.agents.values())
            names.update(c.api_key_env for m in models if m for c in model_chain(m) if c.api_key_env)
            if not models_only:
                names.update(m.bot_token_env for m in cfg.team if m.bot_token_env)
                names.update((cfg.slack.bot_token_env, cfg.slack.app_token_env))
        return names - {""}

    # -- opportunities ------------------------------------------------------------------------
    def _opps(self):
        from .opportunities import OppStore
        return OppStore(self.rt.ws.root)

    def opportunities_state(self) -> dict:
        from dataclasses import asdict
        from .opportunities import CONNECTED, PLATFORMS, connector_conf, hunter_of, mode_for
        from .connectors import DEFAULT_URLS, SPECS
        store, p = self._opps(), self.rt.cfg.opportunities
        items = store.all()
        counts: dict[str, int] = {}
        for o in items:
            counts[o["status"]] = counts.get(o["status"], 0) + 1
        h = hunter_of(self.rt, p)
        shown = items[:500]
        for o in shown:                                  # is a send attempt stuck as "uncertain"? (UI way out)
            if o["status"] in ("proposal_pending", "approved") and o.get("ask"):
                try:
                    o["ask_execution"] = str(self.rt.asks.get(o["ask"]).execution.get("status") or "")
                except AskError:
                    o["ask_execution"] = ""
            if o["status"] in ("approved", "sent", "conversation") and o.get("reply_ask"):
                try:
                    o["reply_execution"] = str(self.rt.asks.get(o["reply_ask"]).execution.get("status") or "")
                except AskError:
                    o["reply_execution"] = ""
        return {"profile": asdict(p), "items": shown, "counts": counts, "drafted_today": store.drafted_today(),
                "hunter": {"id": h.id, "name": h.name} if h else None,
                "platforms": {k: {"label": v[0], "mode": mode_for(k, p), "url": v[2]} for k, v in PLATFORMS.items()},
                "connectors": {k: {"label": SPECS[k].label, "ready": all(connector_conf(k, p)),
                                   "url": connector_conf(k, p)[0], "entry": connector_conf(k, p)[1],
                                   "default_url": DEFAULT_URLS[k], "needs_label": SPECS[k].needs_label,
                                   "notes": SPECS[k].notes} for k in CONNECTED}}

    @config_txn
    def opportunities_profile(self, b: dict) -> dict:
        from . import connectors
        from .connectors import base as cbase
        from .opportunities import CONNECTED, ENTRY_KEYS, parse_profile
        raw = self.raw()
        cur = dict(raw.get("opportunities") or {})
        old_prof = parse_profile(cur)
        old_entries = {str(cur.get(k) or "") for k in ENTRY_KEYS} - {""}
        keys = ("enabled", "headline", "skills", "keywords", "exclude", "rate", "sources", "hunter", "min_score",
                "daily_proposals", "every_hours", "freelancer_entry", "freelancer_auto", "portfolio",
                "upwork_mcp_url", "upwork_entry", "upwork_auto", "contra_mcp_url", "contra_entry", "contra_auto",
                "ai_label")
        cur.update({k: b[k] for k in keys if k in b})
        prof = parse_profile(cur)
        cur["every_hours"] = prof.every_hours            # stored clamped (feeds: at least every 6h)
        if prof.hunter and not self.rt.cfg.member(prof.hunter):
            raise ValueError(f"No teammate {prof.hunter}.")
        moved: set[str] = set()                          # entries whose token would now go to a different URL
        for k in CONNECTED:
            url, old_url = getattr(prof, f"{k}_mcp_url"), getattr(old_prof, f"{k}_mcp_url")
            if url and url != old_url:
                try:
                    cbase.check_endpoint(connectors.spec(k), url)
                except connectors.ConnectorError as err:
                    raise ValueError(str(err)) from None
            if url != old_url:
                moved |= {getattr(prof, f"{k}_entry"), getattr(old_prof, f"{k}_entry")} - {""}
        new_entries = {getattr(prof, k) for k in ENTRY_KEYS} - {""}
        for e in new_entries:
            self.rt.vault.get(e)
        raw["opportunities"] = cur
        self.save_raw(raw)
        # A new URL is a new destination for the token: approvals given for the old one don't carry over.
        for e in moved:
            try:
                self.rt.vault.revoke(e)
            except ValueError:
                pass
        # The chosen platform entries (Freelancer.com, Upwork, Contra) are Foundry's own: teammates can't reach
        # them through call_api/deploy.
        for e in old_entries - new_entries:
            try:
                self.rt.vault.set_system(e, False)
            except ValueError:
                pass
        for e in new_entries:
            self.rt.vault.set_system(e, True, "opportunities")
        self.load()
        return self.opportunities_state()

    # -- money ----------------------------------------------------------------------------------
    def _money(self):
        from .money import MoneyStore
        return MoneyStore(self.rt.ws.root)

    MONEY_ROWS = 200      # latest time entries / ledger rows shown; totals always count every row

    def money_state(self, all_rows: bool = False) -> dict:
        """Everything the Money page shows. Time and ledger are the latest MONEY_ROWS rows unless `all_rows`; the
        summary is computed over all rows. Financial records are never trimmed or deleted automatically."""
        from .money import agent_time, lead_currency, totals
        from .opportunities import PLATFORMS
        store, cfg = self._money(), self.rt.cfg
        d = store.data()
        agents = agent_time(self.rt.tasks.all())
        invoices = sorted(d["invoices"], key=lambda i: (i["issued"], i["id"]), reverse=True)
        tday = today(cfg.timezone).isoformat()
        for inv in invoices:
            inv["totals"] = totals(inv)
            inv["overdue"] = inv["status"] == "sent" and inv["due"] < tday
        try:
            opps = [{"id": o["id"], "title": o.get("title", ""), "platform": o.get("platform", ""),
                     "status": o.get("status", ""), "project": o.get("project", ""), "amount": o.get("amount"),
                     "currency": lead_currency(o)}
                    for o in self._opps().all() if o.get("status") in ("won", "sent", "conversation", "approved")]
        except (OSError, ValueError):
            opps = []
        time_rows = sorted(d["time"], key=lambda e: (e["date"], e.get("created", 0)), reverse=True)
        ledger_rows = sorted(d["ledger"], key=lambda e: (e["date"], e.get("created", 0)), reverse=True)
        cap = None if all_rows else self.MONEY_ROWS
        return {"summary": store.summary(today(cfg.timezone), agents),
                "invoices": invoices,
                "time": time_rows[:cap], "ledger": ledger_rows[:cap],
                "counts": {"time": len(time_rows), "ledger": len(ledger_rows), "shown_limit": cap or 0},
                "agent_time": agents,
                "projects": [{"id": pid, "name": p.name or pid, "status": p.status}
                             for pid, p in cfg.projects.items()],
                "opportunities": opps[:300],
                "platforms": {"direct": {"label": "Direct client", "mode": "direct"},
                              **{k: {"label": v[0], "mode": v[1]} for k, v in PLATFORMS.items()}},
                "company": cfg.company, "today": tday}

    def money_invoice(self, iid: str, fmt: str) -> tuple[bytes, str]:
        from .money import MoneyError, to_html, to_markdown
        try:
            inv = self._money().invoice(str(iid or ""))
        except MoneyError as e:
            raise ValueError(str(e)) from None
        if fmt == "md":
            return to_markdown(inv, self.rt.cfg.company).encode(), "text/markdown; charset=utf-8"
        return to_html(inv, self.rt.cfg.company).encode(), "text/html; charset=utf-8"

    def money_post(self, b: dict, user: dict | None = None) -> dict:
        """Time, invoices and the earnings ledger. Records only — Foundry never contacts a client or moves money."""
        from .money import MAX_ITEMS, MoneyError, currency, lead_currency, prefill_items
        from .opportunities import PLATFORMS, OppError
        user = user or self.owner_user()
        if user.get("role") != "owner":
            raise PermissionError("Money is the founder's alone.")
        store, cfg = self._money(), self.rt.cfg
        action = str(b.get("action") or "")
        tday = today(cfg.timezone).isoformat()

        def project_ok(pid) -> str:
            pid = str(pid or "")
            if pid and pid not in cfg.projects:
                raise MoneyError(f"No project {pid}.")
            return pid
        try:
            if action == "time_add":
                return store.time_add(project=project_ok(b.get("project")), minutes=b.get("minutes"),
                                      day=b.get("date") or tday, note=str(b.get("note") or ""),
                                      billable=b.get("billable", True) is not False, rate=b.get("rate"))
            if action == "time_update":
                return store.time_update(str(b.get("id") or ""),
                                         **{k: b[k] for k in ("billable", "note", "rate") if k in b})
            if action == "time_delete":
                store.time_delete(str(b.get("id") or ""))
                return {"deleted": b.get("id")}
            if action == "invoice_create":
                fields = dict(b.get("invoice") or {})
                pid = project_ok(fields.get("project") or b.get("project"))
                fields["project"] = pid
                time_ids: list[str] = []
                left_out = 0
                fill = b.get("prefill") or {}
                if pid and isinstance(fill, dict) and fill:
                    fixed = None
                    opp_id = str(fields.get("opportunity") or "")
                    if not opp_id:                       # the won lead this project came from, if any
                        opp_id = next((o["id"] for o in self._opps().all() if o.get("project") == pid), "")
                        fields["opportunity"] = opp_id
                    if opp_id and fill.get("opportunity_amount"):
                        try:
                            o = self._opps().get(opp_id)
                        except OppError:
                            o = None
                        if o and o.get("amount") not in (None, "", 0):
                            cur = lead_currency(o)
                            if not cur:                  # unknown: the founder says which, and the lead remembers it
                                if not fill.get("opportunity_currency"):
                                    raise MoneyError("Which currency was the agreed price in? Pick it, then create "
                                                     "the invoice.")
                                cur = currency(fill["opportunity_currency"])
                                self._opps().update(opp_id, note=f"agreed price currency set to {cur}", currency=cur)
                            if not fields.get("currency"):
                                fields["currency"] = cur
                            elif currency(fields["currency"]) != cur:
                                raise MoneyError(f"The agreed price is in {cur} but this invoice is in "
                                                 f"{currency(fields['currency'])} — one invoice has one currency. "
                                                 f"Use {cur}, or leave the agreed price off.")
                            fixed = (f"{o.get('title') or cfg.projects[pid].name} — agreed price", o.get("amount"), cur)
                    # logged time is on by default only when there's no agreed price
                    use_time = fill["time"] is not False if "time" in fill else fixed is None
                    if fixed and use_time and fill.get("allow_both") is not True:
                        raise MoneyError("The agreed price already covers the work — adding logged time too would "
                                         "bill it twice. Untick one, or confirm you really mean both.")
                    items, time_ids, left_out = prefill_items(
                        store.data(), self.rt.tasks.all(), pid, use_time=use_time,
                        rate=fill.get("rate"), include_agents=fill.get("agents") is True,
                        agent_rate=fill.get("agent_rate"), done_tasks=fill.get("done_tasks") is True, fixed=fixed,
                        limit=MAX_ITEMS - len(list(fields.get("items") or [])))
                    fields["items"] = list(fields.get("items") or []) + items
                if not fields.get("issued"):
                    fields["issued"] = tday
                inv = store.invoice_create(fields, time_ids)
                return {**inv, "prefill_left_out": left_out} if left_out else inv
            iid = str(b.get("id") or "")
            if action == "invoice_update":
                fields = dict(b.get("invoice") or {})
                if "project" in fields:
                    fields["project"] = project_ok(fields["project"])
                return store.invoice_update(iid, fields)
            if action == "invoice_status":
                platform = str(b.get("platform") or "direct")
                if platform != "direct" and platform not in PLATFORMS:
                    raise MoneyError("Unknown platform.")
                was = store.invoice(iid)["status"] if iid else ""
                out = store.invoice_status(iid, str(b.get("status") or ""), str(b.get("paid_on") or tday),
                                           platform)
                if was == "paid" and out["status"] == "sent":           # ids only, never amounts
                    self.rt._audit("console", user.get("name", ""), "money undo paid", iid,
                                   {"invoice": iid, "removed_ledger": out.get("undone_ledger_id", "")},
                                   via="console")
                return out
            if action == "invoice_reissue":
                old, new = store.invoice_reissue(iid, tday)
                self.rt._audit("console", user.get("name", ""), "money void and reissue", iid,
                               {"voided": old["id"], "new_draft": new["id"]}, via="console")
                return new
            if action in ("ledger_add", "ledger_update"):
                fields = dict(b.get("entry") or {})
                if "project" in fields:
                    fields["project"] = project_ok(fields["project"])
                if action == "ledger_add":
                    fields.setdefault("date", tday)
                    return store.ledger_add(fields, PLATFORMS)
                return store.ledger_update(iid, fields, PLATFORMS)
            if action == "ledger_delete":
                store.ledger_delete(iid)
                return {"deleted": iid}
        except MoneyError as e:
            raise ValueError(str(e)) from None
        raise ValueError("Unknown money action.")

    def _retire_opp_ask(self, ask_id: str, by: str, note: str) -> None:
        """Reject a lead's still-pending proposal/reply approval because the lead moved on. Refuses when a send
        attempt is unresolved — that must be reconciled first, never hidden."""
        if not ask_id:
            return
        asks = self.rt.asks
        try:
            pre = asks.get(ask_id)
        except AskError:
            return
        if pre.execution.get("status") in ("started", "uncertain"):
            raise ValueError(f"{pre.id}: sending it is uncertain — check the platform, then use “I sent it "
                             "manually” or “It wasn't sent”.")
        if pre.status != "pending":
            return
        with asks.decision_guard(ask_id):
            pre = asks.get(ask_id)
            if pre.status == "pending" and not pre.execution:
                asks.decide(pre.id, "rejected", by=by, note=note)
                self.rt._audit("decision", by, "rejected", pre.id, {"note": note})

    def opportunities_post(self, b: dict, user: dict | None = None) -> dict:
        from .opportunities import (OppError, PLATFORMS, REPLYABLE, clean, draft_proposal,
                                    draft_reply, hunt, oid, safe_url)
        store, prof, rt = self._opps(), self.rt.cfg.opportunities, self.rt
        user = user or self.owner_user()
        by = str(user.get("name") or "owner")
        owner = user.get("role", "owner") == "owner"
        action = str(b.get("action") or "")
        try:
            if action == "profile":
                from .opportunities import OWNER_KEYS, parse_profile
                newp = b.get("profile") or {}
                if not isinstance(newp, dict):
                    raise OppError("The profile is an object.")
                if not owner:
                    cur = dict(self.raw().get("opportunities") or {})
                    changed = [k for k in OWNER_KEYS if k in newp
                               and getattr(parse_profile({**cur, k: newp[k]}), k) != getattr(prof, k)]
                    if changed:
                        raise PermissionError(
                            "Only the owner can change " + ", ".join(changed) + " — connector URLs, Vault entries, "
                            "automatic searches, the AI label and the hunter decide where the founder's tokens go.")
                return self.opportunities_profile(newp)
            if action == "test_connector":
                if not owner:
                    raise PermissionError("Only the owner can test a connector (it uses the founder's token).")
                return self._test_connector(str(b.get("platform") or ""), by)
            if action == "hunt":
                return self.submit(hunt(rt, store, prof, manual=True), timeout=600)
            if action == "sync":                         # "Sync now": Freelancer.com bids, awards and messages
                from .connectors.freelancer import sync
                if not prof.freelancer_entry:
                    raise OppError("Set a Freelancer.com token in Opportunities setup first.")
                return self.submit(sync(rt, store, prof, manual=True), timeout=600)
            if action == "add":
                platform = str(b.get("platform") or "manual")
                if platform not in PLATFORMS:
                    raise OppError("Unknown platform.")
                title = clean(b.get("title") or "", 200)
                if not title:
                    raise OppError("Give the lead a title.")
                url = str(b.get("url") or "").strip()[:500]
                if url and not safe_url(url):
                    raise OppError("The link must start with http:// or https://.")
                ext = url or title
                if platform == "freelancer":
                    # A Freelancer.com lead is an API target (bids, sync): its id is the numeric project id.
                    pid = str(b.get("project_id") or b.get("ext") or "").strip()
                    if not pid and url:
                        m_ = re.search(r"/(\d{1,12})/?(?:[?#].*)?$", url)
                        pid = m_.group(1) if m_ else ""
                    if pid and not pid.isdigit():
                        raise OppError("A Freelancer.com project id is a number.")
                    if not owner and not pid:
                        raise OppError("Give the Freelancer.com project id (the number in the project's link).")
                    ext = pid or ext
                row = {"id": oid(platform, ext), "platform": platform, "ext": ext, "title": title,
                       "client": clean(b.get("client") or "", 120), "url": url,
                       "description": clean(b.get("description") or "", 6000), "tags": [],
                       "budget": clean(b.get("budget") or "", 80), "posted": ""}
                store.upsert_many([row])
                if b.get("qualified"):
                    store.update(row["id"], status="qualified", note="added by the founder")
                return store.get(row["id"])
            oid_ = str(b.get("id") or "")
            if action == "draft":
                return self.submit(draft_proposal(rt, store, prof, oid_), timeout=300)
            if action == "reply":
                return self.submit(draft_reply(rt, store, prof, oid_, str(b.get("message") or "")), timeout=300)
            if action == "edit":
                fields: dict = {k: str(b[k])[:6000] for k in ("proposal", "reply_draft", "notes") if k in b}
                try:
                    if "amount" in b:
                        fields["amount"] = float(b["amount"] or 0)
                    if "days" in b:
                        fields["days"] = int(b["days"] or 0)
                except (TypeError, ValueError):
                    raise OppError("Amount and timeline are numbers.") from None
                if fields.get("amount", 0) < 0 or fields.get("amount", 0) != fields.get("amount", 0):
                    raise OppError("The amount can't be negative.")
                if "days" in fields and not 0 <= fields["days"] <= 365:
                    raise OppError("The timeline is 1–365 days.")
                return self._edit_opportunity(store, prof, oid_, fields, by)
            if action == "status":
                st = str(b.get("status") or "")
                if st not in ("qualified", "skipped", "sent", "lost", "archived", "conversation"):
                    raise OppError("Use the Won action to start a project from a lead.")
                o = store.get(oid_)
                if o["status"] in ("drafting", "proposal_pending") and st != o["status"]:
                    self._retire_opp_ask(o.get("ask", ""), by, f"lead moved to {st}")
                if st not in REPLYABLE:
                    self._retire_opp_ask(o.get("reply_ask", ""), by, f"lead moved to {st}")
                if st == "sent":
                    store.note_sent()
                return store.update(oid_, note=str(b.get("note") or "")[:300], status=st)
            if action == "withdraw":
                o = store.get(oid_)
                if o["status"] not in ("drafting", "proposal_pending", "approved"):
                    raise OppError(f"{oid_} is {o['status']} — there's no proposal to withdraw.")
                self._retire_opp_ask(o.get("ask", ""), by, "withdrawn by the founder")
                return store.update(oid_, note="proposal withdrawn — back to qualified", status="qualified",
                                    when=lambda x: None if x["status"] == o["status"] else "The lead changed; reload.")
            if action == "outcome":                      # an uncertain send, settled by the founder
                if not owner:
                    raise PermissionError("Only the owner can settle an uncertain send.")
                sent = b.get("sent") is True
                if b.get("what") == "reply":
                    return self._settle_reply(store, oid_, sent, by, str(b.get("evidence") or "").strip())
                o = store.get(oid_)
                ask_id = str(o.get("ask") or "")
                try:
                    ex = rt.asks.get(ask_id).execution.get("status") if ask_id else ""
                except AskError:
                    ex = ""
                if o["status"] not in ("proposal_pending", "approved") or ex != "uncertain":
                    raise OppError("Nothing uncertain to settle for this lead.")
                evidence = str(b.get("evidence") or "").strip() or (
                    "the founder checked the platform: the proposal is there (sent manually or by the attempt)"
                    if sent else "the founder checked the platform: the proposal was not sent")
                self.submit(rt.reconcile_ask(ask_id, "completed" if sent else "not_completed", by, evidence),
                            timeout=60)
                if sent:
                    store.note_sent()
                return store.update(oid_, note="sent (confirmed by the founder)" if sent
                                    else "not sent (confirmed by the founder) — back to qualified",
                                    status="sent" if sent else "qualified")
            if action == "won":
                if not owner:
                    raise PermissionError("Only the owner can mark a lead won and start a project from it.")
                return self._opportunity_won(store, prof, oid_, by)
        except OppError as e:
            raise ValueError(str(e)) from None
        raise ValueError("Unknown opportunities action.")

    def _settle_reply(self, store, oid_: str, sent: bool, by: str, evidence: str) -> dict:
        """An uncertain Freelancer.com reply, settled by the owner: reconciled on the ask (never re-sent), the reply
        recorded in the thread when it did go out. The settled ask is no longer pending, so the next client message
        is auto-drafted again."""
        import time as _t
        from .opportunities import OppError
        o = store.get(oid_)
        ask_id = str(o.get("reply_ask") or "")
        try:
            ex = self.rt.asks.get(ask_id).execution.get("status") if ask_id else ""
        except AskError:
            ex = ""
        if ex not in ("started", "uncertain"):
            raise OppError("No uncertain reply to settle for this lead.")
        evidence = evidence or ("the founder checked Freelancer.com: the reply is in the thread (sent manually or by "
                                "the attempt)" if sent else "the founder checked Freelancer.com: the reply was not sent")
        self.submit(self.rt.reconcile_ask(ask_id, "completed" if sent else "not_completed", by, evidence), timeout=60)
        if sent:
            text = str(o.get("reply_draft") or "").strip()
            return store.update_with(oid_, lambda cur: _with_sent_reply(cur, text, "", int(_t.time())),
                                     note="reply sent (confirmed by the founder)")
        return store.update(oid_, note="reply not sent (confirmed by the founder) — draft it again or answer on "
                                       "Freelancer.com")

    def _edit_opportunity(self, store, prof, oid_: str, fields: dict, by: str) -> dict:
        """An edit that changes what a pending approval would send (text, label, amount, days) re-files it: the old
        request is rejected and a new one with the new text and send hash replaces it, so an approval only ever
        covers the exact text it showed (3.C2). An attempted (uncertain) send can't be edited under."""
        from .opportunities import OppError, file_ask, need_hunter, send_hash
        asks = self.rt.asks
        o = store.get(oid_)
        new = {**o, **fields}
        refile = []
        for kind, key in (("proposal", "ask"), ("reply", "reply_ask")):
            aid = str(o.get(key) or "")
            if not aid or send_hash(new, prof, kind) == send_hash(o, prof, kind):
                continue
            try:
                a = asks.get(aid)
            except AskError:
                continue
            if a.execution.get("status") in ("started", "uncertain"):
                raise OppError(f"{aid}: sending it is uncertain — settle it on the lead before editing.")
            if a.status == "pending":
                refile.append((kind, key, aid))
        if refile:
            need_hunter(self.rt, prof)                   # can file the new request before retiring the old one
        for _, _, aid in refile:
            self._retire_opp_ask(aid, by, "edited by the founder — replaced by a new request")
        o = store.update(oid_, note="edited by the founder", **fields)
        for kind, key, aid in refile:
            ask = file_ask(self.rt, prof, o, kind)
            o = store.update(oid_, note=f"{kind} edited — new request {ask.id} replaces {aid}", **{key: ask.id})
            self.rt._audit("decision", by, "re-filed after edit", ask.id, {"opp": oid_, "replaces": aid})
        return o

    def _opportunity_won(self, store, prof, oid_: str, by: str) -> dict:
        import time as _t
        from .opportunities import OppError, brief_from_won
        from .project_setup import propose_team
        rt = self.rt

        def free(x: dict):
            if x.get("project") or x["status"] == "won":
                return f"{oid_} is already won (project {x.get('project') or '?'})."
            if x.get("starting") and _t.time() - x["starting"] < 900:
                return f"{oid_}: a project is already being started from it — wait for it to finish."
            if x["status"] not in ("approved", "sent", "conversation"):
                return (f"{oid_} is {x['status']} — a lead is won only after your proposal went out (approved, sent "
                        "or in conversation).")
            return None
        o = store.update(oid_, starting=int(_t.time()), when=free)
        try:
            brief = self.submit(brief_from_won(rt, store, prof, oid_), timeout=300)
            proposal = self.submit(propose_team(rt, brief, "Keep the team small for a client job."), timeout=300)
            team = {"members": [r["member"] for r in proposal["roles"] if r.get("member")],
                    "hires": [r["hire"] for r in proposal["roles"] if r.get("hire")], "lead": proposal.get("lead", "")}
            slug_name = re.sub(r"[^a-z0-9-]+", "-", brief["name"].lower()).strip("-")[:60] or "client-project"
            r = self.project_draft({"brief": brief, "repo": {"mode": "create", "name": slug_name}, "team": team})
        except BaseException:
            try:
                store.update(oid_, starting=0)
            except OppError:
                pass
            raise
        for key in ("ask", "reply_ask"):                 # nothing else should be sent for a won lead
            try:
                self._retire_opp_ask(o.get(key, ""), by, "lead won")
            except ValueError:
                pass
        store.update(oid_, note=f"won → project {r['id']} ({r['ask']})", status="won", project=r["id"], starting=0)
        return {"opportunity": store.get(oid_), "project": r["id"], "ask": r["ask"],
                "questions": proposal.get("questions", []), "platform": o["platform"]}

    def _decide_opportunity(self, ask_id: str, decision: str, by: str, note: str) -> str:
        """Proposal / client reply approvals. API platforms send through the official API (exactly once);
        assisted platforms become 'approved — copy and send' for the founder. An approval only counts for the
        lead state it was drafted for: a stale one (lead re-drafted, withdrawn, closed) is rejected."""
        from .opportunities import OppError, REPLYABLE, connector_ready, mode_of
        asks, store, prof = self.rt.asks, self._opps(), self.rt.cfg.opportunities
        with asks.decision_guard(ask_id):
            pre = asks.get(ask_id)
            if pre.execution:
                raise AskError(f"{pre.id} already has an execution record; inspect it and reconcile. No retry.")
            if pre.status != "pending":
                raise AskError(f"{pre.id} is already {pre.status}")
            oid_ = str((pre.doc.meta.get("payload") or {}).get("opp") or "")
            try:
                o = store.get(oid_)
            except OppError:
                o = None
            if pre.kind == "proposal":
                bound = o is not None and o.get("ask") == pre.id and o["status"] == "proposal_pending"
            else:
                bound = o is not None and o.get("reply_ask") == pre.id and o["status"] in REPLYABLE
            if decision == "rejected":
                asks.decide(pre.id, "rejected", by=by, note=note)
                if bound:
                    try:
                        store.update(oid_, note=f"{pre.kind} rejected: {note}"[:300],
                                     status="qualified" if pre.kind == "proposal" else o["status"])
                    except OppError:
                        pass
                self.rt._audit("decision", by, "rejected", pre.id, {"opp": oid_, "note": note})
                return f"{pre.id} rejected — nothing was sent"
            if not bound:
                why = ("the lead no longer exists" if o is None else
                       f"the lead moved on (now {o['status']}" + (", with a newer draft" if o.get(
                           "ask" if pre.kind == "proposal" else "reply_ask") not in ("", None, pre.id) else "") + ")")
                asks.decide(pre.id, "rejected", by="foundry", note=f"stale: {why}")
                self.rt._audit("decision", by, "rejected stale", pre.id, {"opp": oid_, "why": why})
                return f"{pre.id} is stale — {why}. It was rejected; nothing was sent."
            if pre.kind == "proposal" and mode_of(o["platform"]) == "api" and o["platform"] == "freelancer" \
                    and prof.freelancer_entry:
                return self._send_freelancer_bid(pre, o, by, note)
            if pre.kind == "proposal" and connector_ready(o["platform"], prof):
                return self._send_connector_proposal(pre, o, by, note)
            if pre.kind == "client_reply" and o["platform"] == "freelancer" and prof.freelancer_entry \
                    and o.get("fl_thread"):
                return self._send_freelancer_reply(pre, o, by, note)
            asks.decide(pre.id, "approved", by=by, note=note)
            if pre.kind == "proposal":
                store.update(oid_, note="approved — copy it and send it on the platform", status="approved")
            else:
                store.update(oid_, note="reply approved — copy it and send it on the platform",
                             reply_approved=o.get("reply_draft", ""))
            self.rt._audit("decision", by, "approved", pre.id, {"opp": oid_, "sent": "by the founder"})
            return f"{pre.id} approved — copy the text and send it on {o['platform']}; then mark it sent"

    def _pinned(self, pre, oid_: str, kind: str) -> tuple[dict, str]:
        """Caller holds the ask's decision guard. (the lead as it is now, "") when it would still send exactly what
        the approval showed (same send hash), else ("", message) after rejecting the stale request and filing a new
        one with the current text — nothing is sent (3.C2)."""
        from .opportunities import file_ask, send_hash
        asks, store, prof, rt = self.rt.asks, self._opps(), self.rt.cfg.opportunities, self.rt
        o = store.get(oid_)
        want = str((pre.doc.meta.get("payload") or {}).get("send_hash") or "")
        if want and want == send_hash(o, prof, kind):
            return o, ""
        what = "proposal" if kind == "proposal" else "reply"
        asks.decide(pre.id, "rejected", by="foundry", note=f"the {what} changed since this request was filed")
        rt._audit("decision", "foundry", "rejected changed", pre.id, {"opp": oid_})
        try:
            ask = file_ask(rt, prof, o, kind)
            store.update(oid_, note=f"{what} changed — new request {ask.id} replaces {pre.id}",
                         **{"ask" if kind == "proposal" else "reply_ask": ask.id})
            new = f" {ask.id}"
        except Exception:  # noqa: BLE001 — no hunter: the founder drafts again
            new = ""
        return {}, (f"{pre.id}: the {what} changed since you approved — review the new request{new}. "
                    "Nothing was sent.")

    def _send_freelancer_bid(self, pre, o: dict, by: str, note: str) -> str:
        """Caller holds the ask's decision guard. Nothing is recorded as an execution until the bid request itself
        starts: terms, the Vault and the account id are settled first, so a missing approval or a bad amount
        leaves the proposal pending (never "uncertain"). The bid is sent only if the lead still matches the text and
        terms the approval showed."""
        from .opportunities import freelancer_bid, freelancer_self_id, hunter_of
        from .vault import NeedsApproval
        asks, store, prof, rt = self.rt.asks, self._opps(), self.rt.cfg.opportunities, self.rt
        if not str(o.get("ext") or "").isdigit():
            raise AskError(f"{pre.id}: this lead has no numeric Freelancer.com project id, so it can't be bid on "
                           "through the API. Nothing was sent.")
        o, changed = self._pinned(pre, o["id"], "proposal")
        if changed:
            return changed
        try:
            amount, days = float(o.get("amount") or 0), int(o.get("days") or 0)
        except (TypeError, ValueError):
            amount, days = 0.0, 0
        if not amount > 0 or not 1 <= days <= 365:
            raise AskError(f"{pre.id}: set an amount above 0 and a timeline of 1–365 days on the lead before "
                           "approving the bid. Nothing was sent.")
        m = hunter_of(rt, prof)
        if m is None:
            raise AskError(f"{pre.id}: no hunter to send the bid as — pick one in Opportunities setup.")
        e = rt.vault.get(prof.freelancer_entry)
        project = (e.get("projects") or [""])[0]
        purpose = f"bid on {o.get('url') or o['ext']}"
        vask = rt.vault_ready(m.id, project, prof.freelancer_entry, purpose, write=True, system=True)
        if vask:
            return (f"{pre.id} is waiting on the vault request {vask.id} — approve that credential use in the "
                    "Inbox, then approve this proposal again. Nothing was sent.")
        try:
            token = rt.vault_use(m.id, project, prof.freelancer_entry, purpose, write=True, system=True)
        except NeedsApproval as err:
            return (f"{pre.id} is waiting on the vault request {err.ask_id or ''} — approve it, then approve this "
                    "proposal again. Nothing was sent.")
        except Exception as err:  # noqa: BLE001
            raise AskError(f"{pre.id}: the Freelancer.com token isn't usable ({str(err)[:160]}). Nothing was "
                           "sent.") from None
        try:
            bidder = freelancer_self_id(token)
        except Exception as err:  # noqa: BLE001 — a read; no bid was attempted
            raise AskError(f"{pre.id}: couldn't reach Freelancer.com ({type(err).__name__}). Nothing was sent; "
                           "approve again to retry.") from None
        o, changed = self._pinned(pre, o["id"], "proposal")          # right before the send
        if changed:
            return changed
        asks.start_execution(pre, by)
        try:
            res = freelancer_bid(token, o["ext"], bidder, amount, days, o.get("proposal", ""))
        except Exception as err:  # noqa: BLE001
            asks.finish_execution(pre.id, "uncertain", type(err).__name__)
            raise AskError(f"{pre.id}: sending the bid failed or is uncertain ({_scrub(err, token)[:160]}). Check "
                           "Freelancer.com, then use “I sent it manually” or “It wasn't sent” on the lead; "
                           "nothing will be retried.") from None
        asks.decide(pre.id, "approved", by=by, note=note)
        asks.finish_execution(pre.id, "succeeded")
        store.update(o["id"], note=f"bid sent via Freelancer.com API ({(res.get('result') or {}).get('id', '')})",
                     status="sent")
        store.note_sent()
        rt._audit("decision", by, "approved", pre.id, {"opp": o["id"], "sent": "freelancer api"})
        return f"{pre.id} approved — bid sent on Freelancer.com"

    def _test_connector(self, platform: str, by: str) -> dict:
        """initialize + tools/list against a connector's MCP server with its Vault token: the tool names it offers
        and which of them Foundry would use. No tool is called. The URL must be on the platform's hosts before the
        token is read."""
        from . import connectors
        from .connectors import base as cbase
        from .opportunities import OppError, _vault_read, connector_conf
        from .vault import NeedsApproval
        prof, rt = self.rt.cfg.opportunities, self.rt
        try:
            spec = connectors.spec(platform)
        except connectors.ConnectorError as err:
            raise OppError(str(err)) from None
        url, entry = connector_conf(platform, prof)
        if not url or not entry:
            raise OppError(f"Set {spec.label}'s MCP URL and Vault entry (and save) before testing the connection.")
        try:
            cbase.check_endpoint(spec, url)
        except connectors.ConnectorError as err:
            return {"platform": platform, "ok": False, "error": str(err)[:500]}
        try:
            token = _vault_read(rt, prof, entry, f"test the {spec.label} MCP connection")
        except NeedsApproval as err:
            return {"platform": platform, "ok": False, "waiting": err.ask_id or "",
                    "error": f"Using the Vault entry needs your approval first ({err.ask_id or 'see the Inbox'}). "
                             "Approve it, then test again."}
        try:
            out = cbase.discover(spec, url, token)
        except (connectors.MCPError, connectors.ConnectorError) as err:
            msg = _scrub(err, token)
            rt._audit("system", by, "connector test failed", platform, {"error": msg[:300]})
            return {"platform": platform, "ok": False, "error": msg[:500]}
        except Exception as err:  # noqa: BLE001 — a hostile answer (deep JSON, …) is a readable failure, not a 500
            rt._audit("system", by, "connector test failed", platform, {"error": type(err).__name__})
            return {"platform": platform, "ok": False,
                    "error": f"The {spec.label} MCP server's answer couldn't be read ({type(err).__name__})."}
        rt._audit("system", by, "connector test", platform, {"tools": len(out["tools"]), "missing": out["missing"]})
        return {**out, "ok": True}

    def _send_connector_proposal(self, pre, o: dict, by: str, note: str) -> str:
        """Upwork/Contra through their official MCP. Caller holds the ask's decision guard. The founder's console
        approval is the confirmation: Foundry creates the platform draft, then confirms it. The URL must be on the
        platform's hosts before the token is read; the tools and the confirm argument are resolved before anything
        is written; the execution is recorded before the draft tool (which may already write), so a failure from
        there on is "uncertain" — a Vault wait or a tool mismatch leaves the proposal pending. The text, label,
        amount and days must still be exactly what the approval showed."""
        from . import connectors
        from .connectors import base as cbase
        from .opportunities import PLATFORMS, connector_conf, final_text, hunter_of
        from .vault import NeedsApproval
        asks, store, prof, rt = self.rt.asks, self._opps(), self.rt.cfg.opportunities, self.rt
        spec = connectors.spec(o["platform"])
        url, entry = connector_conf(o["platform"], prof)
        try:
            cbase.check_endpoint(spec, url)
        except connectors.ConnectorError as err:
            raise AskError(f"{pre.id}: {err}") from None
        o, changed = self._pinned(pre, o["id"], "proposal")
        if changed:
            return changed
        m = hunter_of(rt, prof)
        if m is None:
            raise AskError(f"{pre.id}: no hunter to send the proposal as — pick one in Opportunities setup.")
        e = rt.vault.get(entry)
        project = (e.get("projects") or [""])[0]
        purpose = f"send a proposal on {spec.label} for {o.get('url') or o['ext']}"
        vask = rt.vault_ready(m.id, project, entry, purpose, write=True, system=True)
        if vask:
            return (f"{pre.id} is waiting on the vault request {vask.id} — approve that credential use in the "
                    "Inbox, then approve this proposal again. Nothing was sent.")
        try:
            token = rt.vault_use(m.id, project, entry, purpose, write=True, system=True)
        except NeedsApproval as err:
            return (f"{pre.id} is waiting on the vault request {err.ask_id or ''} — approve it, then approve this "
                    "proposal again. Nothing was sent.")
        except Exception as err:  # noqa: BLE001
            raise AskError(f"{pre.id}: the {spec.label} token isn't usable ({str(err)[:160]}). Nothing was "
                           "sent.") from None
        o, changed = self._pinned(pre, o["id"], "proposal")          # right before the first write
        if changed:
            return changed
        text = final_text(o, prof)
        try:
            amount, days = float(o.get("amount") or 0), int(o.get("days") or 0)
        except (TypeError, ValueError):
            amount, days = 0.0, 0
        started: list[bool] = []

        def begin():
            asks.start_execution(pre, by)
            started.append(True)
        try:
            prepared = cbase.prepare_proposal(spec, url, token, str(o["ext"]), text, amount, days,
                                              before_write=begin)
            cbase.confirm(prepared)
        except Exception as err:  # noqa: BLE001
            if not started:                              # nothing was written: still pending, approve again
                if isinstance(err, (connectors.MCPError, connectors.ConnectorError)):
                    raise AskError(f"{pre.id}: {_scrub(err, token)[:400]} Nothing was sent; approve again to "
                                   "retry.") from None
                raise AskError(f"{pre.id}: preparing the {spec.label} proposal failed ({type(err).__name__}). "
                               "Nothing was sent; approve again to retry.") from None
            asks.finish_execution(pre.id, "uncertain", type(err).__name__)
            raise AskError(f"{pre.id}: sending the proposal on {spec.label} failed or is uncertain "
                           f"({_scrub(err, token)[:160]}). Check {spec.label}, then use “I sent it manually” or "
                           "“It wasn't sent” on the lead; nothing will be retried.") from None
        asks.decide(pre.id, "approved", by=by, note=note)
        asks.finish_execution(pre.id, "succeeded")
        store.update(o["id"], note=f"proposal sent via the {spec.label} MCP connector", status="sent",
                     sent_text=text[:6000])
        store.note_sent()
        rt._audit("decision", by, "approved", pre.id, {"opp": o["id"], "sent": f"{o['platform']} mcp"})
        return f"{pre.id} approved — proposal sent on {PLATFORMS[o['platform']][0]}"

    def _send_freelancer_reply(self, pre, o: dict, by: str, note: str) -> str:
        """An approved client reply on a Freelancer.com lead → posted to the project thread, exactly once. Caller
        holds the decision guard. As for bids: the Vault is settled before any execution record, so only a send
        that actually started can be "uncertain"; the reply and its thread must still be what the approval showed."""
        import time as _t
        from .opportunities import freelancer_post_message, hunter_of
        from .vault import NeedsApproval
        asks, store, prof, rt = self.rt.asks, self._opps(), self.rt.cfg.opportunities, self.rt
        o, changed = self._pinned(pre, o["id"], "reply")
        if changed:
            return changed
        text = str(o.get("reply_draft") or "").strip()
        if not text:
            raise AskError(f"{pre.id}: the reply is empty — edit it in Opportunities first. Nothing was sent.")
        if not str(o.get("fl_thread") or "").isdigit():
            raise AskError(f"{pre.id}: the Freelancer.com thread id isn't a number. Nothing was sent.")
        m = hunter_of(rt, prof)
        if m is None:
            raise AskError(f"{pre.id}: no hunter to send the reply as — pick one in Opportunities setup.")
        e = rt.vault.get(prof.freelancer_entry)
        project = (e.get("projects") or [""])[0]
        purpose = f"reply on {o.get('url') or o['ext']}"
        vask = rt.vault_ready(m.id, project, prof.freelancer_entry, purpose, write=True, system=True)
        if vask:
            return (f"{pre.id} is waiting on the vault request {vask.id} — approve that credential use in the "
                    "Inbox, then approve this reply again. Nothing was sent.")
        try:
            token = rt.vault_use(m.id, project, prof.freelancer_entry, purpose, write=True, system=True)
        except NeedsApproval as err:
            return (f"{pre.id} is waiting on the vault request {err.ask_id or ''} — approve it, then approve this "
                    "reply again. Nothing was sent.")
        except Exception as err:  # noqa: BLE001
            raise AskError(f"{pre.id}: the Freelancer.com token isn't usable ({str(err)[:160]}). Nothing was "
                           "sent.") from None
        o, changed = self._pinned(pre, o["id"], "reply")             # right before the send
        if changed:
            return changed
        text = str(o.get("reply_draft") or "").strip()
        asks.start_execution(pre, by)
        try:
            res = freelancer_post_message(token, o["fl_thread"], text)
        except Exception as err:  # noqa: BLE001
            asks.finish_execution(pre.id, "uncertain", type(err).__name__)
            raise AskError(f"{pre.id}: sending the reply failed or is uncertain ({_scrub(err, token)[:160]}). "
                           "Check the conversation on Freelancer.com; nothing will be retried.") from None
        asks.decide(pre.id, "approved", by=by, note=note)
        asks.finish_execution(pre.id, "succeeded")
        mid = str((res.get("result") or {}).get("id") or "")
        store.update_with(o["id"], lambda cur: _with_sent_reply(cur, text, mid, int(_t.time())),
                          note=f"reply sent via Freelancer.com API ({mid or 'ok'})")
        rt._audit("decision", by, "approved", pre.id, {"opp": o["id"], "sent": "freelancer api"})
        return f"{pre.id} approved — reply sent on Freelancer.com"

    def _decide_award(self, ask_id: str, decision: str, by: str, note: str) -> str:
        """"You won X — start the project?" Approving runs the won → project flow (a start_project request) once;
        a failed start leaves the award pending so it can be approved again."""
        from .opportunities import OppError
        asks, store, prof = self.rt.asks, self._opps(), self.rt.cfg.opportunities
        with asks.decision_guard(ask_id):
            pre = asks.get(ask_id)
            if pre.execution:
                raise AskError(f"{pre.id} already has an execution record; inspect it and reconcile. No retry.")
            if pre.status != "pending":
                raise AskError(f"{pre.id} is already {pre.status}")
            oid_ = str((pre.doc.meta.get("payload") or {}).get("opp") or "")
            try:
                o = store.get(oid_)
            except OppError:
                o = None
            if decision == "rejected":
                asks.decide(pre.id, "rejected", by=by, note=note)
                if o is not None and o.get("award_ask") == pre.id:
                    store.update(oid_, note=f"award not started: {note}"[:300])
                self.rt._audit("decision", by, "rejected", pre.id, {"opp": oid_, "note": note})
                return f"{pre.id} rejected — no project was started"
            if o is None or o.get("award_ask") != pre.id or o["status"] in ("won", "lost", "archived") \
                    or o.get("project"):
                why = "the lead no longer exists" if o is None else f"the lead moved on (now {o['status']})"
                asks.decide(pre.id, "rejected", by="foundry", note=f"stale: {why}")
                return f"{pre.id} is stale — {why}. It was rejected; no project was started."
            try:
                r = self._opportunity_won(store, prof, oid_, by)
            except OppError as err:
                raise AskError(f"{pre.id}: {err}") from None
            asks.decide(pre.id, "approved", by=by, note=note or f"project {r['project']} proposed ({r['ask']})")
            self.rt._audit("decision", by, "approved", pre.id, {"opp": oid_, "project": r["project"]})
            return (f"{pre.id} approved — project {r['project']} drafted; approve its start request {r['ask']} "
                    "in the Inbox")

    # -- web tools ----------------------------------------------------------------------------
    def tools_state(self) -> dict:
        from .tools.web import CAP_KEYS, DEPLOY_TARGETS, SEARCH_KEY_ENV, SEARCH_PROVIDERS
        import shutil as _sh
        t = self.rt.cfg.tools
        store = store_for(self.base)
        return {"search": {"provider": t.search_provider, "base_url": t.search_base_url,
                           "providers": list(SEARCH_PROVIDERS),
                           "keys": {p: {"env": env, "status": store.status(env)} for p, env in SEARCH_KEY_ENV.items()}},
                "fetch": t.fetch, "deploy": t.deploy, "blocked_hosts": t.blocked_hosts,
                "deploy_clis": {d: bool(_sh.which("git" if d == "github-pages" else d)) for d in DEPLOY_TARGETS},
                "gh": bool(_sh.which("gh")),
                "caps": dict(t.caps), "cap_keys": list(CAP_KEYS),
                "usage_today": {m.id: self.rt.tool_uses_today(m.id) for m in self.rt.cfg.workers},
                "member_caps": {m.id: dict(m.tool_caps) for m in self.rt.cfg.workers if m.tool_caps},
                "api_entries": [{"id": e["id"], "platform": e["platform"], "base_url": e.get("base_url", "")}
                                for e in self.rt.vault.entries() if e.get("base_url")]}

    @config_txn
    def tools_save(self, b: dict) -> dict:
        from .tools.web import parse_settings
        raw = self.raw()
        cur = raw.get("tools") if isinstance(raw.get("tools"), dict) else {}
        search = dict(cur.get("search") or {})
        if "provider" in b:
            search["provider"] = str(b["provider"])
        if "base_url" in b:
            search["base_url"] = str(b["base_url"]).strip()
        new = {**cur, "search": search}
        for k in ("fetch", "deploy"):
            if k in b:
                new[k] = bool(b[k])
        if "blocked_hosts" in b:
            new["blocked_hosts"] = [str(h).strip().lower() for h in b["blocked_hosts"] or [] if str(h).strip()][:100]
        if "caps" in b:                                         # {tool: uses per agent per day}; 0/empty = no cap
            caps = b["caps"] if isinstance(b["caps"], dict) else None
            if caps is None:
                raise ValueError("caps must map tools to uses per day")
            new["caps"] = {k: (0 if v in (None, "") else v) for k, v in caps.items()}
            new["caps"] = {k: int(v) for k, v in parse_settings({"caps": new["caps"]}).caps.items()}
        parse_settings(new)                                   # validate before writing
        raw["tools"] = new
        self.save_raw(raw)
        self.load()
        return self.tools_state()

    # -- vault ----------------------------------------------------------------------------
    def vault_state(self) -> dict:
        from .vault import APPROVALS, KIND_TEXT, MODES
        store = store_for(self.base)
        rows = []
        for e in self.rt.vault.entries():
            rows.append({**{k: v for k, v in e.items() if k not in ("approved", "once")},
                         "approved": list(e.get("approved", [])),
                         "secret": "not needed" if e["kind"] == "browser_session"
                         else "connected account" if e.get("oauth")
                         else store.status(self.rt.vault.secret_name(e["id"]))})
        return {"entries": rows, "kinds": KIND_TEXT, "modes": list(MODES), "approvals": list(APPROVALS),
                "backend": store.backend}

    def vault_post(self, b: dict) -> dict:
        from .vault import VaultError
        v, cfg = self.rt.vault, self.rt.cfg
        action = str(b.get("action") or "save")
        try:
            if action == "save":
                e = v.save(b, set(cfg.projects), {m.id for m in cfg.team if not m.assistant})
                if b.get("secret"):
                    save_secrets(self.base, {v.secret_name(e["id"]): str(b["secret"])})
                return {"id": e["id"]}
            if action == "secret":
                e = v.get(str(b.get("id") or ""))
                if e["kind"] == "browser_session":
                    raise VaultError("A browser session has no secret — log in through its isolated browser.")
                if e.get("managed"):
                    raise VaultError(f"{e['platform']} is managed by Connect Google — reconnect it in Integrations "
                                     "→ Web tools instead of pasting a value.")
                if not str(b.get("secret") or "").strip():
                    raise VaultError("Paste the new value.")
                save_secrets(self.base, {v.secret_name(e["id"]): str(b["secret"])})
                return {"id": e["id"], "restart_required": False}
            if action == "revoke":                                      # clear approvals, keep the entry
                e = v.get(str(b.get("id") or ""))
                v.save({**e, "projects": e["projects"], "agents": e["agents"]}, set(cfg.projects),
                       {m.id for m in cfg.team})
                v.revoke(e["id"])
                return {"id": e["id"]}
            if action == "remove":
                e = v.remove(str(b.get("id") or ""))
                return {"removed": e["id"], "note": "The stored value stays in the secret store until you replace "
                                                    "or delete it there; no agent can use it any more."}
        except VaultError as err:
            raise ValueError(str(err)) from None
        raise ValueError("Unknown vault action.")

    # -- Connect Google (owner) ------------------------------------------------------------------
    def google_oauth_state(self) -> dict:
        from .tools import oauth
        st = oauth.status(store_for(self.base), self.rt.vault)
        return {**st, "apis_available": {k: {"label": v["label"], "base_url": v["base_url"],
                                             "read": v["read"], "write": v["write"]} for k, v in oauth.APIS.items()},
                "client_id_env": oauth.CLIENT_ID_ENV, "client_secret_env": oauth.CLIENT_SECRET_ENV,
                "callback_path": oauth.CALLBACK_PATH, "verified_live": False}

    def google_oauth_post(self, b: dict, host: str = "", by: str = "") -> dict:
        """client: store the Desktop-app client id/secret · start: a consent URL for a new tab of the founder's own
        browser · disconnect: revoke at Google and remove the token and its entries."""
        from .tools import oauth
        store = store_for(self.base)
        action = str(b.get("action") or "")
        try:
            if action == "client":
                cid, sec = str(b.get("client_id") or "").strip(), str(b.get("client_secret") or "").strip()
                if not re.fullmatch(r"[A-Za-z0-9._-]{8,200}", cid):
                    raise oauth.OAuthError("Paste the client id (…apps.googleusercontent.com).")
                if not re.fullmatch(r"[A-Za-z0-9._~-]{8,200}", sec):
                    raise oauth.OAuthError("Paste the client secret.")
                save_secrets(self.base, {oauth.CLIENT_ID_ENV: cid, oauth.CLIENT_SECRET_ENV: sec})
                return self.google_oauth_state()
            if action == "start":
                projects = [str(p) for p in b.get("projects") or []]
                if bad := [p for p in projects if p not in self.rt.cfg.projects]:
                    raise oauth.OAuthError(f"No project {', '.join(bad)}.")
                out = oauth.start(store, [str(a) for a in b.get("apis") or []], bool(b.get("write")), projects,
                                  oauth.loopback_redirect(host), by=by)
                return {"url": out["url"], "expires_in": out["expires_in"], "scopes": out["scopes"]}
            if action == "disconnect":
                out = oauth.disconnect(store, self.rt.vault, self.rt.cfg.tools.blocked_hosts)
                self.rt._audit("vault", by or "owner", "google disconnected", oauth.TOKEN_ENTRY,
                               {"revoked": out["revoked"], "removed": out["removed"]})
                return {**out, "state": self.google_oauth_state()}
        except oauth.OAuthError as err:
            raise ValueError(str(err)) from None
        raise ValueError("Unknown action (client, start or disconnect).")

    def google_oauth_callback(self, q: dict) -> tuple[int, str]:
        """GET /oauth/google/callback — reached by the founder's browser coming back from Google. Needs no console
        key: only a state this process issued in the last 10 minutes (single use) is accepted, and the code is
        only useful with the PKCE verifier kept here."""
        from .tools import oauth
        try:
            out = oauth.finish(store_for(self.base), self.rt.vault, q.get("state", ""), q.get("code", ""),
                               q.get("error", ""), self.rt.cfg.tools.blocked_hosts)
        except oauth.OAuthError as err:
            self.rt._audit("vault", "owner", "google connect failed", oauth.TOKEN_ENTRY, str(err)[:200])
            return 400, f"Google wasn't connected: {err}"
        self.rt._audit("vault", "owner", "google connected", oauth.TOKEN_ENTRY,
                       {"apis": out["apis"], "write": out["write"], "projects": out["projects"]})
        return 200, ("Google is connected (" + ", ".join(oauth.APIS[a]["label"] for a in out["apis"])
                     + "). You can close this tab and go back to Foundry.")

    def secrets_status(self) -> dict:
        store = store_for(self.base)
        entries = []
        for name in sorted(self.credential_names()):
            entries.append({"name": name, "status": store.status(name)})
        return {"backend": store.backend, "namespace": store.namespace, "entries": entries,
                "encrypted_at_rest": store.backend == "keychain"}

    def secret_save(self, name: str, value: str) -> dict:
        if name not in self.credential_names():
            raise ValueError("Pick a configured credential reference, not an arbitrary environment variable.")
        save_secrets(self.base, {name: value})
        return {"saved": name, "restart_required": self.ready}

    def _owner_review(self, t) -> bool:
        """With the engine on, a task reaches the founder only after QA and the manager passed it — or when the
        engine can't run (paused, outside working hours) or the review has waited at QA/manager for over 6 hours."""
        from .engine import owner_should_review
        return not self.rt.cfg.flow_minutes or owner_should_review(self.rt, t)

    def _task_json(self, t) -> dict:
        m = t.doc.meta
        return {"id": t.id, "title": t.title, "owner": t.owner, "priority": t.priority, "status": t.status,
                "due": m.get("due") or "", "project": t.project, "blocked_on": t.blocked_on,
                "overdue": t.overdue(self.rt.cfg.timezone), "updated": m.get("updated", ""),
                "done_on": m.get("done_on", ""), "reviewer": str(m.get("reviewer") or ""), "personal": self.is_personal(t),
                "depends_on": [str(x) for x in (m.get("depends_on") or [])],
                "estimate_min": int(m.get("estimate_min") or 0), "spent_sec": int(m.get("spent_sec") or 0),
                "review_stage": str(m.get("review_stage") or ""), "review_rounds": int(m.get("review_rounds") or 0)}

    @staticmethod
    def _ask_num(a) -> int:
        try:
            return int(a.id.split("-", 1)[1])
        except (IndexError, ValueError):
            return 0

    def asks_list(self, user: dict, status: str = "") -> list[dict]:
        """Every pending request (never truncated) plus the latest 50 decided ones, newest first.
        `status=pending` returns only the pending ones."""
        if status not in ("", "pending"):
            raise ValueError("status is pending (or leave it out)")
        mine = sorted((a for a in self.rt.asks.all() if self.can_see_ask(user, a)), key=self._ask_num, reverse=True)
        pending = [a for a in mine if a.status == "pending"]
        decided = [] if status == "pending" else [a for a in mine if a.status != "pending"][:50]
        return [self._ask_json(a, user) for a in sorted(pending + decided, key=self._ask_num, reverse=True)]

    def _ask_json(self, a, user: dict | None = None) -> dict:
        m = a.doc.meta
        if user is not None and user.get("role") not in ("owner", "admin") and a.kind in CLIENT_ASK_KINDS:
            return {"id": a.id, "from": a.requester, "summary": "Client request (owner/admin only)",
                    "level": a.level, "status": a.status, "kind": a.kind, "details": "", "outcome": "",
                    "execution": {}, "task": "", "deadline": m.get("deadline", ""), "recommendation": "",
                    "decided_by": "", "decided_at": "", "created": m.get("created", "")}
        return {"id": a.id, "from": a.requester, "summary": a.summary, "level": a.level, "status": a.status,
                "decided_by": m.get("decided_by", ""), "decided_at": m.get("decided_at", ""),
                "outcome": a.doc.sections.get("Outcome", ""),
                "execution": a.execution,
                "task": m.get("task", ""), "deadline": m.get("deadline", ""), "kind": a.kind,
                "recommendation": m.get("recommendation", ""), "details": a.doc.sections.get("Details", ""),
                "created": m.get("created", ""),
                # a project start request carries its team/repo plan so a draft can be edited exactly
                **({"payload": m.get("payload") or {}} if a.kind in ("start_project", "vault_use", "project_delivery", "proposal", "client_reply",
                                                         "award") else {})}

    def task_detail(self, tid: str) -> dict:
        t = self.rt.tasks.get(tid)
        rel = str(t.path.relative_to(self.rt.ws.root))
        deps = []
        for d in t.doc.meta.get("depends_on") or []:
            try:
                x = self.rt.tasks.get(str(d))
                deps.append({"id": x.id, "title": x.title, "status": x.status})
            except TaskError:
                deps.append({"id": str(d), "title": "(gone)", "status": ""})
        needed_by = [{"id": x.id, "title": x.title, "status": x.status} for x in self.rt.tasks.all()
                     if t.id in [str(d) for d in (x.doc.meta.get("depends_on") or [])]]
        return {**self._task_json(t), "sections": t.doc.sections, "meta": {k: str(v) for k, v in t.doc.meta.items()},
                "github": self.rt.github.url_of(t.id) if self.rt.cfg.github.enabled else "",
                "history": self.rt.ws.file_history(rel), "deps": deps, "needed_by": needed_by}

    # -- GitHub ---------------------------------------------------------------------------------
    def github_status(self) -> dict:
        from .github import Gh, GitHubError, GitHubSync
        try:
            return GitHubSync(self.rt.cfg, None, None, gh=Gh()).auth()
        except GitHubError as e:
            return {"ok": False, "error": str(e)}

    @config_txn
    def github_connect(self, b: dict) -> dict:
        """Point the mirror at a Project (or create one) and a repo for the task issues."""
        from .github import GitHubError, GitHubSync
        owner, repo = str(b.get("owner") or "").strip(), str(b.get("repo") or "").strip()
        if not owner or not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
            raise ValueError("Give the owner (your login or org) and the repo for task issues as owner/name.")
        number = int(str(b.get("project") or "0").strip() or 0)
        url = ""
        try:
            probe = GitHubSync(self.rt.cfg, None, None)
            if not number:
                made = probe.create_project(owner, str(b.get("title") or f"{self.rt.cfg.company} team"))
                number, url = made["number"], made["url"]
        except GitHubError as e:
            raise ValueError(f"GitHub said: {e}") from None
        raw = self.raw()
        raw["github"] = {**(raw.get("github") or {}), "owner": owner, "repo": repo, "project": number,
                         "prs": bool(b.get("prs"))}
        self.save_raw(raw)
        self.load()
        try:
            proj = self.rt.github.project()                    # creates our fields on the board
            url = url or proj.get("url", "")
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"Connected, but GitHub refused the Project: {e}") from None
        self.rt.ws.update_state(lambda s: s.setdefault("github", {}).__setitem__("url", url))
        return {"project": number, "url": url}

    def github_sync(self) -> dict:
        return self.submit(self.rt.sync_github(), timeout=600)

    def _live_of(self, mid: str, snap=None) -> dict:
        m = self.rt.cfg.member(mid)
        return self.rt.member_state(m, snap) if m else {"state": "idle", "detail": ""}

    def live(self, user: dict | None = None) -> dict:
        """Who is doing what right now — the Mission control and project Live views."""
        private = self.private_rooms() if (user or {}).get("role", "owner") != "owner" else set()
        snap = self.rt.snapshot()
        out = [{"id": m.id, "name": m.name, "role": m.role, "projects": m.projects, "manager": m.monitor,
                "live": self.rt.member_state(m, snap)} for m in self.rt.cfg.team if m.id not in private]
        counts: dict[str, int] = {}
        for x in out:
            counts[x["live"]["state"]] = counts.get(x["live"]["state"], 0) + 1
        return {"members": out, "counts": counts}

    def team_state(self, user: dict | None = None) -> dict:
        st = self.admin.state()
        snap = self.rt.snapshot()
        for row in st.get("members", []):
            row["live"] = self._live_of(row.get("id", ""), snap)
        if (user or {}).get("role", "owner") != "owner":
            private = self.private_rooms()
            st["members"] = [m for m in st.get("members", []) if m.get("id") not in private]
        return st

    def member_detail(self, mid: str, user: dict | None = None) -> dict:
        from .users import can
        out = self._member_detail(mid)
        if user and not can(user, "admin"):                   # memory and the private log are for admins
            out["memory"], out["log"] = "", ""
        return out

    def _member_detail(self, mid: str) -> dict:
        m = self.rt.cfg.member(mid)
        if not m:
            raise ValueError(f"no member {mid}")
        ws = self.rt.ws
        skill = ws.root / "team" / m.id / "skill"
        llm = self.rt.cfg.llm_for(m)
        return {"id": m.id, "name": m.name, "role": m.role, "projects": m.projects, "manager": m.monitor,
                "department": m.department, "assistant": m.assistant, "live": self.rt.member_state(m),
                "llm": {"provider": llm.provider, "model": llm.model, "base_url": llm.base_url, "own": bool(m.llm),
                        "allow_free": llm.allow_free},
                "permissions": m.permissions, **self._member_tools(m),
                "persona": ws.read(f"team/{m.id}/persona.md"), "memory": ws.read(f"team/{m.id}/memory.md"),
                "log": ws.tail_log(m.id, 40), "status": self.rt.tasks.person_status(m.id),
                "skill_files": sorted(str(p.relative_to(skill)) for p in skill.rglob("*") if p.is_file())
                if skill.exists() else [],
                "tasks": [self._task_json(t) for t in self.rt.tasks.for_owner(m.id, open_only=False)]}

    def tools_available(self) -> dict[str, bool]:
        """Which outside tools the company has switched on (a grant can't add a tool the company hasn't)."""
        cfg = self.rt.cfg
        return {"web_search": cfg.tools.search_enabled, "fetch_url": cfg.tools.fetch,
                "call_api": any(e.get("base_url") for e in self.rt.vault.entries()),
                "deploy": cfg.tools.deploy, "browser": cfg.browser.enabled}

    def _member_tools(self, m) -> dict:
        """`tools`: the grant as configured (None = everything the company enabled); `tools_effective`: what they
        can actually use (granted and enabled); `tools_available`: what the company enabled."""
        from .config import AGENT_TOOLS
        avail = self.tools_available()
        grant = None if m.tools is None else list(m.tools)
        eff = [] if m.assistant else [t for t in AGENT_TOOLS if avail[t] and (grant is None or t in grant)]
        return {"tools": grant, "tools_effective": eff, "tools_available": avail, "tool_names": list(AGENT_TOOLS),
                "tool_caps": self.rt.cfg.tool_caps(m), "tool_uses_today": self.rt.tool_uses_today(m.id)}

    # -- search, audit, memory ----------------------------------------------------------------
    def search(self, q: str, user: dict | None = None) -> dict:
        from .search import search
        user = user or self.owner_user()
        rooms = [r for r in self.hub.rooms() if self.can_see_room(user, r)]
        members = self.rt.cfg.team if user["role"] == "owner" else self.rt.cfg.workers
        return search(self.rt, q, rooms, include_memory=user["role"] in ("owner", "admin"),
                      include_tasks=lambda t: self.can_see_task(user, t), members=members)

    def audit_list(self, q: dict) -> list[dict]:
        before = float(q.get("before") or 0)
        return self.rt.audit.entries(limit=min(int(q.get("limit") or 200), 1000), kind=q.get("kind", ""),
                                     who=q.get("who", ""), q=q.get("q", ""), before=before)

    def doc(self, rel: str) -> dict:
        """A team document (docs/, reports/, decisions/, projects/) — nothing outside them."""
        from .search import DOC_DIRS
        rel = str(rel or "").strip().lstrip("/")
        p = (self.rt.ws.root / rel).resolve()
        ok = any(p.is_relative_to((self.rt.ws.root / d).resolve()) for d in DOC_DIRS)
        if not ok or p.suffix != ".md" or not p.is_file():
            raise ValueError("That isn't a team document.")
        return {"path": rel, "text": p.read_text(errors="replace"), "history": self.rt.ws.file_history(rel, 10)}

    def memory_get(self, mid: str) -> dict:
        m = self.rt.cfg.member(mid)
        if not m:
            raise ValueError(f"no member {mid}")
        return {"id": m.id, "entries": self.rt.ws.memory_entries(m.id),
                "prompt_chars": len(self.rt.ws.memory(m.id))}

    def memory_edit(self, b: dict, by: str = "") -> dict:
        m = self.rt.cfg.member(str(b.get("id", "")))
        if not m:
            raise ValueError("no such person")
        act = str(b.get("action", ""))
        self.rt.ws.memory_edit(m.id, act, entry_id=str(b.get("entry", "")), text=str(b.get("text", "")),
                               pinned=bool(b.get("pinned")))
        self.rt.ws.commit(f"{m.id}: memory {act} by {by or self.rt.cfg.owner_name}", author=by or self.rt.cfg.owner_name)
        return self.memory_get(m.id)

    # -- notifications: everything that wants you, in one list ---------------------------------
    @staticmethod
    def _ts(v) -> float:
        from datetime import datetime
        try:
            d = datetime.fromisoformat(str(v))
            return d.timestamp()
        except (TypeError, ValueError):
            return 0.0

    def notifications(self, user: dict | None = None) -> dict:
        import hashlib
        import time as _t
        from .users import can
        from .util import in_quiet_hours
        user = user or self.owner_user()
        rt, cfg = self.rt, self.rt.cfg
        items: list[dict] = []
        add = lambda **k: items.append(k)                                  # noqa: E731
        if can(user, "approve"):
            for a in [x for x in rt.asks.pending() if self.can_see_ask(user, x)]:
                add(id=f"ask:{a.id}", kind="approval", tone="danger" if a.level == "red" else "warning",
                    title=a.summary, detail=f"{a.id} · from {rt.name_of(a.requester)}",
                    ts=self._ts(a.doc.meta.get("created")), link={"view": "approvals"})
            for t in rt.tasks.all():
                if t.status == "review" and self.can_see_task(user, t):
                    add(id=f"review:{t.id}:{t.doc.meta.get('status_since', '')}", kind="review", tone="warning",
                        title=f"{t.id} is ready for review", detail=f"{t.title} · {rt.name_of(t.owner)}",
                        ts=self._ts(t.doc.meta.get("status_since")), link={"task": t.id})
        if user["role"] == "owner":
            for a in rt.asks.unresolved_executions():
                add(id=f"execution:{a.id}", kind="execution", tone="danger",
                    title=f"{a.id} needs execution reconciliation", detail=a.summary,
                    ts=self._ts(a.execution.get("started_at")), link={"view": "approvals"})
            for t in self._blocked_on_owner():
                add(id=f"blocked:{t.id}:{t.doc.meta.get('status_since', '')}", kind="blocked", tone="danger",
                    title=f"{rt.name_of(t.owner)} is blocked on you", detail=f"{t.id} · {t.blocked_on}",
                    ts=self._ts(t.doc.meta.get("status_since")), link={"task": t.id})
        # mentions of you, and replies to what you wrote (last 7 days, rooms you can see)
        first = user["name"].split()[0].lower() if user["name"].split() else ""
        handles = {user["id"], first, re.sub(r"[^a-z0-9]+", "_", user["name"].lower()).strip("_")}
        pat = re.compile(r"(?<![\w@])@(" + "|".join(re.escape(x) for x in handles if len(x) >= 2) + r")\b", re.I) \
            if first else None                                  # a real @mention, not just your name in a sentence
        cut = _t.time() - 7 * 86400
        for room in self.hub.rooms():
            if not self.can_see_room(user, room):
                continue
            recent = [x for x in self.chat.since(room, -1, limit=300) if x.get("ts", 0) >= cut]
            mine = {x["i"] for x in recent if x.get("who") == user["id"]}
            for x in recent:
                if x.get("who") == user["id"] or x.get("kind") == "system":
                    continue
                replied = x.get("reply_to") in mine
                shared = room in (TEAM_ROOM, BACKCHANNEL) or room.startswith(PROJECT_ROOM)   # a 1:1 is all "to you"
                if replied or (shared and pat and pat.search(str(x.get("text", "")))):
                    add(id=f"msg:{room}:{x['i']}", kind="reply" if replied else "mention", tone="accent",
                        title=f"{rt.name_of(x.get('who', ''))} {'replied to you' if replied else 'mentioned you'}",
                        detail=" ".join(str(x.get("text", "")).split())[:160], ts=x.get("ts", 0),
                        link={"room": room, "i": x["i"]})
        if can(user, "admin"):
            from .alerts import listing as alert_listing
            from .alerts import settings_of as alert_settings
            st = rt.ws.state()
            covered = alert_settings(cfg)
            if not covered.on("model"):            # the alert rules cover these when they're on
                for mid, v in (st.get("heartbeat") or {}).items():
                    m = cfg.member(mid)
                    if v.get("error") and m and not m.assistant:
                        add(id=f"model:{mid}:{hashlib.sha1(v['error'].encode()).hexdigest()[:8]}", kind="model",
                            tone="danger", title=f"{rt.name_of(mid)}'s AI model is failing", detail=v["error"][:160],
                            ts=self._ts(v.get("last")), link={"view": "models"})
            if not covered.on("push"):
                for key, label in (("push_error", "The team repo can't push"), ("commit_error", "Team repo commits fail")):
                    if st.get(key):
                        add(id=f"sys:{key}:{hashlib.sha1(str(st[key]).encode()).hexdigest()[:8]}", kind="system",
                            tone="danger", title=label, detail=str(st[key])[:160], ts=_t.time(), link={"view": "activity"})
            try:
                open_alerts = alert_listing(rt, view=self.alert_view(user))["open"]
            except Exception:  # noqa: BLE001 - a damaged alert file never breaks the bell
                log.exception("alerts unreadable")
                open_alerts = []
            for al in open_alerts:
                if al["acked"] or al["snoozed"]:
                    continue
                add(id=f"alert:{al['id']}:{al.get('first_seen', '')}", kind="alert",
                    tone={"critical": "danger", "warn": "warning"}.get(al["severity"], "info"),
                    title=al["title"], detail=str(al.get("detail", ""))[:160], ts=self._ts(al.get("last_seen")),
                    link=al.get("link") or {"view": "activity", "tab": "alerts"}, severity=al["severity"])
            for s in (st.get("stuck") or [])[-3:]:
                add(id=f"stuck:{s.get('member')}:{s.get('at')}", kind="system", tone="warning",
                    title=f"{rt.name_of(s.get('member', ''))} got stuck and was stopped", detail=s.get("room", ""),
                    ts=self._ts(s.get("at")), link={"view": "activity"})
        for p in sorted((rt.ws.root / "reports").glob("*.md"), reverse=True)[:2]:
            if p.stat().st_mtime >= cut:
                add(id=f"report:{p.name}", kind="report", tone="", title=f"Report {p.stem} is ready",
                    detail="The daily status report", ts=p.stat().st_mtime, link={"view": "reports"})
        read = set((rt.ws.state().get("notif_read") or {}).get(user["id"]) or [])
        items.sort(key=lambda x: -(x.get("ts") or 0))
        for it in items:
            it["read"] = it["id"] in read
        try:
            quiet = in_quiet_hours(cfg.timezone, cfg.quiet_hours)
        except Exception:  # noqa: BLE001
            quiet = False
        return {"items": items[:80], "unread": sum(1 for x in items if not x["read"]), "quiet": quiet,
                "quiet_hours": list(cfg.quiet_hours or [])}

    def notifications_read(self, b: dict, user: dict | None = None) -> dict:
        user = user or self.owner_user()
        ids = [x["id"] for x in self.notifications(user)["items"]] if b.get("all") else [str(x) for x in b.get("ids") or []]

        def fn(s):
            per = s.setdefault("notif_read", {})
            per[user["id"]] = (list(per.get(user["id"]) or []) + [i for i in ids if i not in (per.get(user["id"]) or [])])[-2000:]
        self.rt.ws.update_state(fn)
        return self.notifications(user)

    # -- alerts (alerts.py) ---------------------------------------------------------------------
    def alert_view(self, user: dict | None):
        """How alerts look to this person: owner/admin see everything; members and viewers don't see approvals
        they can't see (client text, prices, credentials, starts, deliveries) nor the detail of Vault, repo, model
        and engine alerts (entry names, error text)."""
        from .alerts import PRIVATE_DETAIL_RULES, redacted
        if user is None or user.get("role") in ("owner", "admin"):
            return None
        asks = {a.id: a for a in self.rt.asks.pending()}

        def view(a: dict) -> dict | None:
            if a.get("rule") == "approvals":
                ask = asks.get(str(a.get("id", "")).split(":", 1)[-1])
                if ask is None or ask.kind in OWNER_ONLY_ASKS or ask.kind in CLIENT_ASK_KINDS \
                        or not self.can_see_ask(user, ask):
                    return None
            if a.get("rule") in PRIVATE_DETAIL_RULES or a.get("rule") not in ALERT_RULES:
                return redacted(a)
            return a
        return view

    def alerts_list(self, user: dict | None = None) -> dict:
        from .alerts import listing
        return listing(self.rt, view=self.alert_view(user))

    def alerts_post(self, b: dict, user: dict) -> dict:
        from .alerts import act
        alert = act(self.rt, str(b.get("action", "")), str(b.get("id", "")), user["name"], b.get("hours"))
        return {"alert": alert, **self.alerts_list(user)}

    def schedule_runs(self) -> dict:
        history = ScheduleHistory(self.rt.ws.root)
        records = history.all()
        return {"recent": records[:200], "needs_review": [r for r in records if history.unresolved(r)]}

    def schedule_acknowledge(self, b: dict, user: dict) -> dict:
        if user["role"] != "owner":
            raise PermissionError("Only the founder can acknowledge an uncertain scheduled run.")
        from .util import now
        history = ScheduleHistory(self.rt.ws.root)
        record = history.acknowledge(str(b.get("id", "")), user["name"], str(b.get("evidence", "")),
                                     now(self.rt.cfg.timezone).isoformat(timespec="seconds"))
        self.rt._audit("decision", user["name"], "acknowledge scheduled run", record["id"],
                       {"job": record["job"], "status": record["status"]}, via="console")
        return {"acknowledged": record["id"], "retried": False,
                "message": "Future scheduled occurrences may run. This occurrence was not retried."}

    # -- system health ------------------------------------------------------------------------
    def health(self) -> dict:
        import shutil
        import time as _t
        rt, cfg = self.rt, self.rt.cfg
        st = rt.ws.state()
        checks = []
        ok = lambda name, good, detail, fix="": checks.append({"name": name, "ok": bool(good), "detail": detail,   # noqa: E731
                                                               "fix": "" if good else fix})
        t0 = _t.monotonic()
        try:
            async def _noop():
                return True
            self.submit(_noop(), timeout=3)
            ok("Team engine", True, f"responding ({int((_t.monotonic() - t0) * 1000)} ms)")
        except Exception as e:  # noqa: BLE001
            ok("Team engine", False, f"not responding: {e}", "Restart `jm run`.")
        running = bool(self.sched and self.sched._task and not self.sched._task.done())
        sched = st.get("sched") or {}
        ok("Scheduler", running, f"last checks triggered {sched.get('checks', 'never')} · report triggered {sched.get('report') or 'not yet'}",
           "Save Settings (it restarts the team) or restart `jm run`.")
        try:
            held = self.schedule_runs()["needs_review"]
            ok("Scheduled outcomes", not held, f"{len(held)} failed/interrupted runs awaiting owner acknowledgment",
               "Inspect the destination and acknowledge the run with evidence; never blindly repeat its effects.")
        except (ValueError, OSError, KeyError):
            ok("Scheduled outcomes", False, "Schedule history is unreadable; scheduled execution is stopped",
               "Restore verified schedule receipts. Do not delete history to resume work.")
        try:
            last = rt.ws._git("log", "-1", "--format=%cI").strip()
        except RuntimeError:
            last = ""
        ok("Team repo (git)", not st.get("commit_error"), f"last commit {last or 'none yet'}"
           + (f" · push: {st['push_error'][:120]}" if st.get("push_error") else ""),
           f"Commits fail: {st.get('commit_error', '')[:160]}")
        free = shutil.disk_usage(rt.ws.root).free
        ok("Disk space", free > 1_000_000_000, f"{free / 1e9:.1f} GB free", "Free some disk space — git and chat need it.")
        failing = {mid: v for mid, v in (st.get("heartbeat") or {}).items() if v.get("error") and cfg.member(mid)}
        ok("AI models", not failing and not self.llm_error, self.llm_error or (
           "; ".join(f"{rt.name_of(k)}: {v['error'][:80]}" for k, v in failing.items()) if failing else
           "No recorded model errors; availability is not verified by this check."), "Settings → Models.")
        tg_status, slack_status = cfg.monitor.bot_token_status, cfg.slack.credential_status
        ok("Telegram", tg_status != "unavailable" and (bool(self.gw) or tg_status == "missing"),
           "credential store unavailable" if tg_status == "unavailable" else
           "connected" if self.gw else ("not set up" if tg_status == "missing" else self.telegram_error or "off"),
           "Settings → Telegram.")
        ok("Slack", slack_status != "unavailable" and (bool(self.slack) or slack_status == "missing"),
           "credential store unavailable" if slack_status == "unavailable" else
           "connected" if self.slack else ("not set up" if slack_status == "missing" else self.slack_error or "off"),
           "Settings → Slack.")
        gh = st.get("github") or {}
        if cfg.github.enabled:
            ok("GitHub sync", not gh.get("error"), f"last sync {gh.get('last_sync') or 'never'}", gh.get("error", ""))
        now_ = _t.time()
        turns = [{"member": k, "name": rt.name_of(k), "room": v.get("room"), "seconds": int(now_ - v.get("since", now_))}
                 for k, v in dict(rt.turns).items()]
        slow = [x for x in turns if x["seconds"] > 300]
        ok("Replies in progress", not slow, f"{len(turns)} thinking now" + (
            f" · slow: {', '.join(x['name'] + ' ' + str(x['seconds'] // 60) + ' min' for x in slow)}" if slow else ""),
           "A turn over 9 minutes is stopped automatically.")
        q = rt.queued()
        ok("Queue", len(q) < 20, f"{len(q)} message(s) waiting for paused or over-budget people",
           "Resume people or raise the budget.")
        late = [a for a in rt.asks.pending() if a.deadline() and a.deadline().timestamp() < now_]
        ok("Approvals", not late, f"{len(rt.asks.pending())} pending" + (f", {len(late)} past their deadline" if late else ""),
           "Decide them on the Approvals page.")
        return {"ok": all(c["ok"] for c in checks), "checks": checks, "turns": turns,
                "stuck": (st.get("stuck") or [])[-10:], "version": __import__("james_monitoring").__version__}

    # -- Agent Studio -------------------------------------------------------------------------
    def studio_templates(self) -> dict:
        from .studio import SKILLS, TEMPLATES
        return {"templates": TEMPLATES, "skills": [{"id": k, **v} for k, v in SKILLS.items()],
                "departments": [{"id": d.id, "name": d.name} for d in self.rt.cfg.departments.values()]}

    def studio_try(self, b: dict) -> dict:
        """A throwaway conversation with a draft teammate: nothing is saved and no action runs."""
        from .config import parse_llm
        from .prompts import build_system
        from .runtime import parse_reply
        from .studio import persona_md
        cfg, rt = self.rt.cfg, self.rt
        persona = str(b.get("persona") or "") or persona_md(b)
        name, role = str(b.get("name") or "New teammate"), str(b.get("role") or "Teammate")
        conf = parse_llm({k: v for k, v in (b.get("llm") or {}).items() if v}, {
            "provider": cfg.llm.provider, "model": cfg.llm.model, "base_url": cfg.llm.base_url,
            "api_key_env": cfg.llm.api_key_env, "allow_free": cfg.llm.allow_free}) if (b.get("llm") or {}).get("provider") else cfg.llm
        conf.secret_store = cfg.secret_store
        system = build_system(company=cfg.company, today=today(cfg.timezone).isoformat(), charter=rt.ws.charter(),
                              persona=persona, memory="", member_name=name, member_role=role, roster=rt.roster(),
                              context="(This is a trial conversation before hiring — nothing you do is saved. "
                                      "Answer as you would on the job.)", owner_name=cfg.owner_name, can_run_code=False,
                              channel=f"a trial chat with {cfg.owner_name}")
        msgs = [{"role": x.get("role", "user"), "content": str(x.get("content", ""))} for x in (b.get("history") or [])
                if x.get("role") in ("user", "assistant")][-8:]
        msgs.append({"role": "user", "content": f"[trial chat from {cfg.owner_name}] {b.get('message', '')}"})
        try:
            res = make_llm(conf).complete(system, msgs)
        except LLMError as e:
            return {"ok": False, "error": str(e)[:300]}
        p = parse_reply(res.text)
        return {"ok": True, "reply": p.reply or res.text[:2000], "raw": res.text[:4000],
                "would_do": [rt.describe(cfg.monitor, a) for a in p.actions if a.get("type")],
                "tokens": res.total_tokens}

    def studio_hire(self, b: dict) -> dict:
        from .studio import persona_md
        name, role = " ".join(str(b.get("name") or "").split()), " ".join(str(b.get("role") or "").split())
        cfg = self.rt.cfg
        llm = b.get("llm") or {}                                    # check everything before anything is written
        if llm.get("provider"):
            if llm["provider"] not in PROVIDERS:
                raise ValueError(f"Unknown AI provider {llm['provider']}.")
            if llm["provider"] == "opencode" and "/" not in str(llm.get("model") or ""):
                raise ValueError("Pick an OpenCode model (provider/model).")
        if b.get("department") and b["department"] not in cfg.departments:
            if not b.get("department_name"):
                raise ValueError(f"There's no department {b['department']}.")
            b["department"] = self.departments_save({"name": b["department_name"]})["id"]   # new: create it
            cfg = self.rt.cfg
        bad = [p for p in (b.get("projects") or []) if p not in cfg.projects]
        if bad:
            raise ValueError(f"There's no project {', '.join(bad)}.")
        if b.get("assistant") and cfg.assistants:
            raise ValueError(f"You already have a personal assistant ({cfg.assistants[0].name}).")
        r = self.admin.add(name=name, role=role, token="",
                           projects=[] if b.get("assistant") else list(b.get("projects") or []))
        mid = r["id"]
        try:
            return self._studio_finish(mid, name, role, b, llm)
        except Exception:
            try:                                                    # never leave half a teammate behind
                self.admin.remove(mid)
            finally:
                self.load()
            raise

    def _studio_finish(self, mid: str, name: str, role: str, b: dict, llm: dict) -> dict:
        from .studio import persona_md, template_tools as studio_tools
        with path_lock(self.cfg_path):
            raw = self.raw()
            for m in raw.get("team", []):
                if str(m.get("id")) == mid:
                    if b.get("department"):
                        m["department"] = str(b["department"])
                    if b.get("assistant"):
                        m["assistant"] = True
                    if llm.get("provider"):
                        m["llm"] = {k: str(llm[k]) for k in ("provider", "model", "base_url") if llm.get(k)}
                        if llm.get("allow_free"):
                            m["llm"]["allow_free"] = True
                    tools = _clean_tools(b["tools"]) if "tools" in b else studio_tools(str(b.get("template") or ""))
                    if tools is not None and not b.get("assistant"):
                        m["tools"] = tools
                    perms = {k: v for k, v in (b.get("permissions") or {}).items() if k in ACTION_TYPES and v in LEVELS}
                    if "code" not in (b.get("skills") or []):
                        perms.setdefault("run_code", "red")
                    if perms:
                        m["permissions"] = perms
            self.save_raw(raw)
        persona = str(b.get("persona") or "").strip() or persona_md({**b, "name": name, "role": role})
        self.load()
        self.rt.ws.write(f"team/{mid}/persona.md", persona.rstrip() + "\n")
        self.rt.ws.commit(f"{mid}: hired from the Agent Studio ({role})", author=self.rt.cfg.owner_name)
        return {"id": mid, "name": name}

    # -- departments -----------------------------------------------------------------
    @config_txn
    def departments_save(self, b: dict) -> dict:
        raw = self.raw()
        deps = raw.setdefault("departments", {})
        act = str(b.get("action") or "save")
        did = slug(str(b.get("id") or b.get("name") or ""))
        if not did:
            raise ValueError("Give the department a name.")
        if act == "delete":
            deps.pop(did, None)
            for m in raw.get("team", []):
                if m.get("department") == did:
                    m.pop("department", None)
        else:
            d = deps.setdefault(did, {})
            if b.get("name"):
                d["name"] = " ".join(str(b["name"]).split())
            if "head" in b:
                d["head"] = str(b.get("head") or "")
            if isinstance(b.get("members"), list):
                want = {str(x) for x in b["members"]}
                for m in raw.get("team", []):
                    if str(m.get("id")) in want:
                        m["department"] = did
                    elif m.get("department") == did:
                        m.pop("department", None)
                if d.get("head") and d["head"] not in want:
                    want.add(d["head"])
                    for m in raw.get("team", []):
                        if str(m.get("id")) == d["head"]:
                            m["department"] = did
        if not deps:
            raw.pop("departments", None)
        self.save_raw(raw)
        self.load()
        return {"id": did}

    # -- personal assistant --------------------------------------------------------------------
    def reminders(self) -> list[dict]:
        from .assistant import Reminders
        return Reminders(self.rt).all()

    def reminders_save(self, b: dict) -> list[dict]:
        from .assistant import Reminders
        r = Reminders(self.rt)
        if b.get("action") == "delete":
            r.delete(str(b.get("id", "")))
        else:
            who = str(b.get("member") or "") or (self.rt.cfg.assistants[0].id if self.rt.cfg.assistants else "")
            if not who or not self.rt.cfg.member(who):
                raise ValueError("Reminders come from the personal assistant — add one in the Agent Studio first.")
            r.add(who, str(b.get("at") or ""), str(b.get("text") or ""))
        return r.all()

    # -- chat ------------------------------------------------------------------------------
    def chat_since(self, room: str, after: int) -> dict:
        return {"messages": self.chat.since(room, after), "thinking": self.pending.get(room, 0)}

    def chat_send(self, room: str, text: str, user: dict | None = None, reply_to=None) -> dict:
        user = user or self.owner_user()
        if not self.can_write_room(user, room):
            raise PermissionError("You can read this room but not write in it.")
        who = "" if user["role"] == "owner" else user["id"]
        rt_ = int(reply_to) if reply_to not in (None, "") else None
        msg = self.hub.receive(room, text, via="console", who=who, reply_to=rt_)   # shown at once; raises for a bad room
        self.submit(self.hub.handle(room, msg, via="console"), timeout=None)
        return {"ok": True, "i": msg["i"]}

    def chat_thread(self, room: str, root: int) -> dict:
        return {"messages": self.chat.thread(room, int(root))}

    def rooms(self) -> list[dict]:
        """Every room with its latest message — the chat sidebar in one call."""
        out = []
        for r in self.hub.rooms():
            last = self.chat.since(r, max(-1, self.chat.last_index(r) - 1))[-1:] if self.chat.last_index(r) >= 0 else []
            out.append({"room": r, "last": last[0] if last else None, "count": self.chat.last_index(r) + 1})
        return out

    # -- tasks -----------------------------------------------------------------------------
    def task_create(self, b: dict, user: dict | None = None) -> dict:
        user = user or self.owner_user()
        rt = self.rt
        title = " ".join(str(b.get("title") or "").split())
        if not title:
            raise ValueError("Give the task a title.")
        owner = str(b.get("owner") or "").lower()
        if not owner or not rt.cfg.member(owner):
            raise ValueError("Pick who owns this task.")
        if rt.cfg.member(owner).assistant and user["role"] != "owner":
            raise PermissionError("That's the founder's personal assistant — pick someone on the team.")
        pid = str(b.get("project") or "")
        if pid and pid not in rt.cfg.projects:
            raise ValueError(f"There's no project {pid}.")
        if pid and pid in rt.cfg.projects and owner not in [m.id for m in rt.cfg.project_members(pid)]:
            if user["role"] not in ("owner", "admin"):
                raise PermissionError(f"{rt.cfg.member(owner).name} isn't on {rt.cfg.projects[pid].name or pid} — "
                                      f"an admin adds people to projects.")
            self.project_members(pid, [m.id for m in rt.cfg.project_members(pid)] + [owner])
            rt = self.rt
        dm = [x.strip() for x in (b.get("done_means") or []) if str(x).strip()]
        by = rt.owner_id if user["role"] in ("owner", "admin") else user["id"]
        t = rt.tasks.create(title=title, owner=owner,
                            created_by=by, priority=str(b.get("priority") or "P1"),
                            due=str(b.get("due") or "") or None, project=str(b.get("project") or ""),
                            done_means=dm, description=str(b.get("description") or ""))
        rt.ws.commit(f"assign {t.id} to {owner}" + (f" (by {user['name']})" if user["role"] != "owner" else ""),
                     author=user["name"])
        if b.get("notify", True):
            self.submit(ack_assignment(rt, owner, t.line(rt.cfg.timezone)), timeout=None)
        return self._task_json(t)

    def task_action(self, b: dict, user: dict | None = None) -> dict:
        user = user or self.owner_user()
        rt, tid, act = self.rt, str(b.get("id", "")), str(b.get("action", ""))
        by = rt.owner_id if user["role"] in ("owner", "admin") else user["id"]
        if act == "status" and str(b.get("status")) == "done":
            act = "accept"                                    # done always means accepted: same path, same follow-ups
        if act == "status":
            t, msg = rt.tasks.set_status(tid, str(b.get("status")), by=by, note=str(b.get("note") or ""),
                                         blocked_on=str(b.get("blocked_on") or ""))
            if t.status == "blocked":
                self.submit(rt.on_blocked(t, by), timeout=30)
        elif act == "accept":
            msg = self.submit(rt.accept(tid, str(b.get("note") or "accepted")), timeout=60)
            t = rt.tasks.get(tid)
        elif act == "cut":
            t, msg = rt.tasks.set_status(tid, "cut", by=by, note=str(b.get("note") or ""))
        elif act == "feedback":
            msg = self.submit(rt.feedback(tid, str(b.get("text") or "")), timeout=60)
            t = rt.tasks.get(tid)
        elif act == "changes":
            msg = self.submit(rt.request_changes(tid, str(b.get("text") or "")), timeout=60)
            t = rt.tasks.get(tid)
        elif act == "edit":
            fields = {k: b.get(k) for k in ("priority", "due", "title", "owner", "project", "reviewer") if b.get(k)}
            if "depends_on" in b:
                fields["depends_on"] = b.get("depends_on") or []
            if "due" in b and not b.get("due"):
                rt.tasks.clear_due(tid, by)
            if "owner" in fields and not rt.cfg.member(str(fields["owner"])):
                raise ValueError(f"There's nobody called {fields['owner']} on the team.")
            if "owner" in fields and rt.cfg.member(str(fields["owner"])).assistant and user["role"] != "owner":
                raise PermissionError("That's the founder's personal assistant — pick someone on the team.")
            if "reviewer" in fields and fields["reviewer"] != rt.owner_id and not rt.cfg.member(str(fields["reviewer"])):
                raise ValueError("The reviewer must be you or someone on the team.")
            if "project" in fields and fields["project"] not in rt.cfg.projects:
                raise ValueError(f"There's no project {fields['project']}.")
            before = rt.tasks.get(tid).owner
            t, msg = rt.tasks.update_fields(tid, by, **fields), ""
            if t.owner != before:                          # reassigned: the new owner is told, and the old one
                new_name = rt.cfg.member(t.owner).name
                self.submit(ack_assignment(rt, t.owner, t.line(rt.cfg.timezone)), timeout=None)
                if rt.cfg.member(before):
                    self.submit(rt.bus.send_owner(before, f"↪ {t.id} moved to {new_name} — put anything useful "
                                                          f"in the task log for them."), timeout=None)
                msg = f"{t.id} reassigned to {new_name} — they've been told."
        else:
            raise ValueError(f"unknown action {act}")
        rt.ws.commit(f"{tid}: {act} by {user['name']}", author=user["name"])
        return {**self._task_json(t), "message": msg if isinstance(msg, str) else ""}

    # -- isolated browser (docs/BROWSER.md) -------------------------------------------------
    def browser_status(self) -> dict:
        return {"integrations": self.rt.browser.status()}

    def browser_login(self, b: dict, user: dict) -> dict:
        if user.get("role") != "owner":
            raise PermissionError("Only the founder logs in to a browser integration.")
        msg = self.submit(self.rt.browser.login(str(b.get("integration", "")), str(b.get("url", "")),
                                                wait=False, who=user["name"]), timeout=90)
        return {"message": msg}

    def browser_stop(self, b: dict) -> dict:
        stopped = self.submit(self.rt.browser.stop(str(b.get("integration", "") or "")), timeout=60)
        return {"stopped": stopped}

    def browser_sessions(self) -> dict:
        """Who holds which browser right now, the page (no query), the last step and the last screenshot time."""
        return {"sessions": self.rt.browser.live_sessions()}

    def browser_shot(self, integration: str, n: str = "latest") -> tuple[bytes, str]:
        """One screenshot (PNG) from that integration's own shots dir — `latest` or a file name, nothing else."""
        if not str(integration or "").strip():
            raise ValueError("which integration?")
        f = self.rt.browser.shot_file(str(integration), str(n or "latest"))
        return f.read_bytes(), f.name

    def browser_pause(self, b: dict) -> dict:
        return {"message": self.rt.browser_pause(str(b.get("integration", "")), bool(b.get("pause", True)))}

    def pause(self, who: str, pause: bool) -> dict:
        msg = self.rt.set_paused(who, pause)
        if not pause:
            n = self.submit(self.rt.drain_queue(), timeout=30)
            if n:
                msg += f" · {n} queued message{'s' if n != 1 else ''} being answered"
        return {"message": msg}

    def decide(self, ask_id: str, decision: str, note: str = "", user: dict | None = None) -> dict:
        if decision not in ("approved", "rejected"):
            raise ValueError("decision must be approved or rejected")
        user = user or self.owner_user()
        by = user["name"]
        try:
            pre = self.rt.asks.get(ask_id)
        except AskError:
            pre = None
        if pre is not None and pre.kind in OWNER_ONLY_ASKS and decision == "approved" and user.get("role") != "owner":
            raise PermissionError("Only the founder can approve this — credentials, bids, client replies, project "
                                  "starts and deliveries. You can still reject it.")
        if pre is not None and pre.kind == "start_project":
            return {"result": self._decide_start(pre.id, decision, by, note)}
        if pre is not None and pre.kind == "project_delivery":
            return {"result": self._decide_delivery(pre.id, decision, by, note)}
        if pre is not None and pre.kind in ("proposal", "client_reply"):
            return {"result": self._decide_opportunity(pre.id, decision, by, note)}
        if pre is not None and pre.kind == "award":
            return {"result": self._decide_award(pre.id, decision, by, note)}
        return {"result": self.submit(self.rt.decide_ask(ask_id, decision, by=by, note=note, via="console"))}

    def reconcile_ask(self, b: dict, user: dict) -> dict:
        if user.get("role") != "owner":
            raise PermissionError("Only the owner can reconcile uncertain execution.")
        return {"result": self.submit(self.rt.reconcile_ask(str(b.get("id", "")), str(b.get("outcome", "")),
                                                          user["name"], str(b.get("evidence", ""))))}

    # -- new project flow: brief → AI team proposal → start approval → activation -----------------
    def project_propose_team(self, b: dict) -> dict:
        from .project_setup import clean_brief, propose_team
        if b.get("consent") is not True:
            raise ValueError("Confirm the planner model may read this brief.")
        return self.submit(propose_team(self.rt, clean_brief(b.get("brief") or {}), str(b.get("instructions") or "")),
                           timeout=300)

    def project_interview(self, b: dict) -> dict:
        """"Help me write it": one question from the planner plus suggested brief text. Nothing is saved."""
        from .project_setup import interview
        if b.get("consent") is not True:
            raise ValueError("Confirm the planner model may read this brief.")
        return self.submit(interview(self.rt, b.get("brief") or {}, b.get("history") or [],
                                     str(b.get("message") or "")), timeout=180)

    @config_txn
    def project_draft(self, b: dict) -> dict:
        """Save a proposed project and ask the owner to approve its start. Nothing outward happens yet."""
        from .project_setup import clean_brief, clean_repo, render_brief, summary_of
        cfg = self.rt.cfg
        brief = clean_brief(b.get("brief") or {})
        repo = clean_repo(b.get("repo"))
        team = b.get("team") if isinstance(b.get("team"), dict) else {}
        members = list(dict.fromkeys(str(x) for x in team.get("members") or []))
        for mid in members:
            m = cfg.member(mid)
            if not m or m.assistant:
                raise ValueError(f"{mid} can't be put on a project.")
        hires = []
        for h in (team.get("hires") or [])[:8]:
            if not isinstance(h, dict) or not " ".join(str(h.get("name") or "").split()) \
                    or not " ".join(str(h.get("role") or "").split()):
                raise ValueError("Each new hire needs a name and a role.")
            hires.append({"key": str(h.get("key") or f"h{len(hires) + 1}"),
                          "name": " ".join(str(h["name"]).split())[:40], "role": " ".join(str(h["role"]).split())[:80],
                          "mission": str(h.get("mission") or "")[:400],
                          "responsibilities": [str(x)[:200] for x in (h.get("responsibilities") or [])][:8],
                          "skills": [str(x) for x in (h.get("skills") or [])][:8]})
        if not members and not hires:
            raise ValueError("Pick at least one teammate or new hire.")
        lead = str(team.get("lead") or "")
        if lead and lead not in members and lead not in {h["key"] for h in hires}:
            raise ValueError("The lead must be on the team.")
        pid = str(b.get("id") or "")
        if pid:
            if pid not in cfg.projects or cfg.projects[pid].status != "proposed":
                raise ValueError("Only a project that hasn't started can be edited here.")
            asks = self.rt.asks
            for a in [a for a in asks.all() if a.kind == "start_project"
                      and (a.doc.meta.get("payload") or {}).get("project") == pid
                      and (a.status == "pending" or a.execution.get("status") in ("started", "uncertain"))]:
                with asks.decision_guard(a.id):                 # never race an approval being executed
                    cur = asks.get(a.id)
                    if cur.execution.get("status") in ("started", "uncertain"):
                        raise ValueError(f"{cur.id} started this project part-way — record what happened on the "
                                         "Approvals page first, then send the edited request.")
                    if cur.status != "pending":
                        continue
                    asks.decide(cur.id, "rejected", by=cfg.owner_name, note="replaced by an edited request")
            if self.raw()["projects"][pid].get("status") != "proposed":
                raise ValueError("This project has started meanwhile — change it from its own page.")
        # A draft puts nobody on the project: who would join is kept as draft_members until the start is approved.
        raw = self.raw()
        pid, proj, _ = self._project_fields(raw, {**({"id": pid} if pid else {}), "name": brief["name"],
                                                  "description": summary_of(brief), "status": "proposed"})
        proj["draft_members"] = list(members)
        proj["draft_lead"] = lead if lead in members else ""
        proj["lead"] = ""
        if brief.get("rules"):
            proj["instructions"] = brief["rules"][:4000]
        self.save_raw(raw)
        self.rt.ws.write(f"projects/{pid}.md", self._project_md(pid, proj))
        self.load()
        cfg = self.rt.cfg
        self.rt.ws.write(f"projects/{pid}/brief.md", render_brief(brief))
        names = [cfg.member(m).name for m in members] + [f"{h['name']} (new: {h['role']})" for h in hires]
        repo_text = {"create": f"create a private GitHub repo {repo.get('name') or pid}",
                     "existing": f"clone {repo.get('url', '')}"}[repo["mode"]]
        mgr = cfg.monitor
        details = (f"Start project **{brief['name']}**\n\nTeam: {', '.join(names)}\n"
                   f"Lead: {lead or '-'}\nRepository: {repo_text}\n\nOn approval: "
                   f"{'hire ' + str(len(hires)) + ' new teammate(s), ' if hires else ''}put the team on the project, "
                   f"{repo_text}, mark it active, and the planner drafts the first tasks for your review.\n\n"
                   f"Outcome: {brief['outcome'][:600]}")
        ask = self.rt.asks.create(requester=mgr.id if mgr else self.rt.owner_id,
                                  summary=f"Start project {brief['name']} ({len(members) + len(hires)} people)",
                                  details=details, level="red", kind="start_project", default="wait",
                                  payload={"project": pid, "repo": repo, "members": members, "hires": hires,
                                           "lead": lead})
        self.rt.ws.commit(f"project {pid} proposed ({ask.id})", author=cfg.owner_name)
        self.rt._audit("console", cfg.owner_name, "propose project", pid, {"ask": ask.id})
        return {"id": pid, "ask": ask.id}

    def _decide_start(self, ask_id: str, decision: str, by: str, note: str) -> str:
        asks = self.rt.asks
        with asks.decision_guard(ask_id):
            pre = asks.get(ask_id)
            if pre.execution:
                raise AskError(f"{pre.id} already has an execution record; inspect it and reconcile. No retry.")
            if pre.status != "pending":
                raise AskError(f"{pre.id} is already {pre.status}")
            if decision == "rejected":
                asks.decide(pre.id, "rejected", by=by, note=note)
                self.rt._audit("decision", by, "rejected", pre.id, {"note": note})
                self.rt.ws.commit(f"{pre.id}: rejected by {by}", author=by)
                return f"{pre.id} rejected — the project stays a draft; edit it and send it again."
            asks.start_execution(pre, by)
            try:
                done = self._activate_project(pre.doc.meta.get("payload") or {}, by)
            except Exception as e:  # noqa: BLE001 — record, never retry blindly
                asks.finish_execution(pre.id, "uncertain", type(e).__name__)
                self.rt._audit("decision", by, "start failed", pre.id, {"error": str(e)[:300]})
                raise AskError(f"{pre.id}: starting the project stopped part-way ({e}). Check the project, "
                               "then record what happened on the Approvals page. Nothing will be retried.") from None
            asks.decide(pre.id, "approved", by=by, note=note)
            asks.finish_execution(pre.id, "succeeded")
            self.rt._audit("decision", by, "approved", pre.id, {"summary": pre.summary})
            self.rt.ws.commit(f"{pre.id}: approved by {by}", author=by)
            return f"{pre.id} approved — {done}"

    def _decide_delivery(self, ask_id: str, decision: str, by: str, note: str) -> str:
        asks = self.rt.asks
        with asks.decision_guard(ask_id):
            pre = asks.get(ask_id)
            if pre.status != "pending":
                raise AskError(f"{pre.id} is already {pre.status}")
            pid = str((pre.doc.meta.get("payload") or {}).get("project") or "")
            note = str(note or "").strip()
            if decision == "rejected" and not note:
                raise ValueError("Say what's missing — the planner turns your note into the next tasks.")
            if decision == "approved" and pid in self.rt.cfg.projects:
                self.project_save({"id": pid, "status": "done"})     # first: a failure leaves the ask pending
            asks.decide(pre.id, decision, by=by, note=note)
            self.rt._audit("decision", by, decision, pre.id, {"project": pid, "note": note})
            mgr = self.rt.cfg.monitor
            if decision == "approved":
                msg = f"✅ {by} accepted the delivery — the project is done."
                out = f"{pre.id} approved — {pid} marked delivered"
                won = self._won_opportunity(pid)
                if won:                                   # a suggestion only: nothing is created or sent
                    hint = (f"This project came from {won['id']} ({won.get('title') or 'a won lead'}). "
                            "Next step: Create the invoice on the Money page — Foundry doesn't send it to the client.")
                    msg += "\n" + hint
                    out += f". {hint}"
            else:
                def fn(s):
                    s.setdefault("replenished", {})[pid] = 0              # plan the follow-up work right away
                    s.setdefault("delivery_feedback", {})[pid] = note
                self.rt.ws.update_state(fn)
                msg = f"↩️ {by} sent the delivery back: {note or 'more work needed'}. The planner adds the next tasks."
                out = f"{pre.id} rejected — the planner will add follow-up work"
            if mgr and self.hub and pid:
                self.submit(self.hub.post(PROJECT_ROOM + pid, mgr.id, msg, kind="notice"), timeout=30)
            self.rt.ws.commit(f"{pre.id}: {decision} by {by}", author=by)
            return out

    def _won_opportunity(self, pid: str) -> dict | None:
        if not pid:
            return None
        try:
            return next((o for o in self._opps().all() if o.get("project") == pid and o.get("status") == "won"),
                        None)
        except (OSError, ValueError):
            return None

    def _activation(self, pid: str) -> dict:
        return dict((self.rt.ws.state().get("activation") or {}).get(pid) or {})

    def _note_activation(self, pid: str, **changes) -> None:
        """Record a finished activation step, so a retry (after an uncertain outcome) never redoes it."""
        def fn(s):
            cur = s.setdefault("activation", {}).setdefault(pid, {})
            for k, v in changes.items():
                if isinstance(v, dict):
                    cur.setdefault(k, {}).update(v)
                else:
                    cur[k] = v
        self.rt.ws.update_state(fn)

    def _hire_for_project(self, h: dict, pid: str, by: str) -> str:
        """Hire one drafted teammate onto the project without reloading the company (activation reloads once)."""
        from .studio import SKILLS, persona_md
        skills = [s for s in h.get("skills") or [] if s in SKILLS]
        planned = str((self._activation(pid).get("planned") or {}).get(h["key"]) or "")
        half = next((m for m in self.raw().get("team", []) if planned and str(m.get("name")) == planned
                     and pid in (m.get("projects") or [])), None)
        if half:          # an earlier attempt added this teammate but stopped before recording it: finish that hire
            mid = str(half["id"])
            self.rt._audit("console", by, "hire resumed", mid, {"project": pid})
        else:
            # Recorded before the teammate is added, so a retry can tell a half-done hire from one never started.
            self._note_activation(pid, planned={h["key"]: h["name"]})
            mid = self.admin.add(name=h["name"], role=h["role"], token="", projects=[pid])["id"]
        self._note_activation(pid, hired={h["key"]: mid})
        with path_lock(self.cfg_path):
            raw = self.raw()
            for m in raw.get("team", []):
                if str(m.get("id")) == mid and "code" not in skills:
                    m.setdefault("permissions", {}).setdefault("run_code", "red")
            self.save_raw(raw)
        persona = persona_md({"name": h["name"], "role": h["role"], "mission": h.get("mission", ""),
                              "responsibilities": h.get("responsibilities") or [], "skills": skills,
                              "projects": [pid]})
        self.rt.ws.write(f"team/{mid}/persona.md", persona.rstrip() + "\n")
        self.rt._audit("console", by, "hire", mid, {"role": h["role"], "project": pid})
        return mid

    def _activate_project(self, p: dict, by: str) -> str:
        """The approved start: repo → hires → team, lead, active — each step recorded (state `activation`), so a
        retry after an uncertain outcome resumes instead of hiring twice. Config is reloaded once, at the end.
        The repo step runs git/gh with their own timeouts (prepare_repo)."""
        from .project_setup import default_branch, prepare_repo
        pid = str(p.get("project") or "")
        proj = self.rt.cfg.projects.get(pid)
        if not proj or proj.status != "proposed":
            raise ValueError("this project is no longer waiting to start")
        done = self._activation(pid)
        steps = []
        if done.get("repo_done"):
            path = str(done.get("repo") or "")
        else:
            path = prepare_repo(self.base, pid, p.get("repo") or {}, owner=self.rt.cfg.github.owner)
            self._note_activation(pid, repo_done=True, repo=path)
        if path:
            branch = default_branch(path)                # an existing repo may use master/develop, not main
            steps.append(f"repo ready at {path} (main branch `{branch}`)")
        hired: dict[str, str] = {}
        team_ids = {str(m.get("id")): m for m in self.raw().get("team", [])}
        for h in p.get("hires") or []:
            prev = str((done.get("hired") or {}).get(h["key"]) or "")
            if prev and prev in team_ids and str(team_ids[prev].get("name")) == h["name"]:
                hired[h["key"]] = prev                     # hired by an earlier attempt — never twice
                continue
            hired[h["key"]] = self._hire_for_project(h, pid, by)
        if hired:
            names = [h["name"] for h in p.get("hires") or [] if h["key"] in hired]
            steps.append(f"hired {', '.join(names)}")
        members = list(dict.fromkeys(list(p.get("members") or []) + list(hired.values())))
        lead = hired.get(p.get("lead", ""), p.get("lead", ""))
        with path_lock(self.cfg_path):                      # team, lead, repo, status: one write
            raw = self.raw()
            pr = raw["projects"][pid]
            if pr.get("status") != "proposed":
                raise ValueError("this project is no longer waiting to start")
            self._set_members(raw, pid, members)
            if path:
                pr["repo"] = path
                pr["main_branch"] = default_branch(path)
            pr["lead"] = lead if lead in members else ""
            pr["status"] = "active"
            pr["auto_tasks"] = True            # the owner approved the start: planner drafts become tasks directly
            pr.pop("draft_members", None)
            pr.pop("draft_lead", None)
            self.save_raw(raw)
        self._note_activation(pid, members_done=True)
        self.rt.ws.write(f"projects/{pid}.md", self._project_md(pid, pr))
        self.rt.ws.commit(f"project {pid} started" + (f"; hired {', '.join(hired.values())}" if hired else ""),
                          author=self.rt.cfg.owner_name)
        self.load()

        import time as _time

        def finish(s):
            (s.get("activation") or {}).pop(pid, None)
            s.setdefault("replenished", {})[pid] = _time.time()   # the first plan is _kick_planner's, not replenish's
        self.rt.ws.update_state(finish)
        steps.append(f"{len(members)} people on the project")
        if self.rt.sync_project_repo(pid):
            steps.append("brief committed to the repo's foundry/state branch")
        mgr = self.rt.cfg.monitor
        if mgr and self.hub:
            self.submit(self.hub.post(PROJECT_ROOM + pid, mgr.id,
                                         f"🚀 Project started by {by}. Team: "
                                         f"{', '.join(self.rt.cfg.member(m).name for m in members if self.rt.cfg.member(m))}. "
                                         "The planner is drafting the first tasks for review.", kind="notice"),
                        timeout=30)
        self._kick_planner(pid)
        return "; ".join(steps) + "; the planner is drafting the first tasks"

    def _kick_planner(self, pid: str) -> None:
        """Approving the start is the owner's consent for the planner to read the brief. Runs in the background;
        a failure is posted to the project room instead of failing the approval."""
        from .project_plans import ProjectPlan

        def run():
            try:
                plan = ProjectPlan(self.rt, pid)
                self.submit(plan.generate("Draft the first milestone of tasks from the brief.", plan.signature()),
                            timeout=300)
                if self.rt.cfg.projects.get(pid) and self.rt.cfg.projects[pid].auto_tasks:
                    from .engine import accept_all
                    p = self.rt.cfg.projects[pid]
                    n = accept_all(self.rt, pid, by=p.lead or (self.rt.cfg.monitor.id if self.rt.cfg.monitor else ""))
                    mgr = self.rt.cfg.monitor
                    if mgr and self.hub and n:
                        self.submit(self.hub.post(PROJECT_ROOM + pid, mgr.id,
                                                  f"📋 The planner added {n} task(s) to the board.", kind="notice"),
                                    timeout=30)
            except Exception as e:  # noqa: BLE001
                mgr = self.rt.cfg.monitor
                if mgr and self.hub:
                    try:
                        self.submit(self.hub.post(PROJECT_ROOM + pid, mgr.id,
                                                     f"⚠️ Couldn't draft the first tasks: {str(e)[:200]} — "
                                                     "open the project's Plan tab to try again.", kind="notice"),
                                    timeout=30)
                    except Exception:  # noqa: BLE001
                        log.exception("planner failure notice failed")
        threading.Thread(target=run, daemon=True, name=f"planner-{pid}").start()

    # -- projects, members, decisions, settings --------------------------------------------
    @config_txn
    def project_save(self, b: dict) -> dict:
        raw = self.raw()
        pid, p, was_paused = self._project_fields(raw, b)
        self.save_raw(raw)
        self.rt.ws.write(f"projects/{pid}.md", self._project_md(pid, p))
        self.rt.ws.commit(f"project {pid} saved", author=self.rt.cfg.owner_name)
        self.load()
        if was_paused and p.get("status") != "paused":
            self.submit(self.rt.drain_queue(), timeout=30)       # resumed: what waited is answered now
        return {"id": pid}

    @staticmethod
    def _project_md(pid: str, p: dict) -> str:
        return (f"# {p.get('name') or pid}\n\nStatus: {p.get('status', 'active')}\n"
                f"Lead: {p.get('lead') or p.get('draft_lead') or '-'}\n\n{p.get('description', '')}\n")

    def _project_fields(self, raw: dict, b: dict) -> tuple[str, dict, bool]:
        """Apply a project edit to `raw` (validated, not written). A project waiting to start (`proposed`) keeps
        that status and gets nobody on it here: only an approved start request activates it (_activate_project)."""
        pid = slug(str(b.get("id") or b.get("name") or ""))
        if not pid:
            raise ValueError("Project name is required.")
        if not b.get("id") and pid in (raw.get("projects") or {}):
            raise ValueError(f"There's already a project “{raw['projects'][pid].get('name') or pid}” — open it to "
                             f"edit it, or pick another name.")
        existed = pid in (raw.get("projects") or {})
        p = raw.setdefault("projects", {}).setdefault(pid, {"repo": "", "main_branch": "main"})
        was_paused = p.get("status") == "paused"
        proposed = p.get("status") == "proposed"
        if "status" in b and str(b["status"]) not in ("proposed", "active", "paused", "done"):
            raise ValueError("Status is active, paused or done.")
        if existed and not proposed and str(b.get("status") or "").strip() == "proposed":
            # Nothing goes back to "waiting to start": that would hide a running project's team behind a draft.
            raise ValueError("A project that has started can't go back to proposed — pause it instead.")
        if proposed and "status" in b and str(b["status"]).strip() != "proposed":
            raise ValueError("This project hasn't started — it starts only when its start request is approved.")
        if proposed:
            b = dict(b)
            draft = [str(x) for x in p.get("draft_members") or []]
            if str(b.get("lead") or "") in ("", str(p.get("draft_lead") or "")):
                b.pop("lead", None)                          # the settings form sends the draft lead back: no-op
            if b.get("members") is not None and sorted(str(x) for x in b["members"] or []) in ([], sorted(draft)):
                b.pop("members", None)
            if b.get("members") or b.get("lead"):
                raise ValueError("This project hasn't started — change its team by editing the draft.")
        for k in ("name", "description", "lead", "repo", "status"):
            if k in b:
                p[k] = str(b[k]).strip()
        if "auto_tasks" in b:
            p["auto_tasks"] = b["auto_tasks"] is True
        if "main_branch" in b:
            branch = str(b.get("main_branch") or "").strip() or "main"
            if not re.fullmatch(r"[\w][\w./-]{0,199}", branch) or ".." in branch or branch.endswith((".", "/", ".lock")):
                raise ValueError("The main branch must be a plain git branch name, like main or master.")
            p["main_branch"] = branch
        if "channel" in b:
            ch = str(b.get("channel") or "").lower()
            if ch and ch not in ("telegram", "slack", "console"):
                raise ValueError("Channel is telegram, slack or console.")
            if ch:
                p["channel"] = ch
            else:
                p.pop("channel", None)
        if "telegram_chat_id" in b:
            v = str(b.get("telegram_chat_id") or "").strip()
            if v and not v.lstrip("-").isdigit():
                raise ValueError("Telegram chat id is a number, like -1001234567890.")
            if v:
                p["telegram_chat_id"] = int(v)
            else:
                p.pop("telegram_chat_id", None)
        members = [str(x) for x in b.get("members") or []]
        if p.get("lead") and members and p["lead"] not in members:
            members.append(p["lead"])
        for m in raw.get("team", []):
            if str(m.get("id")) in members and pid not in (m.get("projects") or []):
                m.setdefault("projects", []).append(pid)
        if p.get("repo") and not (Path(p["repo"]).expanduser() / ".git").exists():
            raise ValueError(f"{p['repo']} is not a git repo (leave it blank if there is no code yet).")
        lead = p.get("lead")
        if lead and p.get("status") != "proposed":
            for m in raw.get("team", []):
                if str(m.get("id")) == lead and pid not in (m.get("projects") or []):
                    m.setdefault("projects", []).append(pid)
        return pid, p, was_paused

    @config_txn
    def member_update(self, b: dict) -> dict:
        mid = str(b.get("id", ""))
        raw = self.raw()
        for m in raw.get("team", []):
            if str(m.get("id")) == mid:
                if b.get("role"):
                    m["role"] = str(b["role"]).strip()
                if "projects" in b:
                    if not isinstance(b["projects"], list):
                        raise ValueError("projects must be a list")
                    m["projects"] = [str(p).strip() for p in b["projects"] if str(p).strip()]
                    for pid, pr in (raw.get("projects") or {}).items():   # off a project → no longer its lead
                        if isinstance(pr, dict) and pr.get("lead") == mid and pid not in m["projects"]:
                            pr["lead"] = ""
                if "llm" in b:
                    want = b.get("llm") or {}
                    if not want.get("provider"):
                        m.pop("llm", None)                          # back to the company default
                    else:
                        if want["provider"] not in PROVIDERS:
                            raise ValueError(f"Unknown AI provider {want['provider']} (use {', '.join(PROVIDERS)}).")
                        m["llm"] = {k: str(want[k]) for k in ("provider", "model", "base_url") if want.get(k)}
                        if want.get("allow_free"):
                            m["llm"]["allow_free"] = True
                if "department" in b:
                    if b.get("department"):
                        m["department"] = str(b["department"])
                    else:
                        m.pop("department", None)
                if "assistant" in b:
                    if b.get("assistant"):
                        m["assistant"] = True
                        m.pop("projects", None)                       # private: not on company projects
                    else:
                        m.pop("assistant", None)
                if "permissions" in b:
                    perms = {k: v for k, v in (b.get("permissions") or {}).items() if k in ACTION_TYPES and v in LEVELS}
                    if perms:
                        m["permissions"] = perms
                    else:
                        m.pop("permissions", None)
                if "tools" in b:                                     # None → everything the company enabled
                    tools = _clean_tools(b.get("tools"))
                    if tools is None:
                        m.pop("tools", None)
                    else:
                        m["tools"] = tools
                break
        else:
            raise ValueError(f"no member {mid}")
        self.save_raw(raw)
        if isinstance(b.get("persona"), str) and b["persona"].strip():
            self.rt.ws.write(f"team/{mid}/persona.md", b["persona"].rstrip() + "\n")
        self.rt.ws.commit(f"{mid}: profile updated", author=self.rt.cfg.owner_name)
        self.load()
        return {"id": mid}

    def decisions_save(self, text: str) -> dict:
        self.rt.ws.write("decisions/OPEN.md", text.rstrip() + "\n")
        self.rt.ws.commit("decisions updated", author=self.rt.cfg.owner_name)
        return {"open": open_decisions(self.rt.ws)}

    def settings(self) -> dict:
        raw = self.raw()
        return {"company": raw.get("company"), "timezone": raw.get("timezone"), "owner": raw.get("owner", {}),
                "llm": {k: v for k, v in (raw.get("llm") or {}).items()}, "monitor": raw.get("monitor", {}),
                "budget": raw.get("budget", {}), "telegram": raw.get("telegram", {}),
                "workspace": raw.get("workspace", {}), "executor": raw.get("executor", {}),
                "permissions": self.rt.cfg.permissions, "slack": {k: v for k, v in (raw.get("slack") or {}).items()},
                "sync": {"mirror_owner": self.rt.cfg.mirror_owner, "channel": self.rt.cfg.default_channel_raw},
                "alerts": alert_settings_raw(alert_settings_of(self.rt.cfg)),
                "alert_channels": {"telegram": bool(self.gw), "slack": bool(self.slack),
                                   "quiet_hours": list(self.rt.cfg.quiet_hours or [])}}

    @config_txn
    def settings_save(self, b: dict) -> dict:
        raw = self.raw()
        if b.get("company"):
            raw["company"] = str(b["company"]).strip()
        if b.get("timezone"):
            raw["timezone"] = normalize_tz(str(b["timezone"]))
        if b.get("owner_name"):
            raw.setdefault("owner", {})["name"] = str(b["owner_name"]).strip()
        for k in ("git_name", "git_email"):
            if k in b:
                v = str(b[k] or "").strip()
                if k == "git_email" and v and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", v):
                    raise ValueError("That git email doesn't look right.")
                raw.setdefault("owner", {})[k] = v
        mon = raw.setdefault("monitor", {})
        if b.get("daily_report"):
            mon["daily_report"] = str(b["daily_report"])
        if "work_sessions" in b:
            mon["work_sessions"] = [x.strip() for x in b["work_sessions"] if x.strip()]
        if "flow_minutes" in b:
            mon["flow_minutes"] = int(b["flow_minutes"] or 0)
        if "working_hours" in b:
            from .engine import parse_working_hours
            wh = " ".join(str(b["working_hours"] or "").split())
            parse_working_hours(wh)                              # ValueError → 400 with the expected format
            mon["working_hours"] = wh
        if b.get("budget"):
            raw.setdefault("budget", {})["daily_tokens_per_agent"] = int(b["budget"])
        llm = raw.setdefault("llm", {})
        if b.get("provider") and str(b["provider"]) != str(llm.get("provider") or ""):
            # only a *changed* provider resets its key variable — saving Settings never clobbers a custom one
            llm["provider"] = str(b["provider"])
            from .config import KEY_ENV
            llm["api_key_env"] = KEY_ENV.get(llm["provider"], "")
        if "allow_free" in b:
            llm["allow_free"] = bool(b["allow_free"])
        if "model" in b:
            llm["model"] = str(b["model"] or "")
        if "base_url" in b:
            llm["base_url"] = str(b["base_url"] or "")
        if b.get("api_key") and llm.get("api_key_env"):
            save_secrets(self.base, {llm["api_key_env"]: str(b["api_key"])})
        if "coding_tool" in b and b["coding_tool"] not in ("custom", "keep"):   # "custom": leave your own command
            raw.setdefault("executor", {})["command"] = {
                "claude": ["claude", "-p", "{prompt}", "--permission-mode", "acceptEdits"],
                "codex": ["codex", "exec", "--full-auto", "{prompt}"]}.get(b["coding_tool"], [])
        tg = raw.setdefault("telegram", {})
        for k in ("group_chat_id",):
            if k in b and str(b[k]).strip().lstrip("-").isdigit():
                tg[k] = int(b[k])
        if "owner_telegram_id" in b and str(b["owner_telegram_id"]).strip().isdigit():
            raw.setdefault("owner", {})["telegram_user_id"] = int(b["owner_telegram_id"])
        if isinstance(b.get("permissions"), dict):
            raw["permissions"] = {k: v for k, v in b["permissions"].items() if k in ACTION_TYPES and v in LEVELS}
        if "slack_owner_ids" in b:
            ids = [x.strip() for x in re.split(r"[,\s]+", str(b["slack_owner_ids"] or "")) if x.strip()]
            if any(not re.fullmatch(r"[UW][A-Z0-9]{6,}", x) for x in ids):
                raise ValueError("Slack member ids look like U012AB3CD (Profile → ⋮ → Copy member ID).")
            raw.setdefault("slack", {})["owner_user_ids"] = ids
        if "github_prs" in b and raw.get("github"):
            raw["github"]["prs"] = bool(b["github_prs"])
        if "channel" in b:
            ch = str(b["channel"] or "").lower()
            if ch and ch not in ("telegram", "slack", "console"):
                raise ValueError("Channel is telegram, slack or console.")
            raw.setdefault("sync", {})["channel"] = ch
        if "mirror_owner" in b:
            raw.setdefault("sync", {})["mirror_owner"] = bool(b["mirror_owner"])
        if "alerts" in b:                                       # validated; ValueError → 400 with the reason
            raw["alerts"] = alert_settings_raw(parse_alert_settings(b["alerts"]))
        self.save_raw(raw)
        self.load()
        return {"ok": True}

    # -- slack connection from the console -------------------------------------------------
    @config_txn
    def slack_connect(self, bot_token: str, app_token: str) -> dict:
        from .slack import check_tokens
        r = check_tokens(bot_token.strip(), app_token.strip())
        if not r.get("ok"):
            return r
        sc = self.rt.cfg.slack
        save_secrets(self.base, {sc.bot_token_env: bot_token.strip(), sc.app_token_env: app_token.strip()})
        self.load()
        return r

    @config_txn
    def slack_provision(self) -> dict:
        from .slack import _client, provision
        cfg = self.rt.cfg
        if not cfg.slack.bot_token:
            raise ValueError("Connect Slack first (bot and app tokens).")
        if not cfg.slack.owner_user_ids:
            raise ValueError("Add your Slack member id first, so you are invited to the channels.")
        rooms = [TEAM_ROOM] + [PROJECT_ROOM + p for p in cfg.projects] + [m.id for m in cfg.team] + [BACKCHANNEL]
        try:
            made = provision(self.slack.web if self.slack and self.slack.web else _client(cfg.slack.bot_token), cfg, rooms)
        except Exception as e:  # noqa: BLE001
            raise ValueError(f"Slack said no: {e} — check the app's scopes (docs/SLACK.md).") from e
        raw = self.raw()
        raw.setdefault("slack", {}).setdefault("channels", {}).update(made)
        self.save_raw(raw)
        self.rt.ws.commit("slack channels connected", author=cfg.owner_name)
        self.load()
        return {"channels": made}

    def slack_email(self, email: str) -> dict:
        from .slack import SlackError, lookup_email
        if not self.rt.cfg.slack.bot_token:
            raise ValueError("Connect Slack first (bot and app tokens).")
        try:
            uid = lookup_email(self.rt.cfg.slack.bot_token, email)
        except SlackError as e:
            raise ValueError(str(e)) from None
        with path_lock(self.cfg_path):
            raw = self.raw()
            ids = raw.setdefault("slack", {}).setdefault("owner_user_ids", [])
            if uid not in ids:
                ids.append(uid)
            self.save_raw(raw)
            self.load()
        return {"found": True, "id": uid}

    def slack_detect(self) -> dict:
        if not self.slack:
            raise ValueError("Slack isn't running yet — connect the tokens first.")
        code = getattr(self, "_slack_code", "")
        if not code:
            raise ValueError("Get a code first (Detect me shows it).")
        uid = self.slack.wait_for_unknown_user(90, code=code)
        if not uid:
            return {"found": False}
        with path_lock(self.cfg_path):
            raw = self.raw()
            ids = raw.setdefault("slack", {}).setdefault("owner_user_ids", [])
            if uid not in ids:
                ids.append(uid)
            self.save_raw(raw)
            self.load()
        return {"found": True, "id": uid}

    # -- telegram connection from the console ----------------------------------------------
    def telegram_manager(self, token: str) -> dict:
        check = self.admin.check_token(token)
        if not check.get("ok"):
            return check
        mgr = self.rt.cfg.monitor
        save_secrets(self.base, {mgr.bot_token_env: token})
        return check

    def telegram_code(self) -> dict:
        """A one-time code the owner sends to the manager's bot: only that message makes someone the owner."""
        self._tg_code = f"{secrets.randbelow(900000) + 100000}"
        return {"code": self._tg_code}

    def telegram_detect(self, what: str) -> dict:
        if self.gw:
            raise ValueError("Telegram is already running. Stop and restart to re-detect.")
        cfg = self.rt.cfg
        token = cfg.monitor.bot_token
        if not token:
            raise ValueError("Connect the manager's bot first.")
        from .telegram_setup import TelegramProbe

        async def go():
            async with TelegramProbe(token, cfg.telegram_api_base) as p:
                if what == "owner":
                    code = getattr(self, "_tg_code", "")
                    if not code:
                        raise ValueError("Get a code first (Detect me shows it).")
                    return await p.wait_for_owner(90, code=code)
                return await p.wait_for_group(cfg.owner_user_id, 90)
        found = asyncio.run(go())
        if not found:
            return {"found": False}
        with path_lock(self.cfg_path):
            raw = self.raw()
            if what == "owner":
                raw.setdefault("owner", {})["telegram_user_id"] = found.id
            else:
                raw.setdefault("telegram", {})["group_chat_id"] = found.id
            self.save_raw(raw)
        return {"found": True, "id": found.id, "name": getattr(found, "name", "") or getattr(found, "title", "")}


# -- HTTP -----------------------------------------------------------------------------------
# Every route and the permission it needs (see users.py). Anything not listed is refused.
GET_PERMS = {
    "/api/models/routes": "admin",
    "/api/project/resources": "read",
    "/api/project/plan": "admin",
    "/api/schedule/runs": "owner",
    "/api/executions": "owner",
    "/api/secrets": "owner", "/api/vault": "owner", "/api/tools": "admin", "/api/opportunities": "admin",
    "/api/oauth/google": "owner",
    "/api/money": "owner", "/api/money/invoice": "owner",
    "/api/state": "any", "/api/dashboard": "read", "/api/live": "read", "/api/project/live": "read", "/api/tasks": "read", "/api/task": "read", "/api/asks": "read",
    "/api/chat": "read", "/api/rooms": "read", "/api/pulse": "read", "/api/thread": "read", "/api/member": "read",
    "/api/project": "read", "/api/team": "read", "/api/decisions": "read", "/api/reports": "read",
    "/api/report": "read", "/api/budget": "read", "/api/search": "read", "/api/memory": "read",
    "/api/notifications": "read", "/api/doc": "read", "/api/project/settings": "admin",
    "/api/github/status": "admin", "/api/models/catalog": "admin",
    "/api/models/team": "admin", "/api/models/health": "read", "/api/connections": "admin",
    "/api/opencode/models": "admin", "/api/settings": "admin", "/api/audit": "admin", "/api/audit.csv": "admin",
    "/api/health": "admin", "/api/studio/templates": "admin", "/api/reminders": "owner", "/api/users": "owner",
    "/api/model_login": "admin", "/api/connections/login": "admin",
    "/api/browser": "admin", "/api/browser/sessions": "admin", "/api/browser/shot": "admin",
    "/api/alerts": "read",
}
POST_PERMS = {
    "/api/project/resources": "admin",
    "/api/project/plan/generate": "admin", "/api/project/propose_team": "admin", "/api/project/draft": "admin",
    "/api/project/interview": "admin",
    "/api/project/plan/accept": "admin",
    "/api/schedule/acknowledge": "owner",
    "/api/ask/reconcile": "owner",
    "/api/secrets": "owner", "/api/vault": "owner", "/api/tools": "admin", "/api/opportunities": "admin",
    "/api/oauth/google": "owner",
    "/api/money": "owner",
    "/api/chat": "chat", "/api/tasks": "task", "/api/task": "task", "/api/ask": "approve", "/api/project/settings": "admin",
    "/api/project/pause": "admin",
    "/api/notifications/read": "read", "/api/projects": "admin", "/api/project/members": "admin",
    "/api/member": "admin", "/api/decisions": "admin", "/api/settings": "admin", "/api/upload": "admin",
    "/api/upload_folder": "admin", "/api/token": "admin", "/api/links": "admin", "/api/member_status": "admin",
    "/api/add": "admin", "/api/remove": "admin", "/api/report/run": "admin", "/api/work": "admin", "/api/flow": "admin",
    "/api/pause": "admin", "/api/telegram/manager": "admin", "/api/telegram/detect": "admin",
    "/api/telegram/code": "admin", "/api/github/connect": "admin", "/api/models/assign": "admin",
    "/api/models/default": "admin", "/api/models/sessions/reset": "admin", "/api/connections/test": "admin",
    "/api/github/sync": "admin", "/api/slack/code": "admin", "/api/slack/connect": "admin",
    "/api/slack/provision": "admin", "/api/slack/detect": "admin", "/api/slack/email": "admin",
    "/api/restart": "admin", "/api/memory": "admin", "/api/studio/try": "admin", "/api/studio/hire": "admin",
    "/api/departments": "admin", "/api/reminders": "owner", "/api/users": "owner",
    # before and after setup: models and keys (before setup only the founder's key exists)
    "/api/setup": "owner", "/api/test_model": "admin", "/api/model_check": "admin", "/api/model_login": "admin",
    "/api/connections/login": "admin", "/api/model_login/input": "admin", "/api/model_login/cancel": "admin",
    "/api/model_key": "admin",
    "/api/browser/login": "owner", "/api/browser/stop": "admin", "/api/browser/pause": "admin",
    "/api/alerts": "admin",
}
# Console actions that are recorded in the audit log by the generic hook (decisions are recorded by the runtime,
# chat is its own record; probes and codes that change nothing — or carry secrets — are not recorded).
NO_AUDIT = {"/api/chat", "/api/ask", "/api/ask/reconcile", "/api/token", "/api/links", "/api/member_status", "/api/model_check",
            "/api/test_model", "/api/connections/test", "/api/model_login/input", "/api/slack/code",
            "/api/telegram/code", "/api/notifications/read", "/api/studio/try", "/api/upload", "/api/upload_folder",
            "/api/telegram/detect", "/api/slack/detect",
            "/api/alerts"}                      # acks/snoozes are audited by alerts.act with their own labels
AUDIT_LABEL = {"/api/money": "money", "/api/tasks": "create task", "/api/task": "task", "/api/projects": "save project",
               "/api/secrets": "save credential", "/api/vault": "vault", "/api/oauth/google": "connect google",
               "/api/project/members": "project team", "/api/project/settings": "project settings",
               "/api/project/pause": "pause/resume project", "/api/member": "edit profile", "/api/decisions": "edit decisions",
               "/api/settings": "change settings", "/api/add": "add person", "/api/remove": "remove person",
               "/api/report/run": "write report", "/api/work": "run work session", "/api/flow": "run the engine now", "/api/pause": "pause/resume",
               "/api/models/assign": "assign model", "/api/models/default": "use default model",
               "/api/models/sessions/reset": "reset sessions", "/api/memory": "edit memory",
               "/api/studio/hire": "hire (Agent Studio)", "/api/departments": "departments",
               "/api/reminders": "reminders", "/api/users": "sign-in links", "/api/model_key": "save API key",
               "/api/model_login": "model login", "/api/connections/login": "model login",
               "/api/github/connect": "connect GitHub", "/api/slack/connect": "connect Slack",
               "/api/telegram/manager": "connect Telegram", "/api/restart": "restart team", "/api/setup": "set up company",
               "/api/browser/login": "browser login", "/api/browser/stop": "stop browser",
               "/api/browser/pause": "pause/resume browser"}


_STATIC_TYPES = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
                 ".woff2": "font/woff2", ".woff": "font/woff", ".png": "image/png", ".ico": "image/x-icon"}


def _with_sent_reply(cur: dict, text: str, mid: str, at: int) -> dict:
    """Fields recording a reply we sent, merged into the lead as it is now (OppStore.update_with): appended once
    (a sync may already have stored it by id) and its id remembered so the sync never adds it again."""
    from .connectors.freelancer import SEEN_KEEP, THREAD_KEEP
    thread = list(cur.get("thread") or [])
    seen = [str(x) for x in cur.get("fl_seen") or []]
    if not (mid and any(str(m.get("id") or "") == mid for m in thread)):
        thread.append({"from": "you", "text": text, "at": at, **({"id": mid} if mid else {})})
    if mid and mid not in seen:
        seen.append(mid)
    return {"reply_approved": text, "thread": thread[-THREAD_KEEP:], "fl_seen": seen[-SEEN_KEEP:]}


def _static_file(web, path: str) -> tuple[bytes, str] | None:
    """The built console's files: /assets/<name> and top-level public files. No directories, no traversal."""
    parts = path.lstrip("/").split("/")
    if not (len(parts) == 1 or (len(parts) == 2 and parts[0] == "assets")):
        return None
    name = parts[-1]
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]*", name) or ".." in name:
        return None
    ctype = _STATIC_TYPES.get(os.path.splitext(name)[1].lower())
    if not ctype:
        return None
    f = web.joinpath(*parts)
    return (f.read_bytes(), ctype) if f.is_file() else None


_CONSOLE_NOT_BUILT = (
    b"<!doctype html><meta charset=utf-8><title>Console not built</title>"
    b"<p>The web console isn't built. Build it with:</p>"
    b"<pre>cd web &amp;&amp; npm install &amp;&amp; npm run build</pre>"
    b"<p>then reload this page.</p>"
)


def make_handler(app: App, key: str):
    web = resources.files("james_monitoring").joinpath("web")
    web_index = web.joinpath("index.html")
    from .users import can

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, status, body: bytes, ctype, extra: dict | None = None):
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("X-Frame-Options", "DENY")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(body)

        def _json(self, status, obj):
            self._send(status, json.dumps(obj, default=str).encode(), "application/json")

        def _user(self) -> dict | None:
            return app.user_for_key(self.headers.get("X-JM-Key", ""), key)

        def _q(self) -> dict:
            from urllib.parse import parse_qs, urlparse
            return {k: v[0] for k, v in parse_qs(urlparse(self.path).query).items()}

        def _deny(self, user, perm) -> bool:
            if perm == "any" or can(user, perm):
                return False
            self._json(403, {"error": "You don't have access to that — ask the founder."})
            return True

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/":   # re-read so a rebuilt console is served without restarting
                if not web_index.is_file():
                    return self._send(503, _CONSOLE_NOT_BUILT, "text/html; charset=utf-8")
                return self._send(200, web_index.read_text().encode(), "text/html; charset=utf-8")
            if path == "/favicon.ico":
                return self._send(204, b"", "image/x-icon")
            static = _static_file(web, path)
            if static:
                return self._send(200, static[0], static[1])
            if path == "/oauth/google/callback":        # the founder's browser back from Google: state-checked
                import html as _html
                if not app.ready:
                    return self._send(409, b"Foundry isn't set up yet.", "text/plain; charset=utf-8")
                code, text = app.google_oauth_callback(self._q())
                body = ("<!doctype html><meta charset=utf-8><title>Foundry - Google</title>"
                        "<body style='font:15px system-ui;margin:3rem'><p>" + _html.escape(text)
                        + "</p><p><a href='/'>Back to Foundry</a></p>")
                return self._send(code, body.encode(), "text/html; charset=utf-8",
                                  {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})
            user = self._user()
            if not user:
                return self._json(403, {"error": "forbidden"})
            perm = GET_PERMS.get(path)
            if perm is None:
                return self._json(404, {"error": "not found"})
            if self._deny(user, perm):
                return
            q = self._q()
            try:
                if path == "/api/state":
                    return self._json(200, app.state(user))
                if path in ("/api/model_login", "/api/connections/login"):
                    from . import connections as cx
                    return self._json(200, cx.login_state(q.get("provider", "")))
                if path == "/api/models/catalog" and not app.ready:   # the setup wizard lists local models
                    return self._json(200, app.models_catalog(q.get("refresh") == "1"))
                if not app.ready:
                    return self._json(409, {"error": "setup needed"})
                room = q.get("room", TEAM_ROOM)
                if path in ("/api/chat", "/api/thread") and not app.can_see_room(user, room):
                    return self._json(403, {"error": "That room is private."})
                if path == "/api/task" and not app.can_see_task(user, app.rt.tasks.get(q.get("id", ""))):
                    return self._json(403, {"error": "That task is private."})
                if path == "/api/memory" and not can(user, "admin"):
                    return self._json(403, {"error": "Memory is visible to the founder and admins."})
                if path in ("/api/member", "/api/memory") and q.get("id") in app.private_rooms() and user["role"] != "owner":
                    return self._json(403, {"error": "That profile is private."})
                if path == "/api/money/invoice":          # printable invoice (browser print → PDF)
                    body, ctype = app.money_invoice(q.get("id", ""), q.get("format", "html"))
                    return self._send(200, body, ctype, {
                        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'"})
                if path == "/api/browser/shot":            # a screenshot: PNG bytes, never cached
                    from .tools.browser import BrowserError as _BE
                    try:
                        body, fname = app.browser_shot(q.get("integration", ""), q.get("n", "latest"))
                    except FileNotFoundError as e:
                        return self._json(404, {"error": str(e) or "no screenshot"})
                    except _BE as e:
                        return self._json(400, {"error": str(e)})
                    return self._send(200, body, "image/png", {"Content-Disposition": f'inline; filename="{fname}"'})
                if path == "/api/audit.csv":
                    body = app.rt.audit.csv(kind=q.get("kind", ""), who=q.get("who", ""), q=q.get("q", "")).encode()
                    return self._send(200, body, "text/csv; charset=utf-8",
                                      {"Content-Disposition": f'attachment; filename="audit-{today(app.rt.cfg.timezone)}.csv"'})
                routes = {
                    "/api/project/resources": lambda: app.project_resources(q.get("id", ""), q.get("resource_id", "")),
                    "/api/project/plan": lambda: app.project_plan(q.get("id", "")),
                    "/api/schedule/runs": lambda: app.schedule_runs(),
                    "/api/executions": lambda: [app._ask_json(a) for a in app.rt.asks.unresolved_executions()],
                    "/api/secrets": lambda: app.secrets_status(),
                    "/api/vault": lambda: app.vault_state(),
                    "/api/tools": lambda: app.tools_state(),
                    "/api/oauth/google": lambda: app.google_oauth_state(),
                    "/api/opportunities": lambda: app.opportunities_state(),
                    "/api/money": lambda: app.money_state(all_rows=q.get("all") == "1"),
                    "/api/dashboard": lambda: app.dashboard(user),
                    "/api/tasks": lambda: [app._task_json(t) for t in app.rt.tasks.all() if app.can_see_task(user, t)],
                    "/api/task": lambda: app.task_detail(q.get("id", "")),
                    "/api/asks": lambda: app.asks_list(user, q.get("status", "")),
                    "/api/chat": lambda: app.chat_since(room, int(q.get("after", -1))),
                    "/api/thread": lambda: app.chat_thread(room, int(q.get("root", -1))),
                    "/api/rooms": lambda: [r for r in app.rooms() if app.can_see_room(user, r["room"])],
                    "/api/pulse": lambda: app.pulse(user),
                    "/api/github/status": lambda: app.github_status(),
                    "/api/models/catalog": lambda: app.models_catalog(q.get("refresh") == "1"),
                    "/api/models/routes": app.models_routes,
                    "/api/models/team": lambda: app.models_team(),
                    "/api/models/health": lambda: app.models_health(user),
                    "/api/browser": lambda: app.browser_status(),
                    "/api/browser/sessions": lambda: app.browser_sessions(),
                    "/api/connections": lambda: app.connections(),
                    "/api/opencode/models": lambda: __import__("james_monitoring.connections", fromlist=["x"]).opencode_models(),
                    "/api/member": lambda: app.member_detail(q.get("id", ""), user),
                    "/api/project": lambda: app.project_detail(q.get("id", "")),
                    "/api/team": lambda: app.team_state(user),
                    "/api/live": lambda: app.live(user),
                    "/api/project/live": lambda: app.project_live(q.get("id", ""), user),
                    "/api/decisions": lambda: {"text": app.rt.ws.read("decisions/OPEN.md")},
                    "/api/reports": lambda: sorted((p.name for p in (app.rt.ws.root / "reports").glob("*.md")),
                                                   reverse=True),
                    "/api/report": lambda: {"text": app.rt.ws.read(f"reports/{Path(q.get('name', '')).name}")},
                    "/api/settings": lambda: app.settings(),
                    "/api/budget": lambda: app.rt.cmd_budget(),
                    "/api/search": lambda: app.search(q.get("q", ""), user),
                    "/api/memory": lambda: app.memory_get(q.get("id", "")),
                    "/api/doc": lambda: app.doc(q.get("path", "")),
                    "/api/project/settings": lambda: app.project_settings(q.get("id", "")),
                    "/api/notifications": lambda: app.notifications(user),
                    "/api/audit": lambda: app.audit_list(q),
                    "/api/health": lambda: app.health(),
                    "/api/studio/templates": lambda: app.studio_templates(),
                    "/api/reminders": lambda: app.reminders(),
                    "/api/users": lambda: app.users_list(),
                    "/api/alerts": lambda: app.alerts_list(user),
                }
                return self._json(200, routes[path]())
            except PermissionError as e:
                return self._json(403, {"error": str(e)})
            except (ValueError, TaskError, AskError, KeyError) as e:
                return self._json(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                log.exception("GET %s", path)
                return self._json(500, {"error": f"{type(e).__name__}: {e}"})

        def do_POST(self):
            user = self._user()
            if not user:
                return self._json(403, {"error": "forbidden"})
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                return self._json(400, {"error": "bad Content-Length"})
            if n < 0 or n > 30_000_000:
                return self._json(413, {"error": "too large"})
            try:
                b = json.loads(self.rfile.read(n) or b"{}")
            except (json.JSONDecodeError, UnicodeDecodeError):
                return self._json(400, {"error": "bad json"})
            if not isinstance(b, dict):
                return self._json(400, {"error": "expected a JSON object"})
            path = self.path.split("?", 1)[0]
            perm = POST_PERMS.get(path)
            if perm is None:
                return self._json(404, {"error": "not found"})
            if self._deny(user, perm):
                return
            try:
                out = self._post(path, b, user)
                if out is None:
                    return
                if app.ready and path not in NO_AUDIT:
                    target = str(b.get("id") or b.get("member") or b.get("provider") or b.get("who") or "")
                    label = AUDIT_LABEL.get(path, path)
                    if path == "/api/task":
                        label = f"task {b.get('action', '')}".strip()
                    if path == "/api/money":            # financial: ids only, never amounts or client details
                        label = f"money {b.get('action', '')}".strip()
                        target = str(b.get("id") or (out.get("id") if isinstance(out, dict) else "") or "")
                    detail = {"action": b.get("action", ""), "id": target} if path == "/api/money" else \
                        {"name": b.get("name", "")} if path == "/api/secrets" else \
                        {"action": b.get("action", ""), "apis": b.get("apis"), "projects": b.get("projects")} \
                        if path == "/api/oauth/google" else \
                        {k: v for k, v in b.items() if k != "secret"} if path == "/api/vault" else (
                        {k: b.get(k) for k in ("id", "resource_id", "plan_id", "draft_id")}
                        if path.startswith(("/api/project/resources", "/api/project/plan/")) else b)
                    app.rt._audit("console", user["name"], label, target, detail, via="console")
                return self._json(200, out)
            except PermissionError as e:
                return self._json(403, {"error": str(e)})
            except (ValueError, TaskError, AskError, ConfigError, FileNotFoundError) as e:
                return self._json(400, {"error": str(e)})
            except (AttributeError, TypeError, zipfile.BadZipFile) as e:   # malformed input, not a server fault
                return self._json(400, {"error": f"That request wasn't in the expected shape ({type(e).__name__})."})
            except (TimeoutError, concurrent.futures.TimeoutError):
                return self._json(504, {"error": "That's taking longer than expected — it continues in the "
                                                 "background; check back in a minute."})
            except Exception as e:  # noqa: BLE001
                log.exception("POST %s", path)
                return self._json(500, {"error": f"{type(e).__name__}: {e}"})

        def _post(self, path: str, b: dict, user: dict):
            if path == "/api/secrets":
                return app.secret_save(str(b.get("name", "")), str(b.get("secret", "")))
            if path == "/api/vault":
                return app.vault_post(b)
            if path == "/api/tools":
                return app.tools_save(b)
            if path == "/api/oauth/google":
                return app.google_oauth_post(b, self.headers.get("Host", ""), by=user.get("name", ""))
            if path == "/api/opportunities":
                return app.opportunities_post(b, user)
            if path == "/api/money":
                if not app.ready:
                    self._json(409, {"error": "setup needed"})
                    return None
                return app.money_post(b, user)
            if path == "/api/setup":
                return app.setup(b)
            if path == "/api/test_model":
                return app.test_model(b)
            if path == "/api/model_check":                 # setup too: is this model ready? (no model call)
                from . import connections as cx
                from .config import parse_llm
                conf = parse_llm({k: v for k, v in b.items() if k in ("provider", "model", "base_url", "allow_free")})
                conf.secret_store = store_for(app.base)
                return cx.check(conf)
            if path in ("/api/model_login", "/api/connections/login"):    # sign in (setup and Settings)
                from . import connections as cx
                return cx.login(str(b.get("provider", "")), app.base / ".jm-login",
                                target=str(b.get("target", "") or ""), force=bool(b.get("force")))
            if path == "/api/model_login/input":                  # the pasted code / key, or a key press
                from . import connections as cx
                return cx.login_input(str(b.get("provider", "")), text=str(b.get("text", "")), key=str(b.get("key", "")))
            if path == "/api/model_login/cancel":
                from . import connections as cx
                return cx.login_cancel(str(b.get("provider", "")))
            if path == "/api/model_key":                          # existing UI; honour the selected storage backend
                env, k = str(b.get("env", "")).strip(), str(b.get("key", "")).strip()
                if not re.fullmatch(r"[A-Z][A-Z0-9_]{2,63}", env) or not k:
                    raise ValueError("Paste the key (and pick which variable it's for).")
                if env not in app.credential_names(models_only=True):
                    raise ValueError("Pick a configured model credential reference.")
                app.secret_save(env, k)
                return {"saved": env}
            if not app.ready:
                self._json(409, {"error": "setup needed"})
                return None
            a = app.admin
            if path == "/api/task" and not can(user, "approve") and (
                    str(b.get("action")) in ("accept", "cut", "changes", "feedback") or str(b.get("status")) in ("done", "cut")):
                raise PermissionError("Only the founder or an admin can accept, cut, send back or give feedback on work "
                                      "(feedback becomes a binding correction).")
            if path in ("/api/member", "/api/studio/hire") and "assistant" in b and user["role"] != "owner":
                raise PermissionError("Only the founder can set up their personal assistant.")
            if path == "/api/memory" and str(b.get("id", "")) in app.private_rooms() and user["role"] != "owner":
                raise PermissionError("That profile is private.")
            if path in ("/api/task",) and not app.can_see_task(user, app.rt.tasks.get(str(b.get("id", "")))):
                raise PermissionError("That task is private.")
            routes = {
                "/api/project/resources": lambda: app.project_resource_save(b, user),
                "/api/project/plan/generate": lambda: app.project_plan_generate(b),
                "/api/project/propose_team": lambda: app.project_propose_team(b),
                "/api/project/interview": lambda: app.project_interview(b),
                "/api/project/draft": lambda: app.project_draft(b),
                "/api/project/plan/accept": lambda: app.project_plan_accept(b, user),
                "/api/schedule/acknowledge": lambda: app.schedule_acknowledge(b, user),
                "/api/ask/reconcile": lambda: app.reconcile_ask(b, user),
                "/api/chat": lambda: app.chat_send(str(b.get("room", TEAM_ROOM)), str(b.get("text", "")), user,
                                                   b.get("reply_to")),
                "/api/tasks": lambda: app.task_create(b, user),
                "/api/task": lambda: app.task_action(b, user),
                "/api/ask": lambda: app.decide(str(b.get("id", "")), str(b.get("decision", "")), str(b.get("note", "")),
                                               user),
                "/api/notifications/read": lambda: app.notifications_read(b, user),
                "/api/projects": lambda: app.project_save(b),
                "/api/project/members": lambda: app.project_members(str(b.get("id", "")), list(b.get("members") or [])),
                "/api/member": lambda: app.member_update(b),
                "/api/decisions": lambda: app.decisions_save(str(b.get("text", ""))),
                "/api/settings": lambda: app.settings_save(b),
                "/api/upload": lambda: a.upload(str(b.get("filename", "SKILL.md")), base64.b64decode(b.get("data", ""))),
                "/api/upload_folder": lambda: a.upload_folder({str(f.get("path", "")): base64.b64decode(f.get("data", ""))
                                                               for f in b.get("files") or []}, str(b.get("name", "folder"))),
                "/api/token": lambda: a.check_token(str(b.get("token", "")).strip()),
                "/api/links": lambda: a.check_links(str(b.get("token", "")).strip(), b.get("name", ""), b.get("role", "")),
                "/api/member_status": lambda: a.member_status(str(b.get("id", ""))),
                "/api/add": lambda: (a.add(name=str(b.get("name", "")), role=str(b.get("role", "")),
                                           token=str(b.get("token", "")), projects=list(b.get("projects") or []),
                                           upload_id=str(b.get("upload_id", ""))), app.load())[0],
                "/api/remove": lambda: app.remove_person(str(b.get("id", ""))),
                "/api/project/pause": lambda: app.project_pause(str(b.get("id", "")), bool(b.get("pause"))),
                "/api/report/run": lambda: {"file": app.submit(app.rt.run_daily_report())},
                "/api/work": lambda: {"digest": app.submit(app.rt.run_work_session(), timeout=1800)},
                "/api/flow": lambda: {"digest": app.submit(app.rt.run_flow(), timeout=1800)},
                "/api/pause": lambda: app.pause(str(b.get("who", "all")), bool(b.get("pause"))),
                "/api/telegram/manager": lambda: app.telegram_manager(str(b.get("token", "")).strip()),
                "/api/telegram/detect": lambda: app.telegram_detect(str(b.get("what", "owner"))),
                "/api/telegram/code": lambda: app.telegram_code(),
                "/api/github/connect": lambda: app.github_connect(b),
                "/api/models/assign": lambda: app.models_assign(b),
                "/api/models/default": lambda: app.models_use_default(str(b.get("member", ""))),
                "/api/models/sessions/reset": lambda: {"reset": app.rt.reset_sessions(str(b.get("member", "")),
                                                                                        str(b.get("room", "")))},
                "/api/connections/test": lambda: app.connection_test(b),
                "/api/github/sync": lambda: app.github_sync(),
                "/api/slack/code": lambda: {"code": setattr(app, "_slack_code", f"{secrets.randbelow(900000) + 100000}")
                                           or app._slack_code},
                "/api/slack/connect": lambda: app.slack_connect(str(b.get("bot_token", "")), str(b.get("app_token", ""))),
                "/api/slack/provision": lambda: app.slack_provision(),
                "/api/slack/detect": lambda: app.slack_detect(),
                "/api/slack/email": lambda: app.slack_email(str(b.get("email", ""))),
                "/api/restart": lambda: (app.load(), {"ok": True})[1],
                "/api/memory": lambda: app.memory_edit(b, user["name"]),
                "/api/studio/try": lambda: app.studio_try(b),
                "/api/studio/hire": lambda: app.studio_hire(b),
                "/api/departments": lambda: app.departments_save(b),
                "/api/project/settings": lambda: app.project_settings_save(b),
                "/api/reminders": lambda: app.reminders_save(b),
                "/api/users": lambda: app.users_save(b),
                "/api/browser/login": lambda: app.browser_login(b, user),
                "/api/browser/stop": lambda: app.browser_stop(b),
                "/api/browser/pause": lambda: app.browser_pause(b),
                "/api/alerts": lambda: app.alerts_post(b, user),
            }
            return routes[path]()
    return H


def serve(base_dir: Path, host: str = "127.0.0.1", port: int = 8765, open_browser: bool = True,
          telegram: bool = True, key: str | None = None) -> None:
    app = App(base_dir, telegram=telegram)
    try:
        app.load()
        key = key or os.environ.get("JM_CONSOLE_KEY") or secrets.token_urlsafe(18)
        srv = ThreadingHTTPServer((host, port), make_handler(app, key))
    except BaseException:
        app.close()
        raise
    shown = "localhost" if host in ("127.0.0.1", "0.0.0.0") else host
    url = f"http://{shown}:{srv.server_address[1]}/?k={key}"
    status = "setup needed — finish it in the browser" if not app.ready else (
        f"{app.rt.cfg.company}: {len(app.rt.cfg.team)} people"
        + (", Telegram connected" if app.gw else ", Telegram not connected")
        + (", Slack connected" if app.slack else ""))
    print(f"james-monitoring console: {url}\n{status}\nCtrl-C to stop.", flush=True)   # shows under Docker/systemd too
    if host == "0.0.0.0":
        print("⚠️  Listening on all interfaces. Anyone with the link can control the team — prefer an SSH tunnel.")
    if open_browser:
        try:
            import webbrowser
            webbrowser.open(url)
        except Exception:  # noqa: BLE001
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        app.close()
