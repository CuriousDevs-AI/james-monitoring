"""Foundry Vault: credentials scoped to projects/agents, approval before first (or every) use, audited, never leaked."""
import json

import pytest

from james_monitoring.server import App
from james_monitoring.vault import NeedsApproval, VaultError


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.delenv("VAULT_STRIPE_TEST", raising=False)
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Engineer", token="")
    a.admin.add(name="Omar", role="Sales", token="")
    a.load()
    a.project_save({"name": "Shop", "members": ["riya"]})
    a.project_save({"name": "Blog", "members": ["omar"]})
    yield a
    a.close()


def test_owner_manages_entries_without_values_leaking(app):
    r = app.vault_post({"platform": "Stripe", "label": "test", "kind": "api_key", "mode": "act",
                        "approval": "first_use", "projects": ["shop"], "agents": ["riya"],
                        "secret": "sk_test_SECRET123"})
    st = app.vault_state()
    row = st["entries"][0]
    assert row["id"] == r["id"] and row["secret"] == "configured"
    assert "sk_test_SECRET123" not in json.dumps(st)                         # never returned
    assert "sk_test_SECRET123" not in (app.rt.ws.root / ".jm" / "vault.json").read_text()
    with pytest.raises(ValueError, match="approval"):                         # act + never isn't allowed
        app.vault_post({"platform": "X", "mode": "act", "approval": "never", "projects": ["shop"]})
    with pytest.raises(ValueError, match="project"):
        app.vault_post({"platform": "X", "projects": []})


def test_agent_use_is_scoped_approved_and_audited(app):
    eid = app.vault_post({"platform": "Stripe", "label": "test", "kind": "api_key", "mode": "act",
                          "approval": "first_use", "projects": ["shop"], "agents": ["riya"],
                          "secret": "sk_test_SECRET123"})["id"]
    rt = app.rt
    with pytest.raises(VaultError, match="isn't available"):                 # wrong project / wrong agent
        rt.vault_use("omar", "blog", eid, "charge")
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "create a test charge", write=True)
    with pytest.raises(NeedsApproval):                                        # no duplicate requests
        rt.vault_use("riya", "shop", eid, "again", write=True)
    asks = [a for a in rt.asks.pending() if a.kind == "vault_use"]
    assert len(asks) == 1 and "Stripe" in asks[0].summary

    app.decide(asks[0].id, "approved")
    assert rt.vault_use("riya", "shop", eid, "create a test charge", write=True) == "sk_test_SECRET123"
    assert rt.vault_use("riya", "shop", eid, "second use") == "sk_test_SECRET123"   # first_use: stays allowed

    audit = json.dumps(rt.audit.entries(limit=100))
    assert "sk_test_SECRET123" not in audit and '"used"' in audit and "use refused" in audit
    assert any(e["kind"] == "vault" and e["action"] == "used" for e in rt.audit.entries(limit=100))
    assert app.vault_state()["entries"][0]["uses"] == 2

    assert "Stripe (test): can act" in rt.project_brief(rt.cfg.member("riya"), "shop")
    assert "Stripe" not in rt.project_brief(rt.cfg.member("omar"), "blog")

    app.vault_post({"action": "revoke", "id": eid})                            # approvals cleared
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "after revoke")


def test_every_use_needs_one_approval_per_use_and_read_only_blocks_writes(app):
    eid = app.vault_post({"platform": "Handshake", "kind": "login", "username": "me@x.edu", "mode": "read",
                          "approval": "every_use", "projects": ["blog"], "secret": "pw"})["id"]
    rt = app.rt
    with pytest.raises(VaultError, match="read-only"):
        rt.vault_use("omar", "blog", eid, "apply", write=True)
    with pytest.raises(NeedsApproval):
        rt.vault_use("omar", "blog", eid, "read jobs")
    app.decide(next(a for a in rt.asks.pending() if a.kind == "vault_use").id, "approved")
    assert rt.vault_use("omar", "blog", eid, "read jobs") == "pw"
    with pytest.raises(NeedsApproval):                                        # consumed
        rt.vault_use("omar", "blog", eid, "read jobs again")
    app.vault_post({"action": "remove", "id": eid})
    assert app.vault_state()["entries"] == []
