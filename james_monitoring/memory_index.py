"""Scoped memory search: one SQLite index (`.jm/memory.db`) over what the team remembers.

Indexed: each agent's memory (`team/<id>/memory.md`) and per-project memory (`team/<id>/projects/<pid>.md`), the
charter and decisions, project briefs (`projects/<pid>/`, `docs/<pid>/` and the project's description), task titles
and outputs, rolling room summaries and chat messages. Uses SQLite FTS5 (bm25 ranking) when the Python build has it,
otherwise a plain table with a simple token scan.

Updates are incremental: files are re-read only when their (mtime, size) changed, chat logs are read from the byte
offset reached last time. A missing or corrupt database is rebuilt from the files (it is only an index — the files
stay the source of truth).

Every row carries a scope, and a reader only ever queries the scopes it may see (`scopes_for`):
    agent:<id>              that agent's own memory — nobody else's
    agentproj:<id>:<pid>    that agent's memory about one project
    company                 charter + decisions + tasks with no project
    project:<pid>           brief, project docs, project tasks, the project's room + summary
    room:<room>             a non-project room (All hands, a 1:1, the backchannel)
On a project turn only that project's scopes are open (client A never leaks into client B). The personal
assistant's memory, 1:1 room and personal tasks are readable by the assistant alone.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import sqlite3
import threading
import time
from pathlib import Path

from .mdoc import MDoc

log = logging.getLogger("jm.memory_index")

SCHEMA_VERSION = 1
CHUNK_CHARS = 800
_LOCKS: dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()
STOP = {"the", "and", "for", "with", "that", "this", "what", "from", "have", "are", "was", "were", "you", "your",
        "our", "can", "will", "about", "into", "when", "how", "why", "who", "which", "but", "not", "all", "any",
        "its", "his", "her", "they", "them", "then", "than", "there", "here", "just", "did", "does", "do", "is",
        "it", "of", "on", "in", "to", "a", "an", "or", "be", "at", "by", "as", "we", "i", "me", "my", "please"}


def _lock(path: Path) -> threading.Lock:
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(str(path), threading.Lock())


def _safe_pid(pid: str) -> str:
    return re.sub(r"[^a-z0-9_-]", "_", str(pid).lower())


def terms(q: str) -> list[str]:
    seen = []
    for t in re.findall(r"[\w-]+", (q or "").lower()):
        t = t.strip("-_")
        if len(t) >= 2 and t not in STOP and t not in seen:
            seen.append(t)
    return seen[:16]


def _chunks(text: str, size: int = CHUNK_CHARS) -> list[str]:
    """Paragraph-sized pieces (whole paragraphs where possible)."""
    out, cur = [], ""
    for para in re.split(r"\n\s*\n", text or ""):
        para = para.strip()
        if not para:
            continue
        while len(para) > size:
            out.append(para[:size])
            para = para[size:]
        if cur and len(cur) + len(para) + 2 > size:
            out.append(cur)
            cur = ""
        cur = (cur + "\n\n" + para) if cur else para
    if cur:
        out.append(cur)
    return out


# -- who may read what -------------------------------------------------------------------------------
def visible_rooms(cfg, m) -> list[str]:
    """Non-project rooms this member sees (same as its prompt's room glance). Assistants' 1:1s stay theirs."""
    assistants = {a.id for a in cfg.assistants}
    if m.monitor and not m.assistant:
        rooms = ["team", "backchannel"] + [x.id for x in cfg.workers if x.id != m.id] + [m.id]
    else:
        rooms = [m.id, "team"]
    return [r for r in dict.fromkeys(rooms) if r not in assistants or r == m.id]


def member_projects(cfg, m) -> list[str]:
    if m.assistant:
        return []
    return [p for p in cfg.projects if m.monitor or p in m.projects]


def scopes_for(cfg, m, project: str = "") -> set[str]:
    """The scopes `m` may retrieve from. With `project`, only that project (if `m` is on it) — never another."""
    mine = member_projects(cfg, m)
    projects = ([project] if project in mine else []) if project else mine
    out = {f"agent:{m.id}", "company"}
    if not project:   # on a project turn, general rooms (All hands, 1:1s) may discuss other clients: left out
        out |= {f"room:{r}" for r in visible_rooms(cfg, m)}
    for p in projects:
        out |= {f"project:{p}", f"agentproj:{m.id}:{p}"}
    return out


# -- the index ---------------------------------------------------------------------------------------------
class MemoryIndex:
    def __init__(self, root: Path, cfg, tasks=None):
        self.root = Path(root)
        self.cfg = cfg
        self.path = self.root / ".jm" / "memory.db"
        self.fts = True
        self.tasks = tasks          # a TaskStore: reuse its parse cache instead of parsing task files again

    # connection / schema
    def _connect(self) -> sqlite3.Connection:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(self.path), timeout=10)
        con.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
        con.execute("CREATE TABLE IF NOT EXISTS sources (source TEXT PRIMARY KEY, sig TEXT)")
        row = con.execute("SELECT v FROM meta WHERE k='fts'").fetchone()
        if row is None:
            try:
                con.execute("CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(text, source UNINDEXED, "
                            "scope UNINDEXED, ref UNINDEXED, ts UNINDEXED, tokenize='unicode61')")
                fts = "1"
            except sqlite3.OperationalError:            # no FTS5 in this SQLite build: plain table + token scan
                con.execute("CREATE TABLE IF NOT EXISTS chunks (text TEXT, source TEXT, scope TEXT, ref TEXT, "
                            "ts REAL)")
                fts = "0"
            con.execute("CREATE INDEX IF NOT EXISTS sources_i ON sources(source)")
            con.execute("INSERT OR REPLACE INTO meta VALUES ('fts', ?)", (fts,))
            con.execute("INSERT OR REPLACE INTO meta VALUES ('version', ?)", (str(SCHEMA_VERSION),))
            con.commit()
        self.fts = (con.execute("SELECT v FROM meta WHERE k='fts'").fetchone() or ["0"])[0] == "1"
        return con

    def _open(self) -> sqlite3.Connection:
        """Open (and sanity-check) the database; a corrupt or outdated one is deleted and rebuilt."""
        for attempt in range(2):
            try:
                con = self._connect()
                ver = con.execute("SELECT v FROM meta WHERE k='version'").fetchone()
                fp = con.execute("SELECT v FROM meta WHERE k='config'").fetchone()
                if (ver and ver[0] != str(SCHEMA_VERSION)) or (fp and fp[0] != self._config_fp()):
                    con.close()                          # scopes depend on the team/project setup: start over
                    raise sqlite3.DatabaseError("stale index")
                con.execute("SELECT count(*) FROM chunks").fetchone()
                return con
            except sqlite3.DatabaseError as e:
                if attempt:
                    raise
                log.info("memory index rebuilt (%s)", e)
                for suffix in ("", "-wal", "-shm", "-journal"):
                    Path(str(self.path) + suffix).unlink(missing_ok=True)
        raise sqlite3.DatabaseError("unreachable")

    def _config_fp(self) -> str:
        cfg = self.cfg
        key = json.dumps({"assistants": sorted(a.id for a in cfg.assistants), "projects": sorted(cfg.projects),
                          "team": sorted(m.id for m in cfg.team)})
        return hashlib.sha1(key.encode()).hexdigest()[:16]

    # what to index
    def _files(self) -> dict[str, tuple[Path, str, str]]:
        """source → (path, scope, kind) for every markdown source on disk."""
        out: dict[str, tuple[Path, str, str]] = {}
        root = self.root
        by_safe = {_safe_pid(p): p for p in self.cfg.projects}
        for m in self.cfg.team:
            p = root / "team" / m.id / "memory.md"
            if p.exists():
                out[f"file:team/{m.id}/memory.md"] = (p, f"agent:{m.id}", "memory")
            pdir = root / "team" / m.id / "projects"
            for f in sorted(pdir.glob("*.md")) if pdir.exists() else []:
                pid = by_safe.get(f.stem, f.stem)
                out[f"file:{f.relative_to(root)}"] = (f, f"agentproj:{m.id}:{pid}", "project memory")
        charter = root / "team" / "charter.md"
        if charter.exists():
            out["file:team/charter.md"] = (charter, "company", "charter")
        for f in sorted((root / "decisions").rglob("*.md")) if (root / "decisions").exists() else []:
            out[f"file:{f.relative_to(root)}"] = (f, "company", "decision")
        for pid in self.cfg.projects:
            for base in (root / "projects" / pid, root / "docs" / pid):
                for f in sorted(base.rglob("*.md")) if base.exists() else []:
                    out[f"file:{f.relative_to(root)}"] = (f, f"project:{pid}", "project doc")
        tdir = root / "tasks"
        for f in sorted(tdir.glob("T-*.md")) if tdir.exists() else []:
            out[f"task:{f.relative_to(root)}"] = (f, "", "task")       # scope from the task's own fields
        sdir = root / ".jm" / "summaries"
        for f in sorted(sdir.glob("*.json")) if sdir.exists() else []:
            out[f"summary:{f.stem}"] = (f, self._room_scope(f.stem), "summary")
        return out

    def _room_scope(self, room: str) -> str:
        if room.startswith("p-") and room[2:] in self.cfg.projects:
            return f"project:{room[2:]}"
        return f"room:{room}"

    @staticmethod
    def _sig(p: Path) -> str:
        st = p.stat()
        return f"{st.st_mtime_ns}:{st.st_size}"

    def _rows_for(self, source: str, p: Path, scope: str, kind: str) -> list[tuple]:
        text = p.read_text(errors="replace")
        ts = p.stat().st_mtime
        rel = source.split(":", 1)[1]
        rows = []
        if kind in ("memory", "project memory"):
            for line in text.splitlines():
                line = line.strip()
                if line.startswith("- ") and len(line) > 3:
                    rows.append((line[2:][:CHUNK_CHARS], source, scope, f"{kind} {rel}", ts))
        elif kind == "task":
            doc = self.tasks._parsed(p)[1] if self.tasks is not None else MDoc.parse(text)
            meta = doc.meta
            owner, pid = str(meta.get("owner", "")), str(meta.get("project", "") or "")
            if owner in {a.id for a in self.cfg.assistants}:
                scope = f"agent:{owner}"                     # the assistant's personal tasks are private to it
            elif pid:
                scope = f"project:{pid}"
            else:
                scope = "company"
            secs = doc.sections
            body = "\n".join(f"{k}: {secs[k].strip()[:600]}" for k in ("Goal", "Output", "Description")
                             if secs.get(k, "").strip())
            tid = str(meta.get("id", p.stem))
            rows.append((f"{tid} {meta.get('title', '')} ({meta.get('status', '')}, {owner})\n{body}"[:1500],
                         source, scope, f"task {tid}", ts))
        elif kind == "summary":
            try:
                text = str(json.loads(text).get("text", ""))
            except ValueError:
                text = ""
            for c in _chunks(text):
                rows.append((c, source, scope, f"summary of {rel}", ts))
        else:
            for c in _chunks(text):
                rows.append((c, source, scope, f"{kind} {rel}", ts))
        return rows

    def _brief_rows(self) -> dict[str, tuple[str, list[tuple]]]:
        out = {}
        for pid, p in self.cfg.projects.items():
            text = "\n\n".join(x for x in (getattr(p, "description", "") or "",
                                           getattr(p, "instructions", "") or "") if x.strip())
            if not text.strip():
                continue
            sig = hashlib.sha1(text.encode()).hexdigest()[:16]
            out[f"brief:{pid}"] = (sig, [(c, f"brief:{pid}", f"project:{pid}", f"brief {pid}", 0.0)
                                         for c in _chunks(text)])
        return out

    def sync(self) -> int:
        """Bring the index up to date with the files. Returns the number of sources re-read."""
        with _lock(self.path):
            con = self._open()
            try:
                n = self._sync(con)
                con.commit()
                return n
            finally:
                con.close()

    def _replace(self, con, source: str, rows: list[tuple], sig: str) -> None:
        con.execute("DELETE FROM chunks WHERE source=?", (source,))
        if rows:
            con.executemany("INSERT INTO chunks (text, source, scope, ref, ts) VALUES (?,?,?,?,?)", rows)
        con.execute("INSERT OR REPLACE INTO sources VALUES (?,?)", (source, sig))

    def _sync(self, con) -> int:
        if con.execute("SELECT v FROM meta WHERE k='config'").fetchone() is None:
            con.execute("INSERT OR REPLACE INTO meta VALUES ('config', ?)", (self._config_fp(),))
        known = dict(con.execute("SELECT source, sig FROM sources").fetchall())
        seen: set[str] = set()
        changed = 0
        for source, (p, scope, kind) in self._files().items():
            seen.add(source)
            try:
                sig = self._sig(p)
                if known.get(source) == sig:
                    continue
                self._replace(con, source, self._rows_for(source, p, scope, kind), sig)
                changed += 1
            except (OSError, ValueError) as e:
                log.info("memory index skipped %s: %s", source, e)
        for source, (sig, rows) in self._brief_rows().items():
            seen.add(source)
            if known.get(source) != sig:
                self._replace(con, source, rows, sig)
                changed += 1
        changed += self._sync_chat(con, known, seen)
        for gone in set(known) - seen:
            con.execute("DELETE FROM chunks WHERE source=?", (gone,))
            con.execute("DELETE FROM sources WHERE source=?", (gone,))
            changed += 1
        return changed

    def _sync_chat(self, con, known: dict, seen: set) -> int:
        cdir = self.root / ".jm" / "chat"
        changed = 0
        for f in sorted(cdir.glob("*.jsonl")) if cdir.exists() else []:
            room = f.stem
            source = f"chat:{room}"
            seen.add(source)
            scope = self._room_scope(room)
            try:
                size = f.stat().st_size
                old = known.get(source)
                offset = int(old.split(":")[0]) if old else 0
                if size < offset:                       # replaced / truncated: index it again from the start
                    con.execute("DELETE FROM chunks WHERE source=?", (source,))
                    offset = 0
                if size == offset and old:
                    continue
                with f.open("rb") as fh:
                    fh.seek(offset)
                    chunk = fh.read(size - offset)
                end = chunk.rfind(b"\n") + 1            # only complete lines
                rows = []
                for line in chunk[:end].splitlines():
                    try:
                        msg = json.loads(line)
                    except ValueError:
                        continue
                    if msg.get("kind") == "internal" or not str(msg.get("text", "")).strip():
                        continue
                    rows.append((f"{msg.get('who', '')}: {str(msg.get('text', ''))[:CHUNK_CHARS]}", source, scope,
                                 f"msg {room}#{msg.get('i')}", float(msg.get("ts") or 0)))
                if rows:
                    con.executemany("INSERT INTO chunks (text, source, scope, ref, ts) VALUES (?,?,?,?,?)", rows)
                con.execute("INSERT OR REPLACE INTO sources VALUES (?,?)", (source, f"{offset + end}:chat"))
                changed += 1
            except OSError as e:
                log.info("memory index skipped %s: %s", source, e)
        return changed

    # querying
    def search(self, query: str, scopes: set[str], k: int = 5, exclude_refs: set[str] | None = None) -> list[dict]:
        """Top-k hits in the given scopes: [{ref, scope, text, ts}] — best first."""
        words = terms(query)
        if not words or not scopes:
            return []
        try:
            self.sync()
        except Exception:  # noqa: BLE001 — a broken index never blocks a reply
            log.exception("memory index sync failed")
        exclude_refs = exclude_refs or set()
        scopes_l = sorted(scopes)
        marks = ",".join("?" * len(scopes_l))
        with _lock(self.path):
            con = self._open()
            try:
                if self.fts:
                    match = " OR ".join('"' + w.replace('"', "") + '"' for w in words)
                    rows = con.execute(
                        f"SELECT text, scope, ref, ts FROM chunks WHERE chunks MATCH ? AND scope IN ({marks}) "
                        f"ORDER BY bm25(chunks) LIMIT ?", (match, *scopes_l, k * 4 + len(exclude_refs))).fetchall()
                else:
                    rows = con.execute(f"SELECT text, scope, ref, ts FROM chunks WHERE scope IN ({marks})",
                                       scopes_l).fetchall()
                    scored = []
                    for r in rows:
                        low = r[0].lower()
                        s = sum(1 for w in words if w in low)
                        if s:
                            scored.append((s, float(r[3] or 0), r))
                    scored.sort(key=lambda x: (-x[0], -x[1]))
                    rows = [r for _, _, r in scored[:k * 4 + len(exclude_refs)]]
            finally:
                con.close()
        out = []
        for text, scope, ref, ts in rows:
            if scope not in scopes or ref in exclude_refs:      # belt and braces: never outside the scopes
                continue
            out.append({"ref": ref, "scope": scope, "text": text, "ts": float(ts or 0)})
            if len(out) >= k:
                break
        return out


def snippet(text: str, query: str, width: int = 300) -> str:
    flat = " ".join(str(text).split())
    low = flat.lower()
    pos = min((low.find(t) for t in terms(query) if t in low), default=0)
    start = max(0, pos - width // 3)
    out = flat[start:start + width]
    return ("…" if start else "") + out + ("…" if start + width < len(flat) else "")


def recall(root: Path, cfg, m, query: str, project: str = "", k: int = 5,
           exclude_refs: set[str] | None = None, tasks=None) -> list[dict]:
    """What `m` may retrieve for `query` (on `project`, if given): [{ref, text}] with short snippets."""
    hits = MemoryIndex(root, cfg, tasks).search(query, scopes_for(cfg, m, project), k=k, exclude_refs=exclude_refs)
    return [{"ref": h["ref"], "text": snippet(h["text"], query),
             "when": time.strftime("%Y-%m-%d", time.localtime(h["ts"])) if h["ts"] else ""} for h in hits]


def format_hits(hits: list[dict]) -> str:
    return "\n".join(f"- [{h['ref']}{', ' + h['when'] if h.get('when') else ''}] {h['text']}" for h in hits)
