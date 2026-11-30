"""Long-running context: prompt budgets, verified rolling summaries, per-project memory."""
from types import SimpleNamespace

from james_monitoring import memory


def test_budget_by_model():
    assert memory.prompt_budget(SimpleNamespace(provider="ollama")) == int(8192 * 0.7)
    assert memory.prompt_budget(SimpleNamespace(provider="claude-code")) == memory.MAX_PROMPT_TOKENS
    assert memory.window_for(SimpleNamespace(provider="ollama", context_tokens=32768)) == 32768


def test_fit_trims_least_important_first_and_keeps_tail():
    persona = "P" * 400                      # 100 tokens, most important
    board = "\n".join(f"T-{i} task" for i in range(400))
    chat = "old " * 2000 + "NEWEST"
    kept, cut = memory.fit([("persona", persona, 0), ("board", board, 2), ("chat", chat, 3)], budget=900)
    names = [n for n, _ in kept]
    assert names[0] == "persona" and dict(kept)["persona"] == persona
    assert "chat" in cut
    if "chat" in names:
        assert dict(kept)["chat"].endswith("NEWEST")               # newest material survives the trim
    assert sum(memory.tokens(t) for _, t in kept) <= 900 + 10
    assert memory.fit([("a", "x", 0)], 100) == ([("a", "x")], [])


def test_summary_verification_drops_invented_facts():
    msgs = [{"i": 10, "text": "We agreed to ship T-007 on 2026-12-05"}, {"i": 11, "text": "Budget is 1200"}]
    text = ("## Decisions\n- Ship T-007 on 2026-12-05 [msg:10]\n- Budget 1200 [msg:11]\n"
            "- Budget 5000 [msg:11]\n- Hired Bob [msg:99]\n## Open questions\n- Which host?")
    out = memory.verify_summary(text, msgs)
    assert "T-007" in out and "1200" in out
    assert "5000" not in out and "msg:99" not in out and "Which host?" in out


def test_summaries_and_project_memory(tmp_path):
    s = memory.Summaries(tmp_path)
    assert s.get("team")["upto"] == -1
    s.put("team", 40, "## Focus\n- launch")
    s.put("team", 30, "older")                                        # never goes backwards
    assert s.get("team")["text"].startswith("## Focus") and s.get("team")["version"] == 1

    class WS:
        files = {}

        def append(self, p, line):
            self.files[p] = self.files.get(p, "") + line + "\n"

        def read(self, p):
            return self.files[p]
    ws = WS()
    memory.remember_for_project(ws, "riya", "Shop", "Client prefers Stripe")
    memory.remember_for_project(ws, "riya", "blog", "Uses Ghost")
    assert "Stripe" in memory.project_memory(ws, "riya", "shop")
    assert "Ghost" not in memory.project_memory(ws, "riya", "shop")    # facts stay with their project


def test_runtime_budgets_prompt_and_folds_summaries(tmp_path, monkeypatch):
    from james_monitoring.llm.fake import FakeLLM
    from james_monitoring.runtime import Event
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
    app.load()
    app.rt.llm = shared
    app.project_save({"name": "Shop", "members": ["riya"]})
    rt = app.rt
    try:
        # a huge board must not crowd out the persona: budget for an 8k local model
        for i in range(300):
            rt.tasks.create(title=f"Backlog item number {i} with a long descriptive title", owner="riya",
                            created_by="maria", project="shop")
        monkeypatch.setattr(memory, "prompt_budget", lambda conf: 3000)
        ev = Event("dm", "status?", sender="maria", project="shop")
        context, charter, mem_text = rt._budgeted_context(rt.cfg.member("riya"), ev)
        assert memory.tokens(context + charter + mem_text) <= 3000
        # remember on a project goes to that project's memory and comes back only there
        shared.push({"reply": "Noted.", "actions": [{"type": "remember", "note": "Client wants Stripe checkout"}]})
        app.submit(rt.dispatch("riya", ev), timeout=30)
        assert "Stripe" in memory.project_memory(rt.ws, "riya", "shop")
        assert "Stripe" not in rt.ws.memory("riya")
        # 40 messages in the room → fold the old ones into a verified summary
        for i in range(40):
            rt.chat.append("team", "maria", f"Decision {i}: ship T-00{i % 9 + 1}")
        shared.push({"summary": "## Decisions\n- Decision 3: ship T-004 [msg:3]\n- Invented 9999 [msg:2]"})
        assert app.submit(memory.summarize_room(rt, "team", rt.cfg.monitor), timeout=30)
        s = memory.Summaries(rt.ws.root).get("team")
        assert "T-004" in s["text"] and "9999" not in s["text"] and s["upto"] >= 20
    finally:
        app.close()
