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


def test_every_use_approval_survives_a_failed_read(app):
    """#24: an every_use approval is spent only by a use that actually got the secret."""
    eid = app.vault_post({"platform": "Payroll", "kind": "token", "mode": "read", "approval": "every_use",
                          "projects": ["blog"]})["id"]                      # no value stored yet
    rt = app.rt
    with pytest.raises(NeedsApproval):
        rt.vault_use("omar", "blog", eid, "read")
    app.decide(next(a for a in rt.asks.pending() if a.kind == "vault_use").id, "approved")
    with pytest.raises(VaultError, match="No secret is stored"):
        rt.vault_use("omar", "blog", eid, "read")
    with pytest.raises(VaultError, match="No secret is stored"):            # still approved: not burnt
        rt.vault_use("omar", "blog", eid, "read")
    app.vault_post({"action": "secret", "id": eid, "secret": "tok_PAY"})
    assert rt.vault_use("omar", "blog", eid, "read") == "tok_PAY"
    with pytest.raises(NeedsApproval):                                        # now it's spent
        rt.vault_use("omar", "blog", eid, "read again")


def test_changing_mode_or_rule_clears_approvals(app):
    """#33: approvals given for read-only (or under another rule) don't carry over to act."""
    base = {"platform": "Stripe", "kind": "api_key", "mode": "read", "approval": "first_use", "projects": ["shop"],
            "secret": "sk_X"}
    eid = app.vault_post(base)["id"]
    rt = app.rt
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    app.decide(next(a for a in rt.asks.pending() if a.kind == "vault_use").id, "approved")
    assert rt.vault_use("riya", "shop", eid, "list") == "sk_X"
    app.vault_post({**base, "id": eid, "label": "renamed"})                  # unrelated edit keeps the approval
    assert rt.vault_use("riya", "shop", eid, "list") == "sk_X"
    app.vault_post({**base, "id": eid, "mode": "act"})                       # read → act: start over
    assert rt.vault.get(eid)["approved"] == []
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "charge", write=True)
    app.decide(next(a for a in rt.asks.pending() if a.kind == "vault_use").id, "approved")
    assert rt.vault_use("riya", "shop", eid, "charge", write=True) == "sk_X"
    app.vault_post({**base, "id": eid, "mode": "act", "approval": "every_use"})   # a new rule: start over
    assert rt.vault.get(eid)["approved"] == [] and rt.vault.get(eid)["once"] == []
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "charge", write=True)


def test_vault_use_is_approved_only_in_the_console(app):
    """#34: a credential approval can't come from a chat channel."""
    from james_monitoring.asks import AskError
    eid = app.vault_post({"platform": "Stripe", "kind": "api_key", "mode": "read", "approval": "first_use",
                          "projects": ["shop"], "secret": "sk_X"})["id"]
    rt = app.rt
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    ask = next(a for a in rt.asks.pending() if a.kind == "vault_use")
    for via in ("telegram", "slack", ""):
        with pytest.raises(AskError, match="needs the console"):
            app.submit(rt.decide_ask(ask.id, "approved", by="Maria", via=via))
    assert rt.asks.get(ask.id).status == "pending"
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    app.decide(ask.id, "approved")                                           # the console path
    assert rt.vault_use("riya", "shop", eid, "list") == "sk_X"


def test_only_the_founder_approves_credentials_bids_starts_and_deliveries(app):
    """2.10: admins may reject these, never approve them."""
    eid = app.vault_post({"platform": "Stripe", "kind": "api_key", "mode": "read", "approval": "first_use",
                          "projects": ["shop"], "secret": "sk_X"})["id"]
    rt = app.rt
    admin = {"id": "ana", "name": "Ana", "role": "admin"}
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    ask = next(a for a in rt.asks.pending() if a.kind == "vault_use")
    with pytest.raises(PermissionError, match="(?i)only the founder can approve this"):
        app.decide(ask.id, "approved", user=admin)
    assert rt.asks.get(ask.id).status == "pending"
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    for kind in ("proposal", "client_reply", "start_project", "project_delivery"):
        other = rt.asks.create(requester="riya", summary=f"a {kind}", level="red", kind=kind,
                               payload={"project": "shop"})
        with pytest.raises(PermissionError, match="(?i)only the founder"):
            app.decide(other.id, "approved", user=admin)
        assert rt.asks.get(other.id).status == "pending"
    app.decide(ask.id, "rejected", user=admin)                                # rejecting is fine
    assert rt.asks.get(ask.id).status == "rejected"


def test_every_use_grant_refused_if_the_rule_changed_since_the_request(app):
    """2.19: an approval asked under one rule/mode never becomes a grant under another."""
    base = {"platform": "Stripe", "kind": "api_key", "mode": "read", "approval": "every_use", "projects": ["shop"],
            "secret": "sk_X"}
    eid = app.vault_post(base)["id"]
    rt = app.rt
    with pytest.raises(NeedsApproval):
        rt.vault_use("riya", "shop", eid, "list")
    ask = next(a for a in rt.asks.pending() if a.kind == "vault_use")
    assert ask.doc.meta["payload"]["rule"] == "every_use" and ask.doc.meta["payload"]["mode"] == "read"
    app.vault_post({**base, "id": eid, "approval": "first_use"})              # every use → first use meanwhile
    with pytest.raises(Exception, match="changed since"):
        app.decide(ask.id, "approved")
    assert rt.asks.get(ask.id).status == "pending" and rt.vault.get(eid)["approved"] == []
    with pytest.raises(NeedsApproval):                                        # a fresh request under the new rule
        rt.vault_use("riya", "shop", eid, "list")
    fresh = [a for a in rt.asks.pending() if a.kind == "vault_use" and a.id != ask.id]
    assert len(fresh) == 1 and fresh[0].doc.meta["payload"]["rule"] == "first_use"
    app.decide(fresh[0].id, "approved")
    assert rt.vault_use("riya", "shop", eid, "list") == "sk_X"
    app.vault_post({**base, "id": eid, "approval": "first_use", "mode": "act"})   # mode changed too
    with pytest.raises(VaultError, match="changed since"):
        rt.vault.grant(eid, "riya", "shop", rule="first_use", mode="read")
