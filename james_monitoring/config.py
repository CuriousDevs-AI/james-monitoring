"""Configuration: config.yaml (references) + environment/.env or opt-in native Keychain credentials."""
from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .secret_store import SecretStore, SecretStoreError
from .tools.browser import BROWSER_ACTIONS, DEFAULT_LEVELS as BROWSER_LEVELS, BrowserSettings
from .tools.browser import parse_settings as parse_browser
from .tools.web import DEFAULT_LEVELS as TOOL_LEVELS, TOOL_ACTIONS, ToolSettings
from .tools.web import parse_settings as parse_tools

log = logging.getLogger(__name__)


class ConfigError(Exception):
    pass


@dataclass
class Member:
    id: str
    name: str
    role: str
    bot_token_env: str = ""
    monitor: bool = False          # True for the manager who monitors and routes (e.g. "James")
    projects: list[str] = field(default_factory=list)
    persona_file: str = ""         # relative to workspace; default team/<id>/persona.md
    llm: "LLMConfig | None" = None  # this person's own model (e.g. Marcus on Codex, Sofia on Claude); None = company default
    permissions: dict[str, str] = field(default_factory=dict)   # per-person overrides of Config.permissions
    department: str = ""           # department id (optional)
    assistant: bool = False        # the founder's personal assistant: private 1:1, personal tasks, reminders
    tools: list[str] | None = None  # outside tools granted (AGENT_TOOLS); None = all the company enabled, [] = none
    tool_caps: dict[str, int] = field(default_factory=dict)   # per-day tool caps overriding tools.caps (0 = no cap)
    secret_store: SecretStore | None = field(default=None, repr=False, compare=False)

    @property
    def bot_token(self) -> str:
        if self.secret_store is not None:
            return self.secret_store.get(self.bot_token_env)
        return os.environ.get(self.bot_token_env, "") if self.bot_token_env else ""

    @property
    def bot_token_status(self) -> str:
        return self.secret_store.status(self.bot_token_env) if self.secret_store else (
            "configured" if self.bot_token else "missing")


@dataclass
class Department:
    id: str
    name: str
    head: str = ""                 # member id


USER_ROLES = ("admin", "member", "viewer")

# Outside tools an agent can be granted (least privilege, docs/TOOLS.md). `browser` covers every browser_* action.
AGENT_TOOLS = ("web_search", "fetch_url", "call_api", "deploy", "browser")


def tool_of(action: str) -> str:
    """The grantable tool an action uses ("" for actions that aren't outside tools)."""
    if action.startswith("browser_"):
        return "browser"
    if action == "research":            # research reads pages: it needs the fetch grant (search only if granted)
        return "fetch_url"
    return action if action in AGENT_TOOLS else ""


def parse_tool_grant(v, where: str) -> list[str] | None:
    """A tools grant: missing/None → None (everything the company enabled); a list → exactly those tools."""
    if v is None:
        return None
    if not isinstance(v, (list, tuple)):
        raise ConfigError(f"config: {where} must be a list of tools ({', '.join(AGENT_TOOLS)})")
    out: list[str] = []
    for t in v:
        t = str(t).strip()
        if t not in AGENT_TOOLS:
            raise ConfigError(f"config: {where}: unknown tool `{t}` (tools: {', '.join(AGENT_TOOLS)})")
        if t not in out:
            out.append(t)
    return out


@dataclass
class User:
    """A human who signs in to the console with their own link (the founder uses the console key)."""
    id: str
    name: str
    role: str                      # admin | member | viewer
    key_sha256: str = ""           # only the hash is stored; the link is shown once


@dataclass
class ProjectAgent:
    """How one person works on one project — overrides their own and the company's settings, only there."""
    role: str = ""                 # their role on this project (e.g. "tech reviewer")
    llm: "LLMConfig | None" = None
    permissions: dict[str, str] = field(default_factory=dict)
    instructions: str = ""         # extra instructions for this person on this project
    tools: list[str] | None = None  # this person's outside tools on this project (None = their own grant)


@dataclass
class Project:
    id: str
    repo: str = ""                 # local path of the project's git repo (optional)
    main_branch: str = "main"
    push: bool = False
    name: str = ""
    description: str = ""
    lead: str = ""                 # member id
    status: str = "active"         # active | paused | done
    telegram_chat_id: int = 0      # optional Telegram group for this project's room
    channel: str = ""              # telegram | slack | console — where this project's room lives ("" = company default)
    llm: "LLMConfig | None" = None   # the project's model for everyone on it (overrides their own and the company's)
    permissions: dict[str, str] = field(default_factory=dict)   # the project's rules (override person and company)
    instructions: str = ""         # read by everyone working on this project
    agents: dict[str, ProjectAgent] = field(default_factory=dict)   # per person on this project
    auto_tasks: bool = False       # the planner's drafts become tasks without a per-task review (approved starts)
    draft_members: list[str] = field(default_factory=list)   # proposed only: who would join (nobody is on it yet)
    draft_lead: str = ""           # proposed only: the lead-to-be (an existing member)


@dataclass
class LLMConfig:
    provider: str = "anthropic"    # anthropic | openai (any OpenAI-compatible: OpenAI, Ollama, OpenRouter, vLLM) | fake
    model: str = ""
    base_url: str = ""
    api_key_env: str = "ANTHROPIC_API_KEY"
    max_tokens: int = 8000
    temperature: float = 0.3
    allow_free: bool = False       # OpenCode free models (opencode/…): opt-in, they run OpenCode's own agent
    region: str = "us-east-1"       # Bedrock API region; model access must be enabled there
    free_only: bool = False        # enforce an OpenRouter free model id, never upgrade to paid
    fallbacks: list["LLMConfig"] = field(default_factory=list)
    secret_store: SecretStore | None = field(default=None, repr=False, compare=False)
    api_key_override: str | None = field(default=None, repr=False, compare=False)

    @property
    def api_key(self) -> str:
        if self.api_key_override is not None:
            return self.api_key_override
        if self.secret_store is not None:
            return self.secret_store.get(self.api_key_env)
        return os.environ.get(self.api_key_env, "") if self.api_key_env else ""


# Model roles (purposes). planning: plans and team proposals · work: task execution · review: the judge that checks
# outputs against Done-means before a human · research: web research with sources. Chat uses the company default.
ROUTE_KEYS = ("planning", "work", "review", "research")
CLI_PROVIDERS = ("claude-code", "claude_code", "claude-cli", "subscription", "codex-cli", "codex_cli", "opencode",
                 "open-code", "fake")
KEY_ENV = {"anthropic": "ANTHROPIC_API_KEY", "claude": "ANTHROPIC_API_KEY", "openai": "OPENAI_API_KEY",
           "codex": "OPENAI_API_KEY", "openrouter": "OPENROUTER_API_KEY", "gemini": "GEMINI_API_KEY",
           "bedrock": "AWS_BEARER_TOKEN_BEDROCK", "groq": "GROQ_API_KEY", "mistral": "MISTRAL_API_KEY"}


def model_settings(c: LLMConfig) -> dict:
    """Public model configuration, never credentials or the secret-store object."""
    return {**{k: getattr(c, k) for k in ("provider", "model", "base_url", "api_key_env", "max_tokens",
               "temperature", "allow_free", "region", "free_only")},
            "fallbacks": [model_settings(f) for f in c.fallbacks]}


def model_chain(c: LLMConfig):
    return [c, *c.fallbacks]

# What an agent may do on its own. green = just do it · yellow = do it and tell the owner · red = ask first
# (the action waits as an Approve/Reject card and runs only after the owner approves).
CHANNELS = ("telegram", "slack", "console")
RESERVED_IDS = ("all", "everyone", "team", "here", "channel", "backchannel", "system", "owner")   # room/mention names
ACTION_TYPES = ["create_task", "update_task", "write_file", "message_agent", "post_group", "post_room", "run_code",
                *BROWSER_ACTIONS, *TOOL_ACTIONS]
LEVELS = ("green", "yellow", "red")
DEFAULT_PERMISSIONS = {**{a: "green" for a in ACTION_TYPES},
                       "run_code": "red",      # a coding agent runs commands on this machine: ask first by default
                       **BROWSER_LEVELS,       # read/open green · click/type yellow · submit red
                       **TOOL_LEVELS}          # search/fetch green · API calls yellow · deploy red


@dataclass
class SlackConfig:
    bot_token_env: str = "SLACK_BOT_TOKEN"     # xoxb-… (posts, reads channels)
    app_token_env: str = "SLACK_APP_TOKEN"     # xapp-… (Socket Mode: no public URL needed)
    owner_user_ids: list[str] = field(default_factory=list)   # Slack member ids allowed to command the team
    channels: dict[str, str] = field(default_factory=dict)    # console room → Slack channel id
    secret_store: SecretStore | None = field(default=None, repr=False, compare=False)

    @property
    def bot_token(self) -> str:
        if self.secret_store is not None:
            return self.secret_store.get(self.bot_token_env)
        return os.environ.get(self.bot_token_env, "") if self.bot_token_env else ""

    @property
    def app_token(self) -> str:
        if self.secret_store is not None:
            return self.secret_store.get(self.app_token_env)
        return os.environ.get(self.app_token_env, "") if self.app_token_env else ""

    @property
    def configured(self) -> bool:
        return bool(self.bot_token and self.app_token)

    @property
    def credential_status(self) -> str:
        if self.secret_store is None:
            return "configured" if self.configured else "missing"
        statuses = [self.secret_store.status(name) for name in (self.bot_token_env, self.app_token_env)]
        return "unavailable" if "unavailable" in statuses else "configured" if all(
            s == "configured" for s in statuses) else "missing"


@dataclass
class GitHubConfig:
    """Mirror the task board into a GitHub Project (issues + fields), and open code changes as PRs.
    Uses the `gh` CLI, so everything on GitHub is done as the owner's own account."""
    owner: str = ""                # user or org login that owns the Project ("@me" works too)
    repo: str = ""                 # owner/name — where task issues live (e.g. the team repo)
    project: int = 0               # Project number (github.com/users/<owner>/projects/<number>)
    sync_minutes: int = 2
    prs: bool = False              # code tasks: push the branch and open a PR as the owner; approve = merge the PR

    @property
    def enabled(self) -> bool:
        return bool(self.owner and self.repo and self.project)


@dataclass
class Config:
    company: str
    timezone: str
    owner_name: str
    owner_user_id: int
    extra_user_ids: list[int]
    llm: LLMConfig
    workspace_path: Path
    workspace_push: bool
    group_chat_id: int
    telegram_api_base: str
    quiet_hours: tuple[str, str] | None
    daily_report: str
    check_every_minutes: int
    work_sessions: list[str]
    stale_days: int
    blocked_escalate_days: int
    ask_default_hours: int
    daily_tokens_per_agent: int
    executor_command: list[str]
    executor_timeout_minutes: int
    max_agent_hops: int
    team: list[Member]
    projects: dict[str, Project]
    path: Path | None = None
    permissions: dict[str, str] = field(default_factory=lambda: dict(DEFAULT_PERMISSIONS))
    slack: SlackConfig = field(default_factory=SlackConfig)
    github: GitHubConfig = field(default_factory=GitHubConfig)
    git_name: str = ""             # the owner's git identity: every commit/PR the team makes is theirs
    git_email: str = ""
    mirror_owner: bool = True      # show the owner's messages in every channel (console ↔ Telegram ↔ Slack)
    default_channel_raw: str = ""  # telegram | slack | console — where All hands and the 1:1s live
    departments: dict[str, Department] = field(default_factory=dict)
    users: list[User] = field(default_factory=list)
    daily_brief: str = "08:30"     # the personal assistant's morning brief (if there is an assistant)
    model_routes: dict[str, LLMConfig] = field(default_factory=dict)
    secret_store: SecretStore | None = field(default=None, repr=False, compare=False)
    browser: BrowserSettings = field(default_factory=BrowserSettings)
    tools: ToolSettings = field(default_factory=ToolSettings)
    opportunities: "Any" = None     # opportunities.Profile (what the founder sells, where to hunt)
    flow_minutes: int = 0          # the autonomy engine's tick (0 = off): reviews, replenish, keep people working
    working_hours: str = ""        # "" / "24x7" = always, or "Mon-Sat 09:00-21:00"
    max_parallel: int = 3          # people working at once in a work session (monitor.max_parallel)
    alerts: "Any" = None           # alerts.AlertSettings (which alerts, thresholds, channels, digest)

    @property
    def assistants(self) -> list[Member]:
        return [m for m in self.team if m.assistant]

    @property
    def workers(self) -> list[Member]:
        """Everyone who works for the company (the personal assistant works only for the founder)."""
        return [m for m in self.team if not m.assistant]

    # -- helpers ---------------------------------------------------------
    def project_members(self, pid: str) -> list[Member]:
        """People assigned to a project (a person can be on several)."""
        return [m for m in self.team if pid in m.projects]

    def member(self, member_id: str) -> Member | None:
        member_id = member_id.lower().lstrip("@")
        for m in self.team:
            if m.id == member_id or m.name.lower() == member_id:
                return m
        return None

    def agent_can_access(self, owner: str, actor: str = "") -> bool:
        """Personal-assistant records are accessible only to that assistant, never other agents."""
        member = self.member(owner)
        return not (member and member.assistant) or member.id == actor

    @property
    def monitor(self) -> Member:
        for m in self.team:
            if m.monitor:
                return m
        return self.team[0]

    @property
    def owner_key(self) -> str:
        """Stable id for the owner in tasks/asks (e.g. 'maria_lopez')."""
        import re
        return re.sub(r"[^a-z0-9]+", "_", self.owner_name.lower()).strip("_") or "owner"

    def is_authorized(self, user_id: int | None) -> bool:
        return user_id is not None and (user_id == self.owner_user_id or user_id in self.extra_user_ids)

    def permission(self, member: Member, action: str, project: str = "") -> str:
        """green | yellow | red for this person and action — the most specific setting wins:
        this person on this project → the project → the person → the company. An action nobody configured is red
        (it waits for the owner); never-gated actions (runtime NO_GATE) don't ask this at all."""
        p = self.projects.get(project) if project else None
        pa = p.agents.get(member.id) if p else None
        return ((pa.permissions.get(action) if pa else None) or (p.permissions.get(action) if p else None)
                or member.permissions.get(action) or self.permissions.get(action) or "red")

    def tool_grant(self, member: Member, project: str = "") -> list[str] | None:
        """The outside tools this person may use (on this project): their project grant → their own → None (all
        the company enabled)."""
        p = self.projects.get(project) if project else None
        pa = p.agents.get(member.id) if p else None
        if pa is not None and pa.tools is not None:
            return list(pa.tools)
        return None if member.tools is None else list(member.tools)

    def tool_granted(self, member: Member, tool: str, project: str = "") -> bool:
        grant = self.tool_grant(member, project)
        return grant is None or tool in grant

    def tool_caps(self, member: Member) -> dict[str, int]:
        """Uses per day of each capped tool for this person: tools.caps, then their own tool_caps (0 lifts a cap)."""
        caps = {**self.tools.caps, **(member.tool_caps or {})}
        return {k: v for k, v in caps.items() if v}

    def llm_for(self, member: Member, project: str = "", purpose: str = "") -> "LLMConfig":
        """The model for this person — on a project: their project model → the project's → theirs → the company's."""
        p = self.projects.get(project) if project else None
        pa = p.agents.get(member.id) if p else None
        return ((pa.llm if pa and pa.llm else None) or (p.llm if p and p.llm else None)
                or member.llm or self.model_routes.get(purpose) or self.llm)

    def llm_source(self, member: Member, project: str = "") -> str:
        """Where this person's model comes from: person_project | project | person | company."""
        p = self.projects.get(project) if project else None
        pa = p.agents.get(member.id) if p else None
        return ("person_project" if pa and pa.llm else "project" if p and p.llm else "person" if member.llm
                else "company")

    def channel_for(self, room: str, connected: tuple[str, ...] = ()) -> str:
        """The one outside channel a room lives on: "telegram", "slack" or "" (console only).
        Project setting → company setting (sync.channel) → whatever is connected (Telegram first)."""
        ch = ""
        if room.startswith("p-"):
            p = self.projects.get(room[2:])
            ch = p.channel if p and p.channel in CHANNELS else ""
        ch = ch or (self.default_channel_raw if self.default_channel_raw in CHANNELS else "")
        if not ch:
            ch = "telegram" if "telegram" in connected else "slack" if "slack" in connected else "console"
        return "" if ch == "console" else ch

    @property
    def git_author(self) -> tuple[str, str]:
        """(name, email) for every commit the team makes — the owner's, so work shows up as theirs."""
        return (self.git_name or self.owner_name or "james-monitoring", self.git_email or "jm@localhost")


def load_dotenv(path: Path) -> None:
    """Minimal .env loader (KEY=VALUE lines). Existing env vars win."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k, v = k.strip(), v.strip().strip('"').strip("'")
        os.environ.setdefault(k, v)


def _get(d: dict, path: str, default: Any = None) -> Any:
    cur: Any = d
    for part in path.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return default
        cur = cur[part]
    return cur if cur is not None else default


def load_config(path: str | Path = "config.yaml") -> Config:
    path = Path(path).expanduser().resolve()
    if not path.exists():
        raise ConfigError(f"No team here yet ({path} not found). Run `jm run` in this folder to set one up in the "
                          f"browser (or `jm init` for the terminal wizard), or pass -c path/to/config.yaml.")
    raw = yaml.safe_load(path.read_text()) or {}
    cfg = parse_config(raw, base_dir=path.parent, path=path)
    if cfg.secret_store.backend == "env":
        load_dotenv(path.parent / ".env")
    return cfg


def _browser(raw: Any) -> BrowserSettings:
    try:
        return parse_browser(raw)
    except (ValueError, TypeError) as e:
        raise ConfigError(f"config: {e}") from None


def _flow_minutes(v: Any) -> int:
    try:
        n = int(v or 0)
    except (TypeError, ValueError):
        raise ConfigError("monitor.flow_minutes must be a number of minutes") from None
    return 0 if n <= 0 else max(5, min(n, 24 * 60))


def _working_hours(v: Any) -> str:
    from .engine import parse_working_hours
    try:
        parse_working_hours(str(v or ""))
    except ValueError as e:
        raise ConfigError(f"monitor.working_hours: {e}") from None
    return " ".join(str(v or "").split())


def _opportunities(raw: Any):
    from .opportunities import parse_profile
    try:
        return parse_profile(raw)
    except (ValueError, TypeError) as e:
        raise ConfigError(f"config: {e}") from None


def _alerts(raw: Any):
    from .alerts import parse_alert_settings
    try:
        return parse_alert_settings(raw)
    except (ValueError, TypeError) as e:
        raise ConfigError(f"config: {e}") from None


def _tools(raw: Any) -> ToolSettings:
    try:
        return parse_tools(raw)
    except (ValueError, TypeError) as e:
        raise ConfigError(f"config: {e}") from None


def _member_caps(raw: Any, where: str) -> dict[str, int]:
    from .tools.web import parse_caps
    try:
        return parse_caps(raw, where, keep_zero=True)
    except (ValueError, TypeError) as e:
        raise ConfigError(f"config: {e}") from None


def _levels(d: Any, where: str) -> dict[str, str]:
    out = {}
    for k, v in (d or {}).items():
        v = str(v).lower()
        if v not in LEVELS:
            raise ConfigError(f"config: {where}.{k} must be green, yellow or red (got `{v}`)")
        out[str(k)] = v
    return out


def parse_llm(llm: dict, base: dict | None = None, *, nested: bool = False) -> LLMConfig:
    """`llm` is merged over `base` (the company default). Changing the provider resets model/url/key."""
    merged = dict(base or {})
    if llm.get("provider") and str(llm["provider"]) != str(merged.get("provider") or ""):
        merged = {k: v for k, v in merged.items() if k in ("max_tokens", "temperature")}
    merged.update({k: v for k, v in llm.items() if v not in (None, "")})
    provider = str(merged.get("provider") or "anthropic")
    if provider == "openrouter" and not merged.get("base_url"):
        merged["base_url"] = "https://openrouter.ai/api/v1"
    if provider == "gemini" and not merged.get("base_url"):
        merged["base_url"] = "https://generativelanguage.googleapis.com/v1beta/openai/"
    if provider == "groq" and not merged.get("base_url"):
        merged["base_url"] = "https://api.groq.com/openai/v1"
    if provider == "mistral" and not merged.get("base_url"):
        merged["base_url"] = "https://api.mistral.ai/v1"
    fallbacks = merged.get("fallbacks", [])
    if not isinstance(fallbacks, list) or len(fallbacks) > 2 or (nested and fallbacks):
        raise ConfigError("Choose at most two fallback models; nested fallback chains are not allowed.")
    if any(not isinstance(f, dict) or not f.get("provider") for f in fallbacks):
        raise ConfigError("Each fallback needs an explicit provider.")
    if merged.get("free_only") and (provider != "openrouter" or not (
            str(merged.get("model", "")).endswith(":free") or merged.get("model") == "openrouter/free")):
        raise ConfigError("Free-only routing requires OpenRouter openrouter/free or a model ending in :free.")
    if merged.get("free_only") and merged.get("base_url", "").rstrip("/") != "https://openrouter.ai/api/v1":
        raise ConfigError("Free-only routing requires the official OpenRouter endpoint.")
    if merged.get("free_only") and any(f.get("free_only") is not True for f in fallbacks):
        raise ConfigError("Every fallback in a free-only chain must also be free-only.")
    if provider == "ollama":
        merged.setdefault("base_url", "http://localhost:11434/v1")
        merged.setdefault("api_key_env", "")                 # local: no key
    if provider in CLI_PROVIDERS:
        key_env = ""                                       # the CLI holds the login
    elif "api_key_env" in merged:
        key_env = str(merged.get("api_key_env") or "")     # whatever the user chose (OPENROUTER_API_KEY, …)
    else:
        key_env = KEY_ENV.get(provider, "")
    return LLMConfig(
        provider=provider,
        model=str(merged.get("model") or ""),
        base_url=str(merged.get("base_url") or ""),
        api_key_env=key_env,
        max_tokens=max(int(merged.get("max_tokens") or 8000), 4000),   # below ~4k, documents get cut off
        temperature=float(merged.get("temperature", 0.3)),
        allow_free=bool(merged.get("allow_free", False)),
        region=str(merged.get("region") or "us-east-1"),
        free_only=bool(merged.get("free_only", False)),
        fallbacks=[parse_llm(f, nested=True) for f in fallbacks],
    )


def parse_config(raw: dict, base_dir: Path | None = None, path: Path | None = None) -> Config:
    base_dir = base_dir or Path.cwd()
    try:
        secret_store = SecretStore(base_dir, raw.get("secrets"))
    except SecretStoreError as e:
        raise ConfigError(str(e)) from None
    llm_raw = raw.get("llm") or {}
    routes = raw.get("model_routes") or {}
    if not isinstance(routes, dict) or set(routes) - set(ROUTE_KEYS):
        raise ConfigError(f"model_routes supports only {', '.join(ROUTE_KEYS)}.")
    if any(not isinstance(v, dict) or not v.get("provider") for v in routes.values()):
        raise ConfigError("Each model route needs an explicit provider.")
    team_raw = raw.get("team") or []
    if not team_raw:
        raise ConfigError("config: `team` must list at least one member")
    team: list[Member] = []
    seen: set[str] = set()
    for t in team_raw:
        mid = str(t.get("id") or t.get("name", "")).strip().lower()
        if not mid:
            raise ConfigError("config: every team member needs an `id`")
        if mid in seen or mid in RESERVED_IDS or mid.startswith("p-"):
            raise ConfigError(f"config: duplicate or reserved member id `{mid}` (reserved: {', '.join(RESERVED_IDS)})")
        seen.add(mid)
        team.append(Member(
            id=mid,
            name=str(t.get("name") or mid.title()),
            role=str(t.get("role") or ""),
            bot_token_env=str(t.get("bot_token_env") or f"TG_TOKEN_{mid.upper()}"),
            monitor=bool(t.get("monitor", False)),
            projects=[str(p) for p in (t.get("projects") or [])],
            persona_file=str(t.get("persona_file") or ""),
            llm=parse_llm(t["llm"], llm_raw) if isinstance(t.get("llm"), dict) and t["llm"].get("provider") else None,
            permissions=_levels(t.get("permissions"), f"team.{mid}.permissions"),
            department=str(t.get("department") or ""),
            assistant=bool(t.get("assistant", False)),
            tools=parse_tool_grant(t.get("tools"), f"team.{mid}.tools"),
            tool_caps=_member_caps(t.get("tool_caps"), f"team.{mid}.tool_caps"),
        ))
    if sum(1 for m in team if m.monitor) > 1:
        raise ConfigError("config: only one member can have `monitor: true`")

    projects = {}
    llm_or_none = lambda d: parse_llm(d, llm_raw) if isinstance(d, dict) and d.get("provider") else None   # noqa: E731
    for pid, p in (raw.get("projects") or {}).items():
        p = p or {}
        agents = {}
        for aid, a in (p.get("agents") or {}).items():
            a = a or {}
            if str(aid) not in seen:
                raise ConfigError(f"config: projects.{pid}.agents.{aid} is not on the team")
            agents[str(aid)] = ProjectAgent(role=str(a.get("role") or ""), llm=llm_or_none(a.get("llm")),
                                            permissions=_levels(a.get("permissions"), f"projects.{pid}.agents.{aid}.permissions"),
                                            instructions=str(a.get("instructions") or ""),
                                            tools=parse_tool_grant(a.get("tools"), f"projects.{pid}.agents.{aid}.tools"))
        projects[str(pid)] = Project(id=str(pid), repo=str(p.get("repo") or ""),
                                     main_branch=str(p.get("main_branch") or "main"),
                                     push=bool(p.get("push", False)), name=str(p.get("name") or pid),
                                     description=str(p.get("description") or ""), lead=str(p.get("lead") or ""),
                                     status=str(p.get("status") or "active"),
                                     telegram_chat_id=int(p.get("telegram_chat_id") or 0),
                                     channel=str(p.get("channel") or "").lower(),
                                     llm=llm_or_none(p.get("llm")),
                                     permissions=_levels(p.get("permissions"), f"projects.{pid}.permissions"),
                                     instructions=str(p.get("instructions") or ""), agents=agents,
                                     auto_tasks=p.get("auto_tasks") is True,
                                     draft_members=[str(x) for x in (p.get("draft_members") or [])],
                                     draft_lead=str(p.get("draft_lead") or ""))

    sl = raw.get("slack") or {}
    slack = SlackConfig(bot_token_env=str(sl.get("bot_token_env") or "SLACK_BOT_TOKEN"),
                        app_token_env=str(sl.get("app_token_env") or "SLACK_APP_TOKEN"),
                        owner_user_ids=[str(x) for x in (sl.get("owner_user_ids") or [])],
                        channels={str(k): str(v) for k, v in (sl.get("channels") or {}).items() if v})
    qh = _get(raw, "telegram.quiet_hours")
    ws = Path(str(_get(raw, "workspace.path", "./team-workspace"))).expanduser()
    ws = (ws if ws.is_absolute() else base_dir / ws).resolve()        # always resolved (/tmp → /private/tmp)

    cmd = _get(raw, "executor.command", [])
    if isinstance(cmd, str):
        import shlex
        cmd = shlex.split(cmd)

    from .util import normalize_tz
    try:
        tz = normalize_tz(str(raw.get("timezone") or "UTC"))
    except ValueError as e:
        raise ConfigError(f"config: {e}") from None
    import re as _re

    def hhmm(v, where):
        v = str(v).strip()
        m = _re.fullmatch(r"(\d{1,2}):(\d{2})", v)
        if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
            raise ConfigError(f"config: {where} must be a 24-hour time like 18:30 (got `{v}`)")
        return f"{int(m.group(1)):02d}:{m.group(2)}"
    daily_report = hhmm(_get(raw, "monitor.daily_report", "18:30"), "monitor.daily_report")
    work_sessions = sorted({hhmm(x, "monitor.work_sessions") for x in (_get(raw, "monitor.work_sessions", []) or [])})
    if qh and len(qh) == 2:
        qh = [hhmm(qh[0], "telegram.quiet_hours"), hhmm(qh[1], "telegram.quiet_hours")]
    owner_name = str(_get(raw, "owner.name", "Owner"))
    owner_key = re.sub(r"[^a-z0-9]+", "_", owner_name.lower()).strip("_") or "owner"
    clash = next((m for m in team if m.id == owner_key), None)
    if clash:
        raise ConfigError(f"config: team member id `{clash.id}` is the same as the owner's ({owner_name}) — give "
                          f"{clash.name} a different id (e.g. `{clash.id}_ai`)")
    departments = {}
    for did, d in (raw.get("departments") or {}).items():
        d = d or {}
        head = str(d.get("head") or "")
        if head and head not in seen:
            raise ConfigError(f"config: departments.{did}.head `{head}` is not on the team")
        departments[str(did)] = Department(id=str(did), name=str(d.get("name") or did), head=head)
    for m in team:
        if m.department and m.department not in departments:
            raise ConfigError(f"config: {m.id}'s department `{m.department}` doesn't exist (departments: "
                              f"{', '.join(departments) or 'none'})")
        if m.assistant and m.monitor:
            raise ConfigError(f"config: {m.id} can't be both the manager and the personal assistant")
    # `clients:`, a project's `client:` and client sign-in links were a removed feature: older files may still
    # have them, so they are ignored (client users are dropped — their links stop working).
    users, uids = [], set()
    for u in raw.get("users") or []:
        uid = str(u.get("id") or "").strip().lower()
        role = str(u.get("role") or "viewer").lower()
        if not uid or uid in uids or uid in seen or uid in RESERVED_IDS or uid == owner_key:
            raise ConfigError(f"config: users: `{uid}` is missing, a duplicate, a team member's id or reserved")
        if role == "client":
            log.warning("config: users.%s has the removed `client` role — ignoring that sign-in link", uid)
            continue
        if role not in USER_ROLES:
            raise ConfigError(f"config: users.{uid}.role must be one of {', '.join(USER_ROLES)}")
        uids.add(uid)
        users.append(User(id=uid, name=str(u.get("name") or uid), role=role,
                          key_sha256=str(u.get("key_sha256") or "")))
    brief = hhmm(_get(raw, "monitor.daily_brief", "08:30"), "monitor.daily_brief")
    cfg = Config(
        company=str(raw.get("company") or "My Company"),
        timezone=tz,
        owner_name=str(_get(raw, "owner.name", "Owner")),
        owner_user_id=int(_get(raw, "owner.telegram_user_id", 0) or 0),
        extra_user_ids=[int(x) for x in (_get(raw, "owner.extra_user_ids", []) or [])],
        llm=parse_llm(llm_raw),
        model_routes={k: parse_llm(v) for k, v in routes.items()},
        workspace_path=ws,
        workspace_push=bool(_get(raw, "workspace.push", False)),
        group_chat_id=int(_get(raw, "telegram.group_chat_id", 0) or 0),
        telegram_api_base=str(_get(raw, "telegram.api_base_url", "") or "").rstrip("/"),
        quiet_hours=(str(qh[0]), str(qh[1])) if qh and len(qh) == 2 else None,
        daily_report=daily_report,
        check_every_minutes=max(5, int(_get(raw, "monitor.check_every_minutes", 60))),
        work_sessions=work_sessions,
        stale_days=int(_get(raw, "monitor.stale_days", 7)),
        flow_minutes=_flow_minutes(_get(raw, "monitor.flow_minutes", 0)),
        working_hours=_working_hours(_get(raw, "monitor.working_hours", "")),
        max_parallel=max(1, int(_get(raw, "monitor.max_parallel", 3) or 3)),
        blocked_escalate_days=int(_get(raw, "monitor.blocked_escalate_days", 2)),
        ask_default_hours=int(_get(raw, "monitor.ask_default_hours", 24)),
        daily_tokens_per_agent=int(_get(raw, "budget.daily_tokens_per_agent", 300000)),
        executor_command=[str(c) for c in cmd],
        executor_timeout_minutes=int(_get(raw, "executor.timeout_minutes", 30)),
        max_agent_hops=int(_get(raw, "limits.max_agent_hops", 4)),
        team=team,
        projects=projects,
        path=path,
        permissions={**DEFAULT_PERMISSIONS, **_levels(raw.get("permissions"), "permissions")},
        slack=slack,
        github=GitHubConfig(owner=str(_get(raw, "github.owner", "") or ""), repo=str(_get(raw, "github.repo", "") or ""),
                            project=int(_get(raw, "github.project", 0) or 0),
                            sync_minutes=max(1, int(_get(raw, "github.sync_minutes", 2) or 2)),
                            prs=bool(_get(raw, "github.prs", False))),
        git_name=str(_get(raw, "owner.git_name", "") or ""),
        git_email=str(_get(raw, "owner.git_email", "") or ""),
        mirror_owner=bool(_get(raw, "sync.mirror_owner", True)),
        default_channel_raw=str(_get(raw, "sync.channel", "") or "").lower(),
        departments=departments,
        users=users,
        daily_brief=brief,
        secret_store=secret_store,
        browser=_browser(raw.get("browser")),
        tools=_tools(raw.get("tools")),
        opportunities=_opportunities(raw.get("opportunities")),
        alerts=_alerts(raw.get("alerts")),
    )
    cfg.slack.secret_store = secret_store
    models = [cfg.llm, *cfg.model_routes.values()]
    for member in cfg.team:
        member.secret_store = secret_store
        models.append(member.llm)
    for project in cfg.projects.values():
        models.append(project.llm)
        models.extend(agent.llm for agent in project.agents.values())
    for model in models:
        if model is not None:
            for candidate in model_chain(model):
                candidate.secret_store = secret_store
    return cfg
