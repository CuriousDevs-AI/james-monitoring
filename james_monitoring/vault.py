"""Vault: credentials for platforms the team may use, scoped to projects and agents.

Secret values live only in the configured secret store (macOS Keychain or .env) under `VAULT_<ID>`; they are never
written to git, never returned by the API and never put in a prompt. This file keeps the *metadata* — which
platform, who may use it, read vs act, and the approval rule — in the private runtime folder (`.jm/vault.json`),
plus a usage counter. Every use is audited by the caller.
"""
from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path

from .fileio import atomic_write, path_lock

KINDS = ("api_key", "login", "token", "browser_session")
MODES = ("read", "act")
APPROVALS = ("never", "first_use", "every_use")      # when an agent's use needs the owner's approval
KIND_TEXT = {"api_key": "API key", "login": "Username + password", "token": "Access token (OAuth/PAT)",
             "browser_session": "Browser session (isolated profile you log into)"}


class VaultError(ValueError):
    pass


class NeedsApproval(VaultError):
    """The entry's rule requires the owner to approve this use first (an approval request is created).
    `ask_id` names that request once the runtime filed (or found) it."""
    ask_id: str = ""


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")[:40]


class Vault:
    def __init__(self, root: Path):
        self.path = Path(root) / ".jm" / "vault.json"
        self._lock = threading.RLock()

    # -- storage ---------------------------------------------------------------------
    def _read(self) -> dict:
        try:
            data = json.loads(self.path.read_text())
            return data if isinstance(data, dict) else {"entries": {}}
        except FileNotFoundError:
            return {"entries": {}}

    def _write(self, data: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(self.path, json.dumps(data, indent=2, ensure_ascii=False), mode=0o600)

    def entries(self) -> list[dict]:
        return sorted(self._read()["entries"].values(), key=lambda e: (e.get("platform", ""), e["id"]))

    def get(self, eid: str) -> dict:
        e = self._read()["entries"].get(eid)
        if not e:
            raise VaultError(f"There's no vault entry {eid}.")
        return e

    @staticmethod
    def secret_name(eid: str) -> str:
        return "VAULT_" + eid.upper()

    # -- owner edits ---------------------------------------------------------------------
    def save(self, b: dict, known_projects: set[str], known_agents: set[str]) -> dict:
        """Create or update an entry's metadata. Returns the entry (no secret)."""
        platform = " ".join(str(b.get("platform") or "").split())[:60]
        if not platform:
            raise VaultError("Name the platform (e.g. GitHub, Stripe, Handshake).")
        kind = str(b.get("kind") or "api_key")
        mode = str(b.get("mode") or "read")
        approval = str(b.get("approval") or "first_use")
        if kind not in KINDS or mode not in MODES or approval not in APPROVALS:
            raise VaultError("Unknown kind, mode or approval rule.")
        if mode == "act" and approval == "never":
            raise VaultError("A credential that can act (send, post, buy, change) needs approval at least the "
                             "first time on each project.")
        projects = [str(p) for p in b.get("projects") or []]
        agents = [str(a) for a in b.get("agents") or []]
        if bad := [p for p in projects if p not in known_projects]:
            raise VaultError(f"No project {', '.join(bad)}.")
        if bad := [a for a in agents if a not in known_agents]:
            raise VaultError(f"No teammate {', '.join(bad)}.")
        if not projects:
            raise VaultError("Pick at least one project this credential is for.")
        with self._lock, path_lock(self.path):
            data = self._read()
            eid = str(b.get("id") or "")
            if eid:
                if eid not in data["entries"]:
                    raise VaultError(f"There's no vault entry {eid}.")
                e = data["entries"][eid]
            else:
                base = _slug(f"{platform} {b.get('label') or ''}") or "entry"
                eid, n = base, 2
                while eid in data["entries"]:
                    eid, n = f"{base}_{n}", n + 1
                e = data["entries"].setdefault(eid, {"id": eid, "created": int(time.time()), "uses": 0,
                                                     "last_used": 0, "approved": []})
            scope_changed = set(projects) != set(e.get("projects", [])) or set(agents) != set(e.get("agents", []))
            # Approvals were given under the old rule: read→act or a different approval rule starts over.
            rule_changed = e.get("mode", mode) != mode or e.get("approval", approval) != approval
            base_url = str(b.get("base_url") or "").strip().rstrip("/")
            if base_url and not re.fullmatch(r"https://[A-Za-z0-9.-]+(:\d+)?(/[\w./~%-]*)?", base_url):
                raise VaultError("The API base URL must be https://host[/path].")
            auth = str(b.get("auth") or "bearer").strip()
            if not re.fullmatch(r"bearer|header:[A-Za-z0-9-]{1,60}|query:[A-Za-z0-9_]{1,40}", auth):
                raise VaultError("Auth is bearer, header:<Name> or query:<param>.")
            e.update(base_url=base_url if kind in ("api_key", "token") else "", auth=auth,
                     platform=platform, label=" ".join(str(b.get("label") or "").split())[:80], kind=kind, mode=mode,
                     approval=approval, projects=projects, agents=agents,
                     username=" ".join(str(b.get("username") or "").split())[:120] if kind == "login" else "",
                     notes=str(b.get("notes") or "").strip()[:1000], updated=int(time.time()))
            if rule_changed:
                e["approved"], e["once"] = [], []
            elif scope_changed:
                e["approved"] = [g for g in e.get("approved", [])
                                 if g.split(":")[0] in projects and (not agents or g.split(":")[1] in agents)]
            self._write(data)
            return dict(e)

    def put_managed(self, eid: str, fields: dict) -> dict:
        """Create or replace an entry that Foundry manages itself (e.g. the Connect Google entries) — not through
        the owner's form. Approvals given so far survive only while the access and the approval rule are the same
        and the project/agent scope still covers them."""
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].get(eid) or {"id": eid, "created": int(time.time()), "uses": 0, "last_used": 0,
                                             "approved": []}
            if e.get("mode", fields.get("mode")) != fields.get("mode") or \
                    e.get("approval", fields.get("approval")) != fields.get("approval"):
                e["approved"], e["once"] = [], []
            projects, agents = list(fields.get("projects") or []), list(fields.get("agents") or [])
            e["approved"] = [g for g in e.get("approved", [])
                             if g.split(":")[0] in projects and (not agents or g.split(":")[1] in agents)]
            e.update(fields, id=eid, updated=int(time.time()))
            data["entries"][eid] = e
            self._write(data)
            return dict(e)

    def remove(self, eid: str) -> dict:
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].pop(eid, None)
            if not e:
                raise VaultError(f"There's no vault entry {eid}.")
            self._write(data)
            return e

    # -- agent use -------------------------------------------------------------------------
    def allowed(self, e: dict, member: str, project: str) -> bool:
        return project in e.get("projects", []) and (not e.get("agents") or member in e["agents"])

    def for_member(self, member: str, project: str) -> list[dict]:
        """What this agent may use on this project (metadata only) — shown in its prompt. System entries (used
        only by Foundry itself, e.g. the Opportunities Freelancer.com token) are never offered to agents."""
        return [e for e in self.entries() if not e.get("system") and self.allowed(e, member, project)]

    def set_system(self, eid: str, on: bool, purpose: str = "") -> None:
        """Reserve an entry for Foundry's own code paths (agents' call_api/deploy refuse it) or release it."""
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].get(eid)
            if not e:
                raise VaultError(f"There's no vault entry {eid}.")
            if on:
                e["system"] = purpose or True
            else:
                e.pop("system", None)
            self._write(data)

    def revoke(self, eid: str) -> None:
        """Clear every approval given for this entry (first-use and every-use); the entry, its scope and its
        system reservation stay."""
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].get(eid)
            if not e:
                raise VaultError(f"There's no vault entry {eid}.")
            e["approved"], e["once"] = [], []
            self._write(data)

    @staticmethod
    def _once_key(project: str, member: str, write: bool | None) -> str:
        """every_use grants are per access: a read-only use never spends a grant given for acting (and back)."""
        key = f"{project}:{member}"
        return key if write is None else f"{key}:{'act' if write else 'read'}"

    def check(self, eid: str, member: str, project: str, write: bool, peek: bool = False,
              system: bool = False) -> dict:
        """Raise unless this use is allowed right now. Never reads the secret and never spends an every_use
        approval — the caller spends it with `consume` once the secret was actually read (`peek` is accepted for
        callers that only look before filing an approval; checking is always a peek). `system` is set only by
        Foundry's own code paths; agent actions can't use a system entry."""
        e = self.get(eid)
        if e.get("system") and not system:
            what = {"opportunities": "Opportunities", "google_oauth": "the Google connection"}.get(
                str(e.get("system")), "Opportunities")
            raise VaultError(f"{e['platform']} is reserved for Foundry itself ({what}) — teammates can't "
                             "use it.")
        if not self.allowed(e, member, project):
            raise VaultError(f"{e['platform']} isn't available to {member} on {project or 'this work'}.")
        if write and e.get("mode") != "act":
            raise VaultError(f"{e['platform']} is read-only for the team.")
        rule, key = e.get("approval", "first_use"), f"{project}:{member}"
        once = e.get("once", [])
        if rule == "every_use" and key not in once and self._once_key(project, member, write) not in once:
            raise NeedsApproval(f"Each use of {e['platform']} needs the owner's approval.")
        if rule == "first_use" and key not in e.get("approved", []):
            raise NeedsApproval(f"Using {e['platform']} on this project needs the owner's approval first.")
        return e

    def consume(self, eid: str, member: str, project: str, write: bool | None = None) -> None:
        """Spend one every_use approval (an approval covers exactly one use) for this access (read/act; None
        spends any). Raises NeedsApproval when another use spent it first; a no-op for the other rules."""
        with self._lock, path_lock(self.path):
            data = self._read()
            cur = data["entries"].get(eid) or {}
            if cur.get("approval") != "every_use":
                return
            once = cur.get("once", [])
            plain = self._once_key(project, member, None)
            keys = ([plain, self._once_key(project, member, True), self._once_key(project, member, False)]
                    if write is None else [self._once_key(project, member, write), plain])
            key = next((k for k in keys if k in once), None)
            if key is None:
                raise NeedsApproval(f"Each use of {cur.get('platform', eid)} needs the owner's approval.")
            once.remove(key)
            self._write(data)

    def grant(self, eid: str, member: str, project: str, write: bool | None = None, rule: str | None = None,
              mode: str | None = None) -> None:
        """The owner approved a use: first_use → allowed from now on; every_use → one use of that access (read/act).
        `rule`/`mode` are the entry's approval rule and access when the request was filed: if either changed since,
        nothing is granted (an approval asked under one rule never becomes a grant under another)."""
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].get(eid)
            if not e:
                return
            now_rule, now_mode = e.get("approval", "first_use"), e.get("mode", "read")
            if (rule is not None and rule != now_rule) or (mode is not None and mode != now_mode):
                raise VaultError(f"{e.get('platform', eid)}'s approval rule or access changed since this was asked "
                                 f"(was {rule or now_rule}/{mode or now_mode}, now {now_rule}/{now_mode}) — nothing "
                                 "was granted. Reject it; a new request is filed under the current rule.")
            key = f"{project}:{member}"
            if e.get("approval") == "every_use":
                key = self._once_key(project, member, write)
            bucket = "once" if e.get("approval") == "every_use" else "approved"
            if key not in e.setdefault(bucket, []) or bucket == "once":
                e[bucket].append(key)
            self._write(data)

    def note_use(self, eid: str) -> None:
        with self._lock, path_lock(self.path):
            data = self._read()
            e = data["entries"].get(eid)
            if e:
                e["uses"] = int(e.get("uses", 0)) + 1
                e["last_used"] = int(time.time())
                self._write(data)
