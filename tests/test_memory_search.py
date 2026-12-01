"""Scoped memory search (.jm/memory.db), the recall action, automatic retrieval and weekly consolidation."""
import json
import sqlite3
from datetime import date

from james_monitoring import memory
from james_monitoring import memory_index as mi


def _company(tmp_path, monkeypatch, assistant=False):
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.server import App
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.scheduler.due_jobs", lambda cfg, state, at: [])
    app = App(tmp_path / "c", telegram=False)
    app.base.mkdir(parents=True)
    app.load()
    app.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    app.admin.add(name="Riya", role="Engineer", token="")
    app.admin.add(name="Omar", role="Designer", token="")
    if assistant:
        raw = app.raw()
        raw["team"].append({"id": "pa", "name": "Pat", "role": "Personal assistant", "assistant": True})
        app.save_raw(raw)
    app.load()
    app.project_save({"name": "Alpha", "members": ["riya"]})
    app.project_save({"name": "Beta", "members": ["riya", "omar"]})
    app.load()
    app.rt.llm = shared
    app.fake = shared
    return app


def _seed(rt):
    from james_monitoring.memory import remember_for_project
    rt.ws.remember("riya", "Riya prefers pytest fixtures over unittest")
    rt.ws.remember("omar", "Omar secret palette is teal zebra")
    remember_for_project(rt.ws, "riya", "alpha", "Alpha client invoices go to zephyrbilling")
    remember_for_project(rt.ws, "riya", "beta", "Beta client uses quokkapay checkout")
    rt.ws.write("decisions/2026-11-01-hosting.md", "# Hosting\nWe host everything on hetzner servers.\n")
    rt.chat.append("p-alpha", "maria", "Alpha launch date is the walrus milestone")
    rt.chat.append("p-beta", "maria", "Beta kickoff mentions the walrus milestone too")
    rt.chat.append("team", "maria", "Company offsite in lisbon")


def _refs(hits):
    return [h["ref"] for h in hits]


def test_scopes_isolate_agents_and_projects(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        _seed(rt)
        riya, omar = rt.cfg.member("riya"), rt.cfg.member("omar")
        root, cfg = rt.ws.root, rt.cfg
        assert mi.recall(root, cfg, riya, "pytest fixtures")                # own memory
        assert not mi.recall(root, cfg, omar, "pytest fixtures")            # never another agent's memory
        assert not mi.recall(root, cfg, riya, "teal zebra palette")
        assert mi.recall(root, cfg, omar, "hetzner")                        # company decisions: everyone
        # on project beta, nothing from alpha — per-project memory nor the alpha room
        on_beta = _refs(mi.recall(root, cfg, riya, "walrus milestone zephyrbilling", "beta"))
        assert any("p-beta" in r for r in on_beta) and not any("alpha" in r for r in on_beta)
        assert mi.recall(root, cfg, riya, "quokkapay", "beta")
        assert not mi.recall(root, cfg, riya, "zephyrbilling", "beta")
        assert mi.recall(root, cfg, riya, "zephyrbilling", "alpha")
        # omar isn't on alpha: neither its room nor riya's alpha memory, even when he names the project
        assert not mi.recall(root, cfg, omar, "walrus zephyrbilling", "alpha")
        assert all("alpha" not in r for r in _refs(mi.recall(root, cfg, omar, "walrus milestone")))
    finally:
        app.close()


def test_personal_assistant_material_is_private(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch, assistant=True)
    rt = app.rt
    try:
        _seed(rt)
        rt.ws.remember("pa", "Maria dentist appointment at narwhal clinic")
        rt.chat.append("pa", "maria", "Book the narwhal clinic for Tuesday")
        rt.tasks.create(title="Renew narwhal passport", owner="pa", created_by="maria")
        pa, riya, mgr = rt.cfg.member("pa"), rt.cfg.member("riya"), rt.cfg.monitor
        assert len(mi.recall(rt.ws.root, rt.cfg, pa, "narwhal", k=10)) == 3
        for m in (riya, mgr):                                               # not even the manager
            assert mi.recall(rt.ws.root, rt.cfg, m, "narwhal", k=10) == []
    finally:
        app.close()


def test_index_is_incremental_and_rebuilt_when_corrupt(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        _seed(rt)
        idx = mi.MemoryIndex(rt.ws.root, rt.cfg)
        assert idx.sync() > 0
        assert idx.sync() == 0                                              # nothing changed: nothing re-read
        rt.chat.append("team", "maria", "Pinguino budget approved")
        assert idx.sync() == 1                                              # only the room that grew
        riya = rt.cfg.member("riya")
        assert mi.recall(rt.ws.root, rt.cfg, riya, "pinguino")
        con = sqlite3.connect(str(idx.path))
        n_team = con.execute("SELECT count(*) FROM chunks WHERE source='chat:team'").fetchone()[0]
        con.close()
        assert n_team == len(rt.chat.since("team", -1, 1000))               # appended, not duplicated
        rt.ws.remember("riya", "Riya learned about capybara caching")
        assert idx.sync() == 1 and mi.recall(rt.ws.root, rt.cfg, riya, "capybara")
        idx.path.write_bytes(b"this is not a database" * 100)               # corrupt → rebuilt from the files
        assert mi.recall(rt.ws.root, rt.cfg, riya, "capybara")
        (rt.ws.root / "decisions/2026-11-01-hosting.md").unlink()           # deleted source leaves the index
        assert not mi.recall(rt.ws.root, rt.cfg, riya, "hetzner")
    finally:
        app.close()


def test_token_scan_fallback_without_fts5(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    real = mi.MemoryIndex._connect

    def no_fts(self):
        """A SQLite build without FTS5: the database starts as plain tables (what _connect falls back to)."""
        if not self.path.exists():
            self.path.parent.mkdir(parents=True, exist_ok=True)
            c = sqlite3.connect(str(self.path))
            c.execute("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)")
            c.execute("CREATE TABLE chunks (text TEXT, source TEXT, scope TEXT, ref TEXT, ts REAL)")
            c.execute("INSERT INTO meta VALUES ('fts','0')")
            c.execute("INSERT INTO meta VALUES ('version',?)", (str(mi.SCHEMA_VERSION),))
            c.commit()
            c.close()
        return real(self)
    monkeypatch.setattr(mi.MemoryIndex, "_connect", no_fts)
    try:
        (rt.ws.root / ".jm" / "memory.db").unlink(missing_ok=True)
        _seed(rt)
        riya = rt.cfg.member("riya")
        assert mi.recall(rt.ws.root, rt.cfg, riya, "quokkapay", "beta")
        assert not mi.recall(rt.ws.root, rt.cfg, riya, "quokkapay", "alpha")
        idx = mi.MemoryIndex(rt.ws.root, rt.cfg)
        idx._open().close()
        assert idx.fts is False
    finally:
        app.close()


def test_recall_action_runs_inline_and_stays_in_project(tmp_path, monkeypatch):
    from james_monitoring.runtime import Event
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        _seed(rt)
        app.fake.push({"reply": "", "actions": [{"type": "recall", "query": "checkout provider"},
                                                {"type": "recall", "query": "invoices", "project": "alpha"}]})
        app.fake.push({"reply": "Beta uses quokkapay.", "actions": []})
        out = app.submit(rt.dispatch("riya", Event("dm", "which checkout?", sender="maria", project="beta")),
                         timeout=30)
        assert "quokkapay" in out
        fed = app.fake.calls[-1][1][-1]["content"]                       # what the model saw after recalling
        assert "Memory search results" in fed and "quokkapay" in fed
        assert "zephyrbilling" not in fed and "other projects' memory is not available" in fed
        # recall is internal: the turn isn't tainted, so remember still works afterwards
        app.fake.push({"reply": "", "actions": [{"type": "recall", "query": "pytest"}]})
        app.fake.push({"reply": "ok", "actions": [{"type": "remember", "note": "Use fixtures everywhere"}]})
        out = app.submit(rt.dispatch("riya", Event("dm", "noted?", sender="maria")), timeout=30)
        assert "not saved" not in out and "Use fixtures everywhere" in rt.ws.read("team/riya/memory.md")
        audit = "".join(p.read_text() for p in rt.audit.dir.glob("*.jsonl"))
        assert '"recall"' in audit
    finally:
        app.close()


def test_auto_retrieval_is_scoped_and_within_budget(tmp_path, monkeypatch):
    from james_monitoring.runtime import Event
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        _seed(rt)
        riya = rt.cfg.member("riya")
        ctx, _, _ = rt._budgeted_context(riya, Event("dm", "what about quokkapay and zephyrbilling?",
                                                     sender="maria", project="beta"))
        assert "## Relevant memory" in ctx and "quokkapay" in ctx and "zephyrbilling" not in ctx
        # the lowest priority: with a tiny budget it's the first section cut, and the total still fits
        for i in range(200):
            rt.tasks.create(title=f"Backlog quokkapay item {i} with a long descriptive title", owner="riya",
                            created_by="maria", project="beta")
        monkeypatch.setattr(memory, "prompt_budget", lambda conf: 3000)
        ctx, charter, mem_text = rt._budgeted_context(riya, Event("dm", "quokkapay?", sender="maria",
                                                                  project="beta"))
        assert memory.tokens(ctx + charter + mem_text) <= 3000
        assert "## Relevant memory" not in ctx
    finally:
        app.close()


# -- consolidation ---------------------------------------------------------------------------------------
def test_verify_merge_rejects_new_facts():
    src = ["Client wants Stripe checkout", "Stripe checkout for the client, budget 1200"]
    assert memory.verify_merge("Client wants Stripe checkout, budget 1200", src)
    assert not memory.verify_merge("Client wants Stripe checkout, budget 5000", src)       # new number
    assert not memory.verify_merge("Client wants PayPal checkout", src)                    # new word/fact
    assert not memory.verify_merge("", src)


def test_plan_consolidation_merges_supersedes_and_marks_conflicts():
    lines = ["- 2026-11-01 — Deploys go out on Fridays",
             "- 2026-11-03 — Deploys go out on Fridays after QA",
             "- 2026-11-02 — The client logo is blue",
             "- 2026-11-20 — The client logo is green now",
             "- 2026-11-05 — Standup is at 9",
             "- Standup is at 10",
             "- 2026-11-06 — Unrelated note"]
    entries = [memory._parse_entry(x) for x in lines]
    proposal = {"merges": [{"lines": [1, 2], "text": "Deploys go out on Fridays after QA"},
                           {"lines": [7, 3], "text": "Invented 999"}],
                "conflicts": [{"lines": [3, 4], "newer": 4}, {"lines": [5, 6], "newer": 6}]}
    new, rep = memory.plan_consolidation(entries, proposal)
    assert rep["merged"] == 1 and rep["superseded"] == 1 and rep["rejected"] == 1 and len(rep["conflicts"]) == 1
    assert "- 2026-11-03 — Deploys go out on Fridays after QA" in new and lines[0] not in new
    assert lines[3] in new and lines[2] not in new                     # dated newer line wins
    assert "- 2026-11-05 — [conflict] Standup is at 9" in new          # undated "newer": both kept, marked
    assert "- [conflict] Standup is at 10" in new
    assert lines[6] in new


def test_weekly_consolidation_backs_up_audits_and_notifies(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        rt.ws.remember("riya", "Never deploy on Friday", pinned=True)
        notes = ["Deploys go out on Fridays", "Deploys go out on Fridays after QA", "The client logo is blue",
                 "The client logo is green", "Standup is at 9", "Standup is at 10", "Unrelated note"]
        for n in notes:
            rt.ws.remember("riya", n)
        app.fake.push({"merges": [{"lines": [1, 2], "text": "Deploys go out on Fridays after QA"},
                                  {"lines": [5, 7], "text": "Standup at 11 always"}],
                       "conflicts": [{"lines": [3, 4], "newer": 4, "why": "colour changed"}]})
        r = app.submit(memory.consolidate_file(rt, rt.cfg.member("riya"), "team/riya/memory.md", "memory",
                                               today=date(2026, 12, 1)), timeout=30)
        assert r["merged"] == 1 and r["rejected"] == 1 and len(r["conflicts"]) == 1   # same-day dates: kept both
        text = rt.ws.read("team/riya/memory.md")
        assert "Never deploy on Friday" in text                                       # corrections untouched
        assert text.count("Deploys go out on Fridays") == 1 and "[conflict] The client logo is blue" in text
        assert "Standup at 11" not in text and "Standup is at 9" in text
        backup = rt.ws.root / ".jm" / "memory-backup" / "riya-2026-12-01.md"
        assert backup.exists() and "Deploys go out on Fridays\n" in backup.read_text()
        mgr_room = rt.bus.owner_room_for(rt.cfg.monitor.id)                           # owner-visible note
        assert any("contradict" in m["text"] for m in rt.chat.recent(mgr_room, 5))
        audit = "".join(p.read_text() for p in rt.audit.dir.glob("*.jsonl"))
        assert "memory consolidated" in audit
        # weekly: not due again tomorrow; due after a week
        st = rt.ws.state()
        assert not memory._consolidation_due(st, "team/riya/memory.md", date(2026, 12, 2))
        assert memory._consolidation_due(st, "team/riya/memory.md", date(2026, 12, 8))
    finally:
        app.close()


def test_consolidation_respects_budget_changes_and_project_files(tmp_path, monkeypatch):
    app = _company(tmp_path, monkeypatch)
    rt = app.rt
    try:
        for i in range(7):
            memory.remember_for_project(rt.ws, "riya", "beta", f"Beta note number {i} about quokkapay")
        rel = memory.project_memory_path("riya", "beta")
        mgr = rt.cfg.monitor
        rt._add_usage(mgr.id, rt.cfg.daily_tokens_per_agent, "fake")                 # over budget: no call
        calls = len(app.fake.calls)
        assert app.submit(memory.consolidate_memories(rt), timeout=30) == []
        assert len(app.fake.calls) == calls
        monkeypatch.setattr(rt, "_usage_today", lambda mid: 0)
        app.fake.push({"merges": [{"lines": [1, 2], "text": "Beta note number 1 about quokkapay"}]})
        out = app.submit(memory.consolidate_memories(rt), timeout=30)
        assert any(rel in x for x in out)
        lines = [x for x in rt.ws.read(rel).splitlines() if x.startswith("- ")]
        assert len(lines) == 6 and "[merged] Beta note number 1 about quokkapay" in lines[0]
        assert list((rt.ws.root / ".jm" / "memory-backup").glob("riya-beta-*.md"))
        # the file changed while the model was thinking: nothing is written
        for i in range(7):
            rt.ws.remember("omar", f"Omar note {i}")

        def racing(system, msgs):
            rt.ws.remember("omar", "a brand new note")
            from james_monitoring.llm import LLMResult
            return LLMResult(text=json.dumps({"merges": [{"lines": [1, 2], "text": "Omar note 1"}]}),
                             input_tokens=1, output_tokens=1)
        monkeypatch.setattr(app.fake, "complete", racing)
        r = app.submit(memory.consolidate_file(rt, rt.cfg.member("omar"), "team/omar/memory.md", "memory"),
                       timeout=30)
        assert r["ok"] is False and "Omar note 0" in rt.ws.read("team/omar/memory.md")
    finally:
        app.close()


def test_project_turn_leaves_out_general_rooms():
    """On a project turn, All hands / 1:1s (which may mention other clients) aren't retrievable."""
    from types import SimpleNamespace as N

    from james_monitoring.memory_index import scopes_for
    m = N(id="riya", monitor=False, assistant=False, projects=["shop", "blog"])
    cfg = N(assistants=[], workers=[m], projects={"shop": None, "blog": None})
    assert "room:team" in scopes_for(cfg, m) and "project:blog" in scopes_for(cfg, m)
    on_shop = scopes_for(cfg, m, "shop")
    assert "project:shop" in on_shop and "project:blog" not in on_shop
    assert not any(s.startswith("room:") for s in on_shop)
