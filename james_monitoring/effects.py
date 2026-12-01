"""Execution journal for outward effects that run without an approval of their own.

Approved requests carry their execution record in the ask (asks.py). Green/yellow actions that reach outside
Foundry — a non-GET API call, a browser click/type/submit, a post to a room that Telegram/Slack delivers, closing
a pull request when its merge is rejected — are recorded here instead: `started` is written before the effect,
`succeeded`/`not_executed` after it, `uncertain` when it raised or was cancelled.

An uncertain (or interrupted `started`) record is never retried: an identical effect is refused until the owner
reconciles the recovery request filed for it (Approvals → Execution recovery). The journal is runtime data in
`.jm/effects.json` (not committed), bounded: unresolved records are always kept, resolved ones only the latest
KEEP. It is local, single-host bookkeeping, not a distributed exactly-once guarantee.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from .fileio import atomic_write, path_lock
from .util import now

KEEP = 200                                   # resolved records kept (unresolved ones are never dropped)
OPEN = ("started", "uncertain")
FINISHED = ("succeeded", "not_executed", "uncertain")


class EffectHeld(Exception):
    """An identical effect has an unresolved record: the owner reconciles it first; nothing is retried."""

    def __init__(self, rec: dict):
        self.rec = rec
        ref = rec.get("ask") or rec.get("id")
        super().__init__(f"an identical earlier attempt ({ref}) has an unknown outcome — the owner must check it "
                         "in Approvals → Execution recovery before it can run again; nothing was done")


def fingerprint(kind: str, who: str, data) -> str:
    return hashlib.sha256(json.dumps([kind, who, data], sort_keys=True, ensure_ascii=False, default=str)
                          .encode()).hexdigest()


def _pid_alive(pid) -> bool:
    try:
        os.kill(int(pid), 0)
    except (OSError, ValueError, TypeError):
        return False
    return True


class EffectJournal:
    def __init__(self, root: Path, tz: str):
        self.path = Path(root) / ".jm" / "effects.json"
        self.tz = tz

    def _read(self) -> dict:
        try:
            data = json.loads(self.path.read_text())
        except (FileNotFoundError, ValueError):
            data = {}
        if not isinstance(data, dict) or not isinstance(data.get("entries"), dict):
            data = {"seq": int(data.get("seq") or 0) if isinstance(data, dict) else 0, "entries": {}}
        return data

    def _update(self, fn):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with path_lock(self.path):
            data = self._read()
            out = fn(data)
            done = sorted((r for r in data["entries"].values() if r.get("status") not in OPEN),
                          key=lambda r: int(r.get("seq") or 0))
            for r in done[:-KEEP] if len(done) > KEEP else []:
                data["entries"].pop(r["id"], None)
            atomic_write(self.path, json.dumps(data, indent=1, ensure_ascii=False), mode=0o600)
            return out

    def _stamp(self) -> str:
        return now(self.tz).isoformat(timespec="seconds")

    def start(self, *, kind: str, who: str, summary: str, fp: str, target: str = "", task: str = "",
              project: str = "", boot: str = "") -> dict:
        """Persist intent before the effect. Refuses (EffectHeld) while an identical one is unresolved."""
        def go(data):
            for r in data["entries"].values():
                if r.get("fingerprint") == fp and r.get("status") in OPEN:
                    raise EffectHeld(dict(r))
            data["seq"] = int(data.get("seq") or 0) + 1
            rec = {"id": f"EFX-{data['seq']:04d}", "seq": data["seq"], "kind": kind, "who": who,
                   "summary": summary[:300], "target": target[:300], "task": task, "project": project,
                   "fingerprint": fp, "status": "started", "started_at": self._stamp(), "boot": boot,
                   "pid": os.getpid()}
            data["entries"][rec["id"]] = rec
            return dict(rec)
        return self._update(go)

    def finish(self, eid: str, status: str, error_type: str = "") -> dict:
        if status not in FINISHED:
            raise ValueError("invalid effect outcome")

        def go(data):
            rec = data["entries"].get(eid)
            if not rec or rec.get("status") != "started":
                raise ValueError(f"{eid} has no active attempt to finish")
            rec.update(status=status, finished_at=self._stamp())
            if error_type:
                rec["error_type"] = error_type        # the exception's type only, never provider text
            return dict(rec)
        return self._update(go)

    def link(self, eid: str, ask_id: str) -> None:
        def go(data):
            if eid in data["entries"]:
                data["entries"][eid]["ask"] = ask_id
        self._update(go)

    def resolve(self, eid: str, outcome: str, by: str) -> dict | None:
        """The owner reconciled its recovery request: record the verified outcome. Never executes anything."""
        def go(data):
            rec = data["entries"].get(eid)
            if not rec or rec.get("status") not in OPEN:
                return None
            rec.update(status="reconciled", outcome=outcome, reconciled_by=by, reconciled_at=self._stamp())
            return dict(rec)
        return self._update(go)

    def get(self, eid: str) -> dict | None:
        rec = self._read()["entries"].get(eid)
        return dict(rec) if rec else None

    def all(self) -> list[dict]:
        return sorted((dict(r) for r in self._read()["entries"].values()), key=lambda r: int(r.get("seq") or 0))

    def unresolved(self) -> list[dict]:
        return [r for r in self.all() if r.get("status") in OPEN]

    def interrupted(self, boot: str) -> list[dict]:
        """`started` records a previous run left behind (its process is gone): their outcome is unknown."""
        return [r for r in self.all() if r.get("status") == "started" and r.get("boot") != boot
                and (r.get("pid") == os.getpid() or not _pid_alive(r.get("pid")))]

    def mark_interrupted(self, eid: str) -> dict | None:
        def go(data):
            rec = data["entries"].get(eid)
            if not rec or rec.get("status") != "started":
                return None
            rec.update(status="uncertain", finished_at=self._stamp(), error_type="Interrupted")
            return dict(rec)
        return self._update(go)
