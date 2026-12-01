"""Outward green/yellow effects (no approval of their own) are journaled: started before, finished after,
uncertain on error — and an uncertain one is never retried until the owner reconciles it."""
import asyncio
import os

import pytest

from james_monitoring import effects as fx
from james_monitoring.effects import EffectHeld, EffectJournal
from james_monitoring.executor import ExecutorError
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.runtime import ConsoleBus, Event, Runtime
from james_monitoring.tools.web import ToolError


def external_bus(rt, posts, fail=None):
    async def post_group(from_id, text, reply_to=None):
        posts.append(text)
        if fail:
            raise fail
    rt.bus.post_group = post_group
    rt.bus.external = lambda room: True


def green(rt, action):
    rt.cfg.permissions[action] = "green"


async def test_external_post_is_journaled_and_succeeds(rt):
    posts = []
    external_bus(rt, posts)
    green(rt, "post_group")
    sofia = rt.cfg.member("sofia")
    await rt._apply(sofia, {"type": "post_group", "text": "launch is live"}, Event("dm", "x", sender=rt.owner_id))
    recs = rt.effects.all()
    assert posts == ["launch is live"]
    assert [(r["kind"], r["status"]) for r in recs] == [("post_group", "succeeded")]
    assert recs[0]["started_at"] and recs[0]["finished_at"] and recs[0]["boot"] == rt._boot
    # the same text again is fine once the first one is resolved
    await rt._apply(sofia, {"type": "post_group", "text": "launch is live"}, Event("dm", "x", sender=rt.owner_id))
    assert len(posts) == 2


async def test_console_only_post_is_not_journaled(rt):
    green(rt, "post_group")
    rt.bus.external = lambda room: False
    await rt._apply(rt.cfg.member("sofia"), {"type": "post_group", "text": "hi"}, Event("dm", "x", sender=rt.owner_id))
    assert rt.effects.all() == []


async def test_failed_external_post_is_uncertain_held_and_never_retried(rt):
    posts = []
    external_bus(rt, posts, fail=TimeoutError("provider-secret-diagnostic"))
    green(rt, "post_group")
    sofia = rt.cfg.member("sofia")
    task = rt.tasks.create(title="Announce", owner="sofia", created_by=rt.owner_id)
    a = {"type": "post_group", "text": "we shipped", "task": task.id}
    with pytest.raises(TimeoutError):
        await rt._apply(sofia, a, Event("dm", "x", sender=rt.owner_id))
    rec = rt.effects.all()[0]
    assert rec["status"] == "uncertain" and rec["error_type"] == "TimeoutError" and rec["ask"]
    ask = rt.asks.get(rec["ask"])
    assert ask.kind == "effect_recovery" and ask.execution["status"] == "uncertain"
    assert [x.id for x in rt.asks.unresolved_executions()] == [ask.id]          # shown in Execution recovery
    assert "provider-secret" not in ask.path.read_text() + rt.effects.path.read_text()
    assert rt.tasks.get(task.id).status == "blocked"
    # no automatic retry: the task is held, and an identical post from a task-less turn is refused too
    from james_monitoring.tasks import TaskError
    with pytest.raises(TaskError, match="unresolved execution"):
        await rt._apply(sofia, a, Event("dm", "x", sender=rt.owner_id))
    with pytest.raises(ToolError, match="unknown outcome"):
        await rt._apply(sofia, {"type": "post_group", "text": "we shipped"}, Event("dm", "x", sender=rt.owner_id))
    assert posts == ["we shipped"]
    await rt.reconcile_ask(ask.id, "completed", rt.owner_id, "The Telegram group shows the message once")
    assert rt.effects.get(rec["id"])["status"] == "reconciled"
    assert rt.effects.get(rec["id"])["outcome"] == "completed"
    assert rt.asks.unresolved_executions() == [] and posts == ["we shipped"]       # reconciling never retried it


async def test_cancelled_external_post_is_uncertain(rt):
    posts = []
    external_bus(rt, posts, fail=asyncio.CancelledError())
    green(rt, "post_group")
    with pytest.raises(asyncio.CancelledError):
        await rt._apply(rt.cfg.member("sofia"), {"type": "post_group", "text": "x"}, Event("dm", "x", sender=rt.owner_id))
    rec = rt.effects.all()[0]
    assert rec["status"] == "uncertain" and rec["error_type"] == "CancelledError"


async def test_approved_effect_is_covered_by_its_ask_not_journaled_twice(rt):
    posts = []
    external_bus(rt, posts)
    ask = rt.asks.create(requester="sofia", summary="Post", kind="action",
                         payload={"action": {"type": "post_group", "text": "approved text"}})
    await rt.decide_ask(ask.id, "approved", rt.owner_id)
    assert posts == ["approved text"] and rt.asks.get(ask.id).execution["status"] == "succeeded"
    assert rt.effects.all() == []


def test_interrupted_effect_from_a_previous_run_is_surfaced_on_start(rt):
    rec = rt.effects.start(kind="call_api", who="sofia", summary="POST /orders", fp="f" * 64, target="shop POST /orders",
                           boot="an-earlier-run")
    restarted = Runtime(rt.cfg, FakeLLM(), bus=ConsoleBus(quiet=True))
    saved = restarted.effects.get(rec["id"])
    assert saved["status"] == "uncertain" and saved["error_type"] == "Interrupted" and saved["ask"]
    assert [a.id for a in restarted.asks.unresolved_executions()] == [saved["ask"]]
    Runtime(rt.cfg, FakeLLM(), bus=ConsoleBus(quiet=True))                    # a second start files nothing new
    assert len(restarted.asks.unresolved_executions()) == 1
    with pytest.raises(EffectHeld):
        restarted.effects.start(kind="call_api", who="sofia", summary="again", fp="f" * 64)


def test_a_live_process_started_effect_is_not_called_interrupted(tmp_path, monkeypatch):
    j = EffectJournal(tmp_path, "UTC")
    rec = j.start(kind="post_room", who="a", summary="s", fp="x", boot="other")
    assert [r["id"] for r in j.interrupted("mine")] == [rec["id"]]               # same pid: a previous runtime
    me = os.getpid()
    monkeypatch.setattr(fx.os, "getpid", lambda: me + 1)
    monkeypatch.setattr(fx, "_pid_alive", lambda pid: True)
    assert j.interrupted("mine") == []                                            # another live process's work


def test_journal_is_bounded_but_keeps_unresolved(tmp_path, monkeypatch):
    monkeypatch.setattr(fx, "KEEP", 3)
    j = EffectJournal(tmp_path, "UTC")
    held = j.start(kind="k", who="a", summary="s", fp="held")
    j.finish(held["id"], "uncertain", "TimeoutError")
    for i in range(6):
        r = j.start(kind="k", who="a", summary="s", fp=f"fp{i}")
        j.finish(r["id"], "succeeded")
    ids = [r["id"] for r in j.all()]
    assert held["id"] in ids and len(ids) == 4
    assert (tmp_path / ".jm" / "effects.json").stat().st_mode & 0o777 == 0o600


async def test_rejected_merge_pr_close_is_journaled(rt, monkeypatch):
    task = rt.tasks.create(title="Feature", owner="sofia", created_by=rt.owner_id, project="site")
    ask = rt.asks.create(requester="sofia", summary="Merge", kind="merge", task=task.id,
                         payload={"project": "site", "branch": "jm/x", "pr": "17", "expected_head": "a" * 40})
    closed = []
    monkeypatch.setattr(rt.executor, "close_pr", lambda project, pr, why: closed.append((project, pr)))
    out = await rt.decide_ask(ask.id, "rejected", rt.owner_id)
    assert "pull request closed" in out and closed == [("site", "17")]
    assert [(r["kind"], r["status"]) for r in rt.effects.all()] == [("close_pr", "succeeded")]


async def test_failed_pr_close_on_rejection_is_uncertain_not_retried(rt, monkeypatch):
    task = rt.tasks.create(title="Feature", owner="sofia", created_by=rt.owner_id, project="site")
    ask = rt.asks.create(requester="sofia", summary="Merge", kind="merge", task=task.id,
                         payload={"project": "site", "branch": "jm/x", "pr": "17", "expected_head": "a" * 40})

    def boom(project, pr, why):
        raise ExecutorError("gh: secret-ish diagnostic")
    monkeypatch.setattr(rt.executor, "close_pr", boom)
    out = await rt.decide_ask(ask.id, "rejected", rt.owner_id)
    assert "uncertain" in out and "secret-ish" not in out
    rec = rt.effects.all()[0]
    assert rec["kind"] == "close_pr" and rec["status"] == "uncertain" and rec["ask"]
    assert rt.asks.get(rec["ask"]).kind == "effect_recovery"
    assert rt.asks.get(ask.id).status == "rejected"
    await rt.reconcile_ask(rec["ask"], "not_completed", rt.owner_id, "PR 17 is still open on GitHub; closed it by hand")
    assert rt.effects.get(rec["id"])["status"] == "reconciled"
