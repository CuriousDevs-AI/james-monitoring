"""Money: time, invoices (Decimal totals, numbering, status transitions), the earnings ledger, owner-only API,
escaped printable invoices, agent time from tasks, and the "create the invoice" notice after an accepted delivery."""
import json
import stat
import threading
import urllib.error
import urllib.request
from datetime import date
from http.server import ThreadingHTTPServer

import pytest

from james_monitoring import money as mn
from james_monitoring.llm.fake import FakeLLM
from james_monitoring.opportunities import PLATFORMS, OppStore
from james_monitoring.server import GET_PERMS, POST_PERMS, App, make_handler


@pytest.fixture
def store(tmp_path):
    return mn.MoneyStore(tmp_path)


@pytest.fixture
def app(tmp_path, monkeypatch):
    shared = FakeLLM()
    monkeypatch.setattr("james_monitoring.runtime.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.server.make_llm", lambda conf: shared)
    monkeypatch.setattr("james_monitoring.scheduler.due_jobs", lambda cfg, state, at: [])
    a = App(tmp_path / "company", telegram=False)
    a.base.mkdir(parents=True)
    a.load()
    a.setup({"company": "Acme <Studio>", "owner": "Maria", "timezone": "Europe/Madrid", "provider": "fake"})
    a.admin.add(name="Riya", role="Frontend engineer", token="")
    a.load()
    a.project_save({"name": "Site", "lead": "riya", "members": ["riya"]})
    yield a
    a.close()


def test_totals_round_half_up_with_decimal():
    inv = {"items": [{"description": "a", "qty": "1.00", "unit_price": "0.10"},
                     {"description": "b", "qty": "3.00", "unit_price": "0.20"},
                     {"description": "c", "qty": "1.50", "unit_price": "33.33"}],     # 49.995 → 50.00
           "tax_pct": "7.25"}
    t = mn.totals(inv)
    assert t == {"subtotal": "50.70", "tax": "3.68", "total": "54.38"}          # 50.70 × 7.25% = 3.67575 → 3.68
    assert mn.totals({"items": [], "tax_pct": "0"}) == {"subtotal": "0.00", "tax": "0.00", "total": "0.00"}
    assert mn.money("0.005") == mn.money("0.01")


def test_validation(store):
    for bad in ("-1", "abc", "nan", "inf"):
        with pytest.raises(mn.MoneyError):
            mn.money(bad)
    with pytest.raises(mn.MoneyError):
        mn.currency("usdollars")
    assert mn.currency("eur") == "EUR"
    for bad in ("2026-13-01", "01/12/2026", "2026-12-1"):
        with pytest.raises(mn.MoneyError):
            mn.iso_date(bad)
    with pytest.raises(mn.MoneyError, match="https"):
        store.invoice_create({"currency": "USD", "payment_link": "javascript:alert(1)"})
    with pytest.raises(mn.MoneyError, match="https"):
        store.invoice_create({"currency": "USD", "payment_link": "http://pay.example.com"})
    with pytest.raises(mn.MoneyError, match="negative"):
        store.invoice_create({"currency": "USD", "items": [{"description": "x", "qty": 1, "unit_price": -5}]})
    with pytest.raises(mn.MoneyError, match="due date"):
        store.invoice_create({"currency": "USD", "issued": "2026-12-10", "due": "2026-12-01"})
    with pytest.raises(mn.MoneyError, match="platform"):
        store.ledger_add({"platform": "nowhere", "amount": 1, "currency": "USD", "date": "2026-12-01"}, PLATFORMS)


def test_numbering_per_year_and_private_file(store):
    a = store.invoice_create({"currency": "USD", "issued": "2026-03-01"})
    b = store.invoice_create({"currency": "USD", "issued": "2026-11-01"})
    c = store.invoice_create({"currency": "USD", "issued": "2027-01-02"})
    assert (a["id"], b["id"], c["id"]) == ("INV-2026-001", "INV-2026-002", "INV-2027-001")
    assert store.invoice_create({"currency": "USD", "issued": "2026-12-01"})["id"] == "INV-2026-003"
    assert stat.S_IMODE(store.path.stat().st_mode) == 0o600
    assert store.path.parent.name == ".jm"


def test_status_transitions_and_single_payout(store):
    inv = store.invoice_create({"currency": "EUR", "issued": "2026-12-01", "due": "2026-12-15",
                                "items": [{"description": "Build", "qty": 2, "unit_price": "100.005"}],
                                "tax_pct": 10, "bill_to": {"name": "Client"}})
    assert inv["status"] == "draft" and inv["items"][0]["unit_price"] == "100.01"
    store.invoice_status(inv["id"], "sent")
    with pytest.raises(mn.MoneyError, match="only notes"):
        store.invoice_update(inv["id"], {"items": []})
    store.invoice_update(inv["id"], {"notes": "Thanks!", "payment_link": "https://pay.example.com/x"})
    store.invoice_status(inv["id"], "paid", paid_on="2026-12-05")
    store.invoice_status(inv["id"], "paid", paid_on="2026-12-06")              # same status: a no-op
    payouts = [e for e in store.data()["ledger"] if e.get("invoice") == inv["id"]]
    assert len(payouts) == 1
    assert payouts[0]["amount"] == "220.02" and payouts[0]["kind"] == "payout" and payouts[0]["date"] == "2026-12-05"
    for st in ("draft", "sent", "void"):
        with pytest.raises(mn.MoneyError, match="can't become"):
            store.invoice_status(inv["id"], st)
    with pytest.raises(mn.MoneyError, match="belongs to"):
        store.ledger_delete(payouts[0]["id"])
    v = store.invoice_create({"currency": "EUR"})
    store.invoice_status(v["id"], "void")
    with pytest.raises(mn.MoneyError):
        store.invoice_status(v["id"], "paid")


def test_summary(store):
    store.ledger_add({"platform": "outlier", "amount": "120", "currency": "USD", "date": "2026-12-01",
                      "kind": "payout"}, PLATFORMS)
    store.ledger_add({"platform": "upwork", "amount": "500", "currency": "USD", "date": "2026-10-01"}, PLATFORMS)
    store.ledger_add({"platform": "upwork", "amount": "50", "currency": "USD", "date": "2026-10-01",
                      "kind": "fee"}, PLATFORMS)
    late = store.invoice_create({"currency": "EUR", "issued": "2026-11-01", "due": "2026-11-15",
                                 "items": [{"description": "x", "qty": 1, "unit_price": 300}]})
    store.invoice_status(late["id"], "sent")
    store.time_add(project="site", minutes=90, day="2026-12-01", note="call")
    s = store.summary(date(2026, 12, 2), {"site": {"seconds": 7200, "tasks": 2, "done": 1, "estimate_min": 0}})
    assert s["earned"]["USD"] == {"month": "120.00", "last30": "120.00", "all": "570.00"}
    assert s["by_platform"]["upwork"] == {"USD": "450.00"} and s["by_platform"]["outlier"] == {"USD": "120.00"}
    assert s["unpaid"] == {"EUR": "300.00"} and s["overdue"] == {"EUR": "300.00"} and s["overdue_count"] == 1
    assert s["hours"]["site"] == {"human_min": 90, "billable_min": 90, "agent_sec": 7200}
    assert s["hours_this_month_min"] == 90


def test_agent_time_from_tasks_and_project_prefill(app):
    rt = app.rt
    t1 = rt.tasks.create(title="Hero section", owner="riya", created_by="maria", project="site", estimate_min=30)
    t2 = rt.tasks.create(title="Footer", owner="riya", created_by="maria", project="site")
    rt.tasks.create(title="Unrelated", owner="riya", created_by="maria")
    rt.tasks.add_spent(t1.id, 1800)
    rt.tasks.add_spent(t2.id, 1800.4)
    rt.tasks.set_status(t1.id, "done", by=rt.tasks.owner_id)
    agents = mn.agent_time(rt.tasks.all())
    assert agents == {"site": {"seconds": 3600, "tasks": 2, "done": 1, "estimate_min": 30}}
    st = app.money_state()
    assert st["agent_time"]["site"]["seconds"] == 3600 and st["summary"]["hours"]["site"]["agent_sec"] == 3600

    e = app.money_post({"action": "time_add", "project": "site", "minutes": 150, "date": "2026-12-01",
                        "note": "Design review", "rate": "80"})
    app.money_post({"action": "time_add", "project": "site", "minutes": 60, "billable": False, "note": "admin"})
    inv = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                          "prefill": {"time": True, "agents": True, "agent_rate": "20", "done_tasks": True}})
    descs = [i["description"] for i in inv["items"]]
    assert descs == ["2026-12-01 — Design review", "AI teammates' run time (measured)", "Delivered: Hero section"]
    assert inv["items"][0]["qty"] == "2.50" and inv["items"][0]["unit_price"] == "80.00"
    assert inv["items"][1]["qty"] == "1.00" and mn.totals(inv)["total"] == "220.00"
    # billed time isn't billed twice, and can't be deleted while on an invoice
    again = app.money_post({"action": "invoice_create", "invoice": {"project": "site", "currency": "USD"},
                            "prefill": {"time": True}})
    assert again["items"] == []
    with pytest.raises(ValueError, match="void the invoice"):
        app.money_post({"action": "time_delete", "id": e["id"]})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "void"})
    app.money_post({"action": "time_delete", "id": e["id"]})                 # freed by the void
    with pytest.raises(ValueError, match="No project"):
        app.money_post({"action": "time_add", "project": "nope", "minutes": 5})


def test_html_escapes_user_text_and_markdown(store):
    evil = '<script>alert(1)</script>"><img src=x onerror=alert(2)>'
    inv = store.invoice_create({"currency": "USD", "bill_to": {"name": evil, "address": "<b>1 Main</b>"},
                                "items": [{"description": evil, "qty": 1, "unit_price": 5}], "notes": evil,
                                "payment_link": "https://pay.example.com/?a=1&b=\"2\""[:30]})
    page = mn.to_html(inv, "Acme <Studio>")
    assert "<script>" not in page and "<img" not in page and "<b>1 Main" not in page
    assert "&lt;script&gt;alert(1)&lt;/script&gt;" in page and "Acme &lt;Studio&gt;" in page
    assert "default-src 'none'" in page
    md = mn.to_markdown(inv, "Acme")
    assert inv["id"] in md and "5.00 USD" in md


def test_owner_only_over_http_and_audit_has_no_amounts(app):
    assert GET_PERMS["/api/money"] == GET_PERMS["/api/money/invoice"] == POST_PERMS["/api/money"] == "owner"
    admin_key = app.users_save({"action": "add", "name": "Ada", "role": "admin"})["key"]
    srv = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(app, "k"))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}"

    def call(path, body=None, key="k"):
        req = urllib.request.Request(url + path, data=json.dumps(body).encode() if body is not None else None,
                                     method="POST" if body is not None else "GET",
                                     headers={"X-JM-Key": key, "Content-Type": "application/json"})
        try:
            r = urllib.request.urlopen(req)
            return r.status, r.headers, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.headers, e.read().decode()
    try:
        assert call("/api/money", key=admin_key)[0] == 403
        assert call("/api/money", {"action": "ledger_add"}, key=admin_key)[0] == 403
        code, _, body = call("/api/money", {"action": "invoice_create", "invoice": {
            "currency": "USD", "bill_to": {"name": "Secret Client", "email": "c@client.com"},
            "items": [{"description": "<i>Work</i>", "qty": 1, "unit_price": "999.99"}]}})
        assert code == 200
        iid = json.loads(body)["id"]
        code, headers, page = call(f"/api/money/invoice?id={iid}&format=html")
        assert code == 200 and headers["Content-Type"].startswith("text/html")
        assert "default-src 'none'" in headers["Content-Security-Policy"] and "<i>Work" not in page
        assert call(f"/api/money/invoice?id={iid}&format=html", key=admin_key)[0] == 403
        assert call(f"/api/money/invoice?id={iid}&format=md")[1]["Content-Type"].startswith("text/markdown")
        assert call("/api/money", {"action": "ledger_add", "entry": {"amount": "-3", "currency": "USD"}})[0] == 400
        assert call("/api/money", {"action": "ledger_add", "entry": {"amount": "3", "currency": "US"}})[0] == 400
        assert call("/api/money", {"action": "time_add", "minutes": 30, "date": "yesterday"})[0] == 400
        text = json.dumps(app.rt.audit.entries(limit=500))
        assert "money invoice_create" in text and iid in text
        assert "999.99" not in text and "Secret Client" not in text and "c@client.com" not in text
    finally:
        srv.shutdown()


def test_paid_via_api_creates_one_ledger_payout(app):
    inv = app.money_post({"action": "invoice_create", "invoice": {
        "currency": "USD", "items": [{"description": "x", "qty": 1, "unit_price": 40}]}})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    app.money_post({"action": "invoice_status", "id": inv["id"], "status": "paid", "platform": "contra"})
    with pytest.raises(ValueError):
        app.money_post({"action": "invoice_status", "id": inv["id"], "status": "sent"})
    st = app.money_state()
    assert [(e["platform"], e["amount"]) for e in st["ledger"]] == [("contra", "40.00")]
    assert st["invoices"][0]["totals"]["total"] == "40.00"
    with pytest.raises(PermissionError):
        app.money_post({"action": "ledger_add"}, {"id": "ada", "name": "Ada", "role": "admin"})


def test_delivery_of_won_project_suggests_invoice(app):
    store = OppStore(app.rt.ws.root)
    store.upsert_many([{"id": "O-1", "platform": "upwork", "title": "Landing page", "ext": "x"}])
    store.update("O-1", status="won", project="site")
    app.rt.asks.create(requester="riya", level="red", kind="project_delivery", summary="Deliver Site",
                       payload={"project": "site"})
    ask = next(a for a in app.rt.asks.pending() if a.kind == "project_delivery")
    out = app.decide(ask.id, "approved")["result"]
    assert "Create the invoice" in out and "O-1" in out
    assert app.money_state()["invoices"] == []                    # suggested, never created
